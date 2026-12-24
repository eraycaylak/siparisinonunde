// Ayrılan işletmenin verisinin silinmesi (00 §9; 08 §2.8 satır 12 ve 14; DPA). TEHLİKELİ İŞ, varsayılanı güvenlidir:
//
//   1. Tarihi yalnız saf kural yazar (core/admin/lifecycle dataDeletionAt): deneme, aktif, pilot, gecikmiş ve politika /
//      kötüye kullanım / hukuk askısındaki işletmede tarih HİÇ yoktur; en erken bugün + 30 gündür.
//   2. Sahibe 30 ve 7 gün kala e-posta gider (services/account-email/schedule.ts), panelde bant durur.
//   3. Vakti gelince her koşul SATIR KİLİDİ ALTINDA yeniden denetlenir (`deletionBlocker`): aşama, tarih, ödenmiş dönem,
//      açık sipariş ve bildirimin en az 30 gün önce gerçekten gitmiş olması. Biri tutmazsa hiçbir şey silinmez.
//   4. `TENANT_DELETION_ENABLED=1` olmadan GERÇEK SİLME YOKTUR: iş yalnız ne yapacağını imha tutanağına yazar.
//
// İşletme satırı silinmez, anonim iskelet kalır (tenants'a bağlı tabloların çoğu CASCADE'dir; ödeme ve kabul kayıtları da
// giderdi). Kalanlar KEPT_TABLES'ta gerekçesiyle yazılıdır; her yeni tablo iki listeden birine girmek ZORUNDADIR (test).

import type { EmailErrorClass, EmailMessageStatus } from '@siparis/core';
import { DATA_EXPORT_WINDOW_DAYS, dataDeletionAt } from '@siparis/core/admin/lifecycle';
import {
  accountTokens,
  customerErasures,
  customers,
  emailMessages,
  legalAcceptances,
  memberships,
  orders,
  phoneVerifications,
  retentionRuns,
  retiredWaCodes,
  sessions,
  subscriptionPayments,
  tenants,
  users,
  type Database,
} from '@siparis/db';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, notExists, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { audit } from '../../lib/audit';
import { AppError, conflict } from '../../lib/errors';
import { OPEN_STATUSES, eraseCustomer } from '../customers/index';
import { lockTenant } from '../subscription/index';
import { currentSubscription, livePeriodEnd } from './tenants';
import { adminAudit, type AdminActor } from './util';

const DAY = 86_400_000;
export const OFFBOARDING_JOB = 'retention.tenant_offboarding';
export const OFFBOARDING_DRY_RUN_JOB = 'retention.tenant_offboarding.dry_run';
export const DELETED_TENANT_NAME = 'Silinmiş işletme';
export const DELETED_USER_NAME = 'Silinmiş kullanıcı';
/** Bir turda en çok bu kadar işletme silinir: kural hatası bütün tabloyu götürmesin, ertesi gün yönetici görsün. */
export const OFFBOARDING_MAX_PER_RUN = 5;
const CUSTOMER_BATCH = 100;

/**
 * Silinen tablolar, sırayla (çocuklar ebeveyniyle birlikte CASCADE ile gider ama hepsi açıkça yazılır: liste, hangi
 * verinin silindiğinin tek yazılı kaydıdır).
 */
export const DELETED_TABLES = [
  'push_subscriptions',
  'branch_panel_presence',
  'courier_login_links',
  'sessions',
  'notifications',
  'sms_messages',
  'conversation_bot_state',
  'messages',
  'conversations',
  'storefront_link_tokens',
  'reviews',
  'cancellation_requests',
  'order_acks',
  'order_verification_codes',
  'otp_verifications',
  'order_delivery_attempts',
  'order_contract_snapshots',
  'order_events',
  'order_item_options',
  'order_items',
  'orders',
  'customer_addresses',
  'customer_erasures',
  'customers',
  'price_change_batches',
  'product_option_groups',
  'options',
  'option_groups',
  'products',
  'categories',
  'delivery_zones',
  'opening_hours',
  'special_days',
  'wa_accounts',
  'wa_webhook_events',
  'branch_events',
  'phone_verifications',
  'memberships',
  'tenant_onboarding',
  'admin_notes',
  'jobs',
  'branches',
] as const;

