// Sipariş ↔ müşteri kimliği: doğrulanmamış numara hiçbir müşteri kaydına dokunmaz; kayıt, ad, adres ve "bu cihazda
// hatırla" çerezi yalnız doğrulanan numaranın müşterisi için yazılır. Kapanış sonrası kod ve değişen tekrar isteği de burada.

import { branches, customerAddresses, customers, openingHours, orderVerificationCodes, orders, otpVerifications, tenants } from '@siparis/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runRetention } from '../src/jobs/system';
import { verifyCustomerCookie } from '../src/services/orders/storefront-cookies';
import { createTestContext, expectError, type TestContext } from './helpers';
import { createLinkToken, freshIp, jobsFor, orderBody, placeOrder, setupStore, stubExternalJobs, type StoreFixture } from './orders-helpers';
import { conversationFor, createAwaitingOrder, getOrder, inbound, lastOut, setupWaTenant } from './wa-helpers';

let ctx: TestContext;
/** WhatsApp'sız mod: doğrulama SMS koduyla. */
let s: StoreFixture;
let seq = 0;
const phoneOf = () => `+90534${String(1_000_000 + seq++).slice(-7)}`;

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  s = await setupStore(ctx, { wa: 'error' });
});
afterAll(async () => {
  await ctx.close();
});

const addressesOf = async (customerId: string) =>
  (await ctx.db.select().from(customerAddresses).where(eq(customerAddresses.customerId, customerId))).map((a) => a.addressLine);
const customerByPhone = async (phone: string) =>
  (await ctx.db.select().from(customers).where(and(eq(customers.tenantId, s.tenantId), eq(customers.phoneE164, phone))))[0];

/** Gerçek (kayıtlı adresi olan) müşteri. */
async function victim(phone: string, name: string | null = 'Ayşe Kurban') {
  const [c] = await ctx.db.insert(customers).values({ tenantId: s.tenantId, phoneE164: phone, name }).returning();
  await ctx.db.insert(customerAddresses).values({ tenantId: s.tenantId, customerId: c!.id, label: 'Ev', neighborhood: 'Tekke', addressLine: 'Gerçek Sk. No 5' });
  return c!;
}

const sendOtp = (orderId: string, phone: string) =>
  ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-otp`, body: { phone }, headers: { 'x-forwarded-for': freshIp() } });
const verifyOtp = (orderId: string, code: string) =>
  ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-verify`, body: { code }, headers: { 'x-forwarded-for': freshIp() } });
async function codeOf(orderId: string): Promise<string> {
  const job = (await jobsFor(ctx, orderId, 'sms.send')).at(-1)!;
  return /kodunuz: (\d{6})/.exec((job.payload as { body: string }).body)![1]!;
}
const deviceCookie = (res: { cookies: { name: string; value: string }[] }) => res.cookies.find((c) => c.name === `sf_cust_${s.slug}`);

