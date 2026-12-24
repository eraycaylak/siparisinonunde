// Panelden abonelik (04 §7.13; 00 §9; 08 §6): işletme sahibi paketini seçer, vazgeçer, aboneliğini iptal eder.
//
// Paket talebi `plan_code`'u DEĞİŞTİRMEZ ve ücret doğurmaz: tahsilat elledir, paketi ve dönemi yöneticinin kaydettiği
// ödeme başlatır (services/admin/billing.ts). Fiyat yalnız burada hesaplanır ve talebe KOPYALANIR. Kart bilgisi yoktur.
// Tenant yalıtımı: her sorgu çağıranın verdiği `tenantId` ile sınırlıdır; kimlik gövdeden gelmez.

import { LEGAL_DOCUMENT_VERSION, RENEWAL_RULES, SELECTABLE_PLANS, planPrice, type PanelSubscription, type PlanRequestInput } from '@siparis/core';
import { CANCELLABLE_STAGES, DATA_EXPORT_WINDOW_DAYS, STAGE_TO_SUBSCRIPTION_STATUS, defaultCancelAt, heldByAdmin } from '@siparis/core/admin/lifecycle';
import { subscriptionPayments, subscriptionRequests, subscriptions, tenants, type Database } from '@siparis/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { channelDelivers, type Config } from '../../config';
import { audit, type AuditEntry } from '../../lib/audit';
import { AppError, conflict, notFound } from '../../lib/errors';
import { smsQuotaForTenant, smsUsageThisMonth } from '../../sms/quota';
import { enqueueEmail } from '../account-email/index';
import { currentSubscription } from '../admin/tenants';
import { legalTextDigest } from '../orders/legal-gate';

type TenantRow = typeof tenants.$inferSelect;
type SubscriptionRow = typeof subscriptions.$inferSelect;
export type Actor = Pick<AuditEntry, 'actorUserId' | 'impersonatorUserId' | 'ip'>;

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export async function pendingPlanRequest(db: Database, tenantId: string) {
  const [r] = await db
    .select()
    .from(subscriptionRequests)
    .where(and(eq(subscriptionRequests.tenantId, tenantId), eq(subscriptionRequests.status, 'pending')))
    .limit(1);
  return r ?? null;
}

const cancelProblem = (t: TenantRow, sub: SubscriptionRow | undefined): string | null => {
  if (sub?.cancelRequestedAt && t.lifecycleStage !== 'churned') return 'İptal talebiniz zaten alındı.';
  return CANCELLABLE_STAGES.includes(t.lifecycleStage) && !heldByAdmin(t) ? null : 'Bu aşamada iptal edilecek bir aboneliğiniz yok. Sorunuz varsa bize yazın.';
};

