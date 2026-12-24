// İşletme hesabı kurtarma: parola sıfırlama (denetim H29).
//
// İlk yol self-servis "Parolamı unuttum"dur (routes/account.ts, 14 §12.5). Bu aksiyon İSTİSNA yoldur: kayıtlı e-postasına
// da erişemeyen işletme sahibi için platform yöneticisi, kimliği başka kanaldan doğruladıktan sonra parolayı sıfırlar;
// yeni parola yalnız admin ekranında BİR KEZ görünür.
//
// Güvenlik sınırları:
//   - Parola SUNUCUDA üretilir. Admin'in yazdığı bir parola kabul edilmez (tahmin edilebilir "1234" parolaları,
//     parolanın istek gövdesinde/loglarda dolaşması ve "admin zaten biliyor" durumu bu şekilde engellenir).
//   - Üretilen parola denetim kaydına, loga ve bildirime YAZILMAZ; yalnız HTTP yanıtında döner (05 §A.1 #8).
//   - Platform yönetim hesabının parolası bu yoldan sıfırlanamaz: aksi halde destek/yönetim yetkisi işletme
//     ekranından ele geçirilebilirdi (operatör yolu 15 §5 `create-admin.ts`).
//   - Kullanıcının TÜM oturumları kapanır (başka işletmedeki üyelikleri dahil): parola değiştiyse eski oturum
//     ayakta kalmamalı. Bekleyen sıfırlama bağlantıları iptal olur, "parolanızı belirleyin" bağlantısı parola yazamaz hale gelir.
//   - Başka işletmelerin bu kişiye gönderdiği bekleyen davetler geçersiz olur (services/staff/invitations.ts).
//   - Parola "başkası belirledi" diye işaretlenir: kişi bununla girer ama davet kabul edemez (00 §4).
//   - Hesabın sahibine "parolanız değiştirildi" e-postası gider (yeni parola YAZILMAZ).

import { memberships, sessions, users, type Database } from '@siparis/db';
import type { EmailChannelState } from '@siparis/core';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { randomInt, randomUUID } from 'node:crypto';
import type { Config } from '../../config';
import { maskEmail } from '../../email/types';
import { conflict, notFound, tooManyRequests } from '../../lib/errors';
import { hashPassword } from '../../lib/password';
import { emailChannelState, enqueueEmail } from '../account-email/index';
import { ACCOUNT_TOKEN_TTL_MS, afterPasswordChange, issueAccountToken, revokeAccountTokens } from '../auth/account-tokens';
import { isUniqueViolation } from '../settings/common';
import { invitePending, voidPendingInvites } from '../staff/invitations';
import { adminAudit, type AdminActor } from './util';
import { supportAccessNotice } from './support-access';

/**
 * Telefonda okunabilen alfabe: birbirine benzeyen karakterler (0/O, 1/l/I, 5/S, 2/Z) yok. Türkçe harf yok
 * (klavye/büyük-küçük harf kazaları). 4'erli gruplar tire ile ayrılır.
 */
const ALPHABET = 'ABCDEFGHJKMNPQRTUVWXY346789';
/** Grup sayısı × grup uzunluğu = 12 karakter → parola alt sınırının (8) üstünde. */
const GROUPS = 3;
const GROUP_LEN = 4;

/** Kriptografik rastgele, tek seferlik kurtarma parolası (ör. `H7KM-3PQX-VD48`). */
export function generateRecoveryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    let out = '';
    for (let i = 0; i < GROUP_LEN; i++) out += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(out);
  }
  return groups.join('-');
}

export interface ResetPasswordInput {
  tenantId: string;
  userId: string;
  reason: string;
  /** Hesap başka işletmelerde de etkinse yönetici bunu ayrıca onaylamalıdır. */
  confirmOtherTenants?: boolean;
  now?: Date;
}

export interface ResetPasswordResult {
  /** Tek seferlik: yalnız HTTP yanıtına konur. */
  password: string;
  userName: string;
  sessionsEnded: number;
  otherTenantCount: number;
  at: Date;
}

/**
 * İşletme üyesinin parolasını sıfırlar. Tek transaction: parola, oturum kapatma, bildirim ve denetim kaydı
 * birlikte yazılır — denetim kaydı yazılamazsa parola da değişmez.
 */