describe('doğrulanmamış sipariş müşteri kaydına dokunmaz', () => {
  it('kurbanın numarasıyla verilen siparişler adını, adresini ve sayacını değiştirmez; sipariş müşterisiz kalır', async () => {
    const phone = phoneOf();
    const c = await victim(phone, null);
    for (const line of ['Sahte Sokak 1', 'Sahte Sokak 2']) {
      const res = await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone, customerName: 'Saldırgan', addressLine: line }));
      expect(res.statusCode, res.body).toBe(200);
      const [o] = await ctx.db.select().from(orders).where(eq(orders.id, res.json().orderId));
      expect(o).toMatchObject({ status: 'awaiting_customer', customerId: null, customerPhone: phone });
    }
    expect(await addressesOf(c.id)).toEqual(['Gerçek Sk. No 5']);
    expect(await customerByPhone(phone)).toMatchObject({ name: null, orderCount: 0 });
  });

  it('kod eşleşince müşteri, ad, adres ve sayaç KODUN GİTTİĞİ numaraya yazılır (formdaki numaraya değil)', async () => {
    const typed = phoneOf();
    const own = phoneOf();
    const c = await victim(typed);
    const r = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: typed, customerName: 'Mehmet Doğru', addressLine: 'Yeni Cd. No 9' }))).json();
    expect((await sendOtp(r.orderId, own)).statusCode).toBe(200);
    expect((await verifyOtp(r.orderId, await codeOf(r.orderId))).statusCode).toBe(200);
    const real = await customerByPhone(own);
    expect(real).toMatchObject({ name: 'Mehmet Doğru', orderCount: 1 });
    expect(await addressesOf(real!.id)).toEqual(['Yeni Cd. No 9']);
    expect(await getOrder(ctx.db, r.orderId)).toMatchObject({ status: 'new', customerId: real!.id, customerPhone: own });
    expect(await addressesOf(c.id)).toEqual(['Gerçek Sk. No 5']);
    expect((await customerByPhone(typed))!.orderCount).toBe(0);
  });

  it('personel "Telefonla doğruladım" deyince müşteri ve adres bağlanır', async () => {
    const phone = phoneOf();
    const r = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone, addressLine: 'Personel Sk. No 3' }))).json();
    const res = await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${r.orderId}/verify`, cookie: s.ownerCookie });
    expect(res.statusCode, res.body).toBe(200);
    const c = await customerByPhone(phone);
    expect(c).toMatchObject({ name: 'Ayşe Yılmaz', orderCount: 1 });
    expect(await addressesOf(c!.id)).toEqual(['Personel Sk. No 3']);
    expect((await getOrder(ctx.db, r.orderId)).customerId).toBe(c!.id);
  });
});

describe('kara liste', () => {
  it('engelli numara başka numarayla sipariş açıp kodu kendine isteyemez', async () => {
    const blocked = phoneOf();
    await ctx.db.insert(customers).values({ tenantId: s.tenantId, phoneE164: blocked, isBlocked: true });
    expectError(await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: blocked })), 403, 'ordering_unavailable');
    const r = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phoneOf() }))).json();
    expectError(await sendOtp(r.orderId, blocked), 403, 'ordering_unavailable');
    expect(await jobsFor(ctx, r.orderId, 'sms.send')).toHaveLength(0);
  });

  it('kod istendikten SONRA engellenen numara siparişi açamaz; sipariş beklemede kalır', async () => {
    const phone = phoneOf();
    const r = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone }))).json();
    await sendOtp(r.orderId, phone);
    await ctx.db.insert(customers).values({ tenantId: s.tenantId, phoneE164: phone, isBlocked: true });
    expectError(await verifyOtp(r.orderId, await codeOf(r.orderId)), 403, 'ordering_unavailable');
    expect(await getOrder(ctx.db, r.orderId)).toMatchObject({ status: 'awaiting_customer', customerId: null });
  });

  it('Akış A: bağlantısı temiz olsa da kara listedeki teslimat numarası kabul edilmez', async () => {
    const x = await setupStore(ctx, { wa: 'connected' });
    const link = await createLinkToken(ctx, x);
    const blocked = phoneOf();
    await ctx.db.insert(customers).values({ tenantId: x.tenantId, phoneE164: blocked, isBlocked: true });
    expectError(await placeOrder(ctx, x.slug, orderBody(x, { customerPhone: blocked }), { cookie: link.cookie }), 403, 'ordering_unavailable');
  });
});

describe('SMS kodu denemeleri', () => {
  it('aynı anda gelen yanlış denemeler 5 hakkı aşamaz', async () => {
    const phone = phoneOf();
    const r = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone }))).json();
    await sendOtp(r.orderId, phone);
    const good = await codeOf(r.orderId);
    const bad = good === '123456' ? '654321' : '123456';
    const all = await Promise.all(Array.from({ length: 20 }, () => verifyOtp(r.orderId, bad)));
    expect(all.filter((x) => x.json().error.code === 'invalid_code')).toHaveLength(4);
    const [otp] = await ctx.db.select().from(otpVerifications).where(eq(otpVerifications.orderId, r.orderId));
    expect(otp!.attempts).toBe(5);
    expectError(await verifyOtp(r.orderId, good), 422, 'code_locked');
  });
});

describe('"Bu cihazda hatırla" (Akış B)', () => {
  it('çerez ancak kod eşleşince ve doğrulanan numaranın müşterisi için verilir; tekrar isteğinde verilmez', async () => {
    const typed = phoneOf();
    const own = phoneOf();
    await victim(typed);
    const placed = await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: typed, rememberDevice: true }));
    expect(deviceCookie(placed)).toBeUndefined();
    const { orderId } = placed.json();
    await sendOtp(orderId, own);
    const code = await codeOf(orderId);
    expect(deviceCookie(await verifyOtp(orderId, code === '000000' ? '111111' : '000000'))).toBeUndefined();
    const ok = await verifyOtp(orderId, code);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(verifyCustomerCookie(ctx.config.SESSION_SECRET, deviceCookie(ok)!.value)).toBe((await customerByPhone(own))!.id);
    // Sipariş kimliğini bilen herkes 200 alabilir (kod bakılmaz): bu yolda çerez ASLA yazılmaz
    const again = await verifyOtp(orderId, '000000');
    expect(again.statusCode).toBe(200);
    expect(deviceCookie(again)).toBeUndefined();
  });

  it('teslim edilmeden de bilgiler dolu gelir; "Bu cihazı unut" yalnız çerezi siler, açık siparişin takibi sürer', async () => {
    const phone = phoneOf();
    const placed = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone, rememberDevice: true }))).json();
    await sendOtp(placed.orderId, phone);
    const device = deviceCookie(await verifyOtp(placed.orderId, await codeOf(placed.orderId)))!;
    const cookie = `${device.name}=${device.value}`;
    const session = (c?: string) => ctx.request({ method: 'POST', url: `/api/v1/store/${s.slug}/session`, body: {}, ...(c ? { cookie: c } : {}) });
    expect((await session(cookie)).json()).toMatchObject({ customer: null, lastOrder: null, prefill: { source: 'device', phone } });

    const forgot = await ctx.request({ method: 'DELETE', url: `/api/v1/store/${s.slug}/session`, cookie });
    expect(deviceCookie(forgot)?.value).toBe('');
    expect((await session()).json().prefill).toBeNull();
    const token = new URL(placed.trackingUrl).pathname.split('/t/')[1]!;
    const track = await ctx.request({ method: 'GET', url: `/api/v1/store/track/${token}` });
    expect(track.statusCode, track.body).toBe(200);
    expect(track.json().order).toMatchObject({ number: placed.number, status: 'new' });
  });

  it('seçim işaretlenmediyse doğrulamada da çerez yok', async () => {
    const phone = phoneOf();
    const { orderId } = (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phone }))).json();
    await sendOtp(orderId, phone);
    const ok = await verifyOtp(orderId, await codeOf(orderId));
    expect(ok.statusCode).toBe(200);
    expect(deviceCookie(ok)).toBeUndefined();
  });
});

describe('dükkan kapandıktan sonra gelen doğrulama', () => {
  it('SMS: kapalı ya da duraklatılmış dükkanda 409; kod tüketilmez, dükkan açılınca aynı kod çalışır', async () => {
    const x = await setupStore(ctx, { wa: 'error' });
    const phone = phoneOf();
    const { orderId } = (await placeOrder(ctx, x.slug, orderBody(x, { customerPhone: phone }))).json();
    await sendOtp(orderId, phone);
    const code = await codeOf(orderId);

    await ctx.db.update(branches).set({ pausedUntil: new Date(Date.now() + 30 * 60_000) }).where(eq(branches.id, x.branchId));
    expectError(await verifyOtp(orderId, code), 409, 'ordering_closed');
    await ctx.db.update(branches).set({ pausedUntil: null }).where(eq(branches.id, x.branchId));

    const hours = await ctx.db.delete(openingHours).where(eq(openingHours.branchId, x.branchId)).returning();
    expectError(await verifyOtp(orderId, code), 409, 'ordering_closed');
    expect((await getOrder(ctx.db, orderId)).status).toBe('awaiting_customer');
    expect((await ctx.db.select().from(otpVerifications).where(eq(otpVerifications.orderId, orderId)))[0]).toMatchObject({ attempts: 0, verifiedAt: null });

    await ctx.db.insert(openingHours).values(hours);
    expect((await verifyOtp(orderId, code)).json().status).toBe('new');
  });

  it('WhatsApp kodu: kapalı dükkanda sipariş açılmaz, müşteriye kapalı bilgisi gider; açılınca aynı kod çalışır', async () => {
    const t = await setupWaTenant(ctx, { name: 'Gece Lahmacun' });
    await ctx.db.update(tenants).set({ webLiveAt: new Date() }).where(eq(tenants.id, t.tenantId));
    const phone = phoneOf();
    const order = await createAwaitingOrder(ctx, t, 'KP2L4N');
    const hours = await ctx.db.delete(openingHours).where(eq(openingHours.branchId, t.branchId)).returning();
    await inbound(ctx, t.account, { phone }, { type: 'text', text: 'Sipariş kodu: KP2L4N' });
    expect((await getOrder(ctx.db, order.id)).status).toBe('awaiting_customer');
    const [vc] = await ctx.db.select().from(orderVerificationCodes).where(eq(orderVerificationCodes.orderId, order.id));
    expect(vc!.usedAt).toBeNull();
    const conv = await conversationFor(ctx.db, t.account, phone);
    const out = await lastOut(ctx.db, conv!.id);
    expect(out!.body).toContain('şu an kapalı');
    expect(out!.body).toContain('Siparişiniz işletmeye iletilmedi');
    await ctx.db.insert(openingHours).values(hours);
    await inbound(ctx, t.account, { phone }, { type: 'text', text: 'Sipariş kodu: KP2L4N' });
    expect((await getOrder(ctx.db, order.id)).status).toBe('new');
  });
});

describe('aynı idempotency anahtarı, değişmiş içerik', () => {
  it('içerik aynıysa aynı yanıt; not/adres/tutar değiştiyse 409 order_already_created ve ikinci sipariş yok', async () => {
    const body = orderBody(s, { customerPhone: phoneOf() });
    const first = (await placeOrder(ctx, s.slug, body)).json();
    // Telefon yazımı ve çerez seçimi içerik değildir
    expect((await placeOrder(ctx, s.slug, { ...body, rememberDevice: true })).json().orderId).toBe(first.orderId);
    for (const change of [{ note: 'ACISIZ OLSUN' }, { addressLine: 'Başka Sk. No 1' }, { expectedTotalKurus: 1 }]) {
      const res = await placeOrder(ctx, s.slug, { ...body, ...change });
      expectError(res, 409, 'order_already_created');
      expect(res.json().error.details).toMatchObject({ number: first.number, totalKurus: 38500, status: 'awaiting_customer', trackingUrl: first.trackingUrl });
    }
    const rows = await ctx.db.select().from(orders).where(and(eq(orders.tenantId, s.tenantId), eq(orders.idempotencyKey, body.idempotencyKey as string)));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.note).toBe('Zili çalmayın');
    // Özet anahtarlıdır ve kişisel veri taşımaz
    expect((rows[0]!.sourceMeta as { requestDigest: string }).requestDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('özeti olmayan eski sipariş bugünkü gibi yanıtlanır', async () => {
    const body = orderBody(s, { customerPhone: phoneOf() });
    const first = (await placeOrder(ctx, s.slug, body)).json();
    await ctx.db.update(orders).set({ sourceMeta: null }).where(eq(orders.id, first.orderId));
    expect((await placeOrder(ctx, s.slug, { ...body, note: 'farklı' })).json().orderId).toBe(first.orderId);
  });
});

describe('saklama: müşteriye bağlanmamış sipariş', () => {
  it('24 ay sonra ad, telefon ve adres boşaltılır; yenisine dokunulmaz', async () => {
    const mk = async () => (await placeOrder(ctx, s.slug, orderBody(s, { customerPhone: phoneOf() }))).json().orderId as string;
    const [old, fresh] = [await mk(), await mk()];
    for (const id of [old, fresh]) {
      await ctx.db.update(orders).set({ status: 'cancelled', cancelledBy: 'system', cancelReason: 'customer_timeout' }).where(eq(orders.id, id));
    }
    await ctx.db.update(orders).set({ placedAt: sql`now() - interval '25 months'` }).where(eq(orders.id, old));
    await runRetention(ctx.db, ctx.app.log);
    expect(await getOrder(ctx.db, old)).toMatchObject({ customerPhone: null, addressLine: null, directions: null, totalKurus: 38500 });
    expect((await getOrder(ctx.db, fresh)).customerPhone).toBeTruthy();
  });
});
