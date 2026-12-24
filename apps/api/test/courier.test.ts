// Kurye API'si (14 §6.3, 04 §9): yalnız kendine atanmış siparişler; tam telefon yalnız burada; başkasının siparişi 404.

import { branchEvents, branches, orderDeliveryAttempts, orderEvents, orders } from '@siparis/db';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext } from './helpers';
import { createHookedOrder, setupStore, stubExternalJobs, type StoreFixture } from './orders-helpers';

let ctx: TestContext;
let s: StoreFixture;
let other: StoreFixture;
let burak: { user: { id: string }; cookie: string };
let ali: { user: { id: string }; cookie: string };

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  s = await setupStore(ctx, { wa: 'connected' });
  other = await setupStore(ctx, { wa: 'connected' });
  burak = await ctx.createStaff(s.tenantId, 'courier');
  ali = await ctx.createStaff(s.tenantId, 'courier');
});
afterAll(async () => {
  await ctx.close();
});

async function assignedOrder(courierId: string, changeFor?: number) {
  const o = await createHookedOrder(ctx, s);
  await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${o.id}/accept`, cookie: s.ownerCookie, body: { etaMinutes: 20 } });
  if (changeFor) await ctx.db.update(orders).set({ changeForKurus: changeFor }).where(eq(orders.id, o.id));
  const r = await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${o.id}/assign-courier`, cookie: s.ownerCookie, body: { userId: courierId } });
  expect(r.statusCode, r.body).toBe(200);
  return o;
}

