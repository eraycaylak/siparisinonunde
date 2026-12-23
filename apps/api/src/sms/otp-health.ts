// Doğrulama kodunun gittiği kanalın hesap düzeyi durumu (kanal: NETGSM_OTP_CHANNEL; varsayılan normal SMS). Netgsm'in kodu göndermeyeceği BİLİNİYORSA vitrin SMS doğrulamasını TEKLİF ETMEZ
// ("işletmeyi arayın" / WhatsApp), müşteri gelmeyecek bir kodu beklemez. İki kaynak vardır:
//   1) Anahtar ya da erişim reddi (token yöneticisi yazar): başarılı token alınana kadar kapalı.
//   2) Başlık, bakiye, hizmet, askı (`otp_error_*`: gönderim reddi ya da hesap denetimi yazar): bekleme süresince kapalı.
// Yeniden açılma: Netgsm'in kabul ettiği SMS (clearOtpChannelFailure) ya da yöneticinin denetimi hemen açar; denetimin görebildiği sorunlarda (anahtar, başlık,
// bakiye) gözcü 5 dakikada bir yeniden bakar (needsAccountProbe) ve sorun sürdükçe beklemeyi uzatır.

import { smsProviderAccounts, type Database } from '@siparis/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Config } from '../config';
import { hmacSha256Hex } from '../lib/tokens';
import { hasLiveToken, netgsmKeyFingerprint } from './netgsm/token';

export const OTP_RETRY_MS = 10 * 60_000;
/** Hizmet kapalı / hesap askıda: SMS göndermeden anlaşılamaz, her deneme bir müşterinin kodudur → seyrek dene. */
export const OTP_RETRY_UNVERIFIABLE_MS = 60 * 60_000;

/** Hesap denetiminin (GET /senders, /balance, token) görebildiği sorunlar; ötekiler yalnız gönderimle anlaşılır. */
const isVerifiable = (code: string) => /^(auth|header)\.|^(insufficient_credit|config_missing)$/.test(code);

export type OtpHealthConfig = Pick<Config, 'SMS_PROVIDER' | 'NETGSM_API_KEY' | 'NETGSM_HEADER' | 'NETGSM_OTP_CHANNEL' | 'ENCRYPTION_KEY'>;

type AccountRow = typeof smsProviderAccounts.$inferSelect;

/** Kanal da izdedir: OTP hizmeti kapalı diye `sms`e geçilince eski engel kendiliğinden düşer. */
function fingerprint(c: OtpHealthConfig): string {
  return hmacSha256Hex(c.ENCRYPTION_KEY, `netgsm-otp:${c.NETGSM_API_KEY ?? ''}|${c.NETGSM_HEADER ?? ''}|${c.NETGSM_OTP_CHANNEL}`);
}

async function readAccount(db: Database): Promise<AccountRow | undefined> {
  const [row] = await db.select().from(smsProviderAccounts).where(eq(smsProviderAccounts.provider, 'netgsm'));
  return row;
}

/** Ortamdaki anahtar kalıcı olarak reddedildi ve elde geçerli token yok: hiçbir SMS gidemez. */
function isAuthBlocked(row: AccountRow, config: OtpHealthConfig, now: Date): boolean {
  return row.authErrorKind === 'permanent' && row.keyFingerprint === netgsmKeyFingerprint(config.ENCRYPTION_KEY, config.NETGSM_API_KEY ?? '') && !hasLiveToken(row, now.getTime());
}

function isRefusalActive(row: AccountRow, config: OtpHealthConfig, now: Date): boolean {
  return !!row.otpRetryAt && row.otpRetryAt > now && row.otpErrorFingerprint === fingerprint(config);
}

/** Doğrulama kodunun kanalı şu an bilinen bir hesap sorunu yüzünden kapalı mı. */
export async function isOtpChannelBlocked(db: Database, config: OtpHealthConfig, now: Date = new Date()): Promise<boolean> {
  if (config.SMS_PROVIDER !== 'netgsm') return false;
  const row = await readAccount(db);
  return !!row && (isAuthBlocked(row, config, now) || isRefusalActive(row, config, now));
}

export async function markOtpChannelFailed(db: Database, config: OtpHealthConfig, code: string, now: Date = new Date()): Promise<void> {
  if (config.SMS_PROVIDER !== 'netgsm') return;
  const retryMs = isVerifiable(code) ? OTP_RETRY_MS : OTP_RETRY_UNVERIFIABLE_MS;
  const set = { otpErrorCode: code, otpErrorAt: now, otpRetryAt: new Date(now.getTime() + retryMs), otpErrorFingerprint: fingerprint(config), updatedAt: now };
  await db
    .insert(smsProviderAccounts)
    // Satır normalde vardır (token yöneticisi yazar); yoksa boş parmak iziyle açılır, token yöneticisi üzerine yazar
    .values({ provider: 'netgsm', keyFingerprint: '', ...set })
    .onConflictDoUpdate({ target: smsProviderAccounts.provider, set });
}

/**
 * Engeli kaldırır. `by: 'check'`: SMS gönderilmedi, yalnız hesap denetlendi → denetimin göremediği nedenler kalır.
 * `by: 'accepted'`: Netgsm bir SMS'i kabul etti; normal SMS'te bu bakiyeyi KANITLAMAZ (kredi yetersizliği iletim raporunda
 * çıkar) → bakiye engeli kalır.
 */
export async function clearOtpChannelFailure(db: Database, config: OtpHealthConfig, by: 'check' | 'accepted'): Promise<void> {
  if (config.SMS_PROVIDER !== 'netgsm') return;
  const code = (await readAccount(db))?.otpErrorCode;
  if (!code) return;
  if (by === 'check' ? !isVerifiable(code) : config.NETGSM_OTP_CHANNEL === 'sms' && code === 'insufficient_credit') return;
  await db
    .update(smsProviderAccounts)
    .set({ otpErrorCode: null, otpErrorAt: null, otpRetryAt: null, otpErrorFingerprint: null })
    .where(and(eq(smsProviderAccounts.provider, 'netgsm'), isNotNull(smsProviderAccounts.otpErrorCode)));
}

/** Başlık ve bakiye bu anahtar + başlık için okundu (sonucu ne olursa olsun). */
export async function markAccountChecked(db: Database, config: OtpHealthConfig): Promise<void> {
  await db.update(smsProviderAccounts).set({ checkedFingerprint: fingerprint(config) }).where(eq(smsProviderAccounts.provider, 'netgsm'));
}

/**
 * Gözcü 3 saatlik turunu beklemeden denetlemeli mi: anahtar/başlık yeni (hiç denetlenmedi) ya da denetimin görebildiği
 * bir sorun kanalı kapalı tutuyor. Token beklemesi (sel koruması) sürerken istek yapılmaz.
 */
export async function needsAccountProbe(db: Database, config: OtpHealthConfig, now: Date = new Date()): Promise<boolean> {
  if (config.SMS_PROVIDER !== 'netgsm') return false;
  const row = await readAccount(db);
  if (!row) return true;
  if (isAuthBlocked(row, config, now)) return !row.authRetryAt || row.authRetryAt <= now;
  if (row.checkedFingerprint !== fingerprint(config)) return true;
  return isRefusalActive(row, config, now) && isVerifiable(row.otpErrorCode ?? '');
}
