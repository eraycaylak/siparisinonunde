// Hesap durumu, e-posta doğrulama bağlantısının yeniden gönderimi ve adres düzeltme (14 §12.5).

import type { AccountStatus, TenantRole } from '@siparis/core';
import { emailVerificationRequired } from '@siparis/core/onboarding/publish';
import { courierLoginLinks, emailMessages, memberships, sessions, users, type Database } from '@siparis/db';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, lt, min, ne, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { maskEmail } from '../../email/types';
import { EMAIL_CAP_CODES, EMAIL_LEASE_MS, LINK_EMAIL_PURPOSES, enqueueEmail } from '../account-email/index';

/** Kullanıcının isteğiyle (yeniden gönder, adres değişimi) üretilen bağlantı e-postalarının anahtar öneki. */
const VERIFY_KEY_PREFIX = 'verify:';

type UserRow = typeof users.$inferSelect;

/** Doğrulama bağlantısının İLK başarılı gönderimi (yayın ölçütü; adres değişince sıfırlanmaz). */
export async function firstLinkSentAt(db: Database, userId: string): Promise<Date | null> {
  const [r] = await db
    .select({ at: min(emailMessages.sentAt) })
    .from(emailMessages)
    .where(and(eq(emailMessages.userId, userId), inArray(emailMessages.purpose, [...LINK_EMAIL_PURPOSES]), eq(emailMessages.status, 'sent')));
  return r?.at ?? null;
}

export async function loadAccountStatus(db: Database, userId: string, now: Date = new Date()): Promise<AccountStatus> {
  const [u] = await db
    .select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt, hasPassword: sql<boolean>`${users.passwordHash} is not null` })
    .from(users)
    .where(eq(users.id, userId));
  const [last] = await db
    .select({ status: emailMessages.status, code: emailMessages.lastErrorCode })
    .from(emailMessages)
    .where(and(eq(emailMessages.userId, userId), inArray(emailMessages.purpose, [...LINK_EMAIL_PURPOSES])))
    .orderBy(desc(emailMessages.createdAt), desc(emailMessages.id))
    .limit(1);
  // `skipped` iki anlama gelir: sınıra takıldı (gitmedi) ya da gerek kalmadı
  const welcomeEmail = !last ? 'none' : last.status === 'skipped' ? (EMAIL_CAP_CODES.includes(last.code ?? '') ? 'failed' : 'none') : last.status;
  const emailVerifiedAt = u?.emailVerifiedAt ?? null;
  return {
    emailMasked: u?.email ? maskEmail(u.email) : null,
    emailVerified: emailVerifiedAt != null,
    hasPassword: u?.hasPassword ?? false,
    welcomeEmail,
    verificationRequired: emailVerificationRequired({ emailVerifiedAt, firstLinkSentAt: await firstLinkSentAt(db, userId), now }),
  };
}

export interface OtherMember {
  tenantId: string;
  userId: string;
  name: string;
  role: TenantRole;
}

/**
 * Kullanıcının SAHİBİ olduğu işletmelerdeki öteki etkin üyeler. Adresi doğrulanmamış hesapta sorulur: hesap, adresin gerçek
 * sahibinden önce bir başkası tarafından açılmış ve içine personel eklenmiş olabilir; parola sıfırlamak onları çıkarmaz.
 */