/** Kalan tablolar ve gerekçesi. */
export const KEPT_TABLES: Record<string, string> = {
  subscriptions: 'sözleşme ve tahsilat geçmişi (10 yıl)',
  subscription_requests: 'paket talebi: sözleşme kanıtı (10 yıl)',
  subscription_payments: 'mali kayıt (10 yıl)',
  legal_acceptances: 'kabul kanıtı; sipariş kabullerinin IP ve tarayıcı bilgisi boşaltılır',
  legal_change_notices: 'yasal değişikliğin bildirildiğinin kanıtı',
  audit_log: 'denetim kaydı (kendi saklama süresi var)',
  retention_runs: 'imha tutanağı (en az 3 yıl)',
  email_messages: 'silme bildiriminin gittiğinin kanıtı; adres, konu ve metin zaten yazılmaz, 180 günde silinir',
  retired_wa_codes: 'basılı QR kodu başka işletmeye verilmesin',
  leads: 'kendi satış adayı kaydımız (kendi saklama süresi var)',
};

/** Silme tarihini kurala göre yazar ya da temizler. Var olan tarih öne çekilmez: işletmeye söylenen gün kısalmaz. */
export async function syncDataDeletionDate(tx: Database, tenantId: string, now: Date): Promise<Date | null> {
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t || t.dataDeletedAt) return null;
  const sub = await currentSubscription(tx, t.id);
  const due = dataDeletionAt({
    lifecycleStage: t.lifecycleStage,
    suspensionReason: t.suspensionReason ?? null,
    isDemo: t.isDemo,
    trialEndsAt: t.trialEndsAt,
    currentPeriodEnd: livePeriodEnd(sub),
    cancelAt: sub?.cancelAt ?? null,
    now,
  });
  if (!due) {
    if (t.dataDeletionAt || t.dataDeletionPostponedAt) await tx.update(tenants).set({ dataDeletionAt: null, dataDeletionPostponedAt: null }).where(eq(tenants.id, t.id));
    return null;
  }
  if (t.dataDeletionAt) return t.dataDeletionAt;
  await tx.update(tenants).set({ dataDeletionAt: due }).where(eq(tenants.id, t.id));
  return due;
}

/** Bütün işletmelerde tarihleri kurala uydurur (günlük). Tarihi olması ya da olmaması gerekenler dışındakine dokunmaz. */
export async function syncAllDataDeletionDates(db: Database, now: Date): Promise<number> {
  const rows = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(
      and(
        isNull(tenants.dataDeletedAt),
        eq(tenants.isDemo, false),
        or(isNotNull(tenants.dataDeletionAt), inArray(tenants.lifecycleStage, ['read_only', 'suspended', 'churned'])),
      ),
    );
  let n = 0;
  for (const { id } of rows) {
    n += await db.transaction(async (tx) => {
      const [t] = await tx.select({ at: tenants.dataDeletionAt }).from(tenants).where(eq(tenants.id, id)).for('update');
      const after = await syncDataDeletionDate(tx, id, now);
      return (t?.at?.getTime() ?? null) === (after?.getTime() ?? null) ? 0 : 1;
    });
  }
  return n;
}

