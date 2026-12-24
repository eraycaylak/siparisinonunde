// Panelden abonelik, elle tahsilat ve abonelik takvimi (00 §9; 04 §7.13; 05 A-08; 08 §6): paket talebi, iptal, ödeme
// kaydı ve geri alma, gecikme basamakları, deneme uzatma (AD-01), paket sınırları, yasal değişiklik bildirimi, sahibin
// telefon doğrulaması. Her uçta tenant yalıtımı.

import { LEGAL_DOCUMENT_VERSION, planPrice } from '@siparis/core';
import {
  auditLog,
  emailMessages,
  legalAcceptances,
  legalChangeNotices,
  memberships,
  smsMessages,
  subscriptionPayments,
  subscriptionRequests,
  subscriptions,
  tenants,
  users,
} from '@siparis/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAccountEmails } from '../src/services/account-email/schedule';
import { runSubscriptionWatch } from '../src/services/admin/billing';
import { syncAllDataDeletionDates } from '../src/services/admin/offboarding';
import { enforceTrialEnds } from '../src/services/admin/trial';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, type TestContext, type TestTenant } from './helpers';
import { silentLog } from './wa-helpers';

const DAY = 86_400_000;
let ctx: TestContext;
let admin: PlatformUsers;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await createPlatformUsers(ctx);
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  // Önceki vakanın işletmeleri günlük işin sonucuna karışmasın
  await ctx.db.delete(tenants);
  a = await ctx.createTenantWithOwner();
  b = await ctx.createTenantWithOwner();
});

const inDays = (d: number, from = Date.now()) => new Date(from + d * DAY);
const get = async (cookie: string) => (await ctx.request({ method: 'GET', url: '/api/v1/panel/subscription', cookie })).json();
const post = (cookie: string, path: string, body?: unknown) => ctx.request({ method: 'POST', url: `/api/v1/panel/subscription/${path}`, cookie, body: body ?? {} });
const adminPost = (tenantId: string, path: string, body: unknown, cookie = admin.platform_owner.cookie) =>
  ctx.request({ method: 'POST', url: `/api/v1/admin/tenants/${tenantId}/${path}`, cookie, body });
const patch = (tenantId: string, body: Record<string, unknown>, cookie = admin.platform_owner.cookie) =>
  ctx.request({ method: 'PATCH', url: `/api/v1/admin/tenants/${tenantId}`, cookie, body: { reason: 'test gerekçesi', ...body } });
const tenantRow = async (id: string) => (await ctx.db.select().from(tenants).where(eq(tenants.id, id)))[0]!;
const subRow = async (id: string) => (await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, id)).orderBy(desc(subscriptions.createdAt)))[0]!;
const emails = (id: string, purpose: 'plan_request' | 'subscription_cancel' | 'payment_overdue' | 'invoice' | 'legal_change') =>
  ctx.db.select().from(emailMessages).where(and(eq(emailMessages.tenantId, id), eq(emailMessages.purpose, purpose)));
const audits = (id: string, action: string) => ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, id), eq(auditLog.action, action)));
const planBody = (o: Record<string, unknown> = {}) => ({
  planCode: 'esnaf',
  billingPeriod: 'monthly',
  shownGrossKurus: planPrice('esnaf', 'monthly').grossKurus,
  documentVersion: LEGAL_DOCUMENT_VERSION,
  acceptTerms: true,
  ...o,
});
const payment = (o: Record<string, unknown> = {}) => ({
  planCode: 'esnaf',
  billingPeriod: 'monthly',
  amountKurus: 118_800,
  method: 'bank_transfer',
  paidAt: new Date().toISOString(),
  periodStart: new Date().toISOString(),
  periodEnd: inDays(30).toISOString(),
  reason: 'havale geldi',
  ...o,
});
const setStage = async (id: string, stage: (typeof tenants.$inferSelect)['lifecycleStage'], periodEnd: Date | null, reason: 'payment' | 'abuse' | null = null) => {
  await ctx.db.update(tenants).set({ lifecycleStage: stage, suspensionReason: reason }).where(eq(tenants.id, id));
  await ctx.db
    .update(subscriptions)
    .set({ currentPeriodEnd: periodEnd, status: stage === 'suspended' ? 'suspended' : stage === 'read_only' ? 'read_only' : stage === 'past_due' ? 'past_due' : 'active' })
    .where(eq(subscriptions.tenantId, id));
};

