// `sms.send` işi: SMS sağlayıcısı (mock | netgsm), sms_messages kaydı, kota sayacı (00 §4).
// Kota aşımında SMS yine gönderilir, işletmeye notifications'ta uyarı düşer (ayda bir; %80'de ön uyarı).
// sms_fallback kill-switch'i kapalıysa OTP ve durum SMS'leri gönderilmez (alarm SMS'i etkilenmez).
//
// TAKLİT SAĞLAYICI "GÖNDERİLDİ" DEMEZ (denetim 2026-10-04 madde 4.4). Önceden canlı ortamda `SMS_PROVIDER=mock`
// iken mock sağlayıcı sahte bir mesaj kimliği döndürüyor, kayıt `sent` olarak işaretleniyor ve günlüğe
// "SMS gönderildi" yazılıyordu — hiçbir SMS gitmediği halde. Müşteri ekranda "kod gönderildi" görüyor,
// gelmeyen kodu bekliyordu. Artık kanal teslim etmiyorsa (`channelDelivers`) gönderim DENENMEZ: kayıt
// `failed` + nedeni yazılır, günlüğe tek anlamlı bir hata satırı düşer ve uyarı kanalına `sms_provider_mock`
// gider. Müşteriye SMS yedeğinin teklif edilmemesi bir üst katmandadır
// (`services/orders/verification.ts` → `loadVerificationChannels`), yani müşteri bu noktaya hiç gelmemelidir;
// burası ikinci savunma hattıdır (doğrudan çağıran bir akış kapıyı atlarsa yine yalan söylenmez).
//
// MÜKERRER SMS YOK. Netgsm istekleri tekilleştirmez (aynı istek iki kez giderse iki SMS olur). Yeniden deneme yalnız
// HİÇBİR ŞEYİN gönderilmediği kesinse yapılır (SmsSendError.outcome='retryable'); yanıt alınamadıysa kayıt `unknown`
// olur ve yeniden gönderilmez (iletim raporu sonradan netleştirir: sms-reports.ts). Aynı iş yeniden çalışırsa (worker
// iş sürerken öldü) `idempotency_key` = iş kimliği ikinci gönderimi engeller.

import { maskPhone, normalizeTrMobile, type SmsPurpose } from '@siparis/core';
import { notifications, otpVerifications, smsMessages, type Database } from '@siparis/db';
import { and, desc, eq, gte } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { channelDelivers, type Config } from '../../config';
import { alert } from '../../lib/alert';
import { isFlagEnabled } from '../../lib/flags';
import { alertSmsAccountProblem, alertSmsSendProblem } from '../../sms/alerts';
import { SmsSendError } from '../../sms/errors';
import { getSmsProvider } from '../../sms/index';
import { clearOtpChannelFailure, markOtpChannelFailed } from '../../sms/otp-health';
import { monthStart, smsQuotaForTenant, smsUsageThisMonth } from '../../sms/quota';

export interface SmsSendPayload {
  tenantId: string | null;
  to: string;
  body: string;
  purpose: SmsPurpose;
  countsTowardQuota?: boolean;
  orderId?: string | null;
  /** Bu andan sonra göndermenin anlamı yok (ISO; doğrulama kodunun süresi): geciken iş süresi dolmuş kod göndermez */
  notAfter?: string | null;
  /** Sipariş doğrulama kodunun kaydı: iş gecikirken yeni kod istendiyse ya da kod kullanıldıysa eskisi gönderilmez */
  otpId?: string | null;
}

export interface SmsDeps {
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
  lastAttempt?: boolean;
  /** Tekillik anahtarı (iş kimliği): verilirse aynı anahtarla en çok bir gönderim yapılır */
  idempotencyKey?: string | null;
  /** Yönetici denemesi: `sms_fallback` bayrağı kapalıyken de gönderilir */
  ignoreKillSwitch?: boolean;
}

/**
 * `reason` değerleri: `invalid_phone`, `empty_body`, `kill_switch` (sms_fallback kapalı),
 * `expired` (notAfter geçti), `superseded` (daha yeni kod var ya da kod kullanıldı), `duplicate_job` (bu iş daha önce gönderime başladı), `provider_not_deliverable` (taklit
 * sağlayıcı canlı ortamda — hiçbir SMS gitmedi) ve sağlayıcı hata kodları. `unknown`: sağlayıcıdan yanıt alınamadı,
 * SMS gitmiş olabilir. `detail`: yöneticiye gösterilebilir Türkçe açıklama (kişisel veri içermez).
 */