/** Silme tarihini yalnız İLERİ alır (en çok 1 yıl). İşletmeye yeni tarihle yeni bildirim gider; eskisi sayılmaz. */
export async function postponeDataDeletion(db: Database, actor: AdminActor, tenantId: string, until: Date, reason: string, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const t = await lockTenant(tx, tenantId);
    if (!t.dataDeletionAt) throw conflict('no_deletion_date', 'Bu işletme için belirlenmiş bir silme tarihi yok.');
    const issue = (message: string) => new AppError(400, 'invalid_deletion_date', message, { issues: [{ path: '/until', message }] });
    if (until <= t.dataDeletionAt) throw issue('Yeni tarih şimdikinden ileri olmalı.');
    if (until.getTime() < now.getTime() + DATA_EXPORT_WINDOW_DAYS * DAY) throw issue('Yeni tarih en az 30 gün ileride olmalı.');
    if (until.getTime() > now.getTime() + 366 * DAY) throw issue('Silme en fazla 1 yıl ertelenebilir.');
    await tx.update(tenants).set({ dataDeletionAt: until, dataDeletionPostponedAt: now }).where(eq(tenants.id, t.id));
    await adminAudit(tx, actor, {
      tenantId: t.id,
      action: 'admin.data_deletion_postpone',
      entityType: 'tenant',
      entityId: t.id,
      data: { reason, from: t.dataDeletionAt.toISOString(), to: until.toISOString() },
    });
  });
}

/** 30 gün kala giden bildirimin sonucu silmeye yeter mi: gitti, ya da alıcı kalıcı olarak yok (panelde bant yine durdu). */
export function noticeCounts(n: { status: EmailMessageStatus; lastErrorClass: EmailErrorClass | null; lastErrorCode: string | null; sentAt: Date | null; createdAt: Date }, now: Date): boolean {
  const since = n.status === 'sent' ? n.sentAt : n.lastErrorClass === 'recipient' || n.lastErrorCode === 'no_recipient' ? n.createdAt : null;
  return since !== null && now.getTime() - since.getTime() >= DATA_EXPORT_WINDOW_DAYS * DAY;
}

export type DeletionBlocker = 'not_due' | 'stage' | 'paid_period' | 'open_orders' | 'recent_orders' | 'notice_missing';

/** Silmenin önündeki ilk engel; hiçbiri yoksa null. Çağıran işletme satırını KİLİTLEMİŞ olmalıdır. */
export async function deletionBlocker(tx: Database, t: typeof tenants.$inferSelect, now: Date): Promise<DeletionBlocker | null> {
  if (t.dataDeletedAt || !t.dataDeletionAt || t.dataDeletionAt > now) return 'not_due';
  const sub = await currentSubscription(tx, t.id);
  const stillDue = dataDeletionAt({
    lifecycleStage: t.lifecycleStage,
    suspensionReason: t.suspensionReason ?? null,
    isDemo: t.isDemo,
    trialEndsAt: t.trialEndsAt,
    currentPeriodEnd: livePeriodEnd(sub),
    cancelAt: sub?.cancelAt ?? null,
    now,
  });
  if (!stillDue || sub?.status === 'active' || sub?.status === 'trialing') return 'stage';
  if (sub?.currentPeriodEnd && sub.currentPeriodEnd > now) return 'paid_period';
  const [paid] = await tx
    .select({ id: subscriptionPayments.id })
    .from(subscriptionPayments)
    .where(and(eq(subscriptionPayments.tenantId, t.id), isNull(subscriptionPayments.voidedAt), gt(subscriptionPayments.periodEnd, now)))
    .limit(1);
  if (paid) return 'paid_period';
  const [open] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.tenantId, t.id), inArray(orders.status, [...OPEN_STATUSES])))
    .limit(1);
  if (open) return 'open_orders';
  const [recent] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.tenantId, t.id), isNull(orders.testKind), gt(orders.placedAt, new Date(now.getTime() - DATA_EXPORT_WINDOW_DAYS * DAY))))
    .limit(1);
  if (recent) return 'recent_orders';
  const notices = await tx.select().from(emailMessages).where(and(eq(emailMessages.tenantId, t.id), eq(emailMessages.purpose, 'data_deletion')));
  // Bildirim BU tarih için gitmiş olmalı: eski bir ayrılıştan kalan ya da ertelemeden önceki e-posta sayılmaz
  const dueAt = t.dataDeletionAt.toISOString();
  return notices.some((n) => n.data.deletionAt === dueAt && noticeCounts(n, now)) ? null : 'notice_missing';
}