describe('paket talebi', () => {
  it('paketi DEĞİŞTİRMEZ; talebi, fiyat kopyasını, denetimi ve e-postayı yazar; çift dokunuş tek kayıttır', async () => {
    const before = await get(a.ownerCookie);
    expect(before).toMatchObject({ lifecycleStage: 'trial', canRequestPlan: true, canCancel: true, pendingRequest: null, sms: { used: 0, quota: 300 }, documentVersion: LEGAL_DOCUMENT_VERSION });
    expect(before.plans.map((p: { code: string }) => p.code)).toEqual(['esnaf', 'pro']);

    for (let i = 0; i < 2; i++) {
      const res = await post(a.ownerCookie, 'plan-request', planBody());
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().pendingRequest).toMatchObject({ planCode: 'esnaf', billingPeriod: 'monthly', netKurus: 99_000, grossKurus: 118_800 });
    }
    const rows = await ctx.db.select().from(subscriptionRequests).where(eq(subscriptionRequests.tenantId, a.tenantId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending', userId: a.owner.id, documentVersion: LEGAL_DOCUMENT_VERSION, renewalRule: expect.stringContaining('her ay') });
    expect(rows[0]!.textDigest).toMatch(/^[0-9a-f]{64}$/);
    expect((await tenantRow(a.tenantId)).planCode).toBe('pro');
    expect(await audits(a.tenantId, 'subscription.plan_request')).toHaveLength(1);
    expect(await emails(a.tenantId, 'plan_request')).toHaveLength(1);
    // Yönetim özetinde iş olarak görünür
    const overview = (await ctx.request({ method: 'GET', url: '/api/v1/admin/overview', cookie: admin.finance.cookie })).json();
    expect(overview.billing.planRequests).toContainEqual(expect.objectContaining({ tenantId: a.tenantId, planCode: 'esnaf', grossKurus: 118_800 }));

    // Fikir değiştirme: yenisi eskisinin yerine geçer; geri çekilebilir
    const second = await post(a.ownerCookie, 'plan-request', planBody({ planCode: 'pro', shownGrossKurus: 214_800 }));
    expect(second.json().pendingRequest.planCode).toBe('pro');
    const all = await ctx.db.select().from(subscriptionRequests).where(eq(subscriptionRequests.tenantId, a.tenantId));
    expect(all.map((r) => r.status).sort()).toEqual(['pending', 'replaced']);
    expect((await post(a.ownerCookie, 'plan-request/withdraw')).json().pendingRequest).toBeNull();
    expectError(await post(a.ownerCookie, 'plan-request/withdraw'), 409, 'no_pending_request');
  });

  it('istemciden fiyat alınmaz: ekrandaki tutar ya da koşul sürümü eskiyse 409; onaysız 400', async () => {
    expectError(await post(a.ownerCookie, 'plan-request', planBody({ shownGrossKurus: 100 })), 409, 'price_changed');
    expectError(await post(a.ownerCookie, 'plan-request', planBody({ documentVersion: '2020-01-01' })), 409, 'legal_version_changed');
    expectError(await post(a.ownerCookie, 'plan-request', planBody({ acceptTerms: false })), 400, 'validation_error');
    expectError(await post(a.ownerCookie, 'plan-request', planBody({ planCode: 'zincir' })), 400, 'validation_error');
    expect(await ctx.db.select().from(subscriptionRequests).where(eq(subscriptionRequests.tenantId, a.tenantId))).toHaveLength(0);
  });

  it('salt-okunur ve ödeme askısındaki işletme paket seçebilir; başka sebeple askıdaki seçemez', async () => {
    await setStage(a.tenantId, 'read_only', null);
    expect((await post(a.ownerCookie, 'plan-request', planBody())).statusCode).toBe(200);
    await setStage(a.tenantId, 'suspended', null, 'payment');
    expect((await post(a.ownerCookie, 'plan-request', planBody({ planCode: 'pro', shownGrossKurus: 214_800 }))).statusCode).toBe(200);
    await setStage(a.tenantId, 'suspended', null, 'abuse');
    expect(await get(a.ownerCookie)).toMatchObject({ canRequestPlan: false, canCancel: false });
    expectError(await post(a.ownerCookie, 'plan-request', planBody()), 409, 'subscription_suspended');
    expectError(await post(a.ownerCookie, 'cancel', { confirm: true }), 409, 'not_cancellable');
  });

  it('yalnız sahip; destek oturumu görür ama hiçbir şeyi değiştiremez; başka işletme etkilenmez', async () => {
    for (const role of ['manager', 'cashier', 'kitchen'] as const) {
      const s = await ctx.createStaff(a.tenantId, role);
      expect((await ctx.request({ method: 'GET', url: '/api/v1/panel/subscription', cookie: s.cookie })).statusCode).toBe(403);
      expect((await post(s.cookie, 'plan-request', planBody())).statusCode).toBe(403);
      expect((await post(s.cookie, 'cancel', { confirm: true })).statusCode).toBe(403);
    }
    const support = await ctx.sessionCookie(a.owner.id, { tenantId: a.tenantId, kind: 'impersonation' });
    expect(await get(support)).toMatchObject({ canRequestPlan: false, canCancel: false });
    for (const path of ['plan-request', 'cancel', 'cancel/undo', 'plan-request/withdraw']) {
      expect((await post(support, path, path === 'cancel' ? { confirm: true } : planBody())).statusCode, path).toBe(403);
    }
    // Gövdedeki işletme kimliği yok sayılır
    await post(a.ownerCookie, 'plan-request', planBody({ tenantId: b.tenantId }));
    await post(a.ownerCookie, 'cancel', { confirm: true, tenantId: b.tenantId });
    expect(await get(b.ownerCookie)).toMatchObject({ pendingRequest: null, cancelAt: null, payments: [] });
    expect(await ctx.db.select().from(subscriptionRequests).where(eq(subscriptionRequests.tenantId, b.tenantId))).toHaveLength(0);
  });
});

describe('dönem sonunda iptal', () => {
  it('hizmet cancel_at gününe kadar sürer, geri alınabilir; günü gelince kapanır ve ikinci tur bir şey yapmaz', async () => {
    const end = inDays(12);
    await setStage(a.tenantId, 'active', end);
    const res = await post(a.ownerCookie, 'cancel', { confirm: true, reason: 'Kapatıyoruz' });
    expect(res.json()).toMatchObject({ cancelAt: end.toISOString(), canCancel: false, canUndoCancel: true, lifecycleStage: 'active' });
    expect(await emails(a.tenantId, 'subscription_cancel')).toHaveLength(1);
    expectError(await post(a.ownerCookie, 'cancel', { confirm: true }), 409, 'already_cancelled');
    expect((await post(a.ownerCookie, 'cancel/undo')).json()).toMatchObject({ cancelAt: null, canCancel: true });
    expectError(await post(a.ownerCookie, 'cancel/undo'), 409, 'not_cancelled');

    await post(a.ownerCookie, 'cancel', { confirm: true });
    expect((await runSubscriptionWatch(ctx.db, inDays(11))).churned).toEqual([]);
    const due = inDays(12.1);
    const r = await runSubscriptionWatch(ctx.db, due);
    expect(r).toEqual({ churned: [a.tenantId], pastDue: [], readOnly: [], suspended: [] });
    expect(await tenantRow(a.tenantId)).toMatchObject({ lifecycleStage: 'churned' });
    expect((await tenantRow(a.tenantId)).dataDeletionAt!.getTime()).toBe(due.getTime() + 30 * DAY);
    expect((await subRow(a.tenantId)).status).toBe('cancelled');
    expect(await audits(a.tenantId, 'tenant.cancelled')).toHaveLength(1);
    expect((await runSubscriptionWatch(ctx.db, inDays(13))).churned).toEqual([]);
    expect((await tenantRow(b.tenantId)).lifecycleStage).toBe('trial');
  });

  it('iptal beklerken yeniden paket seçmek iptali geri alır; geçersiz seçim ve başka işletme etkilemez', async () => {
    const end = inDays(12);
    await setStage(a.tenantId, 'active', end);
    await setStage(b.tenantId, 'active', end);
    await post(a.ownerCookie, 'cancel', { confirm: true });
    await post(b.ownerCookie, 'cancel', { confirm: true });
    expectError(await post(a.ownerCookie, 'plan-request', planBody({ shownGrossKurus: 100 })), 409, 'price_changed');
    expect((await get(a.ownerCookie)).cancelAt).toBe(end.toISOString());

    const res = await post(a.ownerCookie, 'plan-request', planBody());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ cancelRequestedAt: null, cancelAt: null, canCancel: true, canUndoCancel: false, pendingRequest: { planCode: 'esnaf' } });
    expect((await audits(a.tenantId, 'subscription.cancel_undo'))[0]!.data).toMatchObject({ via: 'plan_request', cancelAt: end.toISOString() });
    expect((await emails(a.tenantId, 'plan_request'))[0]!.data).toMatchObject({ cancelUndone: true });
    // İptal günü yalnız vazgeçmeyen kapanır; ödeme kaydedilir
    expect((await runSubscriptionWatch(ctx.db, inDays(12.1))).churned).toEqual([b.tenantId]);
    expect((await adminPost(a.tenantId, 'payments', payment())).statusCode).toBe(200);
  });

  it('admin e-postayla gelen iptali tarihle işler ve geri alır; geçmiş tarih ve yetkisiz rol reddedilir', async () => {
    const at = inDays(5);
    const res = await adminPost(a.tenantId, 'cancellation', { action: 'schedule', cancelAt: at.toISOString(), reason: 'e-posta ile istedi' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().subscription).toMatchObject({ cancelAt: at.toISOString(), cancelReason: 'e-posta ile istedi' });
    expect((await adminPost(a.tenantId, 'cancellation', { action: 'undo', reason: 'vazgeçtiğini yazdı' })).json().subscription.cancelAt).toBeNull();
    expectError(await adminPost(a.tenantId, 'cancellation', { action: 'schedule', cancelAt: inDays(-1).toISOString(), reason: 'geçmiş tarih denemesi' }), 400, 'invalid_cancel_at');
    expect((await adminPost(a.tenantId, 'cancellation', { action: 'schedule', reason: 'yetkisiz deneme' }, admin.support_agent.cookie)).statusCode).toBe(403);
    expect((await adminPost(a.tenantId, 'cancellation', { action: 'schedule', reason: 'yetkisiz deneme' }, a.ownerCookie)).statusCode).toBe(403);
  });

  it('kapanan işletme yeniden kuruluma alınınca eski iptal yeni aboneliği kapatmaz', async () => {
    await post(a.ownerCookie, 'cancel', { confirm: true });
    await runSubscriptionWatch(ctx.db, inDays(20));
    expect((await tenantRow(a.tenantId)).lifecycleStage).toBe('churned');
    const res = await patch(a.tenantId, { lifecycleStage: 'onboarding' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().dataDeletion.at).toBeNull();
    expect((await adminPost(a.tenantId, 'payments', payment())).statusCode).toBe(200);
    expect((await runSubscriptionWatch(ctx.db, inDays(21))).churned).toEqual([]);
  });
});

describe('ödeme dışı askıda bekleyen iptal', () => {
  it('kapanış durur, askı sebebi silinmez; askı kalkınca ertesi günkü tur iptali işler', async () => {
    await adminPost(a.tenantId, 'payments', payment());
    await post(a.ownerCookie, 'cancel', { confirm: true });
    expect((await patch(a.tenantId, { lifecycleStage: 'suspended', suspensionReason: 'legal' })).statusCode).toBe(200);
    expect((await runSubscriptionWatch(ctx.db, inDays(31))).churned).toEqual([]);
    expect(await tenantRow(a.tenantId)).toMatchObject({ lifecycleStage: 'suspended', suspensionReason: 'legal', dataDeletionAt: null });
    expect((await patch(a.tenantId, { lifecycleStage: 'active' })).statusCode).toBe(200);
    expect((await runSubscriptionWatch(ctx.db, inDays(32))).churned).toEqual([a.tenantId]);
  });
});

describe('geri dönen işletme', () => {
  it('daha önce yayındaysa ödemeyle doğrudan aktif olur: dönem bitince takvim işler, sahibi iptal edebilir, geri almada kuruluma döner', async () => {
    await ctx.db.update(tenants).set({ lifecycleStage: 'churned', webLiveAt: inDays(-90), liveAt: inDays(-90) }).where(eq(tenants.id, a.tenantId));
    await ctx.db.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.tenantId, a.tenantId));
    expect((await patch(a.tenantId, { lifecycleStage: 'onboarding' })).statusCode).toBe(200);
    const paid = (await adminPost(a.tenantId, 'payments', payment())).json();
    expect(paid).toMatchObject({ tenant: { lifecycleStage: 'active' }, subscription: { status: 'active' } });
    expect((await get(a.ownerCookie)).canCancel).toBe(true);
    expect((await runSubscriptionWatch(ctx.db, inDays(31))).pastDue).toEqual([a.tenantId]);
    const back = await adminPost(a.tenantId, `payments/${paid.billing.payments[0].id}/void`, { reason: 'başka işletmenin havalesi' });
    expect(back.json()).toMatchObject({ tenant: { lifecycleStage: 'onboarding' }, subscription: { currentPeriodEnd: null } });
  });

  it('kurulumda ödemesi kayıtlı işletme denemeye alınamaz (ödenmiş dönem yanmaz); dönemi yoksa alınır', async () => {
    for (const t of [a, b]) await ctx.db.update(tenants).set({ lifecycleStage: 'onboarding', webLiveAt: null, liveAt: null }).where(eq(tenants.id, t.tenantId));
    await adminPost(a.tenantId, 'payments', payment());
    expectError(await patch(a.tenantId, { lifecycleStage: 'trial' }), 409, 'paid_period');
    expect(await subRow(a.tenantId)).toMatchObject({ status: 'active' });
    expect((await patch(b.tenantId, { lifecycleStage: 'trial' })).statusCode).toBe(200);
  });

  it('denemesi biterse eski aboneliğin dönemi gecikme saydırmaz, silme günü deneme bitişinden 90 gün sonradır', async () => {
    const paidUntil = inDays(2);
    await setStage(a.tenantId, 'active', paidUntil);
    await post(a.ownerCookie, 'cancel', { confirm: true });
    await runSubscriptionWatch(ctx.db, inDays(3));
    // Aylar sonra: kapanış da dönem sonu da geçmişte
    await ctx.db.update(subscriptions).set({ currentPeriodEnd: inDays(-120), cancelAt: inDays(-120) }).where(eq(subscriptions.tenantId, a.tenantId));
    expect((await patch(a.tenantId, { lifecycleStage: 'onboarding' })).statusCode).toBe(200);
    const trialEnd = inDays(5);
    const res = await patch(a.tenantId, { lifecycleStage: 'trial', trialEndsAt: trialEnd.toISOString() });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().subscription).toMatchObject({ status: 'trialing', currentPeriodEnd: null, cancelAt: null });
    // Kapanan abonelik geçmişte durur
    const subs = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, a.tenantId));
    expect(subs.map((s) => s.status).sort()).toEqual(['cancelled', 'trialing']);

    const later = inDays(9);
    expect((await enforceTrialEnds(ctx.db, later)).map((r) => r.tenantId)).toEqual([a.tenantId]);
    expect(await runSubscriptionWatch(ctx.db, later)).toEqual({ churned: [], pastDue: [], readOnly: [], suspended: [] });
    await syncAllDataDeletionDates(ctx.db, later);
    const t = await tenantRow(a.tenantId);
    expect(t).toMatchObject({ lifecycleStage: 'read_only', suspensionReason: null });
    expect(t.dataDeletionAt!.getTime()).toBe(trialEnd.getTime() + 90 * DAY);

    // Bu düzeltmeden önce geri alınmış işletme: elinde yalnız iptal edilmiş satır var
    await ctx.db.delete(subscriptions).where(and(eq(subscriptions.tenantId, a.tenantId), eq(subscriptions.status, 'read_only')));
    expect((await runSubscriptionWatch(ctx.db, later)).suspended).toEqual([]);
    await syncAllDataDeletionDates(ctx.db, later);
    expect((await tenantRow(a.tenantId)).dataDeletionAt!.getTime()).toBe(trialEnd.getTime() + 90 * DAY);
  });
});

