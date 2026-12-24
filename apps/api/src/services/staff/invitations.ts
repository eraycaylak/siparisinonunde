// Personel daveti (00 §4): zaten hesabı olan bir kişi, KENDİSİ kabul etmeden başka bir işletmenin personeli sayılmaz. Aksi
// halde numarayı bilen herhangi bir işletme kişinin adını ve e-postasını öğrenebilir, kendi işletmesinin verdiği kurye
// bağlantısını ve parola sıfırlamayı kilitleyebilirdi.
//
// Bekleyen satır `invite_pending_at` ile birlikte `disabled_at` de taşır: yetki sorgularının tamamı zaten devre dışı
// üyeliği eler. Kabul iki yoldan olur: kişinin kendi oturumu (panel ya da kurye ekranındaki davet kutusu) veya parolası
// olmayan kuryede davet eden işletmenin giriş bağlantısını açmak (başka giriş yolu yoktur).
//
// Parolayı kişi değil başkası (çalıştığı işletme ya da destek ekibi) değiştirdiyse bekleyen davetler GEÇERSİZ olur: yeni
// parolayı bilen kişi, davet eden işletmenin verisine onun adına giremez. Davet eden bunu listede görür ve yeniden davet eder.

import type { InvitationDto } from '@siparis/core';
import { memberships, tenants, users, type Database } from '@siparis/db';
import { and, asc, eq, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { audit } from '../../lib/audit';
import { notFound } from '../../lib/errors';

type MembershipRow = typeof memberships.$inferSelect;

/** Davet bekliyor mu. (Eski sürüm satırı elle etkinleştirdiyse `disabled_at` boştur: artık bekleyen sayılmaz.) */
export function invitePending(m: Pick<MembershipRow, 'invitePendingAt' | 'disabledAt'>): boolean {
  return m.invitePendingAt != null && m.disabledAt != null;
}

/** Bekleyen davet artık kabul edilemez; davet eden işletme yeniden davet etmelidir. */
export function inviteVoided(m: Pick<MembershipRow, 'invitePendingAt' | 'disabledAt' | 'inviteVoidedAt'>): boolean {
  return invitePending(m) && m.inviteVoidedAt != null;
}

/** Davet bekleyen üyelikler dışındakiler (devre dışı bırakılmış üyelik dahildir). */
export const notPendingInvite: SQL = or(isNull(memberships.invitePendingAt), isNull(memberships.disabledAt))!;
/** Kişinin yanıtlayabileceği davet: bekleyen ve geçersiz olmamış. */
const pendingInvite: SQL = and(isNotNull(memberships.invitePendingAt), isNotNull(memberships.disabledAt), isNull(memberships.inviteVoidedAt))!;

/**
 * Hesabın parolasını kişinin kendisi değiştirmiyor: `byTenantId` dışındaki işletmelerin bekleyen davetleri geçersiz olur.
 * Çağıran bunu paylaşılan hesap denetiminden ÖNCE yapar: davet satırları kilitlenir, araya giren kabul ya önce biter ve o
 * denetime takılır ya da 404 alır.
 */
export async function voidPendingInvites(tx: Database, userId: string, byTenantId: string, now: Date): Promise<number> {
  const rows = await tx
    .update(memberships)
    .set({ inviteVoidedAt: now })
    .where(and(eq(memberships.userId, userId), ne(memberships.tenantId, byTenantId), pendingInvite))
    .returning({ tenantId: memberships.tenantId });
  // Davet eden işletmenin denetim kaydı: kimin değiştirdiği yazılmaz (başka işletmenin bilgisidir)
  for (const r of rows) {
    await audit(tx, { tenantId: r.tenantId, action: 'staff.invitation_voided', entityType: 'user', entityId: userId, data: { actorType: 'system', cause: 'password_set_by_other' } });
  }
  return rows.length;
}

export async function listInvitations(db: Database, userId: string): Promise<InvitationDto[]> {
  const rows = await db
    .select({ tenantId: memberships.tenantId, tenantName: tenants.name, role: memberships.role, at: memberships.invitePendingAt })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(and(eq(memberships.userId, userId), pendingInvite))
    .orderBy(asc(memberships.invitePendingAt));
  return rows.map((r) => ({ tenantId: r.tenantId, tenantName: r.tenantName, role: r.role, invitedAt: r.at!.toISOString() }));
}

/** Kişi kendi oturumundan kabul etti: üyelik etkinleşir ve işletme artık kayıtlı bilgilerini görür. */
export async function acceptInvitation(tx: Database, userId: string, tenantId: string): Promise<MembershipRow> {
  const [m] = await tx
    .update(memberships)
    .set({ invitePendingAt: null, disabledAt: null, inviteName: null, inviteEmail: null, invitePhone: null })
    .where(and(eq(memberships.userId, userId), eq(memberships.tenantId, tenantId), pendingInvite))
    .returning();
  if (!m) throw notFound('Davet bulunamadı. İşletme daveti geri çekmiş olabilir.');
  return m;
}

export async function rejectInvitation(tx: Database, userId: string, tenantId: string): Promise<void> {
  const rows = await tx
    .delete(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.tenantId, tenantId), pendingInvite))
    .returning({ id: memberships.id });
  if (!rows.length) throw notFound('Davet bulunamadı. İşletme daveti geri çekmiş olabilir.');
}

/**
 * Kurye giriş bağlantısı açıldı: yalnız PAROLASI OLMAYAN kuryenin bekleyen daveti kabul edilir. Bağlantıyı işletme de
 * açabileceği için davette yazılan ad ve iletişim bilgileri silinmez; işletme kişinin kayıtlı bilgilerini görmez.
 */
export async function acceptCourierInviteByLink(tx: Database, userId: string, tenantId: string): Promise<boolean> {
  const rows = await tx
    .update(memberships)
    .set({ invitePendingAt: null, disabledAt: null })
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.tenantId, tenantId),
        eq(memberships.role, 'courier'),
        pendingInvite,
        sql`exists (select 1 from ${users} where ${users.id} = ${userId} and ${users.passwordHash} is null and ${users.disabledAt} is null)`,
      ),
    )
    .returning({ id: memberships.id });
  return rows.length > 0;
}

/** İşletmenin gördüğü ad ve iletişim: davette yazılan bilgi varsa o, yoksa kişinin kaydı. */
export function visibleIdentity(
  m: Pick<MembershipRow, 'inviteName' | 'inviteEmail' | 'invitePhone'>,
  u: { name: string; email: string | null; phone: string | null },
): { name: string; email: string | null; phone: string | null } {
  if (m.inviteName == null) return { name: u.name, email: u.email ?? null, phone: u.phone ?? null };
  return { name: m.inviteName, email: m.inviteEmail ?? null, phone: m.invitePhone ?? null };
}