const lockDue = async (tx: Database, tenantId: string) => (await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update'))[0] ?? null;

/** Müşterileri parti parti anonimleştirir: ortak numara yönlendirmesi ve platform kayıtları da yalnız bu yoldan temizlenir. */
async function eraseCustomers(db: Database, tenantId: string, now: Date): Promise<number | null> {
  let n = 0;
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      const t = await lockDue(tx, tenantId);
      if (!t || (await deletionBlocker(tx, t, now))) return null;
      const list = await tx
        .select()
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, tenantId),
            notExists(tx.select({ one: sql`1` }).from(customerErasures).where(eq(customerErasures.customerId, customers.id))),
          ),
        )
        .orderBy(asc(customers.id))
        .limit(CUSTOMER_BATCH);
      for (const c of list) await eraseCustomer(tx, c, null);
      return list.length;
    });
    if (batch === null) return null;
    n += batch;
    if (batch < CUSTOMER_BATCH) return n;
  }
}

/** Yalnız bu işletmenin üyesi olan (ve platform yöneticisi olmayan) kullanıcıları anonimleştirir. */
async function anonymizeUsers(tx: Database, tenantId: string, now: Date): Promise<number> {
  const only = await tx
    .select({ id: users.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        eq(users.isPlatformAdmin, false),
        isNull(users.platformRole),
        sql`not exists (select 1 from memberships m2 where m2.user_id = ${users.id} and m2.tenant_id <> ${tenantId})`,
      ),
    );
  const ids = only.map((u) => u.id);
  if (!ids.length) return 0;
  await tx.delete(sessions).where(inArray(sessions.userId, ids));
  await tx.delete(accountTokens).where(inArray(accountTokens.userId, ids));
  await tx.delete(phoneVerifications).where(inArray(phoneVerifications.userId, ids));
  await tx
    .update(users)
    .set({
      name: DELETED_USER_NAME,
      email: null,
      phone: null,
      emailVerifiedAt: null,
      phoneVerifiedAt: null,
      passwordHash: null,
      totpSecretEnc: null,
      totpEnabledAt: null,
      totpPendingSecretEnc: null,
      totpLastStep: null,
      totpRecoveryHashes: [],
      lastLoginAt: null,
      disabledAt: now,
    })
    .where(inArray(users.id, ids));
  return ids.length;
}

export interface DeletionOutcome {
  tenantId: string;
  status: 'deleted' | 'dry_run' | 'blocked';
  blocker?: DeletionBlocker;
  customers?: number;
  users?: number;
  rows?: number;
}

