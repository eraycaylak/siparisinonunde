// SMS iletim raporu ve bakiye gözcüsü (docs/18 §2). Cron: jobs/cron → `cron.sms_reports`, `cron.sms_balance`.
//
// NEDEN YOKLAMA (GET /report), webhook DEĞİL: Netgsm'de iletim raporu webhook'u HESAP başına bir tanedir; hesabı başka
// bir proje de kullanıyorsa kaydı birbirini ezerdi. Ayrıca webhook 2xx alamadığı raporu yeniden göndermez (container
// yenilenirken gelen raporlar kaybolurdu). Yoklama aynı bilgiyi kayıpsız verir ve dışarıya yeni bir uç açmaz.
// Doğrulama kodu normal SMS ise (varsayılan) raporu da okunur. NETGSM_OTP_CHANNEL=otp iken kodun raporu bu uçta YOKTUR
// (belge): kod kayıtları `sent` kalır, "iletildi" denmez.

import { smsMessages, type Database } from '@siparis/db';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../../config';
import { alertSmsAccountProblem, alertSmsBalanceLow } from '../../sms/alerts';
import { SmsSendError } from '../../sms/errors';
import { getNetgsmClient } from '../../sms/index';
import type { NetgsmBalance, NetgsmReport } from '../../sms/netgsm/client';
import { markAccountChecked, markOtpChannelFailed, needsAccountProbe } from '../../sms/otp-health';

export interface SmsWatchDeps {
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
}

/** Bu süreden eski kayıt için rapor sorulmaz (`sent` olarak kalır). */
const REPORT_WINDOW_MS = 48 * 60 * 60_000;
/** Yanıt sayfası 100 satırdır ve aynı görev bir dakika içinde yeniden sorulamaz: her istek tek sayfaya sığmalı. */
const JOBS_PER_REQUEST = 90;
const MAX_REQUESTS_PER_RUN = 5;
/** Yeni gönderimin raporu hemen hazır olmaz. */
const MIN_AGE_MS = 2 * 60_000;
const FIVE_MIN_MS = 5 * 60_000;

/** Rapor `failReason` → kısa Türkçe neden (kayda yazılır; ekranda "gitmedi" nedeni). */
const FAIL_REASONS: Record<string, string> = {
  INVALID_NUMBER: 'hatalı numara',
  NOT_SENT_TO_OPERATOR: 'operatöre gönderilemedi',
  OPERATOR_REJECTED: 'operatör kabul etmedi',
  OPERATOR_ERROR: 'operatör hatası',
  SEND_ERROR: 'gönderim hatası',
  DUPLICATE: 'mükerrer',
  INSUFFICIENT_CREDIT: 'kredi yetersiz',
  BLACKLISTED: 'numara kara listede',
  IYS_REJECTED: 'İYS reddi',
  IYS_ERROR: 'İYS kontrolü yapılamadı',
  TIMEOUT: 'zaman aşımı',
  SMS_DISABLED_ON_DEVICE: 'cihaz SMS almaya kapalı',
  OPERATOR_TIMEOUT: 'operatör zaman aşımı',
  UNKNOWN_SUBSCRIBER: 'tanımlanamayan abone',
};

export interface ReportSyncResult {
  checked: number;
  delivered: number;
  failed: number;
}

async function applyReport(deps: SmsWatchDeps, smsId: string, r: NetgsmReport): Promise<'delivered' | 'failed' | null> {
  const open = and(eq(smsMessages.id, smsId), inArray(smsMessages.status, ['sent', 'unknown']));
  if (r.status === 'DELIVERED') {
    await deps.db
      .update(smsMessages)
      .set({ status: 'delivered', deliveredAt: r.deliveredAt ?? new Date(), error: null, ...(r.jobId ? { providerMessageId: r.jobId } : {}) })
      .where(open);
    return 'delivered';
  }
  // "Rapor iletilemedi": sonucu bilinmiyor, "gitmedi" denmez
  if (r.status === 'NOT_DELIVERED' && r.failReason !== 'REPORT_NOT_FORWARDED') {
    const reason = r.failReason ?? 'UNKNOWN';
    await deps.db
      .update(smsMessages)
      .set({ status: 'failed', error: `report.${reason}: ${FAIL_REASONS[reason] ?? 'iletilemedi'}`, ...(r.jobId ? { providerMessageId: r.jobId } : {}) })
      .where(open);
    // Bilgilendirme kanalı bakiyeyi gönderim anında değil raporda söyler
    if (reason === 'INSUFFICIENT_CREDIT') {
      alertSmsAccountProblem({ log: deps.log, config: deps.config }, 'credit', 'report.INSUFFICIENT_CREDIT', 'iletim raporu "kredi yetersiz" döndü.');
      if (deps.config.NETGSM_OTP_CHANNEL === 'sms') await markOtpChannelFailed(deps.db, deps.config, 'insufficient_credit');
    }
    return 'failed';
  }
  return null;
}