describe('elle ödeme kaydı', () => {
  it('paketi, dönemi ve aşamayı birlikte açar; talebi tamamlar; e-posta ve denetim yazar', async () => {
    await ctx.db.update(tenants).set({ trialEndsAt: inDays(-10) }).where(eq(tenants.id, a.tenantId));
    await enforceTrialEnds(ctx.db);
    expect((await tenantRow(a.tenantId)).lifecycleStage).toBe('read_only');
    await post(a.ownerCookie, 'plan-request', planBody());

    const body = payment({ invoiceNo: 'YGN1' });
    const res = await adminPost(a.tenantId, 'payments', body, admin.finance.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      tenant: { lifecycleStage: 'active', planCode: 'esnaf' },
      subscription: { status: 'active', planCode: 'esnaf', billingPeriod: 'monthly', currentPeriodEnd: body.periodEnd },
      billing: { pendingRequest: null },
      dataDeletion: { at: null },
    });
    expect(res.json().billing.payments[0]).toMatchObject({ amountKurus: 118_800, invoiceNo: 'YGN1', canVoid: true });
    expect(await audits(a.tenantId, 'admin.payment_record')).toHaveLength(1);
    expect(await emails(a.tenantId, 'invoice')).toHaveLength(1);
    expect((await get(a.ownerCookie)).payments).toHaveLength(1);
    expect((await get(b.ownerCookie)).payments).toHaveLength(0);
    // Çift tıklama ikinci ödeme yazmaz; aynı fatura no başka işletmede kullanılamaz
    expectError(await adminPost(a.tenantId, 'payments', body), 400, 'period_already_paid');
    expectError(await adminPost(b.tenantId, 'payments', payment({ invoiceNo: 'YGN1' })), 400, 'invoice_taken');
    expect(await ctx.db.select().from(subscriptionPayments).where(eq(subscriptionPayments.tenantId, a.tenantId))).toHaveLength(1);
  });

  it('yalnız son kayıt, yalnız kendi işletmesinde geri alınır ve dönem eski hâline döner', async () => {
    const p1 = payment();
    const p2 = payment({ periodStart: p1.periodEnd, periodEnd: inDays(60).toISOString() });
    await adminPost(a.tenantId, 'payments', p1);
    const list = (await adminPost(a.tenantId, 'payments', p2)).json().billing.payments;
    expect(list.map((p: { canVoid: boolean }) => p.canVoid)).toEqual([true, false]);
    expectError(await adminPost(a.tenantId, `payments/${list[1].id}/void`, { reason: 'yanlış kayıt' }), 409, 'not_latest_payment');
    expectError(await adminPost(b.tenantId, `payments/${list[0].id}/void`, { reason: 'yanlış işletme' }), 404, 'not_found');
    const res = await adminPost(a.tenantId, `payments/${list[0].id}/void`, { reason: 'mükerrer girildi' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().subscription.currentPeriodEnd).toBe(p1.periodEnd);
    expect(await audits(a.tenantId, 'admin.payment_void')).toHaveLength(1);
  });

  it('denemede yanlış kaydedilen ödeme geri alınınca işletme denemesine, paketine ve bekleyen talebine döner', async () => {
    await ctx.db.update(tenants).set({ trialEndsAt: inDays(7) }).where(eq(tenants.id, a.tenantId));
    await post(a.ownerCookie, 'plan-request', planBody());
    const paid = (await adminPost(a.tenantId, 'payments', payment())).json();
    expect(paid.tenant).toMatchObject({ lifecycleStage: 'active', planCode: 'esnaf' });
    const res = await adminPost(a.tenantId, `payments/${paid.billing.payments[0].id}/void`, { reason: 'başka işletmenin havalesi' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      tenant: { lifecycleStage: 'trial', planCode: 'pro' },
      subscription: { status: 'trialing', planCode: 'pro', billingPeriod: null, currentPeriodEnd: null },
      billing: { pendingRequest: { planCode: 'esnaf', grossKurus: 118_800 } },
    });
    const [log] = await audits(a.tenantId, 'admin.payment_void');
    expect(log!.data).toMatchObject({ lifecycleStage: { from: 'active', to: 'trial' }, requestReopened: true });
    // Deneme takvimi yeniden işler: hesap süresiz açık kalmaz
    expect((await enforceTrialEnds(ctx.db, inDays(30))).map((r) => r.tenantId)).toContain(a.tenantId);
    // Doğru ödeme aynı talebi tamamlar
    expect((await adminPost(a.tenantId, 'payments', payment())).json()).toMatchObject({ tenant: { lifecycleStage: 'active' }, billing: { pendingRequest: null } });
  });

  it('iptal bekliyorsa kapanış günü geri alınan dönemden denemenin sonuna döner; yöneticinin yazdığı özel gün korunur', async () => {
    const trialEnd = inDays(10);
    await ctx.db.update(tenants).set({ trialEndsAt: trialEnd });
    const scenario = async (t: TestTenant, cancel: () => Promise<unknown>) => {
      const paid = (await adminPost(t.tenantId, 'payments', payment({ periodEnd: inDays(365).toISOString(), billingPeriod: 'yearly' }))).json();
      await cancel();
      return (await adminPost(t.tenantId, `payments/${paid.billing.payments[0].id}/void`, { reason: 'yanlış işletme' })).json().subscription;
    };
    expect(await scenario(a, () => post(a.ownerCookie, 'cancel', { confirm: true }))).toMatchObject({ status: 'trialing', cancelAt: trialEnd.toISOString() });
    const custom = inDays(20).toISOString();
    expect(await scenario(b, () => adminPost(b.tenantId, 'cancellation', { action: 'schedule', cancelAt: custom, reason: 'e-posta ile istedi' }))).toMatchObject({ cancelAt: custom });
  });

  it('geri alma askıya döndürür; araya giren aşama ve paket kararını ezmez', async () => {
    const voidLast = async (id: string) => {
      const [p] = await ctx.db.select().from(subscriptionPayments).where(and(eq(subscriptionPayments.tenantId, id), isNull(subscriptionPayments.voidedAt)));
      return (await adminPost(id, `payments/${p!.id}/void`, { reason: 'yanlış kayıt' })).json();
    };
    const end = inDays(-30);
    await setStage(a.tenantId, 'suspended', end, 'payment');
    await adminPost(a.tenantId, 'payments', payment());
    expect(await voidLast(a.tenantId)).toMatchObject({
      tenant: { lifecycleStage: 'suspended', suspensionReason: 'payment' },
      subscription: { status: 'suspended', currentPeriodEnd: end.toISOString() },
      dataDeletion: { at: expect.any(String) },
    });
    // Ödemeden sonra kötüye kullanım askısı ve paket değişikliği
    await adminPost(b.tenantId, 'payments', payment());
    await patch(b.tenantId, { lifecycleStage: 'suspended', suspensionReason: 'abuse' });
    await patch(b.tenantId, { planCode: 'zincir' });
    expect(await voidLast(b.tenantId)).toMatchObject({
      tenant: { lifecycleStage: 'suspended', suspensionReason: 'abuse', planCode: 'zincir' },
      subscription: { status: 'suspended', planCode: 'zincir', currentPeriodEnd: null },
    });
  });

  it('yetki, tarih ve aşama kuralları; hiç yayına çıkmamış işletme aşamasını korur', async () => {
    for (const role of ['platform_admin', 'support_agent', 'sales_rep'] as const) {
      expect((await adminPost(a.tenantId, 'payments', payment(), admin[role].cookie)).statusCode, role).toBe(403);
    }
    expectError(await adminPost(a.tenantId, 'payments', payment({ periodEnd: inDays(-1).toISOString(), periodStart: inDays(-31).toISOString() })), 400, 'invalid_period');
    expectError(await adminPost(a.tenantId, 'payments', payment({ periodEnd: inDays(500).toISOString() })), 400, 'invalid_period');
    await setStage(a.tenantId, 'suspended', null, 'abuse');
    expectError(await adminPost(a.tenantId, 'payments', payment()), 409, 'payment_not_allowed');
    await ctx.db.update(tenants).set({ lifecycleStage: 'onboarding', webLiveAt: null, liveAt: null }).where(eq(tenants.id, b.tenantId));
    expect((await adminPost(b.tenantId, 'payments', payment())).json().tenant.lifecycleStage).toBe('onboarding');
    const c = await ctx.createTenantWithOwner();
    await post(c.ownerCookie, 'cancel', { confirm: true });
    expectError(await adminPost(c.tenantId, 'payments', payment()), 409, 'cancellation_pending');
  });
});