/** Tek işletmenin verisini siler. Kural her transaction'da kilit altında yeniden sınanır; yarıda kesilirse sonraki tur sürdürür. */
export async function deleteTenantData(db: Database, tenantId: string, now: Date): Promise<DeletionOutcome> {
  const erased = await eraseCustomers(db, tenantId, now);
  return db.transaction(async (tx): Promise<DeletionOutcome> => {
    const t = await lockDue(tx, tenantId);
    const blocker = t ? await deletionBlocker(tx, t, now) : 'not_due';
    if (!t || blocker || erased === null) return { tenantId, status: 'blocked', blocker: blocker ?? 'stage' };

    // Kayıtsız (müşteri satırı olmayan) sipariş kabullerinin IP'si de gider; belge, sürüm ve an kalır
    await tx
      .update(legalAcceptances)
      .set({ ip: null, userAgent: null })
      .where(and(eq(legalAcceptances.tenantId, t.id), isNotNull(legalAcceptances.orderId)));
    const usersDone = await anonymizeUsers(tx, t.id, now);
    let rows = 0;
    for (const table of DELETED_TABLES) {
      const res = (await tx.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${t.id}`)) as unknown as { count?: number };
      rows += Number(res.count ?? 0);
    }
    // Basılı QR kodu başka işletmeye geçmesin: kod emekliye ayrılır
    if (t.waCode) await tx.insert(retiredWaCodes).values({ tenantId: t.id, code: t.waCode }).onConflictDoNothing({ target: retiredWaCodes.code });
    await tx
      .update(tenants)
      .set({
        name: DELETED_TENANT_NAME,
        slug: `silinmis-${t.id.replace(/-/g, '').slice(0, 20)}`,
        legalName: null,
        taxNo: null,
        taxOffice: null,
        phone: null,
        email: null,
        address: null,
        legalEntityKind: null,
        mersisNo: null,
        kepAddress: null,
        professionalChamber: null,
        codeOfConductUrl: null,
        etbisVerificationId: null,
        foodRegistrationNo: null,
        brandColor: null,
        logoUrl: null,
        coverUrl: null,
        waCode: null,
        webLiveAt: null,
        orderingEnabled: false,
        lifecycleStage: 'churned',
        suspensionReason: null,
        dataDeletedAt: now,
        version: sql`${tenants.version} + 1`,
      })
      .where(eq(tenants.id, t.id));
    const sub = await currentSubscription(tx, t.id);
    if (sub && sub.status !== 'cancelled') await tx.execute(sql`update subscriptions set status = 'cancelled', version = version + 1 where id = ${sub.id}`);
    const outcome = { tenantId: t.id, status: 'deleted' as const, customers: erased, users: usersDone, rows };
    await audit(tx, {
      tenantId: t.id,
      action: 'tenant.data_deleted',
      entityType: 'tenant',
      entityId: t.id,
      data: { actorType: 'system', from: t.lifecycleStage, dueAt: t.dataDeletionAt?.toISOString() ?? null, customers: erased, users: usersDone, rows },
    });
    return outcome;
  });
}

/** Vakti gelenleri işler; `enabled` false iken yalnız ne olacağını yazar. Her işletme bir imha tutanağı satırıdır. */
export async function runTenantOffboarding(deps: { db: Database; log: FastifyBaseLogger; enabled: boolean }, now: Date = new Date()): Promise<DeletionOutcome[]> {
  const { db, log, enabled } = deps;
  const due = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(isNull(tenants.dataDeletedAt), eq(tenants.isDemo, false), isNotNull(tenants.dataDeletionAt), lte(tenants.dataDeletionAt, now)))
    .orderBy(asc(tenants.dataDeletionAt));
  const out: DeletionOutcome[] = [];
  let deleted = 0;
  for (const { id } of due) {
    const startedAt = new Date();
    let outcome: DeletionOutcome;
    let error: string | null = null;
    try {
      if (enabled && deleted < OFFBOARDING_MAX_PER_RUN) outcome = await deleteTenantData(db, id, now);
      else {
        const blocker = await db.transaction(async (tx) => {
          const t = await lockDue(tx, id);
          return t ? await deletionBlocker(tx, t, now) : ('not_due' as const);
        });
        outcome = blocker ? { tenantId: id, status: 'blocked', blocker } : { tenantId: id, status: 'dry_run' };
      }
    } catch (err) {
      log.error({ err, tenantId: id }, 'işletme verisi silinemedi');
      outcome = { tenantId: id, status: 'blocked' };
      error = 'silme yarıda kaldı; ayrıntı günlükte, sonraki turda yeniden denenir';
    }
    if (outcome.status === 'deleted') deleted++;
    const finishedAt = new Date();
    await db.insert(retentionRuns).values({
      jobName: outcome.status === 'dry_run' ? OFFBOARDING_DRY_RUN_JOB : OFFBOARDING_JOB,
      tenantId: id,
      affectedCount: outcome.rows ?? 0,
      startedAt,
      finishedAt,
      durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      error: error ?? (outcome.blocker ? `silinmedi: ${outcome.blocker}` : null),
    });
    out.push(outcome);
  }
  return out;
}
