// İşletme listesi ve 360° detay (05 A-03, A-04). Son müşteri kişisel verisi dönmez (05 §A.1 #9).

import type { AdminNote, AdminOrderRow, AdminTenantDetail, AdminTenantListItem } from '@siparis/core/admin/contracts';
import { ADMIN_ONBOARDING_STUCK_HOURS } from '@siparis/core/admin/onboarding';
import { LIFECYCLE_TRANSITIONS, lifecycleTransitionPermission } from '@siparis/core/admin/lifecycle';
import { adminCan } from '@siparis/core/admin/permissions';
import {
  LIFECYCLE_STAGES,
  formatPhone,
  normalizePhone,
  type LegalEntityKind,
  type LifecycleStage,
  type PlanCode,
  type PlatformRole,
  type SuspensionReason,
  type WaAccountStatus,
  sharedWaLink,
  qrLinkUrl,
  type WaMode,
  effectiveBusyMinutes,
} from '@siparis/core';
import { adminNotes, branches, emailMessages, memberships, orders, sessions, subscriptionPayments, subscriptionRequests, subscriptions, tenants, users, waAccounts, type Database } from '@siparis/db';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { tenantImprintMissing } from '@siparis/core/settings/imprint';
import type { Config } from '../../config';
import { primaryOwner } from '../auth/account';
import { loadDpaStatus } from '../legal/acceptances';
import { invitePending } from '../staff/invitations';
import { imprintMissing } from '../settings/tenant';
import { loadSchedules, stateOf } from './schedule';
import { cursorOrder, cursorWhere, decodeCursor, iso, isoOrNull, paginate, rows } from './util';
import { loadWaHealth } from './wa-health';

type OrderRow = typeof orders.$inferSelect;

