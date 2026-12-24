// Storefront checkout (14 §6.2): quote, sipariş oluşturma (Akış A/B, SMS modu), idempotency, hız sınırı, kapalı durum.

import { LEGAL_DOCUMENT_VERSION, ORDER_CODE_PATTERN } from '@siparis/core';
import {
  branches,
  customers,
  deliveryZones,
  featureFlags,
  jobs,
  legalAcceptances,
  openingHours,
  orderItemOptions,
  orderItems,
  orderVerificationCodes,
  orders,
  otpVerifications,
  tenants,
} from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { legalTextDigest } from '../src/services/orders/legal-gate';
import { verifyCustomerCookie } from '../src/services/orders/storefront-cookies';
import { createTestContext, expectError, type TestContext } from './helpers';
import {
  createLinkToken,
  freshIp,
  freshPhone,
  jobsFor,
  orderBody,
  placeOrder,
  setupStore,
  stubExternalJobs,
  type StoreFixture,
} from './orders-helpers';

let ctx: TestContext;
let s: StoreFixture;

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  s = await setupStore(ctx, { wa: 'connected' });
});
afterAll(async () => {
  await ctx.close();
});

describe('POST /store/:slug/quote', () => {
  it('fiyatı sunucuda hesaplar (seçenek farkı + teslimat ücreti)', async () => {
    const res = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/${s.slug}/quote`,
      body: {
        items: [
          { productId: s.pideId, quantity: 2, optionIds: [s.aciliId, s.kasarId] },
          { productId: s.ayranId, quantity: 1 },
        ],
        fulfillmentType: 'delivery',
        neighborhood: 'medrese mah.',
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const q = res.json();
    expect(q.subtotalKurus).toBe(2 * (15000 + 2500) + 2500);
    expect(q.deliveryFeeKurus).toBe(1000);
    expect(q.totalKurus).toBe(q.subtotalKurus + 1000);
    expect(q.zone).toMatchObject({ id: s.zoneMerkezId, name: 'Merkez' });
    expect(q.problems).toEqual([]);
    expect(q.lines[0].options.map((o: { optionName: string }) => o.optionName)).toEqual(['Acılı', 'Kaşar']);
  });

  it('problemleri Türkçe döndürür: kısıtlı ürün, tükenen ürün, zorunlu seçenek, bölge dışı', async () => {
    const res = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/${s.slug}/quote`,
      body: {
        items: [
          { productId: s.rakiId, quantity: 1 },
          { productId: s.soldOutId, quantity: 1 },
          { productId: s.pideId, quantity: 1 },
        ],
        fulfillmentType: 'delivery',
        neighborhood: 'Olmayan',
      },
    });
    expect(res.statusCode).toBe(200);
    const codes = res.json().problems.map((p: { code: string }) => p.code);
    expect(codes).toEqual(expect.arrayContaining(['restricted_item', 'item_unavailable', 'option_rule_violation', 'out_of_delivery_area']));
    expect(res.json().problems[0].message).toMatch(/[a-zçğıöşü]/i);
  });

  it('min sepet altında problem döner; bilinmeyen işletme 404', async () => {
    const res = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/${s.slug}/quote`,
      body: { items: [{ productId: s.ayranId, quantity: 1 }], fulfillmentType: 'delivery', neighborhood: 'Karatepe' },
    });
    expect(res.json().meetsMinimum).toBe(false);
    expect(res.json().problems.map((p: { code: string }) => p.code)).toContain('min_basket_not_met');
    const nf = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/yok-boyle-isletme/quote`,
      body: { items: [{ productId: s.ayranId, quantity: 1 }], fulfillmentType: 'pickup' },
    });
    expect(nf.statusCode).toBe(404);
  });
});

