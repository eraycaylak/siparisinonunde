// Dilim uzantısı: Netgsm SMS API v3 hesap durumu ve siparişe bağlı olmayan telefon doğrulaması (docs/18 §2; 14 §4).
// SQL: migrations/0920_netgsm_sms_v3.sql (sms_messages'a eklenen kolonlar da orada; tanımları schema/whatsapp.ts'te).

import { PHONE_VERIFICATION_PURPOSES, SMS_PROVIDERS, type PhoneVerificationPurpose, type SmsProviderName } from '@siparis/core';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, enumCheck, pk, tstz, updatedAt } from './_helpers';
import { tenants, users } from './platform';

export type SmsAuthErrorKind = 'permanent' | 'rate_limited' | 'transient';

/**
 * SMS sağlayıcısı hesabının platform geneli durumu (sağlayıcı başına tek satır; işletmeye ait değil, kişisel veri yok).
 * Token'lar ENCRYPTION_KEY ile şifrelidir. `key_fingerprint` ortamdaki API anahtarının özetidir: anahtar (ya da
 * ENCRYPTION_KEY) değişince eski token atılır ve ortamdaki anahtarla baştan alınır.
 */
export const smsProviderAccounts = pgTable(
  'sms_provider_accounts',
  {
    provider: text('provider').$type<SmsProviderName>().primaryKey(),
    keyFingerprint: text('key_fingerprint').notNull(),
    accessTokenEnc: text('access_token_enc'),
    /** Yanıttaki `refresh_token` (bugün API anahtarının kendisi; Netgsm "her zaman yanıttakini saklayın" der) */
    refreshTokenEnc: text('refresh_token_enc'),
    accessExpiresAt: tstz('access_expires_at'),
    refreshedAt: tstz('refreshed_at'),
    /** Son token hatası; başarıda temizlenir */
    authErrorCode: text('auth_error_code'),
    /**
     * `permanent`: anahtar ya da hesap reddedildi, hiçbir SMS gidemez (vitrin SMS teklif etmez) · `rate_limited`: Netgsm
     * beklememizi istedi · `transient`: yanıt alınamadı; bekleme yalnız elde geçerli token varken uygulanır
     */
    authErrorKind: text('auth_error_kind').$type<SmsAuthErrorKind>(),
    authErrorAt: tstz('auth_error_at'),
    /** Bu ana kadar yeniden token istenmez (kalıcı hata ve oran sınırında sel olmasın) */
    authRetryAt: tstz('auth_retry_at'),
    /** Süresi dolmadan 401 alan token sayısı (penceredeki): aynı anahtarı başka bir sistem de kullanıyor olabilir */
    invalidatedCount: integer('invalidated_count').notNull().default(0),
    invalidatedWindowAt: tstz('invalidated_window_at'),
    /** Doğrulama kodu kanalının hesap düzeyi hatası (başlık, bakiye, hizmet kapalı); temizlenmesi: sms/otp-health.ts */
    otpErrorCode: text('otp_error_code'),
    otpErrorAt: tstz('otp_error_at'),
    /** Bu ana kadar vitrin SMS doğrulaması TEKLİF ETMEZ (kod gitmeyeceği bilinirken müşteri bekletilmez) */
    otpRetryAt: tstz('otp_retry_at'),
    /** Hatanın hangi anahtar + başlık ile alındığı: ikisinden biri değişince hata hükümsüzdür */
    otpErrorFingerprint: text('otp_error_fingerprint'),
    /** Hesabın (başlık + bakiye) en son hangi anahtar + başlık ile denetlendiği: değişince gözcü beklemeden denetler */
    checkedFingerprint: text('checked_fingerprint'),
    updatedAt: updatedAt(),
  },
  (t) => [
    enumCheck('sms_provider_accounts_provider_ck', t.provider, SMS_PROVIDERS),
    check('sms_provider_accounts_auth_error_kind_ck', sql`${t.authErrorKind} is null or ${t.authErrorKind} in ('permanent', 'rate_limited', 'transient')`),
  ],
);

/** Siparişe bağlı olmayan telefon doğrulaması (işletme kaydı, yönetici testi). Kod yalnız özet olarak durur; `sms_messages` kopyasında maskelidir. */
export const phoneVerifications = pgTable(
  'phone_verifications',
  {
    id: pk(),
    /** İşletme kaydında henüz işletme yoktur: boş olabilir */
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<PhoneVerificationPurpose>().notNull(),
    phoneE164: text('phone_e164').notNull(),
    /** HMAC-SHA256(SESSION_SECRET, id + kod) */
    codeHash: text('code_hash').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    verifiedAt: tstz('verified_at'),
    /** Doğrulama bir akışta (ör. kayıt) kullanıldı: ikinci kez kullanılamaz */
    consumedAt: tstz('consumed_at'),
    /** İstemci IP'sinin HMAC özeti (oran sınırı; ham IP yazılmaz) */
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    index('phone_verifications_phone_idx').on(t.phoneE164, t.createdAt),
    index('phone_verifications_ip_idx').on(t.ipHash, t.createdAt),
    index('phone_verifications_created_idx').on(t.createdAt),
    enumCheck('phone_verifications_purpose_ck', t.purpose, PHONE_VERIFICATION_PURPOSES),
    check('phone_verifications_phone_ck', sql`${t.phoneE164} ~ '^\\+905[0-9]{9}$'`),
  ],
);