/** Sonucu bilinmeyen SMS'lerin iletim raporunu okur (ayrı OTP hizmetiyle giden kodlar hariç). Netgsm kapalıysa hiçbir şey yapmaz. */
export async function syncSmsReports(deps: SmsWatchDeps, now: Date = new Date()): Promise<ReportSyncResult> {
  const out: ReportSyncResult = { checked: 0, delivered: 0, failed: 0 };
  if (deps.config.SMS_PROVIDER !== 'netgsm') return out;
  const client = getNetgsmClient(deps);
  const since = new Date(now.getTime() - REPORT_WINDOW_MS);
  const reportable = deps.config.NETGSM_OTP_CHANNEL === 'otp' ? ne(smsMessages.purpose, 'otp') : undefined;
  const base = and(eq(smsMessages.provider, 'netgsm'), reportable, gte(smsMessages.createdAt, since), lte(smsMessages.createdAt, new Date(now.getTime() - MIN_AGE_MS)));
  const tally = (r: 'delivered' | 'failed' | null) => {
    if (r) out[r]++;
  };

  for (let i = 0; i < MAX_REQUESTS_PER_RUN; i++) {
    const rows = await deps.db
      .select({ id: smsMessages.id, jobId: smsMessages.providerMessageId, createdAt: smsMessages.createdAt })
      .from(smsMessages)
      .where(
        and(
          base,
          inArray(smsMessages.status, ['sent', 'unknown']),
          isNotNull(smsMessages.providerMessageId),
          or(isNull(smsMessages.reportCheckedAt), lte(smsMessages.reportCheckedAt, new Date(now.getTime() - MIN_AGE_MS))),
        ),
      )
      .orderBy(sql`${smsMessages.reportCheckedAt} asc nulls first`, asc(smsMessages.createdAt))
      .limit(JOBS_PER_REQUEST);
    if (!rows.length) break;
    // Sorulmadan ÖNCE işaretle: hata olursa aynı görevler bir sonraki turda en sona düşer, tek bir parti hep takılmaz
    await deps.db.update(smsMessages).set({ reportCheckedAt: now }).where(inArray(smsMessages.id, rows.map((r) => r.id)));
    const times = rows.map((r) => r.createdAt.getTime());
    const { reports } = await client.report({
      jobIds: rows.map((r) => r.jobId!),
      startAt: new Date(Math.min(...times) - FIVE_MIN_MS),
      stopAt: new Date(Math.max(...times) + FIVE_MIN_MS),
    });
    const byJob = new Map(rows.map((r) => [r.jobId!, r.id]));
    out.checked += rows.length;
    for (const r of reports) {
      const id = r.jobId ? byJob.get(r.jobId) : undefined;
      if (id) tally(await applyReport(deps, id, r));
    }
    if (rows.length < JOBS_PER_REQUEST) break;
  }

  // Yanıtı alınamamış gönderimler (görev numarası yok): gönderimde verilen referans (kayıt kimliği) ile eşleşir
  const orphans = await deps.db
    .select({ id: smsMessages.id, createdAt: smsMessages.createdAt })
    .from(smsMessages)
    .where(and(base, eq(smsMessages.status, 'unknown'), isNull(smsMessages.providerMessageId), or(isNull(smsMessages.reportCheckedAt), lte(smsMessages.reportCheckedAt, new Date(now.getTime() - FIVE_MIN_MS)))))
    .orderBy(sql`${smsMessages.reportCheckedAt} asc nulls first`)
    .limit(3);
  for (const o of orphans) {
    await deps.db.update(smsMessages).set({ reportCheckedAt: now }).where(eq(smsMessages.id, o.id));
    out.checked++;
    for (let page = 0; page < 5; page++) {
      const res = await client.report({ startAt: new Date(o.createdAt.getTime() - 60_000), stopAt: new Date(o.createdAt.getTime() + FIVE_MIN_MS), page });
      const hit = res.reports.find((r) => r.referenceId === o.id);
      if (hit) {
        tally(await applyReport(deps, o.id, hit));
        break;
      }
      if (res.count < 100) break;
    }
  }
  return out;
}

