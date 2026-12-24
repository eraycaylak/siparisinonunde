// Onaylanmış siparişten kalem çıkarma ve adet azaltma (04 §4.12, denetim IK-11): tutar sunucuda ve anlık fiyattan,
// sözleşme örneği değişmez, müşteri ve kurye yeni tutarı görür, yarışta tek kazanan, tenant yalıtımı ve yetki.

import { auditLog, branchEvents, orderContractSnapshots, orderEvents, orderItemOptions, orderItems, orders, products } from '@siparis/db';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext } from './helpers';
import { jobsFor, orderBody, placeOrder, setupStore, stubExternalJobs, type StoreFixture } from './orders-helpers';

let ctx: TestContext;
let s: StoreFixture;
let other: StoreFixture;
let cashier: { user: { id: string }; cookie: string };
let kitchen: string;
let courier: { user: { id: string }; cookie: string };

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  s = await setupStore(ctx, { wa: 'error' });
  other = await setupStore(ctx);
  cashier = await ctx.createStaff(s.tenantId, 'cashier');
  kitchen = (await ctx.createStaff(s.tenantId, 'kitchen')).cookie;
  courier = await ctx.createStaff(s.tenantId, 'courier');
});
afterAll(async () => {
  await ctx.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie = cashier.cookie, body?: unknown) =>
  ctx.request({ method, url: `/api/v1/panel${url}`, cookie, ...(method === 'GET' ? {} : { body: body ?? {} }) });
const row = async (id: string) => (await ctx.db.select().from(orders).where(eq(orders.id, id)))[0]!;
const itemsOf = (id: string) => ctx.db.select().from(orderItems).where(eq(orderItems.orderId, id)).orderBy(asc(orderItems.sort));
const reducedEvents = (id: string) => ctx.db.select().from(orderEvents).where(and(eq(orderEvents.orderId, id), eq(orderEvents.type, 'order_items_reduced')));

/** 2× pide (150 + 25 kaşar) + 1× ayran (25) + 10 teslimat = 385 TL; müşteri web'den onaylar, işletme onaylar. */
async function accepted(s_ = s, cookie = cashier.cookie) {
  const res = await placeOrder(ctx, s_.slug, orderBody(s_));
  expect(res.statusCode, res.body).toBe(200);
  const j = res.json() as { orderId: string; trackingUrl: string };
  await ctx.db.update(orders).set({ status: 'new', verifiedAt: new Date(), verificationMethod: 'staff' }).where(eq(orders.id, j.orderId));
  const ok = await call('POST', `/orders/${j.orderId}/accept`, cookie, { etaMinutes: 20 });
  expect(ok.statusCode, ok.body).toBe(200);
  const [pide, ayran] = await itemsOf(j.orderId);
  return { o: await row(j.orderId), pide: pide!, ayran: ayran!, token: new URL(j.trackingUrl).pathname.replace('/t/', '') };
}
const reduce = (id: string, version: number, items: { id: string; quantity: number }[], extra: object = {}, cookie = cashier.cookie) =>
  call('PATCH', `/orders/${id}`, cookie, { version, items, itemsReason: 'item_unavailable', customerAgreed: true, ...extra });

describe('kalem çıkarma ve adet azaltma', () => {
  it('tutar sipariş anındaki fiyattan hesaplanır, olay + denetim + canlı yayın yazılır, müşteriye mesaj gitmez', async () => {
    const { o, pide, ayran } = await accepted();
    expect(o.totalKurus).toBe(38_500);
    await ctx.db.update(products).set({ priceKurus: 99_900 }).where(eq(products.id, s.pideId));
    const jobsBefore = (await jobsFor(ctx, o.id)).length;

    const res = await reduce(o.id, o.version, [{ id: pide.id, quantity: 1 }, { id: ayran.id, quantity: 0 }], { totalKurus: 1 });
    await ctx.db.update(products).set({ priceKurus: 15_000 }).where(eq(products.id, s.pideId));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().order).toMatchObject({
      version: o.version + 1,
      itemCount: 1,
      // Minimum sepet (100 TL) ve teslimat ücreti yeniden hesaplanmaz
      totalKurus: 18_500,
      deliveryFeeKurus: 1_000,
      items: [{ name: 'Kıymalı Pide', quantity: 1, lineTotalKurus: 17_500 }],
      itemsChange: { reason: 'item_unavailable', previousTotalKurus: 38_500, totalKurus: 18_500 },
    });
    expect(await row(o.id)).toMatchObject({ subtotalKurus: 17_500, totalKurus: 18_500, status: 'accepted', changeForKurus: 50_000 });
    expect(await itemsOf(o.id)).toHaveLength(1);
    expect(await ctx.db.select().from(orderItemOptions).where(eq(orderItemOptions.orderItemId, pide.id))).toHaveLength(2);

    const [ev] = await reducedEvents(o.id);
    expect(ev).toMatchObject({ actorUserId: cashier.user.id, reason: 'item_unavailable', note: '1× Kıymalı Pide (Acılı, Kaşar), 1× Ayran' });
    expect(ev!.data).toMatchObject({ before: { totalKurus: 38_500 }, after: { totalKurus: 18_500 } });
    expect((ev!.data as { before: { items: unknown[] } }).before.items).toHaveLength(2);
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.entityId, o.id), eq(auditLog.action, 'order.edit')));
    expect(log).toMatchObject({ actorUserId: cashier.user.id, data: { items: { reason: 'item_unavailable', before: { totalKurus: 38_500 }, after: { totalKurus: 18_500 } } } });
    const live = (await ctx.db.select().from(branchEvents).where(eq(branchEvents.branchId, s.branchId))).map((e) => e.payload as { change?: string; order?: { id: string; totalKurus: number; version: number } });
    expect(live.filter((p) => p.order?.id === o.id).at(-1)).toMatchObject({ change: 'edited', order: { totalKurus: 18_500, version: o.version + 1 } });
    expect((await jobsFor(ctx, o.id)).length).toBe(jobsBefore);
  });

  it('sözleşme örneği değişmez; takip ve sözleşme sayfası değişikliği yazar; iptal isteme yolu açık kalır', async () => {
    const { o, ayran, token } = await accepted();
    const snap = async () => (await ctx.db.select().from(orderContractSnapshots).where(eq(orderContractSnapshots.orderId, o.id)))[0]!;
    const before = await snap();
    const track = async () => (await ctx.request({ method: 'GET', url: `/api/v1/store/track/${token}` })).json().order;
    expect((await track()).itemsChange).toBeNull();
    expect((await reduce(o.id, o.version, [{ id: ayran.id, quantity: 0 }])).statusCode).toBe(200);
    expect(await snap()).toEqual(before);

    expect(await track()).toMatchObject({
      canRequestCancel: true,
      totals: { subtotalKurus: 35_000, totalKurus: 36_000 },
      items: [{ name: 'Kıymalı Pide', quantity: 2 }],
      itemsChange: { removed: [{ name: 'Ayran', quantity: 1 }], previousTotalKurus: 38_500, totalKurus: 36_000 },
    });
    const contract = (await ctx.request({ method: 'GET', url: `/api/v1/store/track/${token}/contract` })).json();
    expect(contract.contract.sha256).toBe(before.sha256);
    expect(JSON.stringify(contract.contract.documents)).toContain('Ayran');
    expect(contract.itemsChange).toMatchObject({ removed: [{ name: 'Ayran', quantity: 1 }], totalKurus: 36_000 });
    expect((await call('GET', `/orders/${o.id}/contract`)).json().itemsChange).toMatchObject({ totalKurus: 36_000 });
    const cancel = await ctx.request({ method: 'POST', url: `/api/v1/store/track/${token}/cancel`, body: { reason: 'Ayran olmadan istemiyorum' }, headers: { 'x-forwarded-for': '172.20.0.9' } });
    expect(cancel.json()).toMatchObject({ result: 'requested' });
  });

  it('kurye yeni tutarı ve para üstünü görür; mutfak çıkarılanı görür, tutar görmez; ilk yeni fiş KOPYA değil DÜZELTİLDİ', async () => {
    const { o, ayran } = await accepted();
    await call('POST', `/orders/${o.id}/assign-courier`, cashier.cookie, { userId: courier.user.id });
    const receipt = async (type = 'kitchen') => (await call('GET', `/orders/${o.id}/receipt?type=${type}&print=1`)).json();
    expect(await receipt()).toMatchObject({ copy: false });
    const cur = await row(o.id);
    expect((await reduce(o.id, cur.version, [{ id: ayran.id, quantity: 0 }])).statusCode).toBe(200);

    const mine = (await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: courier.cookie })).json().items.find((x: { id: string }) => x.id === o.id);
    expect(mine).toMatchObject({ totalKurus: 36_000, changeKurus: 14_000, items: [{ name: 'Kıymalı Pide' }], itemsChange: { removed: [{ name: 'Ayran' }], totalKurus: 36_000 } });

    const k = await call('GET', '/orders/active', kitchen);
    expect(k.json().items.find((x: { id: string }) => x.id === o.id).itemsChange).toEqual({ at: expect.any(String), reason: 'item_unavailable', removed: [{ name: 'Ayran', options: [], quantity: 1 }] });
    expect(k.body).not.toMatch(/Kurus/);

    expect(await receipt()).toMatchObject({ copy: false, corrected: true, items: [{ name: 'Kıymalı Pide' }] });
    expect(await receipt()).toMatchObject({ copy: true, corrected: true });
    expect((await call('GET', `/orders/${o.id}/receipt?type=delivery&format=html`)).body).toContain('DÜZELTİLDİ');
  });

  it('gün sonu ve ürün raporu yeni tutarı ve adedi kullanır', async () => {
    const report = async () => (await call('GET', '/reports/daily', s.ownerCookie)).json();
    const sold = (r: { topProducts: { name: string; quantity: number }[] }) => r.topProducts.find((p) => p.name === 'Kıymalı Pide')?.quantity ?? 0;
    const cash = (r: { byPaymentMethod: { paymentMethod: string; totalKurus: number }[] }) => r.byPaymentMethod.find((p) => p.paymentMethod === 'cash_on_delivery')?.totalKurus ?? 0;
    const before = await report();
    const { o, pide } = await accepted();
    await reduce(o.id, o.version, [{ id: pide.id, quantity: 1 }]);
    for (const to of ['on_the_way', 'delivered']) expect((await call('POST', `/orders/${o.id}/advance`, cashier.cookie, { to })).statusCode).toBe(200);
    const after = await report();
    expect(after.revenueKurus - before.revenueKurus).toBe(21_000);
    expect(cash(after) - cash(before)).toBe(21_000);
    expect(sold(after) - sold(before)).toBe(1);
  });

  it('kurallar: son kalem, adet artırma, yabancı kalem, sebepsiz ve onaysız istek reddedilir; hiçbir şey yazılmaz', async () => {
    const { o, pide, ayran } = await accepted();
    const foreign = await accepted(s);
    expectError(await reduce(o.id, o.version, [{ id: pide.id, quantity: 0 }, { id: ayran.id, quantity: 0 }]), 422, 'last_item');
    expectError(await reduce(o.id, o.version, [{ id: ayran.id, quantity: 2 }]), 422, 'item_quantity_increase');
    expectError(await reduce(o.id, o.version, [{ id: foreign.ayran.id, quantity: 0 }]), 422, 'item_not_found');
    expectError(await reduce(o.id, o.version, [{ id: ayran.id, quantity: 0 }], { customerAgreed: false }), 400, 'validation_error');
    expectError(await reduce(o.id, o.version, [{ id: ayran.id, quantity: 0 }], { itemsReason: undefined }), 400, 'validation_error');
    // Aynı istekteki başka alanın hatası kalem değişikliğini de geri alır
    expectError(await reduce(o.id, o.version, [{ id: ayran.id, quantity: 0 }], { changeForKurus: 35_000 }), 422, 'invalid_change');
    expect(await row(o.id)).toMatchObject({ version: o.version, totalKurus: 38_500 });
    expect(await itemsOf(o.id)).toHaveLength(2);
    expect(await itemsOf(foreign.o.id)).toHaveLength(2);
    // Para üstü YENİ toplama göre sınanır (380 TL eski toplamdan az, yeni toplamdan fazla)
    expect((await reduce(o.id, o.version, [{ id: ayran.id, quantity: 0 }], { changeForKurus: 38_000 })).statusCode).toBe(200);
  });

  it('durum: onaydan önce ve yola çıkınca 409; hazır siparişte çıkarılır', async () => {
    const { o, ayran } = await accepted();
    const at = async (status: 'new' | 'ready' | 'on_the_way' | 'cancelled') => {
      await ctx.db.update(orders).set({ status, ...(status === 'cancelled' ? { cancelledBy: 'tenant', cancelReason: 'other' } : {}) }).where(eq(orders.id, o.id));
      return reduce(o.id, (await row(o.id)).version, [{ id: ayran.id, quantity: 0 }]);
    };
    for (const status of ['new', 'on_the_way', 'cancelled'] as const) expectError(await at(status), 409, 'order_not_editable');
    expect((await at('ready')).statusCode).toBe(200);
  });

  it('yarış: iki cihazdan biri 409 alır; yola çıkışla yarışta toplam ve kalemler tutarlı kalır', async () => {
    const { o, pide, ayran } = await accepted();
    const both = await Promise.all([reduce(o.id, o.version, [{ id: ayran.id, quantity: 0 }]), reduce(o.id, o.version, [{ id: pide.id, quantity: 1 }])]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expectError(both.find((r) => r.statusCode === 409)!, 409, 'version_conflict');
    expect(await reducedEvents(o.id)).toHaveLength(1);

    for (let i = 0; i < 4; i++) {
      const x = await accepted();
      const [edit, go] = await Promise.all([
        reduce(x.o.id, x.o.version, [{ id: x.ayran.id, quantity: 0 }]),
        call('POST', `/orders/${x.o.id}/advance`, cashier.cookie, { to: 'on_the_way', version: x.o.version }),
      ]);
      expect([edit.statusCode, go.statusCode].sort()).toEqual([200, 409]);
      const after = await row(x.o.id);
      const sum = (await itemsOf(x.o.id)).reduce((n, it) => n + it.lineTotalKurus, 0);
      expect(after.subtotalKurus).toBe(sum);
      expect(after.status).toBe(edit.statusCode === 200 ? 'accepted' : 'on_the_way');
      expect(after.totalKurus).toBe(edit.statusCode === 200 ? 36_000 : 38_500);
    }
  });

  it('yetki ve tenant yalıtımı: mutfak ve kurye 403, destek oturumu 403, başka işletme 404', async () => {
    const { o, ayran } = await accepted();
    const next = [{ id: ayran.id, quantity: 0 }];
    for (const cookie of [kitchen, courier.cookie]) expect((await reduce(o.id, o.version, next, {}, cookie)).statusCode).toBe(403);
    const support = await ctx.sessionCookie((await ctx.createStaff(other.tenantId, 'owner')).user.id, { tenantId: s.tenantId, kind: 'impersonation', readOnly: true });
    expectError(await reduce(o.id, o.version, next, {}, support), 403, 'read_only_session');
    expectError(await reduce(o.id, o.version, next, {}, other.ownerCookie), 404, 'not_found');
    // Başka işletmenin kalemi kendi siparişi üzerinden de çıkarılamaz
    const theirs = await accepted(other, other.ownerCookie);
    expectError(await reduce(theirs.o.id, theirs.o.version, next, {}, other.ownerCookie), 422, 'item_not_found');
    expect(await row(o.id)).toMatchObject({ version: o.version, totalKurus: 38_500 });
    expect(await itemsOf(o.id)).toHaveLength(2);
  });
});