export function toAdminOrderRow(o: OrderRow): AdminOrderRow {
  return {
    id: o.id,
    number: o.number,
    branchId: o.branchId,
    status: o.status,
    channel: o.channel,
    fulfillmentType: o.fulfillmentType,
    totalKurus: o.totalKurus,
    testKind: o.testKind ?? null,
    placedAt: iso(o.placedAt),
    acceptedAt: isoOrNull(o.acceptedAt),
    approvalSeconds: o.acceptedAt ? Math.max(0, Math.round((o.acceptedAt.getTime() - o.placedAt.getTime()) / 1000)) : null,
    rejectionReason: o.rejectionReason ?? null,
    cancelReason: o.cancelReason ?? null,
    cancelledBy: o.cancelledBy ?? null,
  };
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/** Verilen zamanların en yenisi (hepsi boşsa null). */
function latestIso(...values: (Date | string | null | undefined)[]): string | null {
  let best: number | null = null;
  for (const v of values) {
    if (v == null) continue;
    const ms = v instanceof Date ? v.getTime() : Date.parse(v);
    if (Number.isNaN(ms)) continue;
    if (best === null || ms > best) best = ms;
  }
  return best === null ? null : new Date(best).toISOString();
}

interface ListRow {
  id: string;
  name: string;
  slug: string;
  lifecycle_stage: LifecycleStage;
  plan_code: PlanCode;
  suspension_reason: SuspensionReason | null;
  ordering_enabled: boolean;
  is_demo: boolean;
  trial_ends_at: string | null;
  live_at: string | null;
  created_at: string;
  city: string | null;
  district: string | null;
  last_order_at: string | null;
  orders_7d: number;
  wa_status: WaAccountStatus | null;
  wa_mode: WaMode;
  wa_code: string | null;
  onboarding_step: string;
  onboarding_step_at: string;
  last_login_at: string | null;
  legal_entity_kind: LegalEntityKind | null;
  legal_name: string | null;
  tax_no: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  mersis_no: string | null;
  kep_address: string | null;
  professional_chamber: string | null;
  branch_address: string | null;
  email_unverified: boolean;
}

/**
 * 05 §A.2.2 "takılan adım [T]": canlıya geçmemiş ve aynı huni adımında ADMIN_ONBOARDING_STUCK_HOURS'tan uzun
 * kalmış işletme. Askıya alınmış ve kapanmış işletme takılmış sayılmaz (kurulum hunisinde değiller). Huni satırı
 * hiç yoksa (panele hiç girmemiş kayıt) kayıt anı esas alınır — en sessiz takılma biçimi tam budur.
 */
// Eşik kodda sabit bir tam sayı; aralık metnine gömülür (bağlı parametre + `interval` çarpımında tür çıkarımına
// güvenmemek için). Değer beklenmedik bir şeye dönüşürse sorgu kurulurken patlasın:
const STUCK_HOURS = Number.isInteger(ADMIN_ONBOARDING_STUCK_HOURS) && ADMIN_ONBOARDING_STUCK_HOURS > 0 ? ADMIN_ONBOARDING_STUCK_HOURS : 48;

const STUCK_SQL = sql`t.live_at is null
  and coalesce(ob.step, 'account_created') <> 'live'
  and t.lifecycle_stage not in ('suspended', 'churned')
  and coalesce(ob.updated_at, t.created_at) < now() - ${sql.raw(`interval '${STUCK_HOURS} hours'`)}`;

export async function listTenants(
  db: Database,
  opts: { q?: string; stage?: LifecycleStage; stuck?: boolean; cursor?: string; limit?: number },
): Promise<{ items: AdminTenantListItem[]; nextCursor?: string }> {
  const limit = opts.limit ?? 30;
  const cursor = decodeCursor(opts.cursor);
  const conds = [sql`true`];
  if (opts.stage) conds.push(sql`t.lifecycle_stage = ${opts.stage}`);
  if (opts.stuck) conds.push(sql`(${STUCK_SQL})`);
  const q = opts.q?.trim();
  if (q) {
    const like = `%${escapeLike(q)}%`;
    const phone = normalizePhone(q);
    conds.push(sql`(t.name ilike ${like} or t.slug ilike ${like}${
      phone
        ? sql` or t.phone = ${phone} or exists (select 1 from memberships m join users u on u.id = m.user_id
                where m.tenant_id = t.id and m.role = 'owner' and u.phone = ${phone})`
        : sql``
    })`);
  }
  if (cursor) conds.push(cursorWhere(sql`t.created_at`, sql`t.id`, cursor));

  const list = await rows<ListRow>(
    db,
    sql`select t.id, t.name, t.slug, t.lifecycle_stage, t.plan_code, t.suspension_reason, t.ordering_enabled, t.is_demo,
               t.trial_ends_at, t.live_at, t.created_at, t.wa_mode, t.wa_code, b.city, b.district,
               t.legal_entity_kind, t.legal_name, t.tax_no, t.phone, t.email, t.address, t.mersis_no, t.kep_address,
               t.professional_chamber,
               -- E-posta alan sahip (en eski etkin, e-postalı) doğrulamadı ama doğrulama e-postası gerçekten gitti
               coalesce((select u.email_verified_at is null and exists (
                           select 1 from email_messages e
                            where e.user_id = u.id and e.status = 'sent' and e.purpose in ('account_welcome', 'email_verify'))
                  from memberships m join users u on u.id = m.user_id
                 where m.tenant_id = t.id and m.role = 'owner' and m.disabled_at is null and u.disabled_at is null and u.email is not null
                 order by m.created_at, m.id limit 1), false) as email_unverified,
               (select bb.address_line from branches bb where bb.tenant_id = t.id
                 order by bb.is_default desc, bb.created_at limit 1) as branch_address,
               coalesce(ob.step, 'account_created') as onboarding_step,
               coalesce(ob.updated_at, t.created_at) as onboarding_step_at,
               (select max(o.placed_at) from orders o where o.tenant_id = t.id and o.test_kind is null) as last_order_at,
               (select max(u.last_login_at) from memberships m join users u on u.id = m.user_id
                 where m.tenant_id = t.id and m.disabled_at is null) as last_login_at,
               (select count(*)::int from orders o
                 where o.tenant_id = t.id and o.test_kind is null and o.status <> 'awaiting_customer'
                   and o.placed_at >= now() - interval '7 days') as orders_7d,
               (select case when bool_or(w.status = 'error') then 'error'
                            when bool_or(w.status = 'disconnected') then 'disconnected'
                            when bool_or(w.status = 'connected') then 'connected' end
                  from wa_accounts w where w.tenant_id = t.id) as wa_status
          from tenants t
          left join tenant_onboarding ob on ob.tenant_id = t.id
          left join lateral (select city, district from branches where tenant_id = t.id order by created_at limit 1) b on true
         where ${sql.join(conds, sql` and `)}
         order by date_trunc('milliseconds', t.created_at) desc, t.id desc
         limit ${limit + 1}`,
  );

  const now = Date.now();
  const mapped: AdminTenantListItem[] = list.map((r) => {
    const step = r.onboarding_step || 'account_created';
    const stepAt = iso(r.onboarding_step_at);
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      lifecycleStage: r.lifecycle_stage,
      planCode: r.plan_code,
      suspensionReason: r.suspension_reason,
      orderingEnabled: r.ordering_enabled,
      isDemo: r.is_demo,
      city: r.city,
      district: r.district,
      trialEndsAt: isoOrNull(r.trial_ends_at),
      liveAt: isoOrNull(r.live_at),
      createdAt: iso(r.created_at),
      lastOrderAt: isoOrNull(r.last_order_at),
      orders7d: Number(r.orders_7d ?? 0),
      waStatus: r.wa_status,
      waMode: r.wa_mode,
      waCode: r.wa_code,
      onboardingStep: step,
      onboardingStepAt: stepAt,
      onboardingStuck:
        r.live_at == null &&
        step !== 'live' &&
        r.lifecycle_stage !== 'suspended' &&
        r.lifecycle_stage !== 'churned' &&
        now - Date.parse(stepAt) > STUCK_HOURS * 3600_000,
      // Son hareket: sipariş ya da panel girişi — hangisi yeniyse
      lastActivityAt: latestIso(r.last_order_at, r.last_login_at),
      emailUnverified: r.email_unverified,
      // Künye işareti (00 §9 "İşletme künyesi"): onboarding ve panelle aynı kural
      imprintIncomplete:
        tenantImprintMissing(
          {
            legalEntityKind: r.legal_entity_kind,
            legalName: r.legal_name,
            taxNo: r.tax_no,
            phone: r.phone,
            email: r.email,
            address: r.address,
            mersisNo: r.mersis_no,
            professionalChamber: r.professional_chamber,
          },
          r.branch_address,
        ).length > 0,
    };
  });
  return paginate(mapped, limit, (t) => ({ at: t.createdAt, id: t.id }));
}