export async function loadPanelSubscription(db: Database, config: Config, tenantId: string, opts: { canAct: boolean; now?: Date }): Promise<PanelSubscription> {
  const now = opts.now ?? new Date();
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('İşletme bulunamadı.');
  const sub = await currentSubscription(db, tenantId);
  const request = await pendingPlanRequest(db, tenantId);
  const payments = await db
    .select()
    .from(subscriptionPayments)
    .where(and(eq(subscriptionPayments.tenantId, tenantId), isNull(subscriptionPayments.voidedAt)))
    .orderBy(desc(subscriptionPayments.paidAt), desc(subscriptionPayments.id))
    .limit(24);
  const smsOn = channelDelivers(config, 'sms') && t.smsFallbackEnabled;
  return {
    lifecycleStage: t.lifecycleStage,
    suspensionReason: t.suspensionReason ?? null,
    planCode: t.planCode,
    billingPeriod: sub?.billingPeriod ?? null,
    trialEndsAt: iso(t.trialEndsAt),
    currentPeriodEnd: iso(sub?.currentPeriodEnd),
    cancelRequestedAt: iso(sub?.cancelRequestedAt),
    cancelAt: iso(sub?.cancelAt),
    dataDeletionAt: iso(t.dataDeletionAt),
    sms: smsOn ? { used: await smsUsageThisMonth(db, tenantId, now), quota: await smsQuotaForTenant(db, tenantId) } : null,
    plans: SELECTABLE_PLANS.map((code) => ({
      code,
      monthly: planPrice(code, 'monthly', sub?.founderDiscountBp),
      yearly: planPrice(code, 'yearly', sub?.founderDiscountBp),
    })),
    documentVersion: LEGAL_DOCUMENT_VERSION,
    pendingRequest: request
      ? {
          id: request.id,
          planCode: request.planCode,
          billingPeriod: request.billingPeriod,
          netKurus: request.netKurus,
          grossKurus: request.grossKurus,
          createdAt: request.createdAt.toISOString(),
        }
      : null,
    payments: payments.map((p) => ({
      id: p.id,
      paidAt: p.paidAt.toISOString(),
      amountKurus: p.amountKurus,
      planCode: p.planCode,
      periodStart: p.periodStart.toISOString(),
      periodEnd: p.periodEnd.toISOString(),
      invoiceNo: p.invoiceNo ?? null,
    })),
    canRequestPlan: opts.canAct && !heldByAdmin(t),
    canCancel: opts.canAct && cancelProblem(t, sub) === null,
    canUndoCancel: opts.canAct && Boolean(sub?.cancelRequestedAt) && t.lifecycleStage !== 'churned',
  };
}

/** İşletme satırını kilitler: aynı işletmenin abonelik işlemleri (panel, yönetici, günlük iş) sıraya girer. */
export async function lockTenant(tx: Database, tenantId: string): Promise<TenantRow> {
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
  if (!t || t.dataDeletedAt) throw notFound('İşletme bulunamadı.');
  return t;
}

export interface PlanRequestResult {
  requestId: string;
  tenantName: string;
  /** false: aynı talep zaten bekliyordu (çift dokunuş) */
  created: boolean;
}

export async function requestPlan(
  db: Database,
  ctx: Actor & { tenantId: string; userId: string; now?: Date },
  input: PlanRequestInput,
): Promise<PlanRequestResult> {
  const now = ctx.now ?? new Date();
  if (input.documentVersion !== LEGAL_DOCUMENT_VERSION) {
    throw conflict('legal_version_changed', 'Kullanım koşullarının yeni sürümü yayımlandı. Sayfayı yenileyip güncel metni okuyun.');
  }
  return db.transaction(async (tx) => {
    const t = await lockTenant(tx, ctx.tenantId);
    if (heldByAdmin(t)) throw conflict('subscription_suspended', 'Hesabınız ödeme dışında bir sebeple askıda. Paket seçmeden önce bize yazın.');
    const sub = await currentSubscription(tx, t.id);
    // Yeniden paket seçen sahip kalıyor demektir: bekleyen iptal de geri alınır (onay penceresi ve e-posta bunu yazar).
    // Durmasaydı ödeme kaydedilemez, iptal günü gelince hesap kapanırdı. Yukarıdaki kontroller geçmezse iptal durur.
    const cancelUndone = Boolean(sub?.cancelRequestedAt) && t.lifecycleStage !== 'churned';
    const price = planPrice(input.planCode, input.billingPeriod, sub?.founderDiscountBp);
    if (price.grossKurus !== input.shownGrossKurus) {
      throw conflict('price_changed', 'Fiyat güncellendi. Sayfayı yenileyip yeni tutarı görün.');
    }
    if (cancelUndone) await undoCancellation(tx, { tenantId: t.id, actor: ctx, via: 'plan_request' });
    const before = await pendingPlanRequest(tx, t.id);
    if (before && before.planCode === input.planCode && before.billingPeriod === input.billingPeriod && before.grossKurus === price.grossKurus) {
      return { requestId: before.id, tenantName: t.name, created: false };
    }
    if (before) await tx.update(subscriptionRequests).set({ status: 'replaced', resolvedAt: now }).where(eq(subscriptionRequests.id, before.id));
    const [row] = await tx
      .insert(subscriptionRequests)
      .values({
        tenantId: t.id,
        userId: ctx.userId,
        planCode: input.planCode,
        billingPeriod: input.billingPeriod,
        ...price,
        documentVersion: LEGAL_DOCUMENT_VERSION,
        textDigest: legalTextDigest(LEGAL_DOCUMENT_VERSION),
        renewalRule: RENEWAL_RULES[input.billingPeriod],
        ip: ctx.ip ?? null,
        createdAt: now,
      })
      .returning();
    await audit(tx, {
      tenantId: t.id,
      actorUserId: ctx.actorUserId,
      impersonatorUserId: ctx.impersonatorUserId,
      ip: ctx.ip,
      action: 'subscription.plan_request',
      entityType: 'subscription_request',
      entityId: row!.id,
      data: { planCode: input.planCode, billingPeriod: input.billingPeriod, grossKurus: price.grossKurus, documentVersion: LEGAL_DOCUMENT_VERSION },
    });
    // Seçilen paket, tutar ve yenileme kuralı yazılı olarak da gider (kullanım koşulları m.2)
    await enqueueEmail(tx, { purpose: 'plan_request', tenantId: t.id, dedupeKey: `plan_request:${row!.id}`, data: { requestId: row!.id, cancelUndone } }, now);
    return { requestId: row!.id, tenantName: t.name, created: true };
  });
}