export async function resetMemberPassword(tx: Database, actor: AdminActor, input: ResetPasswordInput): Promise<ResetPasswordResult> {
  const now = input.now ?? new Date();

  const [row] = await tx
    .select({
      userId: users.id,
      name: users.name,
      isPlatformAdmin: users.isPlatformAdmin,
      userDisabledAt: users.disabledAt,
      role: memberships.role,
      membershipDisabledAt: memberships.disabledAt,
      invitePendingAt: memberships.invitePendingAt,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, input.tenantId), eq(memberships.userId, input.userId)));
  if (!row) throw notFound('Kullanıcı bu işletmede bulunamadı.');
  if (row.isPlatformAdmin) {
    throw conflict('platform_account', 'Platform yönetim hesabının parolası buradan sıfırlanamaz.');
  }
  if (row.userDisabledAt) throw conflict('user_disabled', 'Kapatılmış hesabın parolası sıfırlanamaz.');
  // Daveti kabul etmemiş kişi bu işletmenin personeli değildir: "personelimin parolasını sıfırlayın" talebi geçersizdir
  if (invitePending({ invitePendingAt: row.invitePendingAt, disabledAt: row.membershipDisabledAt })) {
    throw conflict('invite_pending', 'Bu kişi işletmenin davetini henüz kabul etmedi; parolası bu işletme adına sıfırlanamaz.');
  }
  // Yeni parola kişinin eline başkasından geçer: başka işletmelerin bekleyen davetleri yeniden gönderilmelidir (00 §4)
  await voidPendingInvites(tx, input.userId, input.tenantId, now);
  const others = await tx
    .select({ tenantId: memberships.tenantId })
    .from(memberships)
    .where(and(eq(memberships.userId, input.userId), ne(memberships.tenantId, input.tenantId), isNull(memberships.disabledAt)));
  if (others.length && !input.confirmOtherTenants) {
    throw conflict(
      'shared_account_confirm',
      `Bu hesap ${others.length} başka işletmede de etkin; parola o işletmelerde de değişir. Talebin kişinin kendisinden geldiğini doğrulayıp onaylayın.`,
      { otherTenantCount: others.length },
    );
  }

  const password = generateRecoveryPassword();
  const passwordHash = await hashPassword(password);
  await tx.update(users).set({ passwordHash, passwordSetByOtherAt: now, passwordSetByTenantId: null }).where(eq(users.id, input.userId));

  // Parola değişti: kullanıcının her yerdeki oturumu kapanır (başka işletmedeki üyelikleri dahil)
  const dropped = await tx.delete(sessions).where(eq(sessions.userId, input.userId)).returning({ id: sessions.id });

  await afterPasswordChange(tx, input.userId, { now });
  // Kutudan e-posta yalnız işletme yetkilisine gider (14 §12.6 "Alıcı"); personelin haberini sahipler panelde görür
  if (row.role === 'owner') {
    await enqueueEmail(
      tx,
      { purpose: 'password_changed', userId: input.userId, dedupeKey: `pwchanged:${randomUUID()}`, data: { via: 'support', sessionsClosed: true, changedAt: now.toISOString() } },
      now,
    );
  }

  // İşletme haberdar olsun: sıfırlanan hesap giremese de diğer sahipler/yöneticiler panelde görür
  const owners = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.tenantId, input.tenantId), eq(memberships.role, 'owner'), isNull(memberships.disabledAt)));
  await supportAccessNotice(tx, {
    tenantId: input.tenantId,
    kind: 'password_reset',
    recipientUserIds: owners.map((o) => o.userId),
    supportAgentName: actor.name,
    data: { targetUserName: row.name, targetRole: row.role },
    now,
  });

  // Gerekçe denetim kaydına yazılır; ÜRETİLEN PAROLA YAZILMAZ
  await adminAudit(tx, actor, {
    tenantId: input.tenantId,
    action: 'admin.user_password_reset',
    entityType: 'user',
    entityId: input.userId,
    data: {
      reason: input.reason,
      targetRole: row.role,
      membershipDisabled: row.membershipDisabledAt != null,
      sessionsEnded: dropped.length,
      otherTenantCount: others.length,
    },
  });

  return {
    password,
    userName: row.name,
    sessionsEnded: dropped.length,
    otherTenantCount: others.length,
    at: now,
  };
}

export interface RecoveryEmailInput {
  tenantId: string;
  userId: string;
  email: string;
  reason: string;
  replaceUnverified?: boolean;
  now?: Date;
}

export interface RecoveryEmailResult {
  userName: string;
  emailMasked: string;
  expiresAt: Date;
  emailChannel: EmailChannelState;
}