describe('POST /store/:slug/orders — Akış B (WhatsApp kodu)', () => {
  it('awaiting_customer + kod + waLink + snapshot + yasal kabul + zaman aşımı işi; hatırla işaretsiz → müşteri çerezi yok', async () => {
    const body = orderBody(s);
    const res = await placeOrder(ctx, s.slug, body);
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json();
    expect(r.status).toBe('awaiting_customer');
    expect(r.verification).toMatchObject({ required: true, method: 'wa_code', smsAvailable: true });
    expect(r.verification.code).toMatch(ORDER_CODE_PATTERN);
    expect(r.verification.waLink).toBe(`https://wa.me/905550000099?text=${encodeURIComponent(`Sipariş kodu: ${r.verification.code}`)}`);
    expect(r.trackingUrl).toMatch(/^http:\/\/localhost:3000\/t\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    // "Bu cihazda hatırla" opt-in (03 §4.4): gövdede rememberDevice yok → çerez yazılmaz
    expect(res.cookies.find((c) => c.name === `sf_cust_${s.slug}`)).toBeUndefined();

    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, r.orderId));
    expect(o).toMatchObject({
      channel: 'web',
      status: 'awaiting_customer',
      verificationMethod: null,
      verifiedAt: null,
      trackingExpiresAt: null,
      fulfillmentType: 'delivery',
      neighborhood: 'Medrese',
      zoneName: 'Merkez',
      subtotalKurus: 37500,
      deliveryFeeKurus: 1000,
      totalKurus: 38500,
      changeForKurus: 50000,
      wantsCutlery: true,
      statusNotifyChannel: 'whatsapp',
    });
    expect(o!.customerPhone).toMatch(/^\+90532/);
    const items = await ctx.db.select().from(orderItems).where(eq(orderItems.orderId, o!.id));
    expect(items.map((i) => [i.name, i.quantity, i.unitPriceKurus, i.lineTotalKurus])).toEqual(
      expect.arrayContaining([
        ['Kıymalı Pide', 2, 15000, 35000],
        ['Ayran', 1, 2500, 2500],
      ]),
    );
    const opts = await ctx.db.select().from(orderItemOptions).where(eq(orderItemOptions.tenantId, s.tenantId));
    expect(opts.map((x) => x.optionName)).toEqual(expect.arrayContaining(['Acılı', 'Kaşar']));
    const legal = await ctx.db.select().from(legalAcceptances).where(eq(legalAcceptances.orderId, o!.id));
    expect(legal.map((l) => l.document).sort()).toEqual(['mesafeli_satis', 'on_bilgilendirme']);
    expect(legal[0]!.version).toBeTruthy();
    const [code] = await ctx.db.select().from(orderVerificationCodes).where(eq(orderVerificationCodes.orderId, o!.id));
    expect(code!.code).toBe(r.verification.code);
    expect(Math.round((code!.expiresAt.getTime() - Date.now()) / 60000)).toBe(30);
    const timeout = await jobsFor(ctx, o!.id, 'order.awaiting_timeout');
    expect(timeout).toHaveLength(1);
    expect(timeout[0]!.dedupeKey).toBe(`awaiting_timeout:${o!.id}`);
    expect(Math.round((timeout[0]!.runAt.getTime() - Date.now()) / 60000)).toBe(30);
    expect(await jobsFor(ctx, o!.id, 'order.alarm_step')).toHaveLength(0);
    // Numara doğrulanmadı: sipariş müşterisiz doğar, müşteri kaydı da açılmaz (order-identity.test.ts)
    expect(o!.customerId).toBeNull();
    expect(await ctx.db.select().from(customers).where(eq(customers.phoneE164, o!.customerPhone!))).toHaveLength(0);
  });

  it('"Bu cihazda hatırla": doğrulanmamış telefon çerez ALAMAZ (numarayı bilen başkasının adresini okuyamaz)', async () => {
    // Kurban: kayıtlı adresi olan müşteri
    const link = await createLinkToken(ctx, s);
    await ctx.db.update(customers).set({ phoneE164: '+905339876501', name: 'Kurban Ayşe' }).where(eq(customers.id, link.customerId));
    const body = orderBody(s, { customerPhone: '0533 987 65 01', rememberDevice: true });
    for (const res of [await placeOrder(ctx, s.slug, body), await placeOrder(ctx, s.slug, body)]) {
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().status).toBe('awaiting_customer');
      expect(res.cookies.find((c) => c.name === `sf_cust_${s.slug}`)).toBeUndefined();
    }
    // Başka müşterinin bağlantısı tekrar isteğine eklense de çerez yok
    const other = await createLinkToken(ctx, s);
    const replay = await placeOrder(ctx, s.slug, body, { cookie: other.cookie });
    expect(replay.cookies.find((c) => c.name === `sf_cust_${s.slug}`)).toBeUndefined();
  });

  it('"Bu cihazda hatırla": menü bağlantısıyla (Akış A) ve rememberDevice=true ise 90 günlük imzalı çerez, tekrarda da', async () => {
    const link = await createLinkToken(ctx, s);
    const body = orderBody(s, { rememberDevice: true });
    const on = await placeOrder(ctx, s.slug, body, { cookie: link.cookie });
    expect(on.statusCode, on.body).toBe(200);
    const cookie = on.cookies.find((c) => c.name === `sf_cust_${s.slug}`);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.path).toBe('/');
    expect(verifyCustomerCookie(ctx.config.SESSION_SECRET, cookie!.value)).toBe(link.customerId);
    expect(Math.round((cookie!.expires!.getTime() - Date.now()) / 86_400_000)).toBe(90);

    const replayOff = await placeOrder(ctx, s.slug, { ...body, rememberDevice: false }, { cookie: link.cookie });
    expect(replayOff.cookies.find((c) => c.name === `sf_cust_${s.slug}`)).toBeUndefined();
    const replayOn = await placeOrder(ctx, s.slug, body, { cookie: link.cookie });
    expect(replayOn.cookies.find((c) => c.name === `sf_cust_${s.slug}`)?.value).toBe(cookie!.value);
    // Bağlantı çerezi olmadan aynı anahtar: çerez yok
    const replayNoLink = await placeOrder(ctx, s.slug, body);
    expect(replayNoLink.cookies.find((c) => c.name === `sf_cust_${s.slug}`)).toBeUndefined();
  });

  it('idempotency: aynı anahtar → aynı yanıt, tek sipariş', async () => {
    const body = orderBody(s);
    const a = await placeOrder(ctx, s.slug, body);
    const b = await placeOrder(ctx, s.slug, body);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    const rows = await ctx.db
      .select()
      .from(orders)
      .where(and(eq(orders.tenantId, s.tenantId), eq(orders.idempotencyKey, body.idempotencyKey as string)));
    expect(rows).toHaveLength(1);
  });

  it('gel-al: kasada ödeme, adres gerekmez', async () => {
    const res = await placeOrder(
      ctx,
      s.slug,
      orderBody(s, { fulfillmentType: 'pickup', paymentMethod: 'pay_at_counter', addressLine: undefined, neighborhood: undefined, changeForKurus: undefined }),
    );
    expect(res.statusCode, res.body).toBe(200);
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, res.json().orderId));
    expect(o).toMatchObject({ fulfillmentType: 'pickup', deliveryFeeKurus: 0, addressLine: null, paymentMethod: 'pay_at_counter' });
  });
});

