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
//
// Aynı nedenle başkasının belirlediği parola (`users.password_set_by_other_at`) dururken davet KABUL EDİLEMEZ: çalışanına ilk
// parolayı veren işletme o parolayla rakibin davetini kabul edebilirdi. Kişi önce e-postasındaki bağlantıyla kendi
// parolasını belirler; e-postası yoksa destek ekibi kimliğini doğrulayıp ekler (services/admin/recovery.ts).
//
// O bağlantı da ancak kutu kişininse kanıttır. Adresi bir işletme yazdıysa (`users.email_set_by_tenant_id`) kutu işverenin
// olabilir: başka işletmenin daveti ancak davet eden de AYNI adresi yazdıysa kabul edilir (`emailUnproven`).
//
// Kişinin kendi açtığı hesapta da davetin gittiği telefon ya da e-posta DOĞRULANMIŞ olmalıdır (`contactUnproven`): kayıtta
// başkasının numarasını yazan biri, o numaraya gelen daveti sahiplenip davet eden işletmenin verisine girerdi.

import type { InvitationDto } from '@siparis/core';
import { memberships, tenants, users, type Database } from '@siparis/db';
import { and, asc, eq, isNotNull, isNull, ne, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { audit } from '../../lib/audit';
import { conflict, notFound } from '../../lib/errors';
import { DELETED_USER_NAME } from '../auth/anonymize';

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
/**
 * Yalnız kurye bağlantısıyla kabul edilmiş üyelik: bağlantıyı işletmenin kendisi de açabileceği için kişinin onayı sayılmaz.
 * O işletme kişinin kaydını görmez ve hesabını (ad, parola) yönetemez; asıl işletme için de "paylaşılan hesap" sayılmaz.
 */
export function linkOnlyMember(m: Pick<MembershipRow, 'invitePendingAt' | 'disabledAt' | 'inviteName'>): boolean {
  return m.inviteName != null && !invitePending(m);
}
/**
 * Hesabın e-postasını başka bir işletme yazdı ve bu üyeliği açan işletme o adresi kendisi yazmadı: adrese giden bağlantıyla
 * belirlenen parola, kişinin kendisi olduğunu bu işletmeye karşı kanıtlamaz.
 */
export const emailUnproven: SQL = sql`(${users.emailSetByTenantId} is not null and ${users.emailSetByTenantId} <> ${memberships.tenantId} and ${memberships.inviteEmail} is distinct from ${users.email})`;
/**
 * Davet, hesabın doğrulanmış bir iletişim bilgisine gelmedi: numarayı ya da adresi hesaba başkası yazmış olabilir. E-posta
 * bağlantıyla, telefon SMS koduyla ya da destek ekibinin geri aramasıyla doğrulanır.
 */
const contactUnproven: SQL = sql`not (
  (${users.emailVerifiedAt} is not null and ${memberships.inviteEmail} is not distinct from ${users.email})
  or (${users.phoneVerifiedAt} is not null and ${users.phone} is not null and ${memberships.invitePhone} is not distinct from ${users.phone})
)`;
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

/**
 * Parola bağlantısı (e-posta) bekleyen davet için de gönderilir mi: eski iş yerinin verdiği parolayı bilmeyen kişinin başka
 * giriş yolu yoktur. Parolasız kurye daveti giriş bağlantısıyla kabul ettiği için sayılmaz.
 */
export async function invitationNeedsPassword(db: Database, user: { id: string; passwordHash: string | null }): Promise<boolean> {
  const [row] = await db
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.userId, user.id), pendingInvite, user.passwordHash === null ? ne(memberships.role, 'courier') : undefined))
    .limit(1);
  return row !== undefined;
}

/** Kişi kendi oturumundan kabul etti: üyelik etkinleşir ve işletme artık kayıtlı bilgilerini görür. */
export async function acceptInvitation(tx: Database, userId: string, tenantId: string): Promise<MembershipRow> {
  // Davet satırı ÖNCE kilitlenir: araya giren parola değişimi (voidPendingInvites) ya önce biter ve 404 alınır ya da bekler
  const [open] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.tenantId, tenantId), pendingInvite))
    .for('update');
  if (open) {
    const [u] = await tx
      .select({ setByOther: users.passwordSetByOtherAt, email: users.email, unproven: sql<boolean>`${emailUnproven}`, noContact: sql<boolean>`${contactUnproven}` })
      .from(users)
      .innerJoin(memberships, eq(memberships.id, open.id))
      .where(eq(users.id, userId));
    if (u?.setByOther) {
      throw conflict(
        'own_password_required',
        u.email
          ? 'Parolanızı siz belirlemediniz. Önce e-postanıza gelen bağlantıyla kendi parolanızı belirleyin, sonra daveti kabul edin.'
          : 'Parolanızı siz belirlemediniz ve hesabınızda e-posta yok. Destek ekibimize yazın; e-postanızı ekleyip size parola bağlantısı gönderelim.',
      );
    }
    if (u?.unproven) {
      throw conflict(
        'own_email_required',
        'Hesabınızdaki e-postayı başka bir işletme yazmış. Davet eden işletmeden sizi bu e-postayla yeniden davet etmesini isteyin ya da destek ekibimize yazın.',
      );
    }
    if (u?.noContact) {
      throw conflict(
        'contact_not_verified',
        'Davet, hesabınızda doğrulanmamış bir telefona ya da e-postaya gönderilmiş. E-postanızı doğrulayın ve davet eden işletmeden sizi bu e-postayla davet etmesini isteyin ya da destek ekibimize yazın.',
      );
    }
  }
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

/**
 * İşletmenin ekranında ve onun müşterisine görünen ad (sorguda `users` tablosu `alias` adıyla bulunmalı). Davette yazılan ad
 * varsa odur; üyelik sürüyorsa kayıtlı ad; kişi çıkarıldıysa çıkarıldığı gün görünen ad (denetim kaydı). Hiçbiri yoksa null:
 * kayıtlı ad, onu hiç görmemiş bir işletmeye geçmiş siparişlerden sızmasın.
 */
export function tenantVisibleName(tenantId: SQLWrapper | string, alias: 'users' | 'u' = 'users'): SQL<string | null> {
  const u = sql.identifier(alias);
  return sql<string | null>`(
    select case
      when ${u}.id is null then null
      when vm.invite_name is not null then vm.invite_name
      when vm.id is not null or ${u}.is_platform_admin or ${u}.name = ${DELETED_USER_NAME} then ${u}.name
      else (select coalesce(va.data->>'name', ${u}.name) from audit_log va
             where va.tenant_id = ${tenantId} and va.action = 'staff.remove' and va.entity_id = ${u}.id::text
             order by va.created_at desc limit 1)
    end
    from (select 1) as vone left join memberships vm on vm.tenant_id = ${tenantId} and vm.user_id = ${u}.id
  )`;
}

/** Müşteriye gösterilen kurye adı; anonimleştirilmiş ya da adı bilinmeyen kuryede null. */
export async function courierDisplayName(db: Database, tenantId: string, userId: string): Promise<string | null> {
  const [u] = await db.select({ name: tenantVisibleName(tenantId) }).from(users).where(eq(users.id, userId));
  return u?.name && u.name !== DELETED_USER_NAME ? u.name : null;
}
