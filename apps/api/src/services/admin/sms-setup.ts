// Admin "SMS (Netgsm) kurulumu" (docs/18 §2): durum, hesap denetimi (başlık + bakiye) ve yöneticinin KENDİ numarasına
// deneme. Gizli değer hiçbir yanıtta yoktur.

import { formatClockTR, maskPhone, normalizeTrMobile, smsAdminTest, smsLatin } from '@siparis/core';
import type { AdminSmsCheck, AdminSmsSetupStatus, AdminSmsTestInfo } from '@siparis/core/admin/sms-setup';
import { phoneVerifications, smsMessages, smsProviderAccounts, users, type Database } from '@siparis/db';
import { and, count, desc, eq, gte, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { channelDelivers, type Config } from '../../config';
import { AppError, conflict } from '../../lib/errors';
import { isFlagEnabled } from '../../lib/flags';
import { SmsSendError } from '../../sms/errors';
import { getNetgsmClient } from '../../sms/index';
import { senderReasonText } from '../../sms/netgsm/client';
import { authMessage } from '../../sms/netgsm/token';
import { clearOtpChannelFailure, isOtpChannelBlocked, markAccountChecked, markOtpChannelFailed } from '../../sms/otp-health';
import { cannotPayCode, isSmsBalanceLow } from '../messaging/sms-reports';
import { handleSmsSend } from '../messaging/sms-send';

export interface SmsSetupDeps {
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
}

/** Kodla doğrulanan deneme numarası bu süre boyunca bilgilendirme denemesinde kullanılabilir. */
const VERIFIED_FOR_MS = 24 * 60 * 60_000;

/** Yöneticinin profilindeki cep numarası (yoksa null). */
export async function adminOwnPhone(db: Database, userId: string): Promise<string | null> {
  const [u] = await db.select({ phone: users.phone }).from(users).where(eq(users.id, userId));
  return normalizeTrMobile(u?.phone);
}

async function verifiedTestPhone(db: Database, userId: string): Promise<string | null> {
  const v = phoneVerifications;
  const [row] = await db
    .select({ phone: v.phoneE164 })
    .from(v)
    .where(and(eq(v.userId, userId), eq(v.purpose, 'platform_test'), isNotNull(v.verifiedAt), gt(v.verifiedAt, new Date(Date.now() - VERIFIED_FOR_MS))))
    .orderBy(desc(v.verifiedAt))
    .limit(1);
  return row?.phone ?? null;
}

export async function smsSetupStatus({ db, config }: SmsSetupDeps, userId: string): Promise<AdminSmsSetupStatus> {
  const since = new Date(Date.now() - 24 * 60 * 60_000);
  const [flagEnabled, [account], counts, errors, own, verified, blocked] = await Promise.all([
    isFlagEnabled(db, 'sms_fallback'),
    db.select().from(smsProviderAccounts).where(eq(smsProviderAccounts.provider, 'netgsm')),
    db.select({ status: smsMessages.status, n: count() }).from(smsMessages).where(gte(smsMessages.createdAt, since)).groupBy(smsMessages.status),
    db
      .select({ reason: sql<string>`split_part(coalesce(${smsMessages.error}, ''), ' (istek', 1)`, n: count() })
      .from(smsMessages)
      .where(and(gte(smsMessages.createdAt, since), inArray(smsMessages.status, ['failed', 'unknown'])))
      .groupBy(sql`1`)
      .orderBy(desc(count()))
      .limit(5),
    adminOwnPhone(db, userId),
    verifiedTestPhone(db, userId),
    isOtpChannelBlocked(db, config),
  ]);
  const n = (s: string) => Number(counts.find((c) => c.status === s)?.n ?? 0);
  const netgsm = config.SMS_PROVIDER === 'netgsm';
  const delivers = channelDelivers(config, 'sms');
  const problems: string[] = [];
  if (!netgsm) {
    problems.push(
      delivers
        ? 'Taklit SMS sağlayıcısı kullanılıyor (geliştirme/deneme ortamı): SMS yalnız simülatöre düşer.'
        : 'SMS kapalı: hiçbir SMS gönderilmiyor. NETGSM_API_KEY ve NETGSM_HEADER Cloudflare\'de eksik ya da biçimsiz (1. adım). Az önce girdiyseniz sunucunun kendini yenilemesini bekleyin (5–15 dakika).',
    );
  }
  if (netgsm && !flagEnabled) problems.push('"SMS yedeği" bayrağı kapalı: doğrulama kodu ve sipariş durumu SMS\'i gitmez (Bayraklar ekranından açılır; alarm SMS\'i etkilenmez).');
  if (netgsm && config.otpChannelInvalid) problems.push('NETGSM_OTP_CHANNEL ayarı tanınmadı (sms ya da otp olmalı): doğrulama kodu normal SMS olarak gidiyor.');
  if (netgsm && blocked) {
    problems.push(
      'Doğrulama kodu gönderilemiyor: Netgsm hesabında sorun var. Vitrin bu sürede SMS doğrulamasını teklif etmiyor. Sorunu giderip "Hesabı denetle"ye, ardından "Bana test kodu gönder"e basın.',
    );
  }
  return {
    provider: config.SMS_PROVIDER,
    codeChannel: config.NETGSM_OTP_CHANNEL,
    delivers,
    apiKeySet: !!config.NETGSM_API_KEY,
    header: config.NETGSM_HEADER ?? null,
    flagEnabled,
    token: !netgsm || !account
      ? { state: 'none', message: null, at: null }
      : account.authErrorCode
        ? { state: 'error', message: authMessage(account.authErrorCode), at: account.authErrorAt?.toISOString() ?? null }
        : { state: account.refreshedAt ? 'ok' : 'none', message: null, at: account.refreshedAt?.toISOString() ?? null },
    otpBlocked: blocked && account?.otpErrorCode && account.otpRetryAt ? { code: account.otpErrorCode, until: account.otpRetryAt.toISOString() } : null,
    last24h: { sent: n('sent'), delivered: n('delivered'), failed: n('failed'), unknown: n('unknown') },
    errors: errors.map((e) => ({ reason: e.reason || 'neden yazılmamış', count: Number(e.n) })),
    myPhoneMasked: own ? maskPhone(own) : null,
    verifiedPhoneMasked: verified ? maskPhone(verified) : null,
    problems,
  };
}

function requireNetgsm(config: Config): void {
  if (config.SMS_PROVIDER !== 'netgsm') throw conflict('sms_not_configured', 'Netgsm bağlı değil: önce 1. adımdaki Cloudflare secret\'larını girin.');
}

/** Token (bekleme yok sayılarak) + başlıklar + bakiye. Hiçbir SMS göndermez. */
export async function checkNetgsmAccount(deps: SmsSetupDeps): Promise<AdminSmsCheck> {
  requireNetgsm(deps.config);
  const client = getNetgsmClient(deps);
  try {
    await client.tokens.getToken({ ignoreBackoff: true });
    const senders = await client.senders();
    const balance = await client.balance({ otp: deps.config.NETGSM_OTP_CHANNEL === 'otp' });
    const mine = senders.find((s) => s.name === client.sender);
    // Yalnız harf farkı (i/ı/İ dahil) mı: yöneticiye doğru yazımı söyle
    const fold = (v: string) => smsLatin(v).toUpperCase();
    const caseMatch = senders.find((s) => fold(s.name) === fold(client.sender));
    const headerOk = !!mine?.usable;
    // Denetim gönderim izninin/OTP hizmetinin açık olduğunu GÖREMEZ: yalnız başlık/bakiye/anahtar kaynaklı engeli kaldırır, ötekiler başarılı
    // bir test koduyla kalkar
    if (!headerOk) await markOtpChannelFailed(deps.db, deps.config, `header.${mine ? (mine.reason ?? 'other') : 'NOT_REGISTERED'}`);
    else if (cannotPayCode(balance)) await markOtpChannelFailed(deps.db, deps.config, 'insufficient_credit');
    else await clearOtpChannelFailure(deps.db, deps.config, 'check');
    await markAccountChecked(deps.db, deps.config);
    return {
      headerOk,
      headerMessage: headerOk
        ? `"${client.sender}" başlığı kayıtlı ve kullanılabilir.`
        : mine
          ? senderReasonText(mine.reason ?? '')
          : caseMatch
            ? `Başlık Netgsm'de "${caseMatch.name}" olarak kayıtlı; Cloudflare'deki NETGSM_HEADER'ı birebir böyle yazın.`
            : senders.length
              ? `"${client.sender}" bu hesapta kayıtlı değil. Cloudflare'deki NETGSM_HEADER'a aşağıdaki başlıklardan birini yazın.`
              : 'Hesapta onaylı gönderici başlığı yok. Netgsm portalından başlık başvurusu yapın.',
      senders: senders.map((s) => ({ name: s.name, usable: s.usable, note: s.usable ? null : senderReasonText(s.reason ?? '') })),
      balance: { ...balance, low: isSmsBalanceLow(balance) },
    };
  } catch (err) {
    if (err instanceof SmsSendError) throw new AppError(502, 'netgsm_error', err.message, { code: err.code });
    throw err;
  }
}

/** Bilgilendirme kanalı denemesi: yalnız yöneticinin profil numarası ya da kodla doğruladığı numara. */
export async function sendTestInfo(deps: SmsSetupDeps, userId: string): Promise<AdminSmsTestInfo> {
  if (!channelDelivers(deps.config, 'sms')) throw conflict('sms_unavailable', 'SMS kapalı: önce Netgsm\'i bağlayın.');
  const phone = (await adminOwnPhone(deps.db, userId)) ?? (await verifiedTestPhone(deps.db, userId));
  if (!phone) throw conflict('phone_not_verified', 'Önce "Bana test kodu gönder" ile numaranızı doğrulayın.');
  const r = await handleSmsSend(
    { ...deps, lastAttempt: true, ignoreKillSwitch: true },
    { tenantId: null, to: phone, body: smsAdminTest({ saat: formatClockTR(new Date()) }), purpose: 'status' },
  );
  if (r.status !== 'sent' && r.status !== 'unknown') {
    throw new AppError(502, 'sms_send_failed', `SMS gönderilemedi. ${r.detail ?? ''}`.trim(), { code: r.reason ?? r.status });
  }
  return { phoneMasked: maskPhone(phone), confirmed: r.status === 'sent' };
}
