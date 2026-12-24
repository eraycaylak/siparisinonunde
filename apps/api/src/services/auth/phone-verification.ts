// Siparişe bağlı olmayan telefon doğrulaması (docs/18 §2): SMS ile 6 haneli kod. Tekrar kullanılabilir küçük servis.
//
// KULLANIM: kayıttan sonra işletme sahibinin kendi numarası (routes/account.ts /auth/phone/verification, amaç `signup`):
//   1. startPhoneVerification({ purpose: 'signup', phone, ip })            → { verificationId, phoneMasked, … }
//   2. confirmPhoneVerification({ purpose: 'signup', verificationId, code }) → { phone }
//   3. Sonucu yazan transaction içinde: consumePhoneVerification(tx, { purpose: 'signup', verificationId, phone })
//      → true ise numara doğrulanmıştır (tek kullanımlık, 30 dk geçerli); false ise doğrulama yazılmaz.
//
// Kurallar: yalnız Türkiye cep numarası; kod yalnız HMAC özeti olarak durur, SMS kaydında (`sms_messages`) maskelidir ve loglanmaz; 5 dk geçerli, 5 deneme, 60 sn'de bir
// yeniden gönderim; numara başına 10 dk'da 3 ve günde 5, IP başına saatte 10, platform genelinde saatte 100 kod (SMS
// pompalama; sınırlar veritabanındadır, süreç yeniden başlayınca sıfırlanmaz). Kod EŞZAMANLI gönderilir: SMS gitmediyse
// çağıran "gönderdik" demez, hata alır.