export async function listTenantOrders(
  db: Database,
  tenantId: string,
  opts: { cursor?: string; limit?: number; status?: OrderRow['status'] },
): Promise<{ items: AdminOrderRow[]; nextCursor?: string }> {
  const limit = opts.limit ?? 30;
  const cursor = decodeCursor(opts.cursor);
  const conds = [eq(orders.tenantId, tenantId)];
  if (opts.status) conds.push(eq(orders.status, opts.status));
  if (cursor) conds.push(cursorWhere(orders.placedAt, orders.id, cursor));
  const list = await db
    .select()
    .from(orders)
    .where(and(...conds))
    .orderBy(...cursorOrder(orders.placedAt, orders.id))
    .limit(limit + 1);
  return paginate(list.map(toAdminOrderRow), limit, (o) => ({ at: o.placedAt, id: o.id }));
}

export async function loadNotes(db: Database, tenantId: string, limit = 100): Promise<AdminNote[]> {
  const list = await db
    .select({
      id: adminNotes.id,
      tenantId: adminNotes.tenantId,
      body: adminNotes.body,
      tags: adminNotes.tags,
      authorUserId: adminNotes.authorUserId,
      authorName: users.name,
      createdAt: adminNotes.createdAt,
    })
    .from(adminNotes)
    .leftJoin(users, eq(users.id, adminNotes.authorUserId))
    .where(eq(adminNotes.tenantId, tenantId))
    .orderBy(desc(adminNotes.createdAt), desc(adminNotes.id))
    .limit(limit);
  return list.map((n) => ({ ...n, authorName: n.authorName ?? null, createdAt: iso(n.createdAt) }));
}

/** Rolün bu aşamadan yapabileceği geçişler (arayüz için; karar yine API'de). */
export function allowedTransitions(
  role: PlatformRole | null,
  from: LifecycleStage,
  suspensionReason: SuspensionReason | null,
): LifecycleStage[] {
  return LIFECYCLE_STAGES.filter((to) => {
    if (!LIFECYCLE_TRANSITIONS[from].includes(to)) return false;
    const perm = lifecycleTransitionPermission(from, to);
    if (!adminCan(role, perm)) return false;
    // F yalnız ödeme kaynaklı askıyı kaldırır
    if (perm === 'tenants:unsuspend' && role === 'finance' && suspensionReason !== 'payment') return false;
    return true;
  });
}