/** Kapanan talep ya da iptal kaydı silmeyi serbest bırakabilir: veri en erken `from` + 30 gün silinir. Tarih yalnız ileri alınır. */
async function keepDataAtLeast30Days(tx: Database, t: TenantRow, from: Date): Promise<void> {
  const earliest = new Date(from.getTime() + DATA_EXPORT_WINDOW_DAYS * 86_400_000);
  if (t.dataDeletionAt && t.dataDeletionAt < earliest) await tx.update(tenants).set({ dataDeletionAt: earliest }).where(eq(tenants.id, t.id));
}

/** Bekleyen talebi kapatır: sahip vazgeçer ya da ödemesi gelmeyeceği anlaşılan talebi yönetici gerekçeyle kapatır. */
export async function withdrawPlanRequest(db: Database, ctx: Actor & { tenantId: string; via: 'panel' | 'admin'; reason?: string; now?: Date }): Promise<void> {
  const now = ctx.now ?? new Date();
  await db.transaction(async (tx) => {
    const t = await lockTenant(tx, ctx.tenantId);
    const [row] = await tx
      .update(subscriptionRequests)
      .set({ status: 'withdrawn', resolvedAt: now, resolvedByUserId: ctx.actorUserId ?? null })
      .where(and(eq(subscriptionRequests.tenantId, t.id), eq(subscriptionRequests.status, 'pending')))
      .returning({ id: subscriptionRequests.id });
    if (!row) throw conflict('no_pending_request', 'Bekleyen bir paket talebiniz yok.');
    // Talep silmeyi durduruyordu; kapanınca veri ertesi gün silinmesin
    await keepDataAtLeast30Days(tx, t, now);
    await audit(tx, {
      tenantId: t.id,
      ...pick(ctx),
      action: 'subscription.plan_request_withdraw',
      entityType: 'subscription_request',
      entityId: row.id,
      data: { via: ctx.via, ...(ctx.reason ? { reason: ctx.reason } : {}) },
    });
  });
}

const pick = (a: Actor): Actor => ({ actorUserId: a.actorUserId ?? null, impersonatorUserId: a.impersonatorUserId ?? null, ip: a.ip ?? null });

export interface ScheduleCancelInput {
  tenantId: string;
  actor: Actor;
  /** Kullanıcının yazdığı isteğe bağlı sebep ya da yöneticinin gerekçesi */
  reason?: string | null;
  /** Verilmezse ödenmiş dönemin, yoksa denemenin sonu; ikisi de geçtiyse hemen */
  cancelAt?: Date;
  via: 'panel' | 'admin';
  now?: Date;
}