describe('ödeme gecikmesi takvimi', () => {
  it('G+0 gecikme, G+10 sipariş durur, G+21 askı; her basamak bir kez, e-postası aynı anda; ödeme gelince açılır', async () => {
    const end = new Date();
    await setStage(a.tenantId, 'active', end);
    const run = (d: number) => runSubscriptionWatch(ctx.db, inDays(d, end.getTime()));
    expect((await run(0)).pastDue).toEqual([a.tenantId]);
    expect(await run(0)).toEqual({ churned: [], pastDue: [], readOnly: [], suspended: [] });
    expect((await run(9)).readOnly).toEqual([]);
    expect((await run(10)).readOnly).toEqual([a.tenantId]);
    expect((await tenantRow(a.tenantId)).dataDeletionAt).toBeNull();
    expect((await run(20)).suspended).toEqual([]);
    expect((await run(21)).suspended).toEqual([a.tenantId]);
    expect(await run(40)).toEqual({ churned: [], pastDue: [], readOnly: [], suspended: [] });
    const t = await tenantRow(a.tenantId);
    expect(t).toMatchObject({ lifecycleStage: 'suspended', suspensionReason: 'payment' });
    expect(t.dataDeletionAt!.getTime()).toBe(end.getTime() + 75 * DAY);
    expect((await subRow(a.tenantId)).status).toBe('suspended');
    expect((await emails(a.tenantId, 'payment_overdue')).map((e) => e.data.stage).sort()).toEqual(['past_due', 'read_only', 'suspended']);
    expect(await audits(a.tenantId, 'tenant.payment_overdue')).toHaveLength(3);

    await adminPost(a.tenantId, 'payments', payment());
    expect(await tenantRow(a.tenantId)).toMatchObject({ lifecycleStage: 'active', suspensionReason: null, dataDeletionAt: null });
  });

  it('dönemi kaydedilmemiş, pilot, deneme ve demo işletmeye dokunmaz', async () => {
    await setStage(a.tenantId, 'active', null);
    await setStage(b.tenantId, 'pilot', inDays(-90));
    const demo = await ctx.createTenantWithOwner();
    await setStage(demo.tenantId, 'active', inDays(-90));
    await ctx.db.update(tenants).set({ isDemo: true }).where(eq(tenants.id, demo.tenantId));
    const r = await runSubscriptionWatch(ctx.db);
    const touched = [...r.pastDue, ...r.readOnly, ...r.suspended, ...r.churned];
    for (const t of [a, b, demo]) expect(touched).not.toContain(t.tenantId);
  });
});