/** `appBaseUrl`: QR kısa bağlantısının kökü (APP_BASE_URL; /q/<kod>, 00 §12a madde 11). */
export async function loadTenantDetail(
  db: Database,
  tenantId: string,
  viewerRole: PlatformRole | null,
  config: Pick<Config, 'APP_BASE_URL' | 'TENANT_DELETION_ENABLED'>,
): Promise<AdminTenantDetail | null> {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t) return null;
  const now = new Date();

  const sub = await currentSubscription(db, tenantId);

  const branchRows = await db.select().from(branches).where(eq(branches.tenantId, tenantId)).orderBy(asc(branches.createdAt));
  const schedules = await loadSchedules(db, branchRows, now);

  const memberRows = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      emailSetByTenantId: users.emailSetByTenantId,
      phone: users.phone,
      role: memberships.role,
      branchId: memberships.branchId,
      lastLoginAt: users.lastLoginAt,
      disabledAt: memberships.disabledAt,
      invitePendingAt: memberships.invitePendingAt,
      userDisabledAt: users.disabledAt,
      totp: users.totpSecretEnc,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.tenantId, tenantId))
    .orderBy(asc(memberships.createdAt));

  const recent = await db
    .select()
    .from(orders)
    .where(eq(orders.tenantId, tenantId))
    .orderBy(desc(orders.placedAt), desc(orders.id))
    .limit(20);

  const [stats] = await rows<{
    orders_total: number;
    orders_7d: number;
    last_order_at: string | null;
    delivered_30d: number;
    revenue_30d: number;
    missed_30d: number;
  }>(
    db,
    sql`select count(*) filter (where status <> 'awaiting_customer')::int as orders_total,
               count(*) filter (where status <> 'awaiting_customer' and placed_at >= now() - interval '7 days')::int as orders_7d,
               max(placed_at) as last_order_at,
               count(*) filter (where status = 'delivered' and placed_at >= now() - interval '30 days')::int as delivered_30d,
               coalesce(sum(total_kurus) filter (where status = 'delivered' and placed_at >= now() - interval '30 days'), 0)::int as revenue_30d,
               count(*) filter (where status = 'cancelled' and cancel_reason = 'tenant_no_response'
                                  and placed_at >= now() - interval '30 days')::int as missed_30d
          from orders where tenant_id = ${tenantId} and test_kind is null`,
  );

  const impersonator = alias(users, 'impersonator');
  const imps = await db
    .select({ sessionId: sessions.id, impersonatorName: impersonator.name, expiresAt: sessions.expiresAt })
    .from(sessions)
    .leftJoin(impersonator, eq(impersonator.id, sessions.impersonatorUserId))
    .where(and(eq(sessions.tenantId, tenantId), eq(sessions.kind, 'impersonation'), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.createdAt));

  // Ortak numaranın #KOD'lu wa.me bağlantısı (geçiş; satırın gösterim numarası = platform numarası). QR bunu değil
  // QR kısa bağlantısını (qrUrl, /q/<kod>) kodlar (O4).
  const [sharedAcc] =
    t.waMode === 'shared'
      ? await db
          .select({ displayPhone: waAccounts.displayPhone })
          .from(waAccounts)
          .where(and(eq(waAccounts.tenantId, tenantId), eq(waAccounts.provider, 'shared')))
          .limit(1)
      : [];

  // DPA kabul durumu (00 §9): yalnız bu işletmenin satırları; IP/tarayıcı yanıtta yok
  const dpa = await loadDpaStatus(db, tenantId);

  // Hesap e-postaları: işletmenin satırları + bu işletmenin üyelerine ait işletmesiz satırlar (parola sıfırlama)
  const memberIds = memberRows.map((m) => m.userId);
  const emails = await db
    .select()
    .from(emailMessages)
    .where(
      or(eq(emailMessages.tenantId, tenantId), memberIds.length ? and(isNull(emailMessages.tenantId), inArray(emailMessages.userId, memberIds)) : undefined),
    )
    .orderBy(desc(emailMessages.createdAt), desc(emailMessages.id))
    .limit(20);
  const owner = await primaryOwner(db, tenantId);

  return {
    tenant: {
      id: t.id,
      name: t.name,
      slug: t.slug,
      legalName: t.legalName ?? null,
      taxNo: t.taxNo ?? null,
      taxOffice: t.taxOffice ?? null,
      phone: t.phone ?? null,
      email: t.email ?? null,
      address: t.address ?? null,
      legalEntityKind: t.legalEntityKind ?? null,
      mersisNo: t.mersisNo ?? null,
      kepAddress: t.kepAddress ?? null,
      professionalChamber: t.professionalChamber ?? null,
      codeOfConductUrl: t.codeOfConductUrl ?? null,
      etbisVerificationId: t.etbisVerificationId ?? null,
      foodRegistrationNo: t.foodRegistrationNo ?? null,
      imprintMissing: imprintMissing(t, (branchRows.find((b) => b.isDefault) ?? branchRows[0])?.addressLine ?? null),
      lifecycleStage: t.lifecycleStage,
      suspensionReason: t.suspensionReason ?? null,
      orderingEnabled: t.orderingEnabled,
      smsFallbackEnabled: t.smsFallbackEnabled,
      botEnabled: t.botEnabled,
      planCode: t.planCode,
      trialEndsAt: isoOrNull(t.trialEndsAt),
      liveAt: isoOrNull(t.liveAt),
      webLiveAt: isoOrNull(t.webLiveAt),
      isDemo: t.isDemo,
      waMode: t.waMode,
      waCode: t.waCode ?? null,
      sharedWaLink: sharedAcc?.displayPhone && t.waCode ? sharedWaLink(sharedAcc.displayPhone, t.name, t.waCode) : null,
      qrUrl: t.waCode ? qrLinkUrl(config.APP_BASE_URL, t.waCode) : null,
      createdAt: iso(t.createdAt),
      updatedAt: iso(t.updatedAt),
    },
    subscription: sub
      ? {
          id: sub.id,
          planCode: sub.planCode,
          status: sub.status,
          trialEndsAt: isoOrNull(sub.trialEndsAt),
          currentPeriodEnd: isoOrNull(sub.currentPeriodEnd),
          founderDiscountBp: sub.founderDiscountBp ?? null,
          billingPeriod: sub.billingPeriod ?? null,
          cancelRequestedAt: isoOrNull(sub.cancelRequestedAt),
          cancelAt: isoOrNull(sub.cancelAt),
          cancelReason: sub.cancelReason ?? null,
          notes: sub.notes ?? null,
          updatedAt: iso(sub.updatedAt),
        }
      : null,
    billing: await loadBilling(db, tenantId),
    dataDeletion: {
      at: isoOrNull(t.dataDeletionAt),
      postponed: t.dataDeletionPostponedAt !== null,
      deletedAt: isoOrNull(t.dataDeletedAt),
      enabled: config.TENANT_DELETION_ENABLED,
    },
    branches: branchRows.map((b) => {
      const st = stateOf(schedules.get(b.id), now);
      return {
        id: b.id,
        name: b.name,
        city: b.city,
        district: b.district,
        neighborhood: b.neighborhood ?? null,
        phone: b.phone ?? null,
        orderingState: st.state,
        isOpenBySchedule: st.isOpenBySchedule,
        pausedUntil: isoOrNull(b.pausedUntil && b.pausedUntil > now ? b.pausedUntil : null),
        busyExtraMinutes: effectiveBusyMinutes(b, now),
        acceptsDelivery: b.acceptsDelivery,
        acceptsPickup: b.acceptsPickup,
      };
    }),
    members: memberRows.map((m) => ({
      userId: m.userId,
      name: m.name,
      email: m.email ?? null,
      // İşletmenin yazdığı adres kişiyi kanıtlamaz: destek ekibi kişinin kendi adresini ekleyebilsin (00 §4)
      emailVerified: m.emailVerifiedAt != null && m.emailSetByTenantId == null,
      phone: m.phone ? formatPhone(m.phone) : null,
      role: m.role,
      branchId: m.branchId ?? null,
      lastLoginAt: isoOrNull(m.lastLoginAt),
      disabled: Boolean(m.disabledAt || m.userDisabledAt),
      invitePending: invitePending(m),
      hasTotp: Boolean(m.totp),
    })),
    waAccounts: await loadWaHealth(db, { tenantId, now }),
    recentOrders: recent.map(toAdminOrderRow),
    stats: {
      ordersTotal: Number(stats?.orders_total ?? 0),
      orders7d: Number(stats?.orders_7d ?? 0),
      lastOrderAt: isoOrNull(stats?.last_order_at ?? null),
      delivered30d: Number(stats?.delivered_30d ?? 0),
      revenue30dKurus: Number(stats?.revenue_30d ?? 0),
      missed30d: Number(stats?.missed_30d ?? 0),
    },
    notes: await loadNotes(db, tenantId, 20),
    activeImpersonations: imps.map((i) => ({ sessionId: i.sessionId, impersonatorName: i.impersonatorName ?? null, expiresAt: iso(i.expiresAt) })),
    allowedLifecycleTransitions: allowedTransitions(viewerRole, t.lifecycleStage, t.suspensionReason ?? null),
    dpa,
    emailVerified: owner?.emailVerifiedAt != null,
    emails: emails.map((e) => ({
      id: e.id,
      purpose: e.purpose,
      status: e.status,
      errorCode: e.lastErrorCode ?? null,
      attempts: e.attempts,
      createdAt: iso(e.createdAt),
      sentAt: isoOrNull(e.sentAt),
    })),
  };
}

