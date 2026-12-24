// Canlı ekranın veri güvencesi (04 §4.2, §4.12, §6.5, §9.2): eski açık siparişler yeni siparişi listeden düşüremez,
// "teslim edilemedi" kartta görünür, iptal mutfağa ulaşır, verilmiş sipariş düzeltilebilir.

import { auditLog, branches, orderEvents, orders } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext } from './helpers';
import { createHookedOrder, freshPhone, setupStore, stubExternalJobs, type StoreFixture } from './orders-helpers';

let ctx: TestContext;
let s: StoreFixture;
let other: StoreFixture;
let cashier: string;
let kitchen: string;
let courier: { user: { id: string }; cookie: string };

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  s = await setupStore(ctx);
  other = await setupStore(ctx);
  cashier = (await ctx.createStaff(s.tenantId, 'cashier')).cookie;
  kitchen = (await ctx.createStaff(s.tenantId, 'kitchen')).cookie;
  courier = await ctx.createStaff(s.tenantId, 'courier');
});
afterAll(async () => {
  await ctx.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie: string, body?: unknown) =>
  ctx.request({ method, url: `/api/v1/panel${url}`, cookie, ...(method === 'GET' ? {} : { body: body ?? {} }) });
const row = async (id: string) => (await ctx.db.select().from(orders).where(eq(orders.id, id)))[0]!;
const eventsOf = (id: string, type: string) =>
  ctx.db
    .select()
    .from(orderEvents)
    .where(and(eq(orderEvents.orderId, id), eq(orderEvents.type, type)));

async function accepted(fulfillmentType: 'delivery' | 'pickup' = 'delivery') {
  const o = await createHookedOrder(ctx, s, { fulfillmentType });
  const r = await call('POST', `/orders/${o.id}/accept`, cashier, { etaMinutes: 20 });
  expect(r.statusCode, r.body).toBe(200);
  return row(o.id);
}

describe('GET /orders/active', () => {
  it('kuryenin "teslim edilemedi" bildirimi kartta görünür; mutfağa açıklama gitmez', async () => {
    const o = await accepted();
    await call('POST', `/orders/${o.id}/assign-courier`, cashier, { userId: courier.user.id, onTheWay: true });
    const f = await ctx.request({
      method: 'POST',
      url: `/api/v1/courier/orders/${o.id}/undeliverable`,
      cookie: courier.cookie,
      body: { reason: 'other', note: 'Kapıda Ayşe Hanım yoktu' },
    });
    expect(f.statusCode, f.body).toBe(200);
    const res = await call('GET', '/orders/active', cashier);
    const card = res.json().items.find((c: { id: string }) => c.id === o.id);
    expect(card).toMatchObject({ status: 'on_the_way', deliveryAttempts: 1, lastDeliveryFailure: { reason: 'other' } });
    expect(Date.parse(card.lastDeliveryFailure.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(res.body).not.toContain('Ayşe Hanım');
  });

  it('mutfak: onaylanmış siparişin iptali "completed" ile gelir; onaylanmadan reddedilen ve eski iptal gelmez', async () => {
    const o = await accepted();
    const never = await createHookedOrder(ctx, s);
    await call('POST', `/orders/${o.id}/cancel`, cashier, { reason: 'customer_request' });
    await ctx.db.update(orders).set({ status: 'cancelled', cancelledBy: 'customer', cancelReason: 'customer_request', cancelledAt: new Date() }).where(eq(orders.id, never.id));
    const k = await call('GET', '/orders/active', kitchen);
    expect(k.json().completed.map((c: { id: string }) => c.id)).toEqual([o.id]);
    expect(k.body).not.toMatch(/Kurus|Test Müşteri/);
    expect(k.json().items.map((c: { id: string }) => c.id)).not.toContain(o.id);
    await ctx.db.update(orders).set({ cancelledAt: new Date(Date.now() - 16 * 60_000) }).where(eq(orders.id, o.id));
    expect((await call('GET', '/orders/active', kitchen)).json().completed).toEqual([]);
  });

  it('301 kapatılmamış sipariş varken yeni sipariş listede kalır; kırpma bildirilir', async () => {
    const [b] = await ctx.db.select().from(branches).where(eq(branches.id, other.branchId));
    const old = Array.from({ length: 301 }, (_, i) => ({
      tenantId: other.tenantId,
      branchId: b!.id,
      number: 5000 + i,
      status: 'accepted' as const,
      channel: 'web' as const,
      fulfillmentType: 'pickup' as const,
      subtotalKurus: 100,
      totalKurus: 100,
      paymentMethod: 'pay_at_counter' as const,
      placedAt: new Date(Date.now() - 10 * 86_400_000 + i * 1000),
    }));
    await ctx.db.insert(orders).values(old);
    const n = await createHookedOrder(ctx, other);
    const waiting = await createHookedOrder(ctx, other, { status: 'awaiting_customer' });
    const res = await call('GET', '/orders/active', other.ownerCookie);
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json().items as { id: string; number: number; placedAt: string }[];
    expect(items.map((i) => i.id)).toEqual(expect.arrayContaining([n.id, waiting.id]));
    expect(items).toHaveLength(302);
    expect(items.map((i) => i.number)).not.toContain(5000);
    expect(items.map((i) => i.number)).toContain(5300);
    expect([...items].sort((x, y) => Date.parse(x.placedAt) - Date.parse(y.placedAt)).map((i) => i.id)).toEqual(items.map((i) => i.id));
    expect(res.json().truncated).toBe(true);
    expect((await call('GET', '/orders/active', cashier)).json().truncated).toBe(false);
  });
});

describe('PATCH /orders/:id', () => {
  it('adres, tarif, telefon ve iç not: kart ve detay değişir; tutar, bölge ve müşteri kaydı değişmez; kayıtlar maskeli', async () => {
    const o = await accepted();
    const res = await call('PATCH', `/orders/${o.id}`, cashier, {
      version: o.version,
      addressLine: 'Test Sk. No 1 Daire 5',
      directions: 'Mavi kapı',
      customerPhone: '0533 765 43 21',
      internalNote: 'Zili çalmayın dedi',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().order.version).toBe(o.version + 1);
    const after = await row(o.id);
    expect(after).toMatchObject({
      addressLine: 'Test Sk. No 1 Daire 5',
      directions: 'Mavi kapı',
      customerPhone: '+905337654321',
      internalNote: 'Zili çalmayın dedi',
      totalKurus: o.totalKurus,
      zoneId: o.zoneId,
      neighborhood: o.neighborhood,
      customerId: o.customerId,
      status: 'accepted',
    });
    const [ev] = await eventsOf(o.id, 'order_edited');
    expect(ev).toMatchObject({ reason: 'address,directions,phone,internal_note', note: null });
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.entityId, o.id), eq(auditLog.action, 'order.edit')));
    const text = JSON.stringify([log!.data, ev!.data]);
    for (const secret of ['Daire 5', 'Mavi kapı', '7654321', '1234567', 'Zili']) expect(text).not.toContain(secret);

    const detail = await call('GET', `/orders/${o.id}`, cashier);
    expect(detail.json()).toMatchObject({ addressLine: 'Test Sk. No 1 Daire 5', internalNote: 'Zili çalmayın dedi' });
    // Mutfak iç notu görmez; fişe basılmaz
    const k = await call('GET', `/orders/${o.id}`, kitchen);
    expect(k.statusCode).toBe(200);
    expect(k.body).not.toContain('Zili');
    expect((await call('GET', `/orders/${o.id}/receipt?type=delivery`, cashier)).body).not.toContain('Zili');
  });

  it('ödeme yöntemi: teslimden sonra aynı iş gününde düzeltilir, ertesi gün düzeltilemez', async () => {
    const o = await accepted();
    for (const to of ['on_the_way', 'delivered']) await call('POST', `/orders/${o.id}/advance`, cashier, { to });
    let cur = await row(o.id);
    const res = await call('PATCH', `/orders/${o.id}`, cashier, { version: cur.version, paymentMethod: 'card_on_delivery' });
    expect(res.statusCode, res.body).toBe(200);
    cur = await row(o.id);
    expect(cur).toMatchObject({ paymentMethod: 'card_on_delivery', paymentStatus: 'paid', status: 'delivered', totalKurus: o.totalKurus });
    const [ev] = await eventsOf(o.id, 'payment_method_changed');
    expect(ev!.data).toMatchObject({ by: 'panel', from: 'cash_on_delivery', to: 'card_on_delivery' });
    // Teslim edilen siparişte adres değişmez
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: cur.version, addressLine: 'Yeni adres 1' }), 409, 'order_not_editable');

    await ctx.db.update(orders).set({ deliveredAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(orders.id, o.id));
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: cur.version, paymentMethod: 'cash_on_delivery' }), 409, 'order_not_editable');
  });

  it('gel-al: kasada ödeme kapıda karta çevrilebilir; adres kabul edilmez', async () => {
    const o = await accepted('pickup');
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: o.version, addressLine: 'Bir adres 1' }), 409, 'order_not_editable');
    const r = await call('PATCH', `/orders/${o.id}`, cashier, { version: o.version, paymentMethod: 'card_on_delivery' });
    expect(r.statusCode, r.body).toBe(200);
  });

  it('ödeme kuralları: online kart kilitli, kapalı yöntem ve markasız yemek kartı reddedilir, para üstü toplamdan az olamaz', async () => {
    const o = await accepted();
    const patch = (body: Record<string, unknown>) => call('PATCH', `/orders/${o.id}`, cashier, { version: o.version, ...body });
    expectError(await patch({ paymentMethod: 'online_card' }), 422, 'payment_method_locked');
    expectError(await patch({ paymentMethod: 'pay_at_counter' }), 422, 'payment_method_unavailable');
    expectError(await patch({ paymentMethod: 'meal_card_on_delivery' }), 400, 'validation_error');
    expectError(await patch({ paymentMethod: 'meal_card_on_delivery', mealCardBrand: 'edenred' }), 422, 'meal_card_brand_unavailable');
    expectError(await patch({ changeForKurus: 100 }), 422, 'invalid_change');
    await ctx.db.update(orders).set({ paymentMethod: 'online_card' }).where(eq(orders.id, o.id));
    expectError(await patch({ paymentMethod: 'cash_on_delivery' }), 422, 'payment_method_locked');
    expect((await row(o.id)).version).toBe(o.version);
  });

  it('sürüm zorunlu ve eski sürüm 409; değişmeyen istek sürümü artırmaz; yabancı numara 400; iptal edilmiş sipariş 409', async () => {
    const o = await accepted();
    expect((await call('PATCH', `/orders/${o.id}`, cashier, { addressLine: 'Yeni adres 1' })).statusCode).toBe(400);
    expect((await call('PATCH', `/orders/${o.id}`, cashier, { version: o.version })).statusCode).toBe(400);
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: o.version - 1, addressLine: 'Yeni adres 1' }), 409, 'version_conflict');
    expect((await call('PATCH', `/orders/${o.id}`, cashier, { version: o.version, addressLine: o.addressLine })).json().order.version).toBe(o.version);
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: o.version, customerPhone: '+49 151 23456789' }), 400, 'validation_error');
    await call('POST', `/orders/${o.id}/cancel`, cashier, { reason: 'other', note: 'test' });
    const c = await row(o.id);
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: c.version, addressLine: 'Yeni adres 1' }), 409, 'order_not_editable');
    expectError(await call('PATCH', `/orders/${o.id}`, cashier, { version: c.version, paymentMethod: 'card_on_delivery' }), 409, 'order_not_editable');
  });

  it('yetki ve tenant yalıtımı: mutfak ve kurye 403, başka işletme 404 ve sipariş değişmez', async () => {
    const o = await accepted();
    const body = { version: o.version, addressLine: 'Saldırgan adresi 1' };
    expect((await call('PATCH', `/orders/${o.id}`, kitchen, body)).statusCode).toBe(403);
    expect((await call('PATCH', `/orders/${o.id}`, courier.cookie, body)).statusCode).toBe(403);
    expect((await call('PATCH', `/orders/${o.id}`, other.ownerCookie, body)).statusCode).toBe(404);
    expect(await row(o.id)).toMatchObject({ addressLine: o.addressLine, version: o.version });
  });
});

describe('telefon siparişi: müşteri numarası', () => {
  const manual = (customerPhone: string, extra: Record<string, unknown> = {}) =>
    call('POST', '/orders/manual', cashier, {
      items: [{ productId: s.pideId, quantity: 1, optionIds: [s.acisizId] }],
      fulfillmentType: 'pickup',
      customerName: 'Sabit Hatlı',
      customerPhone,
      paymentMethod: 'pay_at_counter',
      ...extra,
    });

  it('sabit hat kabul edilir ama WhatsApp bildirimi kapanır; cep numarasında onay korunur; yabancı numara reddedilir', async () => {
    const land = await manual('0354 212 34 56', { notifyWhatsapp: true });
    expect(land.statusCode, land.body).toBe(200);
    expect(await row(land.json().order.id)).toMatchObject({ customerPhone: '+903542123456', statusNotifyChannel: 'none', sourceMeta: { notifyConsent: false } });
    const mobile = await manual(freshPhone(), { notifyWhatsapp: true });
    expect(await row(mobile.json().order.id)).toMatchObject({ statusNotifyChannel: 'whatsapp' });
    expectError(await manual('+49 30 901820'), 400, 'validation_error');
  });
});
