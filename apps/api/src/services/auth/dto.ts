// Kimlik yanıtları için DTO üreticileri (core/contracts/auth şemalarıyla uyumlu).

import type { MembershipDto, MeResponse, TenantDto, UserDto } from '@siparis/core';
import { branches, memberships, tenants, users, type Database } from '@siparis/db';
import { and, asc, eq, isNull, not, or, sql } from 'drizzle-orm';
import type { Config } from '../../config';
import type { AuthContext } from '../../types';
import { emailUnproven, listInvitations, visibleIdentity } from '../staff/invitations';
import { isTotpEnabled, isTotpRequired } from './totp';

type UserRow = typeof users.$inferSelect;
type TenantRow = typeof tenants.$inferSelect;

export function toUserDto(u: Pick<UserRow, 'id' | 'name' | 'email' | 'phone' | 'isPlatformAdmin' | 'platformRole'>): UserDto {
  return {
    id: u.id,
    name: u.name,
    email: u.email ?? null,
    phone: u.phone ?? null,
    isPlatformAdmin: u.isPlatformAdmin,
    platformRole: u.platformRole ?? null,
  };
}

export function toTenantDto(t: TenantRow, defaultBranchId: string | null): TenantDto {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    lifecycleStage: t.lifecycleStage,
    planCode: t.planCode,
    trialEndsAt: t.trialEndsAt ? t.trialEndsAt.toISOString() : null,
    orderingEnabled: t.orderingEnabled,
    brandColor: t.brandColor ?? null,
    logoUrl: t.logoUrl ?? null,
    webLiveAt: t.webLiveAt ? t.webLiveAt.toISOString() : null,
    defaultBranchId,
  };
}

/**
 * Yalnız kurye bağlantısıyla kabul edilmiş üyelik, parolayı (ya da parola bağlantısının gittiği adresi) başkası yazdıysa o parolayla açılan oturuma kapalıdır: parolayı
 * veren işletme, kuryesinin çalıştığı öteki işletmeye onun adına giremez (kurye oraya kendi giriş bağlantısıyla girer).
 */
export const openToPasswordSession = or(isNull(memberships.inviteName), and(isNull(users.passwordSetByOtherAt), not(emailUnproven)))!;

/** Kullanıcının etkin üyelikleri (oluşturulma sırasıyla). `viaLink`: kurye bağlantısıyla açılan oturum. */
export async function listMemberships(db: Database, userId: string, viaLink = false): Promise<MembershipDto[]> {
  const rows = await db
    .select({
      tenantId: memberships.tenantId,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
      role: memberships.role,
      branchId: memberships.branchId,
    })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.userId, userId), isNull(memberships.disabledAt), viaLink ? undefined : openToPasswordSession))
    .orderBy(asc(memberships.createdAt));
  return rows;
}

export async function loadTenantDto(db: Database, tenantId: string): Promise<TenantDto | null> {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t) return null;
  const [b] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(eq(branches.tenantId, tenantId))
    .orderBy(asc(branches.createdAt))
    .limit(1);
  return toTenantDto(t, b?.id ?? null);
}

/**
 * Oturumdaki kişinin kendisine gösterilen kaydı. Kurye giriş bağlantısını işletme de açabilir: o oturum yalnız işletmenin
 * zaten gördüğü bilgileri taşır, kayıtlı ad, e-posta ve telefon sızmaz (00 §4).
 */
async function sessionUser(db: Database, auth: AuthContext): Promise<UserDto> {
  const user = toUserDto(auth.user);
  if (auth.session.kind !== 'courier' || auth.session.personal) return user;
  const [m] = auth.tenantId
    ? await db.select().from(memberships).where(and(eq(memberships.tenantId, auth.tenantId), eq(memberships.userId, user.id)))
    : [];
  return m ? { ...user, ...visibleIdentity(m, user) } : { ...user, name: 'Kurye', email: null, phone: null };
}

export async function buildMe(db: Database, auth: AuthContext, config: Pick<Config, 'ADMIN_TOTP_REQUIRED'>): Promise<MeResponse> {
  const tenant = auth.tenantId ? await loadTenantDto(db, auth.tenantId) : null;
  // Davetler yalnız kişinin parolayla açtığı oturumda: kurye bağlantısını işletme de açabilir, destek görünümü yöneticinindir
  const invitations = !auth.session.personal ? [] : await listInvitations(db, auth.user.id);
  const [totp] = await db
    .select({
      totpEnabledAt: users.totpEnabledAt,
      totpSecretEnc: users.totpSecretEnc,
      hasPassword: sql<boolean>`${users.passwordHash} is not null`,
    })
    .from(users)
    .where(eq(users.id, auth.user.id));
  return {
    user: await sessionUser(db, auth),
    tenant,
    role: tenant ? auth.role : null,
    branchId: tenant ? auth.branchId : null,
    // Kurye oturumu yalnız açıldığı işletmeyi görür (hesabın diğer üyelikleri sızmaz)
    memberships: (await listMemberships(db, auth.user.id, auth.session.kind === 'courier' && !auth.session.personal)).filter((m) => auth.session.kind !== 'courier' || m.tenantId === auth.session.tenantId),
    ...(invitations.length ? { invitations } : {}),
    isPlatformAdmin: auth.isPlatformAdmin,
    totpEnabled: totp ? isTotpEnabled(totp) : false,
    ...(auth.session.kind === 'user' && totp ? { hasPassword: totp.hasPassword } : {}),
    ...(auth.isPlatformAdmin ? { totpRequired: isTotpRequired(auth.user, config) } : {}),
    readOnly: auth.readOnly,
    impersonating:
      auth.session.kind === 'impersonation' && auth.session.impersonatorUserId && auth.tenantId
        ? {
            tenantId: auth.tenantId,
            impersonatorUserId: auth.session.impersonatorUserId,
            expiresAt: auth.session.expiresAt.toISOString(),
          }
        : null,
  };
}