/** Bekleyen paket talebi ve ödeme kayıtları (geri alınanlar dahil, en yenisi üstte). */
async function loadBilling(db: Database, tenantId: string): Promise<AdminTenantDetail['billing']> {
  const [req] = await db
    .select({ r: subscriptionRequests, name: users.name })
    .from(subscriptionRequests)
    .leftJoin(users, eq(users.id, subscriptionRequests.userId))
    .where(and(eq(subscriptionRequests.tenantId, tenantId), eq(subscriptionRequests.status, 'pending')))
    .limit(1);
  const list = await db
    .select({ p: subscriptionPayments, name: users.name })
    .from(subscriptionPayments)
    .leftJoin(users, eq(users.id, subscriptionPayments.recordedByUserId))
    .where(eq(subscriptionPayments.tenantId, tenantId))
    .orderBy(desc(subscriptionPayments.periodEnd), desc(subscriptionPayments.createdAt))
    .limit(50);
  const latest = list.find((x) => !x.p.voidedAt)?.p.id;
  return {
    pendingRequest: req
      ? {
          id: req.r.id,
          planCode: req.r.planCode,
          billingPeriod: req.r.billingPeriod,
          netKurus: req.r.netKurus,
          grossKurus: req.r.grossKurus,
          documentVersion: req.r.documentVersion,
          requestedByName: req.name ?? null,
          createdAt: iso(req.r.createdAt),
        }
      : null,
    payments: list.map(({ p, name }) => ({
      id: p.id,
      planCode: p.planCode,
      billingPeriod: p.billingPeriod,
      amountKurus: p.amountKurus,
      method: p.method,
      paidAt: iso(p.paidAt),
      periodStart: iso(p.periodStart),
      periodEnd: iso(p.periodEnd),
      invoiceNo: p.invoiceNo ?? null,
      recordedByName: name ?? null,
      voidedAt: isoOrNull(p.voidedAt),
      voidReason: p.voidReason ?? null,
      canVoid: p.id === latest,
    })),
  };
}

/** Ödenmiş dönemin sonu. İptal edilmiş (kapanmış) aboneliğin dönemi sayılmaz: geri dönen işletmenin denemesi "ödeme gecikmesi" sanılırdı. */
export const livePeriodEnd = (sub: Pick<typeof subscriptions.$inferSelect, 'status' | 'currentPeriodEnd'> | undefined): Date | null =>
  sub && sub.status !== 'cancelled' ? (sub.currentPeriodEnd ?? null) : null;

/** Güncel abonelik satırı: iptal edilmemiş olan, yoksa en yenisi. */
export async function currentSubscription(tx: Database, tenantId: string) {
  const [sub] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.tenantId, tenantId))
    .orderBy(sql`case when ${subscriptions.status} = 'cancelled' then 1 else 0 end`, desc(subscriptions.createdAt))
    .limit(1);
  return sub;
}
