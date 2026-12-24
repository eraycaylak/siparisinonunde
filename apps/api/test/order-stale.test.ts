// Açık kalan sipariş (işletme "Teslim edildi"ye basmayı unuttu): müşterinin yeni siparişini engellemez, panelden toplu
// kapatılır, müşteriye geç mesaj gitmez. Gecikme bildirimi mesaj gidemediyse bunu söyler.

import { closingPath, isStaleOpenOrder } from '@siparis/core';
import { orders } from '@siparis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OutboundPayload } from '../src/services/messaging/outbound';
import { createTestContext, type TestContext } from './helpers';
import { HOUR, MIN, conversationFor, createOrderWithHooks, flushNotify, getOrder, inbound, lastOut, outCodes, pendingJobs, setupWaTenant, type WaSetup } from './wa-helpers';

let ctx: TestContext;
let t: WaSetup;
let owner: { cookie: string };
let seq = 0;
const nextPhone = () => `+90536${String(1_000_000 + seq++).slice(-7)}`;
const ago = (ms: number) => new Date(Date.now() - ms);

beforeAll(async () => {
  ctx = await createTestContext();
  t = await setupWaTenant(ctx, { name: 'Unutkan Döner' });
  owner = await ctx.createStaff(t.tenantId, 'owner');
});
afterAll(async () => {
  await ctx.close();
});

const post = (url: string, body: unknown, cookie = owner.cookie) => ctx.request({ method: 'POST', url: `/api/v1/panel${url}`, cookie, body });

async function chatOrder(status: 'accepted' | 'preparing' | 'ready' | 'on_the_way' | 'new', etaAgoMs: number, extra: Partial<typeof orders.$inferInsert> = {}) {
  const phone = nextPhone();
  await inbound(ctx, t.account, { phone }, { type: 'text', text: 'merhaba' });
  const conv = (await conversationFor(ctx.db, t.account, phone))!;
  const order = await createOrderWithHooks(ctx, t, {
    status,
    extra: { customerId: conv.customerId, conversationId: conv.id, customerPhone: phone, fulfillmentType: 'delivery', placedAt: ago(etaAgoMs + HOUR), acceptedAt: ago(etaAgoMs + HOUR), estimatedReadyAt: ago(etaAgoMs), ...extra },
  });
  await flushNotify(ctx);
  return { phone, conv, order };
}