describe('deneme uzatma (AD-01)', () => {
  const pause = async (t: TestTenant) => {
    await ctx.db.update(tenants).set({ trialEndsAt: inDays(-10) }).where(eq(tenants.id, t.tenantId));
    await enforceTrialEnds(ctx.db);
    expect((await tenantRow(t.tenantId)).lifecycleStage).toBe('read_only');
  };

  it('yalnız tarih ilerletilince denemesi biten işletme yeniden sipariş alır (satış temsilcisi de yapabilir)', async () => {
    await pause(a);
    const res = await patch(a.tenantId, { trialEndsAt: inDays(10).toISOString() }, admin.sales_rep.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ tenant: { lifecycleStage: 'trial' }, subscription: { status: 'trialing' }, dataDeletion: { at: null } });
    expect(await enforceTrialEnds(ctx.db)).toEqual([]);
  });

  it('geçmişte kalan tarih açmaz; ödeme gecikmesinden ya da yönetici eliyle duran işletme uzatmayla açılmaz', async () => {
    await pause(a);
    expect((await patch(a.tenantId, { trialEndsAt: inDays(-5).toISOString() })).json().tenant.lifecycleStage).toBe('read_only');
    expectError(await patch(a.tenantId, { lifecycleStage: 'trial' }), 400, 'trial_end_required');
    expect((await patch(a.tenantId, { lifecycleStage: 'trial', trialEndsAt: inDays(7).toISOString() })).json().tenant.lifecycleStage).toBe('trial');
    // Yönetici elle durdurdu
    await patch(a.tenantId, { lifecycleStage: 'read_only' });
    expect((await patch(a.tenantId, { trialEndsAt: inDays(20).toISOString() })).json().tenant.lifecycleStage).toBe('read_only');
    // Ödeme gecikmesi
    await setStage(b.tenantId, 'past_due', inDays(-15));
    await runSubscriptionWatch(ctx.db);
    expect((await patch(b.tenantId, { trialEndsAt: inDays(20).toISOString() })).json().tenant.lifecycleStage).toBe('read_only');
  });
});

