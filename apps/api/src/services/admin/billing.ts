// Abonelik takvimi ve elle tahsilat (00 §9 kanonik takvim; 05 A-08; 08 §6.3).
//
//   recordPayment(…)          yönetici alınan ödemeyi kaydeder: paket, dönem sonu ve aşama AYNI transaction'da ilerler
//   voidPayment(…)            hatalı kaydı geri alır (yalnız son geçerli kayıt): işletme kayıttan önceki hâline döner
//   runSubscriptionWatch(…)   `cron.subscription_watch`: vadesi gelen iptaller, sonra ödeme gecikmesi basamakları
//
// Ödeme gecikmesi YALNIZ `current_period_end` dolu işletmede işler: dönemi hiç kaydedilmemiş, pilot ve denemedeki
// işletmeye dokunulmaz. Kararlar saf fonksiyonda (core/admin/lifecycle), burada satır kilidi altında uygulanır; iş
// ikinci kez koşarsa aynı gün yeni bir şey yapmaz.

import { localDateString, type LifecycleStage } from '@siparis/core';
import type { z } from 'zod';
import type { adminPaymentCreateSchema } from '@siparis/core/admin/contracts';
import { STAGE_TO_SUBSCRIPTION_STATUS, canTransitionLifecycle, cancellationDue, defaultCancelAt, dunningTarget, heldByAdmin } from '@siparis/core/admin/lifecycle';
import { subscriptionPayments, subscriptionRequests, subscriptions, tenants, type Database } from '@siparis/db';
import { and, desc, eq, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import { audit } from '../../lib/audit';
import { AppError, conflict, notFound } from '../../lib/errors';
import { enqueueEmail } from '../account-email/index';
import { lockTenant, pendingPlanRequest } from '../subscription/index';
import { syncDataDeletionDate } from './offboarding';
import { currentSubscription, livePeriodEnd } from './tenants';
import { adminAudit, type AdminActor } from './util';

/** `cron.subscription_watch` saati: `cron.trial_watch`'tan (04:00) sonra. */
export const SUBSCRIPTION_WATCH_AT = '04:15';

type PaymentInput = z.output<typeof adminPaymentCreateSchema>;

const issue = (path: string, message: string, code: string) => new AppError(400, code, message, { issues: [{ path, message }] });

/** Ödeme bu aşamadan hizmeti açar mı; açmazsa yöneticiye söylenecek sebep. */
function paymentProblem(t: Pick<typeof tenants.$inferSelect, 'lifecycleStage' | 'suspensionReason'>): string | null {
  if (t.lifecycleStage === 'churned') return 'Kapanmış işletmeye ödeme kaydedilemez. Önce işletmeyi kuruluma alın.';
  return heldByAdmin(t) ? 'İşletme ödeme dışı bir sebeple askıda. Önce askıyı kaldırın, sonra ödemeyi kaydedin.' : null;
}

export async function recordPayment(db: Database, actor: AdminActor, tenantId: string, input: PaymentInput, now: Date = new Date()): Promise<string> {
  const paidAt = new Date(input.paidAt);
  const periodStart = new Date(input.periodStart);
  const periodEnd = new Date(input.periodEnd);
  if (periodEnd <= periodStart) throw issue('/periodEnd', 'Dönem bitişi başlangıcından sonra olmalı.', 'invalid_period');
  if (periodEnd <= now) throw issue('/periodEnd', 'Dönem bitişi ileri bir tarih olmalı.', 'invalid_period');
  if (periodEnd.getTime() - periodStart.getTime() > 400 * 86_400_000) throw issue('/periodEnd', 'Bir ödeme en fazla 1 yıllık dönem için kaydedilir.', 'invalid_period');
  if (paidAt.getTime() > now.getTime() + 86_400_000) throw issue('/paidAt', 'Ödeme tarihi ileri bir gün olamaz.', 'invalid_paid_at');

  return db.transaction(async (tx) => {
    const t = await lockTenant(tx, tenantId);
    const problem = paymentProblem(t);
    if (problem) throw conflict('payment_not_allowed', problem);
    const sub = await currentSubscription(tx, t.id);
    if (sub?.cancelRequestedAt) throw conflict('cancellation_pending', 'İşletme iptal istemiş. Devam edecekse önce iptali geri alın.');
    if (sub?.currentPeriodEnd && periodEnd <= sub.currentPeriodEnd) {
      throw issue('/periodEnd', 'Bu dönem zaten ödenmiş görünüyor: yeni dönem bitişi şimdikinden ileri olmalı.', 'period_already_paid');
    }
    if (input.invoiceNo) {
      const [dup] = await tx
        .select({ id: subscriptionPayments.id })
        .from(subscriptionPayments)
        .where(and(eq(subscriptionPayments.invoiceNo, input.invoiceNo), isNull(subscriptionPayments.voidedAt)))
        .limit(1);
      if (dup) throw issue('/invoiceNo', 'Bu fatura numarası başka bir ödemede kayıtlı.', 'invoice_taken');
    }
    const request = await pendingPlanRequest(tx, t.id);
    // Kapanmış aboneliğin satırı yeniden kullanılmaz; ödeme yeni satır açar
    const reused = sub && sub.status !== 'cancelled' ? sub : null;
    const [payment] = await tx
      .insert(subscriptionPayments)
      .values({
        tenantId: t.id,
        requestId: request?.id ?? null,
        planCode: input.planCode,
        billingPeriod: input.billingPeriod,
        amountKurus: input.amountKurus,
        method: input.method,
        paidAt,
        periodStart,
        periodEnd,
        invoiceNo: input.invoiceNo || null,
        previousPeriodEnd: sub?.currentPeriodEnd ?? null,
        previousState: {
          lifecycleStage: t.lifecycleStage,
          suspensionReason: t.suspensionReason ?? null,
          planCode: t.planCode,
          subscription: reused ? { status: reused.status, planCode: reused.planCode, billingPeriod: reused.billingPeriod ?? null } : null,
        },
        recordedByUserId: actor.userId,
        createdAt: now,
      })
      .returning({ id: subscriptionPayments.id });
    if (request) {
      await tx
        .update(subscriptionRequests)
        .set({ status: 'completed', resolvedAt: now, resolvedByUserId: actor.userId })
        .where(eq(subscriptionRequests.id, request.id));
    }

    // Yayına çıkmamış işletme kurulumda kalır, yayına çıkınca aktif olur (goLive). Kurulumda olup daha önce yayına çıkmış
    // işletme geri dönendir: yayın işi onu bir daha ele almaz, ödemeyle aktif olmazsa dönem takvimi hiç işlemezdi.
    const returning = t.lifecycleStage === 'onboarding' && t.webLiveAt !== null;
    const stage: LifecycleStage = returning || canTransitionLifecycle(t.lifecycleStage, 'active') ? 'active' : t.lifecycleStage;
    await tx
      .update(tenants)
      .set({ lifecycleStage: stage, suspensionReason: stage === 'active' ? null : t.suspensionReason, planCode: input.planCode, version: sql`${tenants.version} + 1` })
      .where(eq(tenants.id, t.id));
    const subValues = { planCode: input.planCode, billingPeriod: input.billingPeriod, status: 'active' as const, currentPeriodEnd: periodEnd };
    if (reused) {
      await tx.update(subscriptions).set({ ...subValues, version: sql`${subscriptions.version} + 1` }).where(eq(subscriptions.id, reused.id));
    } else {
      await tx.insert(subscriptions).values({ tenantId: t.id, ...subValues, trialEndsAt: t.trialEndsAt, founderDiscountBp: sub?.founderDiscountBp ?? null });
    }
    await syncDataDeletionDate(tx, t.id, now);
    await adminAudit(tx, actor, {
      tenantId: t.id,
      action: 'admin.payment_record',
      entityType: 'subscription_payment',
      entityId: payment!.id,
      data: {
        reason: input.reason,
        planCode: input.planCode,
        billingPeriod: input.billingPeriod,
        amountKurus: input.amountKurus,
        method: input.method,
        periodEnd: { from: sub?.currentPeriodEnd?.toISOString() ?? null, to: periodEnd.toISOString() },
        lifecycleStage: { from: t.lifecycleStage, to: stage },
      },
    });
    await enqueueEmail(tx, { purpose: 'invoice', tenantId: t.id, dedupeKey: `payment:${payment!.id}`, data: { paymentId: payment!.id } }, now);
    return payment!.id;
  });
}

/** Son geçerli ödeme kaydı (yalnız o geri alınabilir: ara kaydı almak dönem zincirini bozardı). */
export async function latestPayment(db: Database, tenantId: string) {
  const [p] = await db
    .select()
    .from(subscriptionPayments)
    .where(and(eq(subscriptionPayments.tenantId, tenantId), isNull(subscriptionPayments.voidedAt)))
    .orderBy(desc(subscriptionPayments.periodEnd), desc(subscriptionPayments.createdAt))
    .limit(1);
  return p ?? null;
}

/**
 * Hatalı kaydı geri alır: dönem sonu, aşama, askı sebebi, paket ve abonelik durumu kayıttan ÖNCEKİ hâline döner, kaydın
 * tamamladığı paket talebi yeniden bekler. Bu denetimli bir düzeltmedir, geçiş tablosuna girmez (active → trial orada yoktur);
 * yapılmasaydı denemedeki işletme dönemsiz ve süresiz `active` kalırdı.
 *
 * Kayıttan sonra araya giren karar ezilmez: aşama yalnız ödemenin açık tuttuğu `active`/`past_due`'da, paket yalnız
 * ödemenin yazdığı pakette geri döner.
 */
export async function voidPayment(db: Database, actor: AdminActor, tenantId: string, paymentId: string, reason: string, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const t = await lockTenant(tx, tenantId);
    const last = await latestPayment(tx, t.id);
    if (!last || last.id !== paymentId) {
      const [own] = await tx
        .select({ id: subscriptionPayments.id })
        .from(subscriptionPayments)
        .where(and(eq(subscriptionPayments.id, paymentId), eq(subscriptionPayments.tenantId, t.id)));
      if (!own) throw notFound('Ödeme kaydı bulunamadı.');
      throw conflict('not_latest_payment', 'Yalnız son ödeme kaydı geri alınabilir.');
    }
    await tx.update(subscriptionPayments).set({ voidedAt: now, voidedByUserId: actor.userId, voidReason: reason }).where(eq(subscriptionPayments.id, last.id));
    const sub = await currentSubscription(tx, t.id);
    const prev = last.previousState;
    const stage: LifecycleStage = prev && ['active', 'past_due'].includes(t.lifecycleStage) ? prev.lifecycleStage : t.lifecycleStage;
    const planBack = prev && t.planCode === last.planCode ? prev : null;
    if (prev && (stage !== t.lifecycleStage || planBack)) {
      await tx
        .update(tenants)
        .set({
          lifecycleStage: stage,
          suspensionReason: stage === t.lifecycleStage ? t.suspensionReason : stage === 'suspended' ? prev.suspensionReason : null,
          planCode: planBack?.planCode ?? t.planCode,
          version: sql`${tenants.version} + 1`,
        })
        .where(eq(tenants.id, t.id));
    }
    if (sub) {
      const before = prev?.subscription ?? null;
      // Kapanış günü geri alınan dönemin sonuysa yeniden hesaplanır; yöneticinin yazdığı özel güne dokunulmaz
      const cancelMoves = stage !== 'churned' && sub.cancelRequestedAt !== null && sub.cancelAt?.getTime() === last.periodEnd.getTime();
      await tx
        .update(subscriptions)
        .set({
          currentPeriodEnd: last.previousPeriodEnd,
          ...(cancelMoves ? { cancelAt: defaultCancelAt({ currentPeriodEnd: last.previousPeriodEnd, trialEndsAt: t.trialEndsAt }, now) } : {}),
          ...(prev && stage === prev.lifecycleStage ? { status: before?.status ?? STAGE_TO_SUBSCRIPTION_STATUS[stage] ?? 'trialing' } : {}),
          ...(planBack ? { planCode: before?.planCode ?? planBack.planCode, billingPeriod: before?.billingPeriod ?? null } : {}),
          version: sql`${subscriptions.version} + 1`,
        })
        .where(eq(subscriptions.id, sub.id));
    }
    // İşletmenin talebi hâlâ geçerlidir: ödemesi beklenir. Araya yeni talep ya da iptal girdiyse eskisi canlanmaz.
    const reopenRequest = last.requestId !== null && !sub?.cancelRequestedAt && stage !== 'churned' && !(await pendingPlanRequest(tx, t.id));
    if (reopenRequest) {
      await tx
        .update(subscriptionRequests)
        .set({ status: 'pending', resolvedAt: null, resolvedByUserId: null })
        .where(and(eq(subscriptionRequests.id, last.requestId!), eq(subscriptionRequests.tenantId, t.id), eq(subscriptionRequests.status, 'completed')));
    }
    await syncDataDeletionDate(tx, t.id, now);
    await adminAudit(tx, actor, {
      tenantId: t.id,
      action: 'admin.payment_void',
      entityType: 'subscription_payment',
      entityId: last.id,
      data: {
        reason,
        amountKurus: last.amountKurus,
        periodEnd: { from: last.periodEnd.toISOString(), to: last.previousPeriodEnd?.toISOString() ?? null },
        lifecycleStage: { from: t.lifecycleStage, to: stage },
        planCode: { from: t.planCode, to: planBack?.planCode ?? t.planCode },
        requestReopened: reopenRequest,
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Günlük iş

export interface SubscriptionWatchResult {
  churned: string[];
  pastDue: string[];
  readOnly: string[];
  suspended: string[];
}

/** Aşamayı ve abonelik durumunu birlikte değiştirir; aktör sistemdir. */
async function applyStage(tx: Database, t: typeof tenants.$inferSelect, to: LifecycleStage, now: Date, action: string, data: Record<string, unknown>): Promise<void> {
  const sub = await currentSubscription(tx, t.id);
  await tx
    .update(tenants)
    .set({ lifecycleStage: to, suspensionReason: to === 'suspended' ? 'payment' : null, version: sql`${tenants.version} + 1` })
    .where(eq(tenants.id, t.id));
  const status = STAGE_TO_SUBSCRIPTION_STATUS[to];
  if (sub && status && sub.status !== status) {
    await tx.update(subscriptions).set({ status, version: sql`${subscriptions.version} + 1` }).where(eq(subscriptions.id, sub.id));
  }
  await syncDataDeletionDate(tx, t.id, now, { closing: to === 'churned' });
  await audit(tx, { tenantId: t.id, action, entityType: 'tenant', entityId: t.id, data: { actorType: 'system', from: t.lifecycleStage, to, ...data } });
}

export async function runSubscriptionWatch(db: Database, now: Date = new Date()): Promise<SubscriptionWatchResult> {
  const out: SubscriptionWatchResult = { churned: [], pastDue: [], readOnly: [], suspended: [] };

  const cancelled = await db
    .select({ tenantId: subscriptions.tenantId })
    .from(subscriptions)
    .innerJoin(tenants, eq(tenants.id, subscriptions.tenantId))
    .where(and(isNotNull(subscriptions.cancelAt), lte(subscriptions.cancelAt, now), ne(subscriptions.status, 'cancelled'), ne(tenants.lifecycleStage, 'churned')));
  for (const { tenantId } of cancelled) {
    const done = await db.transaction(async (tx) => {
      const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
      if (!t) return false;
      const sub = await currentSubscription(tx, t.id);
      if (!cancellationDue({ lifecycleStage: t.lifecycleStage, suspensionReason: t.suspensionReason ?? null, cancelAt: sub?.cancelAt ?? null }, now)) return false;
      await applyStage(tx, t, 'churned', now, 'tenant.cancelled', { cancelAt: sub!.cancelAt!.toISOString() });
      return true;
    });
    if (done) out.churned.push(tenantId);
  }

  const overdue = await db
    .select({ tenantId: tenants.id })
    .from(subscriptions)
    .innerJoin(tenants, eq(tenants.id, subscriptions.tenantId))
    .where(
      and(
        isNotNull(subscriptions.currentPeriodEnd),
        lte(subscriptions.currentPeriodEnd, now),
        ne(subscriptions.status, 'cancelled'),
        inArray(tenants.lifecycleStage, ['active', 'past_due', 'read_only']),
        eq(tenants.isDemo, false),
      ),
    );
  for (const { tenantId } of overdue) {
    const to = await db.transaction(async (tx) => {
      const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
      if (!t || t.isDemo) return null;
      const sub = await currentSubscription(tx, t.id);
      const target = dunningTarget({ lifecycleStage: t.lifecycleStage, suspensionReason: t.suspensionReason ?? null, currentPeriodEnd: livePeriodEnd(sub), now });
      const periodEnd = livePeriodEnd(sub);
      if (!target || !periodEnd) return null;
      await applyStage(tx, t, target, now, 'tenant.payment_overdue', { currentPeriodEnd: periodEnd.toISOString() });
      await enqueueEmail(
        tx,
        {
          purpose: 'payment_overdue',
          tenantId: t.id,
          dedupeKey: `payment_overdue:${t.id}:${localDateString(periodEnd)}:${target}`,
          data: { stage: target, periodEnd: periodEnd.toISOString() },
        },
        now,
      );
      return target;
    });
    if (to === 'past_due') out.pastDue.push(tenantId);
    else if (to === 'read_only') out.readOnly.push(tenantId);
    else if (to === 'suspended') out.suspended.push(tenantId);
  }
  return out;
}