describe('WhatsApp: açık kalan sipariş yeni siparişi engellemez', () => {
  const next = { now: new Date(Date.now() + 13 * HOUR) };
  it('tahmini saati 3 saatten çok geçmişse müşteri menü bağlantılı karşılama alır, durum kartı almaz', async () => {
    const { phone, conv } = await chatOrder('on_the_way', 6 * 24 * HOUR);
    const before = (await outCodes(ctx.db, conv.id)).length;
    await inbound(ctx, t.account, { phone }, { type: 'text', text: 'merhaba sipariş vermek istiyorum' }, next);
    const codes = (await outCodes(ctx.db, conv.id)).slice(before);
    expect(codes).toEqual(['M01']);
  });

  it('süren siparişte durum kartı sürer ve yeni sipariş için menü bağlantısı taşır', async () => {
    const { phone, conv } = await chatOrder('on_the_way', -20 * MIN);
    await inbound(ctx, t.account, { phone }, { type: 'text', text: 'siparişim nerede' });
    const out = (await lastOut(ctx.db, conv.id))!;
    expect((out.payload as unknown as OutboundPayload).code).toBe('M26');
    expect(out.body).toMatch(/Yeni sipariş: http.+\/m\//);
  });
});

describe('POST /panel/orders/close-stale', () => {
  it('ara adımlarla teslim edildi yazar, ödeme alınmış sayılır, müşteriye HİÇ mesaj gitmez', async () => {
    const a = await chatOrder('accepted', 5 * HOUR);
    const b = await chatOrder('ready', 5 * HOUR);
    const counts = async () => [(await outCodes(ctx.db, a.conv.id)).length, (await outCodes(ctx.db, b.conv.id)).length];
    const before = await counts();
    const res = await post('/orders/close-stale', { ids: [a.order.id, b.order.id], to: 'delivered' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ closed: 2, skipped: 0 });
    for (const x of [a, b]) expect(await getOrder(ctx.db, x.order.id)).toMatchObject({ status: 'delivered', paymentStatus: 'paid' });
    expect((await pendingJobs(ctx.db, 'order.notify_customer')).filter((j) => [a.order.id, b.order.id].includes((j.payload as { orderId: string }).orderId))).toHaveLength(0);
    await flushNotify(ctx);
    expect(await counts()).toEqual(before);
  });

  it('iptal: işletme iptali olarak kaydedilir; süren ve yeni sipariş atlanır', async () => {
    const old = await chatOrder('on_the_way', 4 * HOUR);
    const live = await chatOrder('accepted', HOUR);
    const fresh = await chatOrder('new', 10 * HOUR);
    const res = await post('/orders/close-stale', { ids: [old.order.id, live.order.id, fresh.order.id], to: 'cancelled' });
    expect(res.json()).toEqual({ closed: 1, skipped: 2 });
    expect(await getOrder(ctx.db, old.order.id)).toMatchObject({ status: 'cancelled', cancelledBy: 'tenant', cancelReason: 'other' });
    expect((await getOrder(ctx.db, live.order.id)).status).toBe('accepted');
    expect((await getOrder(ctx.db, fresh.order.id)).status).toBe('new');
  });

  it('tenant yalıtımı ve yetki: başka işletmenin siparişi kapanmaz; mutfak ve kurye 403', async () => {
    const { order } = await chatOrder('accepted', 5 * HOUR);
    const other = await ctx.createTenantWithOwner();
    expect((await post('/orders/close-stale', { ids: [order.id], to: 'delivered' }, other.ownerCookie)).json()).toEqual({ closed: 0, skipped: 1 });
    expect((await getOrder(ctx.db, order.id)).status).toBe('accepted');
    for (const role of ['kitchen', 'courier'] as const) {
      const staff = await ctx.createStaff(t.tenantId, role);
      expect((await post('/orders/close-stale', { ids: [order.id], to: 'delivered' }, staff.cookie)).statusCode).toBe(403);
    }
  });

  it('kurallar: 3 saat sınırı ve kanonik ara adımlar', () => {
    const now = new Date('2026-09-20T12:00:00Z');
    const at = (h: number) => new Date(now.getTime() - h * HOUR);
    expect(isStaleOpenOrder({ status: 'accepted', estimatedReadyAt: at(3), placedAt: at(4) }, now)).toBe(true);
    expect(isStaleOpenOrder({ status: 'accepted', estimatedReadyAt: at(2.9), placedAt: at(9) }, now)).toBe(false);
    expect(isStaleOpenOrder({ status: 'new', placedAt: at(99) }, now)).toBe(false);
    expect(closingPath('accepted', 'pickup')).toEqual(['ready', 'delivered']);
    expect(closingPath('preparing', 'delivery')).toEqual(['ready', 'delivered']);
    expect(closingPath('delivered', 'delivery')).toEqual([]);
  });
});

describe('POST /panel/orders/:id/delay: müşteriye ulaşıp ulaşmadığı söylenir', () => {
  it('açık WhatsApp penceresinde true; SMS ile doğrulanan siparişte false', async () => {
    const wa = await chatOrder('accepted', -20 * MIN);
    expect((await post(`/orders/${wa.order.id}/delay`, { extraMinutes: 10 })).json().customerNotified).toBe(true);
    const sms = await chatOrder('accepted', -20 * MIN, { verificationMethod: 'sms_otp', statusNotifyChannel: 'sms' });
    const res = await post(`/orders/${sms.order.id}/delay`, { extraMinutes: 10 });
    expect(res.statusCode).toBe(200);
    expect(res.json().customerNotified).toBe(false);
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, sms.order.id));
    expect(o!.delayNoticeCount).toBe(1);
  });
});
