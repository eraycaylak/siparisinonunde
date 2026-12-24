// Müşterinin onayladığı sözleşmenin örneği (08 §4.4, §7.5; denetim H19): sipariş anında dondurulur, kişisel veri taşımaz,
// yalnız kendi işletmesine ve takip bağlantısının sahibine açılır.

import { createHash } from 'node:crypto';
import { LEGAL_DOCUMENT_VERSION } from '@siparis/core';
import { orderContractPlainText } from '@siparis/core/legal/order-contract';
import { legalAcceptances, orderContractSnapshots, orders, products, tenants } from '@siparis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext } from './helpers';
import { orderBody, placeOrder, setupStore, stubExternalJobs, type StoreFixture } from './orders-helpers';

let ctx: TestContext;
let a: StoreFixture;
let b: StoreFixture;
let owner: string;
let ownerB: string;
let kitchen: string;
let seq = 0;

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  a = await setupStore(ctx, { wa: 'error' });
  b = await setupStore(ctx, { wa: 'error' });
  owner = (await ctx.createStaff(a.tenantId, 'owner')).cookie;
  ownerB = (await ctx.createStaff(b.tenantId, 'owner')).cookie;
  kitchen = (await ctx.createStaff(a.tenantId, 'kitchen')).cookie;
});
afterAll(async () => {
  await ctx.close();
});

const BUYER = { customerName: 'Zeynep Örnekçi', addressLine: 'Gizli Sokak No 42 Daire 7', note: 'zil bozuk' };
async function order(s: StoreFixture) {
  const res = await placeOrder(ctx, s.slug, orderBody(s, { ...BUYER, customerPhone: `+90534999887${seq++}` }));
  expect(res.statusCode, res.body).toBe(200);
  const j = res.json() as { orderId: string; number: number; trackingUrl: string };
  return { ...j, token: new URL(j.trackingUrl).pathname.replace('/t/', '') };
}
const track = (token: string) => ctx.request({ method: 'GET', url: `/api/v1/store/track/${token}/contract` });
const panel = (id: string, cookie = owner) => ctx.request({ method: 'GET', url: `/api/v1/panel/orders/${id}/contract`, cookie });

describe('sözleşme örneği', () => {
  it('sipariş anındaki künye, ürün ve tutar donar: unvan ve fiyat değişse de müşteri onayladığını görür', async () => {
    await ctx.db.update(tenants).set({ legalName: 'Eski Unvan Gıda Ltd. Şti.' }).where(eq(tenants.id, a.tenantId));
    const o = await order(a);
    await ctx.db.update(tenants).set({ legalName: 'Yeni Unvan A.Ş.' }).where(eq(tenants.id, a.tenantId));
    await ctx.db.update(products).set({ name: 'Değişen Ad' }).where(eq(products.tenantId, a.tenantId));

    const res = await track(o.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    const text = JSON.stringify(body.contract.documents);
    expect(body.contract.documents.map((d: { title: string }) => d.title)).toEqual(['Sipariş özeti', 'Ön bilgilendirme formu', 'Mesafeli satış sözleşmesi']);
    expect(text).toContain('Eski Unvan Gıda Ltd. Şti.');
    expect(text).not.toMatch(/Yeni Unvan|Değişen Ad/);
    expect(text).toContain(`#${o.number}`);
    expect(body.acceptance.version).toBe(LEGAL_DOCUMENT_VERSION);

    const [row] = await ctx.db.select().from(orderContractSnapshots).where(eq(orderContractSnapshots.orderId, o.orderId));
    expect(row).toMatchObject({ tenantId: a.tenantId, version: LEGAL_DOCUMENT_VERSION });
    expect(createHash('sha256').update(orderContractPlainText(row!.version, row!.body)).digest('hex')).toBe(row!.sha256);
    // Kabul kaydındaki sürüm özeti ayrı şeydir; anlamı değişmedi
    const [acc] = await ctx.db.select().from(legalAcceptances).where(eq(legalAcceptances.orderId, o.orderId));
    expect(acc!.textDigest).not.toBe(row!.sha256);
  });

  it('örnekte müşterinin adı, telefonu, adresi ve notu yok; takip sayfası maskeli, panel tam gösterir', async () => {
    const o = await order(a);
    const [row] = await ctx.db.select().from(orderContractSnapshots).where(eq(orderContractSnapshots.orderId, o.orderId));
    expect(JSON.stringify(row!.body)).not.toMatch(/Zeynep|999887|999 88 7|Gizli Sokak|zil bozuk/);
    const pub = (await track(o.token)).body;
    expect(pub).not.toMatch(/Zeynep|Gizli Sokak|999887|999 88 7|zil bozuk/);
    const own = JSON.stringify((await panel(o.orderId)).json().buyer);
    expect(own).toContain('Zeynep Örnekçi');
    expect(own).toContain('Gizli Sokak No 42 Daire 7');
  });

  it('tenant yalıtımı ve roller: başka işletme 404, mutfak 403, oturumsuz 401, bozuk belirteç 404', async () => {
    const o = await order(a);
    expectError(await panel(o.orderId, ownerB), 404, 'not_found');
    expectError(await panel(o.orderId, kitchen), 403, 'forbidden');
    expect((await ctx.request({ method: 'GET', url: `/api/v1/panel/orders/${o.orderId}/contract` })).statusCode).toBe(401);
    expectError(await track(`${o.token}x`), 404, 'not_found');
  });

  it('örneği olmayan eski sipariş bunu açıkça söyler; süresi dolan takip bağlantısı 410', async () => {
    const o = await order(a);
    await ctx.db.delete(orderContractSnapshots).where(eq(orderContractSnapshots.orderId, o.orderId));
    expect((await track(o.token)).json()).toMatchObject({ contract: null, acceptance: { version: LEGAL_DOCUMENT_VERSION } });
    const old = new Date(Date.now() - 8 * 86_400_000);
    await ctx.db.update(orders).set({ status: 'delivered', deliveredAt: old, trackingExpiresAt: new Date(Date.now() - 1000) }).where(eq(orders.id, o.orderId));
    expectError(await track(o.token), 410, 'tracking_link_expired');
    expect((await panel(o.orderId)).statusCode).toBe(200);
  });
});