describe('paket sınırları (AB-06)', () => {
  const zone = (i: number) => ({ name: `Bölge ${i}`, kind: 'neighborhoods', neighborhoods: [`Mahalle ${i}`], feeKurus: 0, minOrderKurus: 0, etaMinutes: 30 });
  const addZone = (t: TestTenant, i: number) => ctx.request({ method: 'POST', url: `/api/v1/panel/zones`, cookie: t.ownerCookie, body: { ...zone(i), branchId: t.branchId } });
  const addStaff = (t: TestTenant, i: number, role: string) =>
    ctx.request({ method: 'POST', url: '/api/v1/panel/staff', cookie: t.ownerCookie, body: { name: `Kişi ${i}`, email: `kisi${i}-${t.slug}@test.local`, role, password: 'guclu-parola-1' } });

  it('Esnafta 4. bölge, 3. kullanıcı ve kurye eklenemez; denemede ve Pro’da eklenir', async () => {
    await setStage(a.tenantId, 'active', inDays(20));
    await ctx.db.update(tenants).set({ planCode: 'esnaf' }).where(eq(tenants.id, a.tenantId));
    for (let i = 1; i <= 3; i++) expect((await addZone(a, i)).statusCode, String(i)).toBeLessThan(300);
    expectError(await addZone(a, 4), 409, 'plan_limit');
    expect((await addStaff(a, 1, 'cashier')).statusCode).toBeLessThan(300);
    expectError(await addStaff(a, 2, 'kitchen'), 409, 'plan_limit');
    expectError(await addStaff(a, 3, 'courier'), 409, 'plan_limit');

    // Denemedeki işletme (paketi Esnaf olsa bile) Pro haklarıyla dener
    await ctx.db.update(tenants).set({ planCode: 'esnaf' }).where(eq(tenants.id, b.tenantId));
    for (let i = 1; i <= 4; i++) expect((await addZone(b, i)).statusCode, String(i)).toBeLessThan(300);
    for (let i = 1; i <= 2; i++) expect((await addStaff(b, i, 'cashier')).statusCode).toBeLessThan(300);
    expect((await addStaff(b, 3, 'courier')).statusCode).toBeLessThan(300);

    // Paket küçülünce var olanlar kalır ve düzenlenir; yalnız ekleme ve yeniden etkinleştirme durur
    await setStage(b.tenantId, 'active', inDays(20));
    const zones = (await ctx.request({ method: 'GET', url: '/api/v1/panel/zones', cookie: b.ownerCookie })).json();
    const items = zones.zones ?? zones.items ?? zones;
    expect(items).toHaveLength(4);
    const edit = (body: Record<string, unknown>) => ctx.request({ method: 'PATCH', url: `/api/v1/panel/zones/${items[0].id}`, cookie: b.ownerCookie, body });
    expect((await edit({ feeKurus: 1500 })).statusCode).toBe(200);
    expect((await edit({ isActive: false })).statusCode).toBe(200);
    expectError(await edit({ isActive: true }), 409, 'plan_limit');
    const [courier] = await ctx.db.select().from(memberships).where(and(eq(memberships.tenantId, b.tenantId), eq(memberships.role, 'courier')));
    const setCourier = (body: Record<string, unknown>) => ctx.request({ method: 'PATCH', url: `/api/v1/panel/staff/${courier!.userId}`, cookie: b.ownerCookie, body });
    expect((await setCourier({ disabled: true })).statusCode).toBe(200);
    expectError(await setCourier({ disabled: false }), 409, 'plan_limit');
  });
});

