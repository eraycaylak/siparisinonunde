// Dilim uzantısı: giden e-posta kutusu ve tek kullanımlık hesap bağlantıları (14 §12.3, §12.4, §12.6; 00 §12a madde 12).
// SQL: migrations/0908_email_messages.sql, 0909_account_tokens.sql
//
// KÜRESEL tablo istisnası (`tenant_id` boş olabilir) — packages/db/test/schema.test.ts'te belgelidir: parola sıfırlama
// gibi e-postalar işletmeye değil KULLANICIYA aittir (kullanıcı birden çok işletmeye üye olabilir).
//
// KİŞİSEL VERİ: ADRES, KONU, GÖVDE ve BELİRTEÇ yazılmaz. Adres gönderim anında `users.email`'den okunur, içerik her
// denemede şablondan kurulur; `data` yalnız şablon değişkenidir (ör. {"step": 2}). 180 gün saklanır
// (cron.retention → retention.technical.email_messages).

import {
  ACCOUNT_TOKEN_PURPOSES,
  EMAIL_ERROR_CLASSES,
  EMAIL_MESSAGE_STATUSES,
  EMAIL_PURPOSES,
  type AccountTokenPurpose,
  type EmailErrorClass,
  type EmailMessageStatus,
  type EmailPurpose,
} from '@siparis/core';
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, enumCheck, pk, tstz, updatedAt } from './_helpers';
import { tenants, users } from './platform';

export const emailMessages = pgTable(
  'email_messages',
  {
    id: pk(),
    /** İşletmeye ait e-postada dolu; yalnız kullanıcıya ait olanda (parola sıfırlama) boş */
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<EmailPurpose>().notNull(),
    /** İş olayının anahtarı (ör. `welcome:<userId>`): aynı olay ikinci e-posta üretmez */
    dedupeKey: text('dedupe_key').notNull(),
    status: text('status').$type<EmailMessageStatus>().notNull().default('pending'),
    /** Yalnız şablon değişkeni; adres, belirteç ve parola YAZILMAZ */
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    /** E-postadaki bağlantının belirteç SATIRI (account_tokens.id); ham belirteç hiçbir yerde durmaz */
    tokenId: uuid('token_id'),
    attempts: integer('attempts').notNull().default(0),
    /** Aynı sınıftan üst üste kaç hata (bekleme basamağı bundan hesaplanır) */
    errorStreak: integer('error_streak').notNull().default(0),
    lastAttemptAt: tstz('last_attempt_at'),
    nextAttemptAt: tstz('next_attempt_at').notNull().defaultNow(),
    /** Bu andan sonra denenmez (`failed` / `gave_up`): bayat e-posta gitmesin */
    giveUpAt: tstz('give_up_at').notNull(),
    lastErrorCode: text('last_error_code'),
    lastErrorClass: text('last_error_class').$type<EmailErrorClass>(),
    providerMessageId: text('provider_message_id'),
    /** Yalnız giden e-postada: alıcı adresinin anahtarlı özeti (HMAC). Adres başına günlük sınır içindir, adres yazılmaz */
    recipientHash: text('recipient_hash'),
    sentAt: tstz('sent_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('email_messages_dedupe_key_uk').on(t.dedupeKey),
    index('email_messages_status_next_idx').on(t.status, t.nextAttemptAt),
    index('email_messages_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('email_messages_user_created_idx').on(t.userId, t.createdAt),
    index('email_messages_last_attempt_idx').on(t.lastAttemptAt),
    index('email_messages_recipient_sent_idx').on(t.recipientHash, t.sentAt),
    enumCheck('email_messages_purpose_ck', t.purpose, EMAIL_PURPOSES),
    enumCheck('email_messages_status_ck', t.status, EMAIL_MESSAGE_STATUSES),
    enumCheck('email_messages_error_class_ck', t.lastErrorClass, EMAIL_ERROR_CLASSES),
  ],
);
export type EmailMessageRow = typeof emailMessages.$inferSelect;

/**
 * Tek kullanımlık hesap bağlantısı (parola belirleme, sıfırlama, e-posta doğrulama). KÜRESEL istisna: kullanıcıya aittir,
 * işletmeye değil. HAM BELİRTEÇ YAZILMAZ: yalnız SHA-256 özeti durur; ham değer SESSION_SECRET ile satır kimliğinden
 * yeniden hesaplanır (services/auth/account-tokens.ts). Süresi dolduktan 7 gün sonra silinir (cron.retention).
 */
export const accountTokens = pgTable(
  'account_tokens',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<AccountTokenPurpose>().notNull(),
    tokenHash: text('token_hash').notNull(),
    /** Bağlantının gönderildiği adresin SHA-256 özeti: adres değiştiyse bağlantı geçersizdir */
    emailSha256: text('email_sha256').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    usedAt: tstz('used_at'),
    revokedAt: tstz('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('account_tokens_token_hash_uk').on(t.tokenHash),
    // Kullanıcı + amaç başına en çok bir etkin bağlantı
    uniqueIndex('account_tokens_active_uk')
      .on(t.userId, t.purpose)
      .where(sql`${t.usedAt} is null and ${t.revokedAt} is null`),
    index('account_tokens_expires_idx').on(t.expiresAt),
    enumCheck('account_tokens_purpose_ck', t.purpose, ACCOUNT_TOKEN_PURPOSES),
  ],
);
export type AccountTokenRow = typeof accountTokens.$inferSelect;