describe('POST /store/:slug/orders — Akış A (link çerezi)', () => {
  it('geçerli sf_link çerezi: doğrudan new, wa_link, konuşma ve müşteri bağlanır, alarm kurulur', async () => {
    const link = await createLinkToken(ctx, s);
    const res = await placeOrder(ctx, s.slug, orderBody(s), { cookie: link.cookie });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'new', verification: { required: false } });
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, res.json().orderId));
    expect(o).toMatchObject({
      channel: 'wa_link',
      verificationMethod: 'wa_link',
      conversationId: link.conversationId,
      customerId: link.customerId,
      linkTokenId: link.tokenId,
    });
    expect(o!.verifiedAt).toBeInstanceOf(Date);
    const alarms = await jobsFor(ctx, o!.id, 'order.alarm_step');
    expect(alarms.map((j) => j.dedupeKey).sort()).toEqual([2, 3, 4, 5, 6].map((n) => `alarm:${o!.id}:${n}`).sort());
    const [c] = await ctx.db.select().from(customers).where(eq(customers.id, link.customerId));
    // Formdaki telefon doğrulanmamıştır: müşteri kaydına yazılmaz (02 §8.3 kural 3), siparişte durur
    expect(c!.phoneE164).toBeNull();
    expect(o!.customerPhone).toMatch(/^\+90532/);
    expect(c!.orderCount).toBe(1);
  });

  it('Akış A: telefon boşsa WhatsApp müşterisinin numarası kullanılır (gel-al ve paket); numara TR cep değilse ve Akış B\'de zorunlu', async () => {
    const link = await createLinkToken(ctx, s);
    await ctx.db.update(customers).set({ phoneE164: '+905337001122' }).where(eq(customers.id, link.customerId));
    const pickup = { fulfillmentType: 'pickup', paymentMethod: 'pay_at_counter', neighborhood: undefined, addressLine: undefined, directions: undefined, changeForKurus: undefined, customerPhone: undefined };
    const res = await placeOrder(ctx, s.slug, orderBody(s, pickup), { cookie: link.cookie });
    expect(res.statusCode, res.body).toBe(200);
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, res.json().orderId));
    expect(o).toMatchObject({ customerPhone: '+905337001122', customerId: link.customerId, verificationMethod: 'wa_link' });
    const delivery = await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: undefined }), { cookie: link.cookie });
    expect(delivery.statusCode, delivery.body).toBe(200);
    const [d] = await ctx.db.select().from(orders).where(eq(orders.id, delivery.json().orderId));
    expect(d).toMatchObject({ status: 'new', fulfillmentType: 'delivery', customerPhone: '+905337001122' });
    // Yabancı ya da bilinmeyen numara: alan yine istenir (kurye arayamaz, SMS gitmez)
    for (const phoneE164 of ['+4915112345678', null]) {
      const other = await createLinkToken(ctx, s);
      await ctx.db.update(customers).set({ phoneE164 }).where(eq(customers.id, other.customerId));
      expectError(await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: undefined }), { cookie: other.cookie }), 400, 'validation_error');
    }
    // Akış B (bağlantı yok): gel-al da paket de zorunlu
    expectError(await placeOrder(ctx, s.slug, orderBody(s, pickup)), 400, 'validation_error');
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: undefined })), 400, 'validation_error');
  });

  it('geçersiz/başka işletmenin çerezi Akış B\'ye düşer', async () => {
    const res = await placeOrder(ctx, s.slug, orderBody(s), { cookie: `sf_link_${s.slug}=gecersiz-token-degeri-0123456789` });
    expect(res.json().status).toBe('awaiting_customer');
  });
});

