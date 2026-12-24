// Tek kullanımlık hesap bağlantıları (14 §12.4; 00 §12a madde 12): parola belirleme, sıfırlama, e-posta doğrulama.
//
//   - HAM BELİRTEÇ HİÇBİR YERE YAZILMAZ; SESSION_SECRET ile satır kimliğinden yeniden hesaplanır. Neden rastgele değil:
//     e-postayı worker gönderir ve belirsiz bir zaman aşımından sonra AYNI bağlantıyı yeniden göndermelidir. Rastgele
//     belirteç ya iş yüküne (ve yedeğe) düz metin yazılırdı ya da her yeniden deneme ulaşmış bağlantıyı öldürürdü.
//   - Tabloda yalnız özet; kullanım koşullu UPDATE'tir (yarışta biri kazanır), sormak (inspect) hiçbir şey değiştirmez.
//   - Bağlantı ADRESE bağlıdır: kullanıcının e-postası değiştiyse eski adrese giden bağlantı geçersizdir.
//   - Platform yöneticisine belirteç üretilmez ve üretilmiş belirteç kullandırılmaz (00 §12a madde 7, 15 §5).

import type { AccountTokenPurpose } from '@siparis/core';
import { accountTokens, sessions, users, type AccountTokenRow, type Database } from '@siparis/db';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { createHmac, randomUUID } from 'node:crypto';
import type { Config } from '../../config';
import { sha256Hex } from '../../lib/tokens';
import type { EmailRenderContext } from '../account-email/index';

const MIN = 60_000;
const HOUR = 60 * MIN;

export const ACCOUNT_TOKEN_TTL_MS: Record<AccountTokenPurpose, number> = {
  set_password: 72 * HOUR,
  verify_email: 7 * 24 * HOUR,
  reset_password: 60 * MIN,
};
/** Yeniden denenen e-postada bağlantının en az bu kadar ömrü kalmalı; yoksa yenisi üretilir. */
const MIN_REMAINING_MS = 24 * HOUR;

type SecretConfig = Pick<Config, 'SESSION_SECRET'>;
type UserRow = typeof users.$inferSelect;

export function rawAccountToken(config: SecretConfig, tokenId: string): string {
  return createHmac('sha256', config.SESSION_SECRET).update(`account_token:v1:${tokenId}`).digest('base64url');
}

const emailDigest = (email: string) => sha256Hex(email.trim().toLowerCase());

/**
 * Kullanıcı bu altyapıyı kullanabilir mi (kapatılmış hesap hayır). Platform yöneticisi YALNIZ adresini doğrulayabilir
 * (kritik uyarıların alıcısı, 18 §5); onun parolası e-posta bağlantısıyla belirlenemez ve sıfırlanamaz.
 */
export function accountTokensAllowed(u: Pick<UserRow, 'disabledAt' | 'isPlatformAdmin' | 'email'>, purpose?: AccountTokenPurpose): boolean {
  return !u.disabledAt && Boolean(u.email) && (!u.isPlatformAdmin || purpose === 'verify_email');
}

/**
 * Yeni belirteç satırı; aynı amaçlı etkin olanı iptal eder. Kullanıcı satırı kilitlenir: iki süreç aynı anda üretirse kısmi
 * tekil indeks çakışmaz, sonuncusu geçerli kalır. `tx` GERÇEK transaction olmalıdır.
 */
export async function issueAccountToken(
  tx: Database,
  config: SecretConfig,
  input: { userId: string; purpose: AccountTokenPurpose; now: Date; tokenId?: string },
): Promise<AccountTokenRow> {
  const [u] = await tx.select().from(users).where(eq(users.id, input.userId)).for('update');
  if (!u || !accountTokensAllowed(u, input.purpose)) throw new Error('Bu hesaba bağlantı üretilemez');
  await revokeAccountTokens(tx, u.id, [input.purpose], input.now);
  const id = input.tokenId ?? randomUUID();
  const [row] = await tx
    .insert(accountTokens)
    .values({
      id,
      userId: u.id,
      purpose: input.purpose,
      tokenHash: sha256Hex(rawAccountToken(config, id)),
      emailSha256: emailDigest(u.email!),
      expiresAt: new Date(input.now.getTime() + ACCOUNT_TOKEN_TTL_MS[input.purpose]),
      createdAt: input.now,
    })
    .returning();
  return row!;
}