export async function otherMembersOfOwned(db: Database, userId: string): Promise<OtherMember[]> {
  const owned = db
    .select({ id: memberships.tenantId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner'), isNull(memberships.disabledAt)));
  return db
    .select({ tenantId: memberships.tenantId, userId: memberships.userId, name: sql<string>`coalesce(${memberships.inviteName}, ${users.name})`, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(inArray(memberships.tenantId, owned), ne(memberships.userId, userId), isNull(memberships.disabledAt)))
    .orderBy(asc(memberships.createdAt), asc(memberships.id));
}

/** Verilen üyeleri devre dışı bırakır: o işletmedeki oturumları (cihaz bildirimleriyle) ve kurye bağlantıları da kapanır. */
export async function removeMembersAccess(tx: Database, members: readonly OtherMember[], now: Date): Promise<void> {
  for (const m of members) {
    await tx.update(memberships).set({ disabledAt: now }).where(and(eq(memberships.tenantId, m.tenantId), eq(memberships.userId, m.userId)));
    await tx.delete(sessions).where(and(eq(sessions.tenantId, m.tenantId), eq(sessions.userId, m.userId)));
    await tx.delete(courierLoginLinks).where(and(eq(courierLoginLinks.tenantId, m.tenantId), eq(courierLoginLinks.userId, m.userId)));
  }
}

/**
 * Kullanıcının sahibi olduğu işletmelerin yanıtlanmamış personel davetlerini geri çeker. Adres ilk kez kanıtlanırken çağrılır:
 * hesabı önceden bir başkası açmış olabilir, onun gönderdiği davet sonradan kabul edilip işletmeye giriş vermesin.
 */
export async function dropPendingInvitesOfOwned(tx: Database, userId: string): Promise<void> {
  const owned = tx
    .select({ id: memberships.tenantId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner'), isNull(memberships.disabledAt)));
  await tx.delete(memberships).where(and(inArray(memberships.tenantId, owned), isNotNull(memberships.invitePendingAt), isNotNull(memberships.disabledAt)));
}

/** İşletmenin e-posta alan sahibi: en eski etkin, e-postalı `owner` (giden kutusunun alıcı kuralıyla aynı). */
export async function primaryOwner(db: Database, tenantId: string): Promise<UserRow | null> {
  const [r] = await db
    .select({ user: users })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'owner'), isNull(memberships.disabledAt), isNull(users.disabledAt), isNotNull(users.email)),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.id))
    .limit(1);
  return r?.user ?? null;
}

/** Kullanıcının isteğiyle son `ms` içinde üretilmiş bağlantı e-postası sayısı (yeniden başlatmada sıfırlanmayan sınır). */
export async function requestedLinkEmails(db: Database, userId: string, sinceMs: number, now: Date): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(emailMessages)
    .where(and(eq(emailMessages.userId, userId), like(emailMessages.dedupeKey, `${VERIFY_KEY_PREFIX}%`), gt(emailMessages.createdAt, new Date(now.getTime() - sinceMs))));
  return Number(r?.n ?? 0);
}

/**
 * Bağlantı e-postasını kutuya yazar. Henüz GİTMEMİŞ bir bağlantı e-postası varsa ikincisi üretilmez: adres gönderim
 * anında okunur, bekleyen e-posta zaten güncel adrese gider (kanal kapalıyken basılan her "yeniden gönder" açılışta ayrı
 * e-posta olmasın). Şu an gönderilmekte olan satıra güvenilmez: eski adrese gidiyor olabilir. Yeni üretildiyse true.
 */
export async function requestLinkEmail(tx: Database, user: Pick<UserRow, 'id' | 'passwordHash'>, tenantId: string | null, now: Date): Promise<boolean> {
  const [waiting] = await tx
    .select({ id: emailMessages.id })
    .from(emailMessages)
    .where(
      and(
        eq(emailMessages.userId, user.id),
        inArray(emailMessages.purpose, [...LINK_EMAIL_PURPOSES]),
        eq(emailMessages.status, 'pending'),
        gt(emailMessages.giveUpAt, now),
        or(isNull(emailMessages.lastAttemptAt), lt(emailMessages.lastAttemptAt, new Date(now.getTime() - EMAIL_LEASE_MS))),
      ),
    )
    .limit(1);
  if (waiting) return false;
  await enqueueEmail(
    tx,
    { purpose: user.passwordHash ? 'email_verify' : 'account_welcome', tenantId, userId: user.id, dedupeKey: `${VERIFY_KEY_PREFIX}${randomUUID()}` },
    now,
  );
  return true;
}