describe('WhatsApp\'sız mod (SMS OTP)', () => {
  let sms: StoreFixture;
  beforeAll(async () => {
    sms = await setupStore(ctx, { wa: 'error' });
  });

  it('WhatsApp hatalıyken sms_otp; OTP gönder → yanlış kod → doğru kod → new', async () => {
    const res = await placeOrder(ctx, sms.slug, orderBody(sms));
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json();
    expect(r.verification).toEqual({ required: true, method: 'sms_otp', smsAvailable: true });
    const [o0] = await ctx.db.select().from(orders).where(eq(orders.id, r.orderId));
    expect(o0!.statusNotifyChannel).toBe('sms');

    const send = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/orders/${r.orderId}/sms-otp`,
      body: { phone: o0!.customerPhone },
      headers: { 'x-forwarded-for': freshIp() },
    });
    expect(send.statusCode, send.body).toBe(200);
    expect(send.json().phoneMasked).toMatch(/^0\*\*\* \*\*\* \d\d \d\d$/);
    const smsJobs = await jobsFor(ctx, r.orderId, 'sms.send');
    expect(smsJobs).toHaveLength(1);
    const payload = smsJobs[0]!.payload as { body: string; purpose: string; to: string };
    expect(payload.purpose).toBe('otp');
    expect(payload.to).toBe(o0!.customerPhone);
    // Kod gövdedeki "kodunuz:" ifadesinden alınır (rastgele işletme adında 6 rakam olabilir)
    const code = /kodunuz: (\d{6})/.exec(payload.body)![1]!;

    // 60 sn dolmadan yeniden gönderim yok
    const again = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/orders/${r.orderId}/sms-otp`,
      body: { phone: o0!.customerPhone },
      headers: { 'x-forwarded-for': freshIp() },
    });
    expect(again.statusCode).toBe(429);

    const wrong = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/orders/${r.orderId}/sms-verify`,
      body: { code: code === '000000' ? '111111' : '000000' },
    });
    expectError(wrong, 422, 'invalid_code');

    const ok = await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${r.orderId}/sms-verify`, body: { code } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe('new');
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, r.orderId));
    expect(o).toMatchObject({ status: 'new', verificationMethod: 'sms_otp' });
    expect(await jobsFor(ctx, r.orderId, 'order.alarm_step')).toHaveLength(5);
    const timeout = await jobsFor(ctx, r.orderId, 'order.awaiting_timeout');
    expect(timeout[0]!.status).toBe('cancelled');
  });

  it('telefonsuz istek siparişteki numaraya gider; takip yanıtı bekleyen kodu maskeli verir, kilitlenince/doğrulanınca vermez', async () => {
    const r = (await placeOrder(ctx, sms.slug, orderBody(sms))).json();
    const track = async () => (await ctx.request({ method: 'GET', url: new URL(r.trackingUrl).pathname.replace('/t/', '/api/v1/store/track/') })).json();
    expect((await track()).order.verification).toMatchObject({ method: 'sms_otp', smsCode: null });
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, r.orderId));
    const send = await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${r.orderId}/sms-otp`, body: {}, headers: { 'x-forwarded-for': freshIp() } });
    expect(send.statusCode, send.body).toBe(200);
    const job = (await jobsFor(ctx, r.orderId, 'sms.send'))[0]!.payload as { to: string };
    expect(job.to).toBe(o!.customerPhone);

    const t = await track();
    expect(t.order.verification.smsCode).toEqual({ phoneMasked: send.json().phoneMasked, expiresAt: send.json().expiresAt, resendAfterSec: expect.any(Number) });
    expect(t.order.verification.smsCode.resendAfterSec).toBeGreaterThan(50);
    expect(t.order.verification.smsCode.resendAfterSec).toBeLessThanOrEqual(60);
    expect(JSON.stringify(t)).not.toContain(o!.customerPhone!.slice(3));

    await ctx.db.update(otpVerifications).set({ attempts: 5 }).where(eq(otpVerifications.orderId, r.orderId));
    expect((await track()).order.verification.smsCode).toBeNull();
    await ctx.db.update(otpVerifications).set({ attempts: 0, expiresAt: new Date(Date.now() - 1000) }).where(eq(otpVerifications.orderId, r.orderId));
    expect((await track()).order.verification.smsCode).toBeNull();
  });

  it('5 hatalı denemeden sonra kod kilitlenir', async () => {
    const r = (await placeOrder(ctx, sms.slug, orderBody(sms))).json();
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, r.orderId));
    await ctx.request({
      method: 'POST',
      url: `/api/v1/store/orders/${r.orderId}/sms-otp`,
      body: { phone: o!.customerPhone },
      headers: { 'x-forwarded-for': freshIp() },
    });
    const job = (await jobsFor(ctx, r.orderId, 'sms.send'))[0]!;
    const code = /kodunuz: (\d{6})/.exec((job.payload as { body: string }).body)![1]!;
    const bad = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 4; i++) {
      expectError(await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${r.orderId}/sms-verify`, body: { code: bad } }), 422, 'invalid_code');
    }
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${r.orderId}/sms-verify`, body: { code: bad } }), 422, 'code_locked');
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${r.orderId}/sms-verify`, body: { code } }), 422, 'code_locked');
  });

  it('WhatsApp da SMS de yoksa: awaiting_customer, doğrulama yöntemi yok (işletmeyi arama talimatı)', async () => {
    const none = await setupStore(ctx, { wa: 'none' });
    await ctx.db.update(tenants).set({ smsFallbackEnabled: false }).where(eq(tenants.id, none.tenantId));
    const res = await placeOrder(ctx, none.slug, orderBody(none));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('awaiting_customer');
    expect(res.json().verification).toEqual({ required: true, smsAvailable: false });
    const otp = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/orders/${res.json().orderId}/sms-otp`,
      body: { phone: '05321234567' },
      headers: { 'x-forwarded-for': freshIp() },
    });
    expectError(otp, 409, 'sms_unavailable');
  });

  it('platform sms_fallback kill-switch kapalıysa SMS sunulmaz', async () => {
    await ctx.db.insert(featureFlags).values({ key: 'sms_fallback', enabled: false, kind: 'kill_switch' }).onConflictDoUpdate({
      target: featureFlags.key,
      set: { enabled: false },
    });
    const res = await placeOrder(ctx, sms.slug, orderBody(sms));
    expect(res.json().verification).toEqual({ required: true, smsAvailable: false });
    await ctx.db.update(featureFlags).set({ enabled: true }).where(eq(featureFlags.key, 'sms_fallback'));
  });
});

describe('kurallar ve korumalar', () => {
  it('canlıya geçmemiş işletme (web_live_at boş) → 409 ordering_closed; vitrin sipariş kapalı gösterir', async () => {
    const x = await setupStore(ctx, { wa: 'connected' });
    await ctx.db.update(tenants).set({ webLiveAt: null }).where(eq(tenants.id, x.tenantId));
    expectError(await placeOrder(ctx, x.slug, orderBody(x)), 409, 'ordering_closed');
    const view = await ctx.request({ method: 'GET', url: `/api/v1/store/${x.slug}` });
    expect(view.json()).toMatchObject({ live: false, orderingEnabled: false, branch: { orderingState: 'paused', phone: null } });
    await ctx.db.update(tenants).set({ webLiveAt: new Date() }).where(eq(tenants.id, x.tenantId));
    const ok = await placeOrder(ctx, x.slug, orderBody(x));
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('konumsuz seçilen yarıçap bölgesi kabul edilir ama kartta "müşteri beyanı" olarak işaretlenir', async () => {
    const x = await setupStore(ctx, { wa: 'connected' });
    const [radius] = await ctx.db
      .insert(deliveryZones)
      .values({ tenantId: x.tenantId, branchId: x.branchId, name: 'Yakın çevre', kind: 'radius', radiusM: 1500, feeKurus: 0, minOrderKurus: 0, etaMinutes: 25, sort: 9 })
      .returning();
    const declared = await placeOrder(ctx, x.slug, orderBody(x, { neighborhood: undefined, zoneId: radius!.id }));
    expect(declared.statusCode, declared.body).toBe(200);
    const matched = await placeOrder(ctx, x.slug, orderBody(x));
    expect(matched.statusCode, matched.body).toBe(200);
    for (const r of [declared, matched]) {
      await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${r.json().orderId}/verify`, cookie: x.ownerCookie });
    }
    const active = await ctx.request({ method: 'GET', url: '/api/v1/panel/orders/active', cookie: x.ownerCookie });
    expect(active.statusCode, active.body).toBe(200);
    const cards = active.json().items as { id: string; zoneName: string | null; zoneDeclared?: boolean }[];
    expect(cards.find((c) => c.id === declared.json().orderId)).toMatchObject({ zoneName: 'Yakın çevre', zoneDeclared: true });
    expect(cards.find((c) => c.id === matched.json().orderId)).toMatchObject({ zoneDeclared: false });
  });

  it('duraklatılmış şube, ordering_enabled=false ve çalışma saati dışı → 409 ordering_closed', async () => {
    const x = await setupStore(ctx, { wa: 'connected' });
    await ctx.db.update(branches).set({ pausedUntil: new Date(Date.now() + 30 * 60_000) }).where(eq(branches.id, x.branchId));
    expectError(await placeOrder(ctx, x.slug, orderBody(x)), 409, 'ordering_closed');
    await ctx.db.update(branches).set({ pausedUntil: null }).where(eq(branches.id, x.branchId));

    await ctx.db.update(tenants).set({ orderingEnabled: false }).where(eq(tenants.id, x.tenantId));
    expectError(await placeOrder(ctx, x.slug, orderBody(x)), 409, 'ordering_closed');
    await ctx.db.update(tenants).set({ orderingEnabled: true }).where(eq(tenants.id, x.tenantId));

    await ctx.db.delete(openingHours).where(eq(openingHours.branchId, x.branchId));
    const closed = await placeOrder(ctx, x.slug, orderBody(x));
    expectError(closed, 409, 'ordering_closed');
    expect(closed.json().error.details.orderingState).toBe('closed');
  });

  it('min sepet ve bölge dışı → 422 cart_invalid (problems ile)', async () => {
    const res = await placeOrder(ctx, s.slug, orderBody(s, { items: [{ productId: s.ayranId, quantity: 1 }], neighborhood: 'Karatepe' }));
    expectError(res, 422, 'cart_invalid');
    expect(res.json().error.details.problems.map((p: { code: string }) => p.code)).toContain('min_basket_not_met');
    const out = await placeOrder(ctx, s.slug, orderBody(s, { neighborhood: 'Başka Mahalle' }));
    expectError(out, 422, 'cart_invalid');
    expect(out.json().error.details.problems[0].code).toBe('out_of_delivery_area');
  });

  it('ödeme kuralları: paket siparişte kasada ödeme yok, yemek kartı markası zorunlu ve kabul edilenlerden', async () => {
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { paymentMethod: 'pay_at_counter' })), 422, 'payment_method_unavailable');
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { paymentMethod: 'meal_card_on_delivery', changeForKurus: undefined })), 400, 'validation_error');
    expectError(
      await placeOrder(ctx, s.slug, orderBody(s, { paymentMethod: 'meal_card_on_delivery', mealCardBrand: 'edenred', changeForKurus: undefined })),
      422,
      'meal_card_brand_unavailable',
    );
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { changeForKurus: 100 })), 422, 'invalid_change');
    // int4 sınırı: taşan tutar 500 değil, alanı gösteren 400 (tutar alanına yazılan telefon numarası)
    for (const changeForKurus of [2_147_483_648, 532_123_456_700]) {
      const over = await placeOrder(ctx, s.slug, orderBody(s, { changeForKurus }));
      expectError(over, 400, 'validation_error');
      expect(over.body).toContain('/changeForKurus');
    }
    const ok = await placeOrder(ctx, s.slug, orderBody(s, { paymentMethod: 'meal_card_on_delivery', mealCardBrand: 'multinet', changeForKurus: undefined }));
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('acceptPreInfo zorunlu; telefon geçersizse 400', async () => {
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { acceptPreInfo: false })), 400, 'validation_error');
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: '12345678901' })), 400, 'validation_error');
  });

  it('kara listedeki müşteri sipariş veremez (nötr metin)', async () => {
    const phone = freshPhone();
    await ctx.db.insert(customers).values({ tenantId: s.tenantId, phoneE164: `+90${phone.slice(1)}`, name: 'X', isBlocked: true });
    const res = await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone }));
    expectError(res, 403, 'ordering_unavailable');
    expect(res.json().error.message).toContain('lütfen işletmeyi arayın');
  });

  it('hız sınırı: IP başına 5/dk, telefon başına 3/10 dk', async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) expect((await placeOrder(ctx, s.slug, orderBody(s), { ip })).statusCode).toBe(200);
    expectError(await placeOrder(ctx, s.slug, orderBody(s), { ip }), 429, 'rate_limited');

    const phone = freshPhone();
    for (let i = 0; i < 3; i++) expect((await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone }))).statusCode).toBe(200);
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone })), 429, 'rate_limited');
  });

  it('istemciden gelen fiyat alanları yok sayılır (şema dışı alanlar)', async () => {
    const res = await placeOrder(ctx, s.slug, orderBody(s, { totalKurus: 1, deliveryFeeKurus: 0 }));
    expect(res.statusCode).toBe(200);
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, res.json().orderId));
    expect(o!.totalKurus).toBe(38500);
    const pending = await ctx.db.select().from(jobs).where(eq(jobs.type, 'order.awaiting_timeout'));
    expect(pending.length).toBeGreaterThan(0);
  });

  // Tutar bağı (denetim B11): `expectedTotalKurus` fiyat değil ONAY KANITIDIR; sunucu yalnız karşılaştırır.
  it('ekranda görülen toplam sunucu toplamıyla tutmazsa 409 cart_changed ve sipariş OLUŞMAZ', async () => {
    // Denetimdeki senaryo: teslimat ücreti içermeyen bayat ara toplam (375,00 ₺) ile onay; sunucu 385,00 ₺ hesaplar
    const body = orderBody(s, { expectedTotalKurus: 37500 });
    const res = await placeOrder(ctx, s.slug, body);
    expectError(res, 409, 'cart_changed');
    expect(res.json().error.details).toMatchObject({ expectedTotalKurus: 37500, totalKurus: 38500, deliveryFeeKurus: 1000, differenceKurus: 1000 });
    expect(res.json().error.message).toContain('385,00 TL');
    // Hiçbir kayıt yazılmadı (aynı idempotency anahtarıyla sipariş yok)
    const none = await ctx.db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tenantId, s.tenantId), eq(orders.idempotencyKey, body.idempotencyKey as string)));
    expect(none).toHaveLength(0);
    // Doğru tutar gönderilince aynı gövde geçer
    const ok = await placeOrder(ctx, s.slug, { ...body, expectedTotalKurus: 38500 });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  // Kabul kaydının içerik kanıtı (denetim B2/B11, 08 §7.5): hangi sürüm + hangi metin özeti onaylandı
  it('siparişe onaylanan yasal metnin sürümü ve içerik özeti yazılır', async () => {
    const res = await placeOrder(ctx, s.slug, orderBody(s));
    expect(res.statusCode, res.body).toBe(200);
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, res.json().orderId));
    const meta = o!.sourceMeta as { legal?: { version?: string; textDigest?: string | null } } | null;
    expect(meta?.legal?.version).toBe(LEGAL_DOCUMENT_VERSION);
    expect(meta?.legal?.textDigest).toBe(legalTextDigest());
    expect(meta?.legal?.textDigest).toMatch(/^[0-9a-f]{64}$/);
  });
});