/** Bu eşiklerin altında uyarı gider (yaklaşık birkaç günlük pilot trafiği). */
export const SMS_LOW_COUNT = 200;
export const SMS_LOW_CREDIT_TL = 100;

/** Kredi her SMS'i karşılar; paket azalsa da kredi yeterliyse sorun yoktur. OTP paketi yalnız OTP hizmeti kullanılıyorsa sayılır. Faturalı hesap izlenmez. */
export function isSmsBalanceLow(b: NetgsmBalance): boolean {
  return !b.postpaid && b.creditTl < SMS_LOW_CREDIT_TL && Math.min(b.smsCount, b.otpCount ?? Infinity) < SMS_LOW_COUNT;
}

/** Faturasız hesapta doğrulama kodunun paketi de kredi de yok: kod gönderilemez. */
export function cannotPayCode(b: NetgsmBalance): boolean {
  return !b.postpaid && (b.otpCount ?? b.smsCount) <= 0 && b.creditTl <= 0;
}

/**
 * Bakiye ve başlık gözcüsü: sorun ilk müşteride değil, önceden görülsün. Kodun gidemeyeceğini görürse kod kanalını da
 * kapatır (vitrin SMS teklif etmez). Sorun görmezse mevcut engeli KALDIRMAZ: Netgsm gönderimi az önce reddettiyse onun
 * sözü geçer, bekleme kendi süresinde dolar.
 */
export async function checkSmsAccount(deps: SmsWatchDeps): Promise<void> {
  if (deps.config.SMS_PROVIDER !== 'netgsm') return;
  const ctx = { log: deps.log, config: deps.config };
  const client = getNetgsmClient(deps);
  try {
    const mine = (await client.senders()).find((s) => s.name === client.sender);
    if (!mine?.usable) {
      const code = `header.${mine ? (mine.reason ?? 'other') : 'NOT_REGISTERED'}`;
      await markOtpChannelFailed(deps.db, deps.config, code);
      alertSmsAccountProblem(ctx, 'sender', code, mine ? 'Gönderici başlığı kayıtlı ama kullanılamıyor.' : 'NETGSM_HEADER Netgsm hesabında (birebir yazımla) kayıtlı değil.');
    }
    const balance = await client.balance({ otp: deps.config.NETGSM_OTP_CHANNEL === 'otp' });
    if (mine?.usable && cannotPayCode(balance)) await markOtpChannelFailed(deps.db, deps.config, 'insufficient_credit');
    if (isSmsBalanceLow(balance)) alertSmsBalanceLow(ctx, balance);
    await markAccountChecked(deps.db, deps.config);
  } catch (err) {
    if (!(err instanceof SmsSendError)) throw err;
    if (err.accountProblem) {
      // Anahtar reddini token yöneticisi zaten kaydetti; alt kullanıcı yetkisi ve askı bütün SMS uçlarını kapatır
      if (err.code === 'forbidden.sub_user' || err.accountProblem === 'suspended') await markOtpChannelFailed(deps.db, deps.config, err.code);
      alertSmsAccountProblem(ctx, err.accountProblem, err.code, err.message);
    } else deps.log.warn({ code: err.code }, 'Netgsm hesap denetimi yapılamadı');
  }
}

/** 5 dakikalık turda: yeni bağlanan ya da sorunu süren hesabı 3 saatlik gözcüyü beklemeden denetler. */
export async function probeSmsAccountIfNeeded(deps: SmsWatchDeps): Promise<boolean> {
  if (!(await needsAccountProbe(deps.db, deps.config))) return false;
  await checkSmsAccount(deps);
  return true;
}