/** Siparişi kuryeye atar ve yola çıkarır (teslim/teslim edilemedi testleri için). */
async function onTheWayOrder(courierId: string, cookie: string) {
  const o = await assignedOrder(courierId);
  const r = await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/on-the-way`, cookie });
  expect(r.statusCode, r.body).toBe(200);
  return o;
}

async function eventsOf(orderId: string, type: string) {
  return ctx.db.select().from(orderEvents).where(and(eq(orderEvents.orderId, orderId), eq(orderEvents.type, type)));
}

describe('kurye görünümü', () => {
  it('GET /courier/orders: yalnız bana atanmış açık siparişler; tam telefon, adres, tahsilat ve para üstü', async () => {
    const mine = await assignedOrder(burak.user.id, 20000);
    const theirs = await assignedOrder(ali.user.id);
    const res = await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: burak.cookie });
    expect(res.statusCode, res.body).toBe(200);
    const ids = res.json().items.map((i: { id: string }) => i.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    const dto = res.json().items.find((i: { id: string }) => i.id === mine.id);
    expect(dto).toMatchObject({
      customerPhone: '+905321234567',
      addressLine: 'Test Sk. No 1',
      paymentMethod: 'cash_on_delivery',
      totalKurus: 16000,
      changeForKurus: 20000,
      changeKurus: 4000,
      status: 'accepted',
    });
    expect(dto.items[0]).toEqual({ name: 'Kıymalı Pide', quantity: 1, options: ['Acısız'], note: null });
  });

  it('başka kuryenin ya da başka işletmenin siparişi 404', async () => {
    const theirs = await assignedOrder(ali.user.id);
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${theirs.id}/on-the-way`, cookie: burak.cookie }), 404, 'not_found');
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${theirs.id}/delivered`, cookie: burak.cookie, body: {} }), 404, 'not_found');
    const foreign = await createHookedOrder(ctx, other);
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${foreign.id}/on-the-way`, cookie: burak.cookie }), 404, 'not_found');
    const [t] = await ctx.db.select().from(orders).where(eq(orders.id, theirs.id));
    expect(t!.status).toBe('accepted');
  });

  it('Yola çıktım → on_the_way; Teslim ettim → delivered + ödendi; teslimden sonra listede yok', async () => {
    const o = await assignedOrder(burak.user.id);
    const a = await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/on-the-way`, cookie: burak.cookie });
    expect(a.statusCode, a.body).toBe(200);
    expect(a.json().status).toBe('on_the_way');
    const d = await ctx.request({
      method: 'POST',
      url: `/api/v1/courier/orders/${o.id}/delivered`,
      cookie: burak.cookie,
      body: { paidWith: 'card_on_delivery' },
    });
    expect(d.statusCode, d.body).toBe(200);
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'delivered', paymentStatus: 'paid', paymentMethod: 'card_on_delivery' });
    const list = await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: burak.cookie });
    expect(list.json().items.map((i: { id: string }) => i.id)).not.toContain(o.id);
    expect(list.json().deliveredToday).toBeGreaterThanOrEqual(1);
  });

  it('mutfakta hazırlanan sipariş için "Yola çıktım" anlaşılır 409 (durum kodu içermez)', async () => {
    const o = await assignedOrder(burak.user.id);
    await ctx.db.update(orders).set({ status: 'preparing' }).where(eq(orders.id, o.id));
    const res = await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/on-the-way`, cookie: burak.cookie });
    expectError(res, 409, 'order_not_ready');
    expect(res.json().error.message).not.toMatch(/preparing|on_the_way/);
    await ctx.db.update(orders).set({ status: 'cancelled', cancelledBy: 'tenant', cancelReason: 'other' }).where(eq(orders.id, o.id));
  });

  it('iptal edilen sipariş için aksiyon reddedilir', async () => {
    const o = await assignedOrder(burak.user.id);
    await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${o.id}/cancel`, cookie: s.ownerCookie, body: { reason: 'courier_issue' } });
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/on-the-way`, cookie: burak.cookie }), 409, 'order_cancelled');
  });

  it('oturumsuz ve mutfak rolü erişemez', async () => {
    expect((await ctx.request({ method: 'GET', url: '/api/v1/courier/orders' })).statusCode).toBe(401);
    const kitchen = await ctx.createStaff(s.tenantId, 'kitchen');
    expect((await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: kitchen.cookie })).statusCode).toBe(403);
  });

  // -------------------------------------------------------------------------
  // Kapıda ödeme yöntemi (denetim H10, H11)

  it('kurye tarafından seçilemeyen yöntemler reddedilir (online kart, kasada, markasız yemek kartı)', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    const deliver = (body: Record<string, unknown>) =>
      ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/delivered`, cookie: burak.cookie, body });
    expectError(await deliver({ paidWith: 'online_card' }), 400, 'validation_error');
    expectError(await deliver({ paidWith: 'pay_at_counter' }), 400, 'validation_error');
    expectError(await deliver({ paidWith: 'meal_card_on_delivery' }), 400, 'validation_error');
    expectError(await deliver({ paidWith: 'meal_card_on_delivery', mealCardBrand: 'setcard' }), 422, 'meal_card_brand_unavailable');
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'on_the_way', paymentMethod: 'cash_on_delivery', paymentStatus: 'unpaid' });
  });

  it('şubede kapalı yöntem 422 döner ve listede hiç önerilmez', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    await ctx.db.update(branches).set({ paymentMethods: ['cash_on_delivery'] }).where(eq(branches.id, s.branchId));
    try {
      const list = await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: burak.cookie });
      const dto = list.json().items.find((i: { id: string }) => i.id === o.id);
      expect(dto.allowedPaymentMethods).toEqual(['cash_on_delivery']);
      expectError(
        await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/delivered`, cookie: burak.cookie, body: { paidWith: 'card_on_delivery' } }),
        422,
        'payment_method_unavailable',
      );
    } finally {
      await ctx.db
        .update(branches)
        .set({ paymentMethods: ['cash_on_delivery', 'card_on_delivery', 'meal_card_on_delivery', 'pay_at_counter'] })
        .where(eq(branches.id, s.branchId));
    }
  });

  it('ödeme yöntemi değişikliği olay günlüğüne eski değeriyle yazılır', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    const d = await ctx.request({
      method: 'POST',
      url: `/api/v1/courier/orders/${o.id}/delivered`,
      cookie: burak.cookie,
      body: { paidWith: 'meal_card_on_delivery', mealCardBrand: 'multinet' },
    });
    expect(d.statusCode, d.body).toBe(200);
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'delivered', paymentStatus: 'paid', paymentMethod: 'meal_card_on_delivery', mealCardBrand: 'multinet' });
    const events = await eventsOf(o.id, 'payment_method_changed');
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({ by: 'courier', from: 'cash_on_delivery', to: 'meal_card_on_delivery', toMealCardBrand: 'multinet' });
  });

  // online_card BUGÜN UYKUDA: vitrin bu yöntemi seçtirmiyor (Faz 2 — ödeme sağlayıcısı entegrasyonu). Test
  // davranışı SABİTLİYOR: Faz 2 açıldığında kurye "teslim ettim" dediği için sipariş ÖDENDİ sayılmamalı, aksi
  // halde sağlayıcıdan tahsil edilmemiş sipariş kasa raporunda ödenmiş görünür ve fark hiç yakalanmaz
  // (denetim 2026-10-05 LOW 2). Sipariş durumu normal ilerler, yalnız ödeme alanlarına DOKUNULMAZ.
  it('online_card siparişinde teslim ÖDENDİ yazmaz (ödemeyi sağlayıcı yazar) ve yöntem kapıda değiştirilemez', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    // Vitrin bu yöntemi henüz üretmiyor; sipariş satırı doğrudan kurulur (Faz 2 sonrası gerçek yol aynı duruma düşer)
    await ctx.db.update(orders).set({ paymentMethod: 'online_card' }).where(eq(orders.id, o.id));

    // Kurye yöntemi kapıda DEĞİŞTİREMEZ: ödemesi kapıda alınmayan siparişte 422
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/delivered`, cookie: burak.cookie, body: { paidWith: 'cash_on_delivery' } }),
      422,
      'payment_method_locked',
    );

    const d = await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/delivered`, cookie: burak.cookie, body: {} });
    expect(d.statusCode, d.body).toBe(200);
    expect(d.json().status).toBe('delivered');
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'delivered', paymentMethod: 'online_card', paymentStatus: 'unpaid' });
    expect(row!.paidAt).toBeNull();
    expect(row!.deliveredAt).not.toBeNull();
    expect(await eventsOf(o.id, 'payment_method_changed')).toHaveLength(0);
  });

  it('aynı yöntemle teslimde değişiklik olayı yazılmaz', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    const d = await ctx.request({
      method: 'POST',
      url: `/api/v1/courier/orders/${o.id}/delivered`,
      cookie: burak.cookie,
      body: { paidWith: 'cash_on_delivery' },
    });
    expect(d.statusCode, d.body).toBe(200);
    expect(await eventsOf(o.id, 'payment_method_changed')).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Teslim edilemedi (denetim H13)

  it('teslim edilemedi: sipariş durumu değişmez, deneme ve olay yazılır, panele olay gider', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    const res = await ctx.request({
      method: 'POST',
      url: `/api/v1/courier/orders/${o.id}/undeliverable`,
      cookie: burak.cookie,
      body: { reason: 'customer_absent' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('on_the_way');
    expect(res.json().order).toMatchObject({ deliveryAttempts: 1, lastDeliveryFailure: { reason: 'customer_absent', note: null } });
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'on_the_way', paymentStatus: 'unpaid', deliveredAt: null });
    const attempts = await ctx.db.select().from(orderDeliveryAttempts).where(eq(orderDeliveryAttempts.orderId, o.id));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ tenantId: s.tenantId, reason: 'customer_absent', courierUserId: burak.user.id });
    const failedEvents = await eventsOf(o.id, 'delivery_failed');
    expect(failedEvents).toHaveLength(1);
    // Panel olayı sebep + deneme sayısı taşır; serbest metin açıklama YÜKE GİRMEZ (mutfak projeksiyonu yalnız
    // bilinen kişisel alan adlarını temizler, tanımadığı bir `note` fiyatsız mutfak ekranına düşerdi)
    const [sse] = await ctx.db
      .select()
      .from(branchEvents)
      .where(and(eq(branchEvents.branchId, s.branchId), eq(branchEvents.type, 'order.updated')))
      .orderBy(desc(branchEvents.seq))
      .limit(1);
    expect(sse!.payload).toMatchObject({ change: 'delivery_failed', reason: 'customer_absent', attempts: 1 });
    expect(sse!.payload).not.toHaveProperty('note');
    // Sipariş hâlâ kuryenin listesinde: işletme karar verene kadar düşmez
    const list = await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: burak.cookie });
    expect(list.json().items.map((i: { id: string }) => i.id)).toContain(o.id);
  });

  it('teslim edilemedi: "Diğer" sebebinde açıklama zorunlu, yolda olmayan sipariş reddedilir', async () => {
    const ready = await assignedOrder(burak.user.id);
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${ready.id}/undeliverable`, cookie: burak.cookie, body: { reason: 'customer_absent' } }),
      409,
      'order_not_on_the_way',
    );
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/undeliverable`, cookie: burak.cookie, body: { reason: 'other' } }),
      400,
      'validation_error',
    );
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/undeliverable`, cookie: burak.cookie, body: { reason: 'kapi_kapali' } }),
      400,
      'validation_error',
    );
    const ok = await ctx.request({
      method: 'POST',
      url: `/api/v1/courier/orders/${o.id}/undeliverable`,
      cookie: burak.cookie,
      body: { reason: 'other', note: 'Bina yıkılmış' },
    });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('teslim edilemedi: başka kuryenin siparişi 404, teslim edilmiş sipariş 409', async () => {
    const theirs = await assignedOrder(ali.user.id);
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${theirs.id}/undeliverable`, cookie: burak.cookie, body: { reason: 'customer_absent' } }),
      404,
      'not_found',
    );
    const mine = await onTheWayOrder(burak.user.id, burak.cookie);
    await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${mine.id}/delivered`, cookie: burak.cookie, body: {} });
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${mine.id}/undeliverable`, cookie: burak.cookie, body: { reason: 'customer_absent' } }),
      409,
      'already_delivered',
    );
  });

  // -------------------------------------------------------------------------
  // Veri minimizasyonu (00 §7, 04 §9.2 Gizlilik)

  it('gel-al siparişinde adres, telefon ve koordinat dönmez; ödeme yöntemi değiştirilemez', async () => {
    const o = await createHookedOrder(ctx, s, { fulfillmentType: 'pickup' });
    await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${o.id}/accept`, cookie: s.ownerCookie, body: { etaMinutes: 20 } });
    // Panel gel-al siparişine kurye ATAMAZ (409); kayıt yine de kuryeye bağlı kalabilir (atamadan sonra teslim
    // türü değişmişse) → o durumda da kişisel veri dönmemeli
    await ctx.db.update(orders).set({ courierUserId: burak.user.id }).where(eq(orders.id, o.id));
    const list = await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: burak.cookie });
    const dto = list.json().items.find((i: { id: string }) => i.id === o.id);
    expect(dto).toMatchObject({ customerPhone: null, addressLine: null, neighborhood: null, lat: null, lng: null, zoneName: null, allowedPaymentMethods: [] });
    expectError(
      await ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/delivered`, cookie: burak.cookie, body: { paidWith: 'cash_on_delivery' } }),
      422,
      'payment_method_locked',
    );
  });

  // -------------------------------------------------------------------------
  // Panel önce teslim etti (denetim ISLEV-07)

  it('panel önce "Teslim edildi" dese de kuryenin kapıda aldığı yöntem kaydolur; ikinci gönderim olay çoğaltmaz', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    const byPanel = await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${o.id}/advance`, cookie: s.ownerCookie, body: { to: 'delivered' } });
    expect(byPanel.statusCode, byPanel.body).toBe(200);
    const deliver = (body: Record<string, unknown>) =>
      ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/delivered`, cookie: burak.cookie, body });
    const before = (await ctx.db.select().from(orders).where(eq(orders.id, o.id)))[0]!;

    expect((await deliver({})).json()).toEqual({ order: null, status: 'delivered' });
    expect((await ctx.db.select().from(orders).where(eq(orders.id, o.id)))[0]!.version).toBe(before.version);

    const r = await deliver({ paidWith: 'card_on_delivery' });
    expect(r.statusCode, r.body).toBe(200);
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'delivered', paymentMethod: 'card_on_delivery', paymentStatus: 'paid', version: before.version + 1 });
    expect(row!.deliveredAt).toEqual(before.deliveredAt);
    expect(await eventsOf(o.id, 'payment_method_changed')).toHaveLength(1);
    const [ev] = await ctx.db.select().from(branchEvents).where(eq(branchEvents.branchId, s.branchId)).orderBy(desc(branchEvents.seq)).limit(1);
    expect(ev!.payload).toMatchObject({ change: 'payment_method', order: { id: o.id, paymentMethod: 'card_on_delivery' } });

    await deliver({ paidWith: 'card_on_delivery' });
    expect(await eventsOf(o.id, 'payment_method_changed')).toHaveLength(1);
    expect((await eventsOf(o.id, 'status_changed')).filter((e) => e.toStatus === 'delivered')).toHaveLength(1);

    // Günler önce kapanmış teslimatın kasa kaydı kurye ekranından değişmez
    await ctx.db.update(orders).set({ deliveredAt: new Date(Date.now() - 13 * 3600_000) }).where(eq(orders.id, o.id));
    expectError(await deliver({ paidWith: 'cash_on_delivery' }), 409, 'delivery_closed');
  });

  // -------------------------------------------------------------------------
  // Bağlantı yokken basılan düğme (denetim KY-01)

  it('occurredAt: basıldığı an yazılır; gelecekteki ve önceki adımdan eski an sınırlanır', async () => {
    const act = (id: string, step: string, body: Record<string, unknown>) =>
      ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${id}/${step}`, cookie: burak.cookie, body });
    const at = (min: number) => new Date(Date.now() - min * 60_000);
    const o = await assignedOrder(burak.user.id);
    await ctx.db.update(orders).set({ acceptedAt: at(60) }).where(eq(orders.id, o.id));
    const out = at(40);
    const done = at(10);
    expect((await act(o.id, 'on-the-way', { occurredAt: out.toISOString() })).statusCode).toBe(200);
    const d = await act(o.id, 'delivered', { occurredAt: done.toISOString(), paidWith: 'card_on_delivery' });
    expect(d.statusCode, d.body).toBe(200);
    const [row] = await ctx.db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: 'delivered', onTheWayAt: out, deliveredAt: done, paidAt: done });

    const early = await onTheWayOrder(burak.user.id, burak.cookie);
    expect((await act(early.id, 'delivered', { occurredAt: at(300).toISOString() })).statusCode).toBe(200);
    const [e] = await ctx.db.select().from(orders).where(eq(orders.id, early.id));
    expect(e!.deliveredAt).toEqual(e!.onTheWayAt);

    const future = await onTheWayOrder(burak.user.id, burak.cookie);
    expect((await act(future.id, 'delivered', { occurredAt: at(-300).toISOString() })).statusCode).toBe(200);
    const [f] = await ctx.db.select().from(orders).where(eq(orders.id, future.id));
    expect(f!.deliveredAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expectError(await act(future.id, 'delivered', { occurredAt: 'dün' }), 400, 'validation_error');
  });

  it('yanıtı kaybolup yeniden gönderilen "teslim edilemedi" tek deneme sayılır', async () => {
    const o = await onTheWayOrder(burak.user.id, burak.cookie);
    await ctx.db.update(orders).set({ onTheWayAt: new Date(Date.now() - 600_000) }).where(eq(orders.id, o.id));
    const send = (occurredAt: string) =>
      ctx.request({ method: 'POST', url: `/api/v1/courier/orders/${o.id}/undeliverable`, cookie: burak.cookie, body: { reason: 'customer_absent', occurredAt } });
    const first = new Date(Date.now() - 120_000).toISOString();
    expect((await send(first)).statusCode).toBe(200);
    expect((await send(first)).statusCode).toBe(200);
    expect(await ctx.db.select().from(orderDeliveryAttempts).where(eq(orderDeliveryAttempts.orderId, o.id))).toHaveLength(1);
    expect((await send(new Date().toISOString())).statusCode).toBe(200);
    expect(await ctx.db.select().from(orderDeliveryAttempts).where(eq(orderDeliveryAttempts.orderId, o.id))).toHaveLength(2);
  });

  it('listede ve panel detayında şubenin ili/ilçesi, listede kabul edilen yemek kartları gelir (KY-05)', async () => {
    const o = await assignedOrder(burak.user.id);
    await ctx.db.update(branches).set({ city: 'Kayseri', district: 'Melikgazi', mealCardBrands: ['multinet'] }).where(eq(branches.id, s.branchId));
    const list = await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: burak.cookie });
    expect(list.json().items.find((i: { id: string }) => i.id === o.id)).toMatchObject({
      branchCity: 'Kayseri',
      branchDistrict: 'Melikgazi',
      acceptedMealCardBrands: ['multinet'],
    });
    const detail = await ctx.request({ method: 'GET', url: `/api/v1/panel/orders/${o.id}`, cookie: s.ownerCookie });
    expect(detail.json()).toMatchObject({ branchCity: 'Kayseri', branchDistrict: 'Melikgazi' });
  });
});