/**
 * Kişinin KENDİ e-postasını hesabına ekler ve o adrese parola bağlantısı gönderir (00 §4). Bekleyen daveti olan kişi için de
 * çalışır: eski iş yerinden ayrılmış ve parolasını bilmeyen kişinin başka yolu yoktur. Parola değişmez, oturum kapanmaz;
 * ikisi de kişi bağlantıyı kullanınca olur. Doğrulanmış adres bu yoldan DEĞİŞTİRİLEMEZ; tek istisna işletmenin yazdığı
 * adrestir (`email_set_by_tenant_id`): o kutuyu işveren açıp doğrulamış olabilir, değişimi yönetici ayrıca onaylar.
 */
export async function addRecoveryEmail(db: Database, config: Config, actor: AdminActor, input: RecoveryEmailInput): Promise<RecoveryEmailResult> {
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const taken = () => conflict('email_taken', 'Bu e-posta başka bir hesapta kayıtlı. Kişiden başka bir adres isteyin.');
  const name = await db
    .transaction(async (tx) => {
      const [member] = await tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.tenantId, input.tenantId), eq(memberships.userId, input.userId)));
      if (!member) throw notFound('Kullanıcı bu işletmede bulunamadı.');
      const [u] = await tx.select().from(users).where(eq(users.id, input.userId)).for('update');
      if (!u) throw notFound('Kullanıcı bu işletmede bulunamadı.');
      if (u.isPlatformAdmin) throw conflict('platform_account', 'Platform yönetim hesabının e-postası buradan değiştirilemez.');
      if (u.disabledAt) throw conflict('user_disabled', 'Kapatılmış hesaba e-posta eklenemez.');
      const byTenant = u.emailSetByTenantId;
      if (u.emailVerifiedAt && !byTenant) {
        throw conflict('email_verified', 'Hesapta doğrulanmış bir e-posta var. Kişi giriş ekranındaki "Parolamı unuttum" bağlantısını kullanmalı.');
      }
      if (u.email && u.email !== email && !input.replaceUnverified) {
        throw conflict(
          'unverified_email_confirm',
          `Hesapta ${byTenant ? 'işletmenin yazdığı' : 'doğrulanmamış'} bir adres var (${maskEmail(u.email)}). Kişi bu adresi kullanabiliyorsa "Parolamı unuttum" yeterlidir. Kullanamıyorsa değiştirmeyi onaylayın.`,
        );
      }
      const [hit] = await tx.select({ id: users.id }).from(users).where(and(eq(users.email, email), ne(users.id, u.id)));
      if (hit) throw taken();

      if (u.email !== email) {
        await tx.update(users).set({ email, emailVerifiedAt: null }).where(eq(users.id, u.id));
        await revokeAccountTokens(tx, u.id, undefined, now);
      }
      // Kişinin adresi artık kanıtlı, ama eldeki parola eski kutudan belirlenmiş olabilir: yeni bağlantıya kadar kanıt sayılmaz
      if (byTenant) {
        await tx
          .update(users)
          .set({
            emailSetByTenantId: null,
            ...(u.passwordHash && !u.passwordSetByOtherAt ? { passwordSetByOtherAt: now, passwordSetByTenantId: byTenant } : {}),
          })
          .where(eq(users.id, u.id));
      }
      // Kimlik, kayıtlı telefondan geri aranarak doğrulandı (00 §4): telefonla gelen davet artık kabul edilebilir
      if (u.phone && !u.phoneVerifiedAt) await tx.update(users).set({ phoneVerifiedAt: now }).where(eq(users.id, u.id));
      const tokenId = randomUUID();
      const row = await enqueueEmail(tx, { purpose: 'password_reset', userId: u.id, dedupeKey: `pwreset:${tokenId}`, tokenId }, now);
      if (row?.status !== 'pending') throw tooManyRequests(60 * 60);
      await issueAccountToken(tx, config, { userId: u.id, purpose: 'reset_password', now, tokenId });
      await adminAudit(tx, actor, {
        tenantId: input.tenantId,
        action: 'admin.user_recovery_email',
        entityType: 'user',
        entityId: u.id,
        data: { reason: input.reason, targetRole: member.role, identityConfirmed: true, to: maskEmail(email), from: u.email ? maskEmail(u.email) : null },
      });
      return u.name;
    })
    .catch((err: unknown) => {
      if (isUniqueViolation(err)) throw taken();
      throw err;
    });
  return {
    userName: name,
    emailMasked: maskEmail(email),
    expiresAt: new Date(now.getTime() + ACCOUNT_TOKEN_TTL_MS.reset_password),
    emailChannel: await emailChannelState(db, config),
  };
}