import { maskPhone, normalizeTrMobile, smsPlatformOtp, type PhoneVerificationPurpose } from '@siparis/core';
import { phoneVerifications, type Database } from '@siparis/db';
import { and, count, desc, eq, gt, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { randomUUID } from 'node:crypto';
import { channelDelivers, type Config } from '../../config';
import { AppError, conflict } from '../../lib/errors';
import { isFlagEnabled } from '../../lib/flags';
import { rateLimitIpKey } from '../../lib/rate-limit';
import { generateNumericCode, hmacSha256Hex, safeEqual } from '../../lib/tokens';
import { isOtpChannelBlocked } from '../../sms/otp-health';
import { handleSmsSend, type SmsOutcome } from '../messaging/sms-send';

export const PHONE_CODE_TTL_MS = 5 * 60_000;
export const PHONE_CODE_MAX_ATTEMPTS = 5;
export const PHONE_CODE_RESEND_MS = 60_000;
/** Doğrulanan numara bu süre içinde kullanılmalı (kayıt formunun tamamlanması). */
export const PHONE_VERIFIED_TTL_MS = 30 * 60_000;
export const PHONE_CODE_LIMITS = {
  perPhone10Min: 3,
  perPhoneDay: 5,
  perIpHour: 10,
  platformHour: 100,
} as const;

const START_LOCK_KEY = 727274921;

export interface PhoneVerificationDeps {
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
}

export interface StartPhoneVerificationInput {
  purpose: PhoneVerificationPurpose;
  phone: string;
  ip?: string | null;
  userId?: string | null;
  tenantId?: string | null;
}

export interface StartedPhoneVerification {
  verificationId: string;
  phoneMasked: string;
  expiresAt: Date;
  resendAfterSec: number;
  /** false: sağlayıcı yanıt vermedi, SMS gitmiş olabilir ("birkaç dakika içinde gelmezse yeniden isteyin") */
  confirmed: boolean;
}

/** SMS doğrulaması şu an çalışır mı: çalışmıyorsa ekran bu adımı hiç göstermemelidir. */
export async function isPhoneVerificationAvailable({ db, config }: Pick<PhoneVerificationDeps, 'db' | 'config'>): Promise<boolean> {
  return channelDelivers(config, 'sms') && (await isFlagEnabled(db, 'sms_fallback')) && !(await isOtpChannelBlocked(db, config));
}

const codeHash = (config: Config, id: string, code: string) => hmacSha256Hex(config.SESSION_SECRET, `phone-otp:${id}:${code}`);

/** Gönderilememiş SMS'in kullanıcıya gösterilecek hatası; ayrıntı yalnız `platform_test` çağıranına (yönetici) verilir. */
function sendFailed(outcome: SmsOutcome, purpose: PhoneVerificationPurpose): AppError {
  const base = 'Doğrulama SMS\'i gönderilemedi.';
  return new AppError(
    502,
    'sms_send_failed',
    purpose === 'platform_test' && outcome.detail ? `${base} ${outcome.detail}` : `${base} Lütfen biraz sonra tekrar deneyin.`,
    purpose === 'platform_test' ? { code: outcome.reason ?? outcome.status } : undefined,
  );
}

export async function startPhoneVerification(deps: PhoneVerificationDeps, input: StartPhoneVerificationInput): Promise<StartedPhoneVerification> {
  const { db, config } = deps;
  const phone = normalizeTrMobile(input.phone);
  if (!phone) {
    throw new AppError(422, 'validation_error', 'Cep telefonu numarası 10 haneli olmalı (5xx xxx xx xx).', { field: 'phone' });
  }
  // Yönetici denemesi bayrak ve kanal beklemesinden bağımsızdır: kurulumu sınamak için vardır
  const isTest = input.purpose === 'platform_test';
  if (isTest ? !channelDelivers(config, 'sms') : !(await isPhoneVerificationAvailable(deps))) {
    throw conflict('sms_unavailable', 'SMS ile doğrulama şu an kullanılamıyor.');
  }

  const now = new Date();
  const ipHash = input.ip ? hmacSha256Hex(config.SESSION_SECRET, `phone-otp-ip:${rateLimitIpKey(input.ip)}`) : null;
  const code = generateNumericCode(6);
  const row = await db.transaction(async (tx) => {
    // Sayım + ekleme tek sırada: eşzamanlı istekler sınırı birlikte aşamasın
    await tx.execute(sql`select pg_advisory_xact_lock(${START_LOCK_KEY})`);
    const since = (ms: number) => new Date(now.getTime() - ms);
    const v = phoneVerifications;
    const [last] = await tx.select({ at: v.createdAt }).from(v).where(and(eq(v.phoneE164, phone), eq(v.purpose, input.purpose))).orderBy(desc(v.createdAt)).limit(1);
    const wait = last ? PHONE_CODE_RESEND_MS - (now.getTime() - last.at.getTime()) : 0;
    if (wait > 0) {
      const sec = Math.ceil(wait / 1000);
      throw new AppError(429, 'rate_limited', `Yeni kod için ${sec} sn bekleyin.`, { retryAfterSec: sec });
    }
    const n = async (where: ReturnType<typeof and>) => Number((await tx.select({ n: count() }).from(v).where(where))[0]?.n ?? 0);
    const limited =
      (await n(and(eq(v.phoneE164, phone), gt(v.createdAt, since(10 * 60_000))))) >= PHONE_CODE_LIMITS.perPhone10Min ||
      (await n(and(eq(v.phoneE164, phone), gt(v.createdAt, since(24 * 60 * 60_000))))) >= PHONE_CODE_LIMITS.perPhoneDay ||
      (ipHash !== null && (await n(and(eq(v.ipHash, ipHash), gt(v.createdAt, since(60 * 60_000))))) >= PHONE_CODE_LIMITS.perIpHour) ||
      (await n(gt(v.createdAt, since(60 * 60_000)))) >= PHONE_CODE_LIMITS.platformHour;
    if (limited) throw new AppError(429, 'rate_limited', 'Çok fazla kod istendi. Lütfen daha sonra tekrar deneyin.');
    // Yeni kod eskisini hükümsüz kılar
    await tx.update(v).set({ expiresAt: now }).where(and(eq(v.phoneE164, phone), eq(v.purpose, input.purpose), isNull(v.verifiedAt), gt(v.expiresAt, now)));
    const id = randomUUID();
    const [created] = await tx
      .insert(v)
      .values({
        id,
        purpose: input.purpose,
        phoneE164: phone,
        codeHash: codeHash(config, id, code),
        expiresAt: new Date(now.getTime() + PHONE_CODE_TTL_MS),
        ipHash,
        userId: input.userId ?? null,
        tenantId: input.tenantId ?? null,
        createdAt: now,
      })
      .returning();
    return created!;
  });

  const outcome = await handleSmsSend(
    { ...deps, lastAttempt: true, idempotencyKey: `phone:${row.id}`, ignoreKillSwitch: isTest },
    { tenantId: input.tenantId ?? null, to: phone, body: smsPlatformOtp({ kod: code, dakika: PHONE_CODE_TTL_MS / 60_000 }), purpose: 'otp' },
  );
  if (outcome.status !== 'sent' && outcome.status !== 'unknown') {
    // Kod kimseye ulaşmadı: hükümsüz. Satır oran sınırı için kalır (sağlayıcı arızası da sınırsız denemeye izin vermez)
    await db.update(phoneVerifications).set({ expiresAt: now }).where(eq(phoneVerifications.id, row.id));
    throw sendFailed(outcome, input.purpose);
  }
  return {
    verificationId: row.id,
    phoneMasked: maskPhone(phone),
    expiresAt: row.expiresAt,
    resendAfterSec: PHONE_CODE_RESEND_MS / 1000,
    confirmed: outcome.status === 'sent',
  };
}

export async function confirmPhoneVerification(
  { db, config }: Pick<PhoneVerificationDeps, 'db' | 'config'>,
  input: { purpose: PhoneVerificationPurpose; verificationId: string; code: string; userId?: string },
): Promise<{ phone: string }> {
  const v = phoneVerifications;
  const own = and(eq(v.id, input.verificationId), eq(v.purpose, input.purpose), ...(input.userId ? [eq(v.userId, input.userId)] : []));
  // Deneme hakkı karşılaştırmadan ÖNCE ve koşullu düşer: paralel tahminler sınırı aşamaz
  const [row] = await db
    .update(v)
    .set({ attempts: sql`${v.attempts} + 1` })
    .where(and(own, isNull(v.verifiedAt), gt(v.expiresAt, new Date()), lt(v.attempts, PHONE_CODE_MAX_ATTEMPTS)))
    .returning();
  if (!row) {
    const [cur] = await db.select().from(v).where(own);
    if (cur && !cur.verifiedAt && cur.expiresAt > new Date()) throw new AppError(422, 'code_locked', 'Çok fazla hatalı deneme yapıldı. Yeni kod isteyin.');
    throw new AppError(410, 'code_expired', 'Kodun süresi doldu. Yeni kod isteyin.');
  }
  if (!safeEqual(codeHash(config, row.id, input.code.trim()), row.codeHash)) {
    const left = PHONE_CODE_MAX_ATTEMPTS - row.attempts;
    if (left <= 0) throw new AppError(422, 'code_locked', 'Çok fazla hatalı deneme yapıldı. Yeni kod isteyin.');
    throw new AppError(422, 'invalid_code', `Kod hatalı. ${left} deneme hakkınız kaldı.`, { remainingAttempts: left });
  }
  await db.update(v).set({ verifiedAt: new Date() }).where(eq(v.id, row.id));
  return { phone: row.phoneE164 };
}

/** Doğrulamayı tek kullanımlık harcar. Numara doğrulanan numarayla aynı olmalıdır; `tx` kaydı yazan transaction'dır. */
export async function consumePhoneVerification(tx: Database, input: { purpose: PhoneVerificationPurpose; verificationId: string; phone: string }): Promise<boolean> {
  const phone = normalizeTrMobile(input.phone);
  if (!phone) return false;
  const v = phoneVerifications;
  const rows = await tx
    .update(v)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(v.id, input.verificationId),
        eq(v.purpose, input.purpose),
        eq(v.phoneE164, phone),
        isNull(v.consumedAt),
        isNotNull(v.verifiedAt),
        gt(v.verifiedAt, new Date(Date.now() - PHONE_VERIFIED_TTL_MS)),
      ),
    )
    .returning({ id: v.id });
  return rows.length === 1;
}