export type SmsOutcome = { status: 'sent' | 'failed' | 'skipped' | 'unknown'; smsId?: string; reason?: string; detail?: string };

const QUOTA_WARNING_RATIO = 0.8;

/**
 * Doğrulama kodu gönderim kaydında okunabilir durmaz (kod yalnız özet olarak saklanır; satır 90 gün durur ve yedeklere
 * girer). Taklit sağlayıcıda maskelenmez: kodun okunabildiği tek yer bu kayıttır (GET /dev/sms) ve SMS kimseye gitmez.
 */
function storedBody(provider: Config['SMS_PROVIDER'], purpose: SmsPurpose, body: string): string {
  return purpose === 'otp' && provider !== 'mock' ? body.replace(/\d{6}/g, '******') : body;
}

/** Bu kod hâlâ siparişin geçerli kodu mu. */
async function isCurrentOtp(db: Database, orderId: string, otpId: string): Promise<boolean> {
  const [last] = await db
    .select({ id: otpVerifications.id, verifiedAt: otpVerifications.verifiedAt })
    .from(otpVerifications)
    .where(eq(otpVerifications.orderId, orderId))
    .orderBy(desc(otpVerifications.createdAt))
    .limit(1);
  return last?.id === otpId && !last.verifiedAt;
}

/** Taklit sağlayıcıyla canlı ortamda açılan kayda yazılan neden (ekrana çıkmaz, teşhis içindir). */
const SMS_NOT_DELIVERABLE_ERROR = 'taklit sağlayıcı (SMS_PROVIDER=mock): hiçbir yere gönderilmedi';

/** Aynı yapılandırma hatası için uyarı kanalını boğmayacak soğuma: saatte bir yeter. */
const PROVIDER_MOCK_ALERT_COOLDOWN_MS = 60 * 60_000;

async function quotaCheck(deps: SmsDeps, tenantId: string, now: Date): Promise<void> {
  const [usage, quota] = await Promise.all([smsUsageThisMonth(deps.db, tenantId, now), smsQuotaForTenant(deps.db, tenantId)]);
  const kind = usage > quota ? 'sms_quota_exceeded' : usage >= Math.ceil(quota * QUOTA_WARNING_RATIO) ? 'sms_quota_warning' : null;
  if (!kind) return;
  const { start, key } = monthStart(now);
  const [dup] = await deps.db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.tenantId, tenantId), eq(notifications.kind, kind), gte(notifications.createdAt, start)))
    .limit(1);
  if (dup) return;
  await deps.db.insert(notifications).values({
    tenantId,
    kind,
    channel: 'log',
    status: 'sent',
    sentAt: now,
    payload: {
      month: key,
      usage,
      quota,
      text:
        kind === 'sms_quota_exceeded'
          ? `Bu ay SMS kotanız (${quota}) aşıldı: ${usage} SMS. Müşterilerinize SMS gitmeye devam ediyor; ek paket Faz 2'de.`
          : `Bu ay SMS kotanızın %${Math.round((usage / quota) * 100)}'ini kullandınız (${usage}/${quota}).`,
    },
  });
  deps.log.warn({ tenantId, usage, quota, kind }, 'SMS kota uyarısı');
}