const active = (userId: string) => and(eq(accountTokens.userId, userId), isNull(accountTokens.usedAt), isNull(accountTokens.revokedAt));

/** Etkin belirteçleri iptal eder; `purposes` verilmezse hepsini (adres değişimi). */
export async function revokeAccountTokens(tx: Database, userId: string, purposes?: readonly AccountTokenPurpose[], now: Date = new Date()): Promise<void> {
  if (!purposes) {
    await tx.update(accountTokens).set({ revokedAt: now }).where(active(userId));
    return;
  }
  for (const p of purposes) await tx.update(accountTokens).set({ revokedAt: now }).where(and(active(userId), eq(accountTokens.purpose, p)));
}

// ---------------------------------------------------------------------------
// Sorma ve kullanma

export interface UsableToken {
  token: AccountTokenRow;
  user: UserRow;
  /**
   * Bağlantının ŞU AN yapabildiği iş. Parolası olan hesapta `set_password` bağlantısı parola DEĞİŞTİREMEZ, yalnız adresi
   * doğrular: parola başka yoldan (ekran, destek, komut satırı) belirlendiyse 72 saatlik bağlantı arka kapı olmasın.
   */
  mode: AccountTokenPurpose;
}

/** Ham belirteci çözer; süresi dolmuş, kullanılmış, iptal edilmiş, eski adresli ya da yasak hesaplı ise null. Tüketmez. */
export async function findUsableToken(db: Database, raw: string, now: Date = new Date()): Promise<UsableToken | null> {
  const [row] = await db
    .select({ token: accountTokens, user: users })
    .from(accountTokens)
    .innerJoin(users, eq(users.id, accountTokens.userId))
    .where(
      and(eq(accountTokens.tokenHash, sha256Hex(raw)), isNull(accountTokens.usedAt), isNull(accountTokens.revokedAt), gt(accountTokens.expiresAt, now)),
    );
  if (!row || !accountTokensAllowed(row.user, row.token.purpose) || row.token.emailSha256 !== emailDigest(row.user.email!)) return null;
  const mode = row.token.purpose === 'set_password' && row.user.passwordHash ? 'verify_email' : row.token.purpose;
  return { ...row, mode };
}

/** Koşullu tüketme: yalnız bir çağrı true alır. İşin kendisiyle AYNI transaction'da çağrılır. */
export async function consumeAccountToken(tx: Database, tokenId: string, now: Date): Promise<boolean> {
  const done = await tx
    .update(accountTokens)
    .set({ usedAt: now })
    .where(and(eq(accountTokens.id, tokenId), isNull(accountTokens.usedAt), isNull(accountTokens.revokedAt), gt(accountTokens.expiresAt, now)))
    .returning({ id: accountTokens.id });
  return done.length === 1;
}

/**
 * Parola HERHANGİ bir yolla değişince (ekran, bağlantı, admin sıfırlaması, personel ekranı) çağrılır: bekleyen sıfırlama
 * bağlantıları ölür; etkin "parolanı belirle" bağlantısı `verify_email`'e DÖNÜŞÜR (gönderilmiş karşılama e-postasındaki
 * bağlantı ölmez, ama artık parola değiştiremez). `verified`: adres de doğrulandıysa hepsi iptal edilir.
 */
export async function afterPasswordChange(tx: Database, userId: string, opts: { now: Date; verified?: boolean }): Promise<void> {
  if (opts.verified) return revokeAccountTokens(tx, userId, undefined, opts.now);
  await revokeAccountTokens(tx, userId, ['reset_password'], opts.now);
  const [set] = await tx
    .select({ id: accountTokens.id })
    .from(accountTokens)
    .where(and(active(userId), eq(accountTokens.purpose, 'set_password')));
  if (!set) return;
  await revokeAccountTokens(tx, userId, ['verify_email'], opts.now);
  await tx.update(accountTokens).set({ purpose: 'verify_email' }).where(and(eq(accountTokens.id, set.id), isNull(accountTokens.usedAt), isNull(accountTokens.revokedAt)));
}