/** Dönem sonunda iptal: hizmet `cancel_at`e kadar sürer; o gün günlük iş işletmeyi kapatır (services/admin/billing.ts). */
export async function scheduleCancellation(tx: Database, input: ScheduleCancelInput): Promise<Date> {
  const now = input.now ?? new Date();
  const t = await lockTenant(tx, input.tenantId);
  let sub = await currentSubscription(tx, t.id);
  const problem = cancelProblem(t, sub);
  if (problem) throw conflict(sub?.cancelRequestedAt ? 'already_cancelled' : 'not_cancellable', problem);
  if (!sub) {
    [sub] = await tx
      .insert(subscriptions)
      .values({ tenantId: t.id, planCode: t.planCode, status: STAGE_TO_SUBSCRIPTION_STATUS[t.lifecycleStage] ?? 'trialing', trialEndsAt: t.trialEndsAt })
      .returning();
  }
  const cancelAt = input.cancelAt ?? defaultCancelAt({ currentPeriodEnd: sub!.currentPeriodEnd, trialEndsAt: t.trialEndsAt }, now);
  await tx
    .update(subscriptions)
    .set({
      cancelRequestedAt: now,
      cancelAt,
      cancelReason: input.reason?.trim() || null,
      cancelRequestedByUserId: input.actor.actorUserId ?? null,
      version: sql`${subscriptions.version} + 1`,
    })
    .where(eq(subscriptions.id, sub!.id));
  // Ayrılan işletmenin bekleyen paket talebi hükümsüzdür
  await tx
    .update(subscriptionRequests)
    .set({ status: 'withdrawn', resolvedAt: now })
    .where(and(eq(subscriptionRequests.tenantId, t.id), eq(subscriptionRequests.status, 'pending')));
  // Hizmet `cancel_at`e kadar sürer; veri ondan önce ve kapanıştan sonraki 30 gün dolmadan silinmesin
  await keepDataAtLeast30Days(tx, t, cancelAt > now ? cancelAt : now);
  await audit(tx, {
    tenantId: t.id,
    ...pick(input.actor),
    action: 'subscription.cancel_request',
    entityType: 'subscription',
    entityId: sub!.id,
    data: { cancelAt: cancelAt.toISOString(), via: input.via, ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}) },
  });
  await enqueueEmail(
    tx,
    { purpose: 'subscription_cancel', tenantId: t.id, dedupeKey: `subscription_cancel:${sub!.id}:${now.getTime()}`, data: { requestedAt: now.toISOString() } },
    now,
  );
  return cancelAt;
}

export async function undoCancellation(tx: Database, input: { tenantId: string; actor: Actor; via: 'panel' | 'admin' | 'plan_request'; reason?: string }): Promise<void> {
  const t = await lockTenant(tx, input.tenantId);
  const sub = await currentSubscription(tx, t.id);
  if (!sub?.cancelRequestedAt) throw conflict('not_cancelled', 'Geri alınacak bir iptal talebi yok.');
  if (t.lifecycleStage === 'churned') throw new AppError(409, 'already_churned', 'Hesap kapandı; iptal geri alınamaz. Yeniden başlamak için destekle görüşün.');
  await tx
    .update(subscriptions)
    .set({ cancelRequestedAt: null, cancelAt: null, cancelReason: null, cancelRequestedByUserId: null, version: sql`${subscriptions.version} + 1` })
    .where(eq(subscriptions.id, sub.id));
  await audit(tx, {
    tenantId: t.id,
    ...pick(input.actor),
    action: 'subscription.cancel_undo',
    entityType: 'subscription',
    entityId: sub.id,
    data: { via: input.via, cancelAt: iso(sub.cancelAt), ...(input.reason ? { reason: input.reason } : {}) },
  });
}