export async function handleSmsSend(deps: SmsDeps, p: SmsSendPayload, now: Date = new Date()): Promise<SmsOutcome> {
  // ⚠️⚠️ YALNIZ TR CEP — ÜLKE KAPISI EN ALT KATMANDA (SMS pompalama / toll fraud).
  // Önceden burada `normalizePhone(p.to) ?? (/^\+\d{8,15}$/.test(p.to) ? p.to : null)` vardı: `normalizePhone`
  // seçeneksiz çağrıldığı için her ülkeyi kabul ediyordu, kaçış kalıbı da kalanı geçiriyordu. Kardeş proje
  // USTAG'da tam bu kalıp (`/^\+\d{10,15}$/`) saldırganın pahalı ülkelere OTP SMS'i attırmasına izin verdi:
  // Ekim faturası 5-14 $'dan 82 $'a çıktı (segment başına ~0,31 $ / TR tarifesi ~0,035 $) ve paylaşılan
  // sağlayıcı hesabı bakiye borcundan askıya alındı. Kapı ÜST katmanda (OTP ucu `normalizeTrMobile` ile TR-only)
  // zaten vardı; burası ikinci savunma hattıdır: `sms.send` işini doğrudan kuyruğa atan HER akış (durum SMS'i,
  // işletme alarmı, elle/telefon siparişi) o kapıyı atlıyordu. Ülke kısıtı en alt katmanda olmalı ki yeni bir
  // çağıran eklendiğinde kapıyı yeniden yazmak gerekmesin.
  // Bu depo SMS'i Netgsm'den gönderir (SMS_PROVIDER: mock | netgsm), yani USTAG'ı askıya aldıran hesap
  // etkilenmiyordu — ama fatura yine bize gelir. Yabancı numaraya SMS gerekirse kısıt BURADA gevşetilmez,
  // ayrı bir amaç (`purpose`) ve kendi kotası ile açılır.
  const to = normalizeTrMobile(p.to);
  if (!to) return { status: 'skipped', reason: 'invalid_phone' };
  const body = String(p.body ?? '').trim();
  if (!body) return { status: 'skipped', reason: 'empty_body' };
  const counts = p.countsTowardQuota ?? false;
  const logBody = storedBody(deps.config.SMS_PROVIDER, p.purpose, body);

  // Kanal gerçekten bir alıcıya ulaşıyor mu: canlı ortamda (NODE_ENV=production + DEPLOY_ENV=production) taklit
  // sağlayıcı hiçbir yere teslim etmez. Gönderim denenmez, kayıt "gönderildi" DİYE işaretlenmez.
  if (!channelDelivers(deps.config, 'sms')) {
    const [row] = await deps.db
      .insert(smsMessages)
      .values({
        tenantId: p.tenantId,
        orderId: p.orderId ?? null,
        toPhone: to,
        body: logBody,
        purpose: p.purpose,
        provider: deps.config.SMS_PROVIDER,
        status: 'failed',
        countsTowardQuota: false,
        error: SMS_NOT_DELIVERABLE_ERROR,
        createdAt: now,
      })
      .returning({ id: smsMessages.id });
    deps.log.error(
      { to: maskPhone(to), purpose: p.purpose, provider: deps.config.SMS_PROVIDER, smsId: row!.id },
      'SMS GÖNDERİLMEDİ: SMS_PROVIDER=mock canlı ortamda hiçbir yere teslim etmez (gerçek sağlayıcı yapılandırılmalı, docs/18 §2)',
    );
    alert(
      { log: deps.log, config: deps.config },
      {
        kind: 'sms_provider_mock',
        severity: 'critical',
        message: 'SMS kanalı taklit sağlayıcıda: hiçbir SMS gönderilmiyor. Doğrulama kodu, durum SMS\'i ve işletme alarmı ulaşmıyor (docs/18 §2).',
        data: { purpose: p.purpose, provider: deps.config.SMS_PROVIDER },
        cooldownMs: PROVIDER_MOCK_ALERT_COOLDOWN_MS,
      },
    );
    return { status: 'skipped', reason: 'provider_not_deliverable', smsId: row!.id };
  }

  if (p.notAfter && Date.parse(p.notAfter) <= now.getTime()) {
    deps.log.warn({ to: maskPhone(to), purpose: p.purpose }, 'SMS gönderilmedi: süresi dolmuş');
    return { status: 'skipped', reason: 'expired' };
  }

  if (p.otpId && p.orderId && !(await isCurrentOtp(deps.db, p.orderId, p.otpId))) {
    deps.log.warn({ to: maskPhone(to), purpose: p.purpose, orderId: p.orderId }, 'SMS gönderilmedi: kod artık geçerli değil (yenisi istendi ya da kullanıldı)');
    return { status: 'skipped', reason: 'superseded' };
  }

  if (!deps.ignoreKillSwitch && (p.purpose === 'otp' || p.purpose === 'status') && !(await isFlagEnabled(deps.db, 'sms_fallback'))) {
    const [row] = await deps.db
      .insert(smsMessages)
      .values({ tenantId: p.tenantId, orderId: p.orderId ?? null, toPhone: to, body: logBody, purpose: p.purpose, provider: deps.config.SMS_PROVIDER, status: 'failed', countsTowardQuota: false, error: 'sms_fallback kapalı' })
      .returning({ id: smsMessages.id });
    return { status: 'skipped', reason: 'kill_switch', smsId: row!.id };
  }

  const idempotencyKey = deps.idempotencyKey ?? null;
  const [row] = await deps.db
    .insert(smsMessages)
    .values({ tenantId: p.tenantId, orderId: p.orderId ?? null, toPhone: to, body: logBody, purpose: p.purpose, provider: deps.config.SMS_PROVIDER, status: 'queued', countsTowardQuota: counts, idempotencyKey, createdAt: now })
    .onConflictDoNothing({ target: smsMessages.idempotencyKey })
    .returning({ id: smsMessages.id });
  if (!row) {
    // Bu iş daha önce gönderime başlamış. Kaydı hâlâ `queued` ise süreç yanıtı yazamadan ölmüştür: SMS gitmiş olabilir
    const [stuck] = await deps.db
      .update(smsMessages)
      .set({ status: 'unknown', error: 'interrupted: gönderim sırasında süreç kesildi, SMS gitmiş olabilir' })
      .where(and(eq(smsMessages.idempotencyKey, idempotencyKey!), eq(smsMessages.status, 'queued')))
      .returning({ id: smsMessages.id });
    deps.log.warn({ to: maskPhone(to), purpose: p.purpose, interrupted: !!stuck }, 'SMS yeniden gönderilmedi: iş daha önce çalışmış');
    if (stuck) alertSmsSendProblem({ log: deps.log, config: deps.config }, 'sms_outcome_unknown', 'interrupted', p.purpose);
    return { status: 'skipped', reason: 'duplicate_job', ...(stuck ? { smsId: stuck.id } : {}) };
  }
  const smsId = row.id;
  /** Bu SMS doğrulama kodlarıyla aynı kanaldan mı gidiyor (kanal sağlığı; sms/otp-health.ts) */
  const isCodeChannel = p.purpose === 'otp' || deps.config.NETGSM_OTP_CHANNEL === 'sms';
  const alertCtx = { log: deps.log, config: deps.config };
  let providerId: string | null;
  try {
    providerId = (await getSmsProvider(deps).send({ to, body, purpose: p.purpose, referenceId: smsId })).id;
  } catch (err) {
    // Tanınmayan hata: isteğin çıkıp çıkmadığı bilinmez → belirsiz (yeniden gönderilmez)
    const e = err instanceof SmsSendError ? err : new SmsSendError('unexpected', err instanceof Error ? err.name : 'bilinmeyen hata', 'unknown');
    if (e.retryable && !deps.lastAttempt) {
      // Hiçbir şey gönderilmedi ve yeniden denenecek: bu deneme kaydını sil (çift kayıt olmasın, anahtar serbest kalsın)
      await deps.db.delete(smsMessages).where(eq(smsMessages.id, smsId));
      throw e;
    }
    const status = e.outcome === 'unknown' ? 'unknown' : 'failed';
    await deps.db.update(smsMessages).set({ status, error: `${e.code}: ${e.message}`.slice(0, 300) }).where(eq(smsMessages.id, smsId));
    deps.log.error({ to: maskPhone(to), purpose: p.purpose, code: e.code, status }, status === 'unknown' ? 'SMS sonucu belirsiz: yeniden gönderilmedi' : 'SMS gönderilemedi');
    if (e.accountProblem) {
      // Token hatasını token yöneticisi zaten bir kez uyarır; tekrarı soğuma anahtarıyla elenir
      alertSmsAccountProblem(alertCtx, e.accountProblem, e.code, e.message);
      // Anahtar reddi token kaydındadır (otp-health.ts oradan okur). Kod da normal SMS ise bütün SMS'ler aynı kanaldır;
      // ayrı OTP hizmetinde yalnız başlık ve askı iki kanalı da kapatır
      const closesOtp = isCodeChannel || e.accountProblem === 'sender' || e.accountProblem === 'suspended';
      if (closesOtp && !e.code.startsWith('auth.')) await markOtpChannelFailed(deps.db, deps.config, e.code, new Date());
    } else {
      alertSmsSendProblem(alertCtx, status === 'unknown' ? 'sms_outcome_unknown' : 'sms_send_failed', e.code, p.purpose);
    }
    if (status === 'unknown' && counts && p.tenantId) await quotaCheck(deps, p.tenantId, now);
    return { status, smsId, reason: e.code, detail: e.message };
  }
  // Sağlayıcı KABUL ETTİ: buradan sonraki bir veritabanı hatası yeniden gönderime yol açmamalı (kayıt `queued` kalırsa
  // iş yeniden çalıştığında yukarıdaki tekillik kapısı ikinci SMS'i engeller)
  await deps.db.update(smsMessages).set({ status: 'sent', providerMessageId: providerId, sentAt: now }).where(eq(smsMessages.id, smsId));
  if (isCodeChannel) await clearOtpChannelFailure(deps.db, deps.config, 'accepted');
  deps.log.info({ to: maskPhone(to), purpose: p.purpose, smsId }, 'SMS gönderildi');
  if (counts && p.tenantId) await quotaCheck(deps, p.tenantId, now);
  return { status: 'sent', smsId };
}