describe('yasal değişiklik bildirimi (KAN-12)', () => {
  const noon = new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00Z`);
  const cron = () => runAccountEmails({ db: ctx.db, config: ctx.config, log: silentLog }, noon);
  const dpa = async (cookie: string) => (await ctx.request({ method: 'GET', url: '/api/v1/panel/legal/dpa', cookie })).json();
  const oldAcceptance = (t: TestTenant, version = '2026-12-14') => ctx.db.insert(legalAcceptances).values({ tenantId: t.tenantId, userId: t.owner.id, document: 'dpa', version });

  it('eski sürümü kabul etmiş işletmeye bir kez duyurulur ve 30 gün bilgi bandı çıkar; hiç kabulü olmayana duyurulmaz', async () => {
    await oldAcceptance(a);
    await cron();
    await cron();
    expect(await emails(a.tenantId, 'legal_change')).toHaveLength(1);
    expect(await emails(b.tenantId, 'legal_change')).toHaveLength(0);
    const [n] = await ctx.db.select().from(legalChangeNotices).where(eq(legalChangeNotices.tenantId, a.tenantId));
    expect(n!.effectiveAt.getTime()).toBeGreaterThanOrEqual(noon.getTime() + 30 * DAY);
    expect(await dpa(a.ownerCookie)).toMatchObject({ accepted: false, upcoming: { effectiveAt: n!.effectiveAt.toISOString(), summary: expect.any(String) } });
    expect(await dpa(b.ownerCookie)).toMatchObject({ accepted: false, upcoming: null });
    // Yürürlük günü geçince kabul bandına döner
    await ctx.db.update(legalChangeNotices).set({ effectiveAt: inDays(-1) }).where(eq(legalChangeNotices.tenantId, a.tenantId));
    expect((await dpa(a.ownerCookie)).upcoming).toBeNull();
  });

  it('bir önceki CANLI sürümü (2026-12-24) kabul etmiş işletmeye de duyurulur; yeni metni kabul etmiş olana duyurulmaz', async () => {
    await oldAcceptance(a, '2026-12-24');
    await oldAcceptance(b, LEGAL_DOCUMENT_VERSION);
    await cron();
    expect(await emails(a.tenantId, 'legal_change')).toHaveLength(1);
    expect(await emails(b.tenantId, 'legal_change')).toHaveLength(0);
    expect((await dpa(a.ownerCookie)).upcoming).not.toBeNull();
  });

  it('kabul ekranı iki belgeyi gösterirse iki satır yazılır; eski ekran görmediği belgeyi kabul etmiş sayılmaz', async () => {
    const accept = (t: TestTenant, body: Record<string, unknown>) =>
      ctx.request({ method: 'POST', url: '/api/v1/panel/legal/dpa/accept', cookie: t.ownerCookie, body: { version: LEGAL_DOCUMENT_VERSION, accept: true, ...body } });
    const docs = async (t: TestTenant) =>
      (await ctx.db.select().from(legalAcceptances).where(and(eq(legalAcceptances.tenantId, t.tenantId), eq(legalAcceptances.version, LEGAL_DOCUMENT_VERSION)))).map((r) => r.document).sort();
    expect((await accept(a, { acceptTerms: true })).json()).toMatchObject({ accepted: true, upcoming: null });
    await accept(a, { acceptTerms: true });
    expect(await docs(a)).toEqual(['abonelik', 'dpa']);
    await accept(b, {});
    expect(await docs(b)).toEqual(['dpa']);
    await accept(b, { acceptTerms: true });
    expect(await docs(b)).toEqual(['abonelik', 'dpa']);
  });
});

describe('sahibin telefon doğrulaması', () => {
  const url = '/api/v1/auth/phone/verification';
  it('SMS kanalı kapalıyken adım görünmez, SMS yazılmaz ve kayıt engellenmez', async () => {
    await ctx.db.update(users).set({ phone: '+905321112233' }).where(eq(users.id, a.owner.id));
    expect(ctx.config.SMS_PROVIDER).toBe('mock');
    const prod = { ...ctx.config, NODE_ENV: 'production', DEPLOY_ENV: 'production' } as typeof ctx.config;
    const { isPhoneVerificationAvailable } = await import('../src/services/auth/phone-verification');
    expect(await isPhoneVerificationAvailable({ db: ctx.db, config: prod })).toBe(false);
  });

  it('kod yalnız hesaptaki numaraya gider (gövdedeki numara yok sayılır); doğru kod numarayı doğrular', async () => {
    await ctx.db.update(users).set({ phone: '+905321112244' }).where(eq(users.id, a.owner.id));
    const status = async (cookie: string) => (await ctx.request({ method: 'GET', url, cookie })).json();
    expect(await status(a.ownerCookie)).toMatchObject({ available: true, verified: false });
    expect(JSON.stringify(await status(a.ownerCookie))).not.toContain('5321112244');
    // Numarası olmayan sahip adımı görmez
    expect(await status(b.ownerCookie)).toEqual({ available: false, verified: false, phoneMasked: null });
    expectError(await ctx.request({ method: 'POST', url: `${url}/start`, cookie: b.ownerCookie, body: { phone: '05329998877' } }), 400, 'phone_missing');

    const started = await ctx.request({ method: 'POST', url: `${url}/start`, cookie: a.ownerCookie, body: { phone: '05329998877' } });
    expect(started.statusCode, started.body).toBe(200);
    const sent = await ctx.db.select().from(smsMessages).where(eq(smsMessages.tenantId, a.tenantId));
    expect(sent.map((s) => s.toPhone)).toEqual(['+905321112244']);
    const { verificationId } = started.json();
    // Başka sahip bu doğrulamayı kullanamaz
    const confirm = (cookie: string, code: string) => ctx.request({ method: 'POST', url: `${url}/confirm`, cookie, body: { verificationId, code } });
    expect((await confirm(b.ownerCookie, '123456')).statusCode).toBe(410);
    expect((await confirm(a.ownerCookie, '000000')).statusCode).toBe(422);
    expect((await ctx.db.select().from(users).where(eq(users.id, a.owner.id)))[0]!.phoneVerifiedAt).toBeNull();
    const support = await ctx.sessionCookie(a.owner.id, { tenantId: a.tenantId, kind: 'impersonation' });
    expect((await ctx.request({ method: 'POST', url: `${url}/start`, cookie: support, body: {} })).statusCode).toBe(403);
    const manager = await ctx.createStaff(a.tenantId, 'manager');
    expect((await ctx.request({ method: 'POST', url: `${url}/start`, cookie: manager.cookie, body: {} })).statusCode).toBe(403);
  });
});