/** Kullanıcının oturumlarını kapatır (sıfırlama: hepsi). Kapanan oturum sayısını döner. */
export async function dropUserSessions(tx: Database, userId: string, exceptSessionId?: string): Promise<number> {
  const gone = await tx
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined))
    .returning({ id: sessions.id });
  return gone.length;
}

// ---------------------------------------------------------------------------
// E-posta bağlantısı

export interface AccountEmailLink {
  url: string;
  tokenId: string;
  mode: AccountTokenPurpose;
  expiresAt: Date;
}

export function accountLinkUrl(config: Pick<Config, 'SESSION_SECRET' | 'APP_BASE_URL'>, tokenId: string): string {
  return `${config.APP_BASE_URL.replace(/\/+$/, '')}/panel/parola?t=${rawAccountToken(config, tokenId)}`;
}

/**
 * E-posta oluşturucuları (`registerEmailRenderer`) bağlantıyı BURADAN alır ve `tokenId`'yi dönüşlerine koyar.
 * Belirteç kendi transaction'ında, e-posta gitmeden önce commit edilir. Bağlantı ilk gönderim denemesinde üretilir (kanal
 * günler sonra açılırsa kullanıcıya ölü bağlantı gitmez); yeniden deneme aynı satırın (`row.tokenId`) bağlantısını taşır.
 * `skip`: gönderilecek bir şey kalmadı (adres doğrulandı, sıfırlama bağlantısı kullanıldı ya da yenisi istendi).
 */
export async function accountEmailLink(ctx: EmailRenderContext): Promise<AccountEmailLink | { skip: string }> {
  const { db, config, now, row } = ctx;
  return db.transaction(async (tx) => {
    // Kilit altında yeniden okunur: bu arada parola belirlenmiş ya da adres değişmiş olabilir
    const [user] = await tx.select().from(users).where(eq(users.id, ctx.user.id)).for('update');
    const wanted: AccountTokenPurpose = row.purpose === 'password_reset' ? 'reset_password' : user?.passwordHash ? 'verify_email' : 'set_password';
    if (!user || !accountTokensAllowed(user, wanted)) return { skip: 'no_recipient' };
    // Adres gönderim denemesinin ortasında değiştiyse bağlantı eski adrese gitmesin
    if (user.email !== ctx.user.email) throw new Error('Alıcı adresi değişti; e-posta yeniden denenecek');

    const [prev] = row.tokenId ? await tx.select().from(accountTokens).where(eq(accountTokens.id, row.tokenId)) : [];
    const alive =
      prev !== undefined && prev.userId === user.id && !prev.usedAt && !prev.revokedAt && prev.expiresAt > now && prev.emailSha256 === emailDigest(user.email!);
    // SESSION_SECRET değiştiyse özet artık tutmaz: eldeki bağlantı çalışmaz, yenisi gerekir
    const intact = alive && prev.tokenHash === sha256Hex(rawAccountToken(config, prev.id));

    let purpose: AccountTokenPurpose;
    let reuse: boolean;
    if (row.purpose === 'password_reset') {
      if (!alive) return { skip: 'link_superseded' };
      purpose = wanted;
      reuse = intact;
    } else {
      if (user.passwordHash && user.emailVerifiedAt) return { skip: 'not_needed' };
      purpose = wanted;
      reuse = intact && prev.purpose === purpose && prev.expiresAt.getTime() - now.getTime() >= MIN_REMAINING_MS;
    }
    const token = reuse ? prev! : await issueAccountToken(tx, config, { userId: user.id, purpose, now });
    return { url: accountLinkUrl(config, token.id), tokenId: token.id, mode: purpose, expiresAt: token.expiresAt };
  });
}
