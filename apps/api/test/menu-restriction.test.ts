// Seçeneklerde alkol/tütün engeli (00 §6.10, §9) ve ürün alerjen bildirimi (08 §4.6): panel yazar, vitrin gizler/gösterir,
// sunucu fiyatlamaz; var olan seçenekler göçte bir kez taranır; tenant yalıtımı.

import { suggestRestricted } from '@siparis/core/menu/contracts';
import { auditLog, listMigrationFiles, MIGRATIONS_DIR, optionGroups, options, products } from '@siparis/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext, type TestTenant } from './helpers';
import { seedMenu, type SeededMenu } from './menu-helpers';

let ctx: TestContext;
let t: TestTenant;
let other: TestTenant;
let menu: SeededMenu;

beforeAll(async () => {
  ctx = await createTestContext();
  t = await ctx.createTenantWithOwner();
  other = await ctx.createTenantWithOwner();
  menu = await seedMenu(ctx, t.tenantId, t.branchId);
});
afterAll(async () => {
  await ctx.close();
});

const panel = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: unknown, cookie = t.ownerCookie) => ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });
const store = async () => (await ctx.request({ method: 'GET', url: `/api/v1/store/${t.slug}` })).json();
const storeProduct = async (id: string) => (await store()).categories.flatMap((c: { products: { id: string }[] }) => c.products).find((p: { id: string }) => p.id === id);
const restrictionLogs = (entityId: string) => ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'menu.option_restriction_change'), eq(auditLog.entityId, entityId)));

describe('seçenek bayrağı', () => {
  let groupId: string;
  let bira: string;
  let ayran: string;

  it('grup oluştururken alkollü seçenek bayraklanır; vitrinde görünmez; sunucu fiyatlamaz', async () => {
    const res = await panel('POST', '/option-groups', { name: 'İçecek', minSelect: 0, maxSelect: 1, options: [{ name: 'Bira', priceDeltaKurus: 15000 }, { name: 'Ayran', priceDeltaKurus: 0 }] });
    expect(res.statusCode, res.body).toBe(201);
    groupId = res.json().id;
    const opts = res.json().options as { id: string; name: string; waRestricted: boolean }[];
    expect(opts.map((o) => [o.name, o.waRestricted])).toEqual([['Bira', true], ['Ayran', false]]);
    bira = opts[0]!.id;
    ayran = opts[1]!.id;
    expect(await restrictionLogs(bira)).toHaveLength(1);
    expect((await panel('PUT', `/products/${menu.ayran}/option-groups`, { groupIds: [groupId] })).statusCode).toBe(200);
    expect((await storeProduct(menu.ayran)).optionGroups[0].options.map((o: { name: string }) => o.name)).toEqual(['Ayran']);
    const quote = await ctx.request({ method: 'POST', url: `/api/v1/store/${t.slug}/quote`, body: { items: [{ productId: menu.ayran, quantity: 1, optionIds: [bira] }], fulfillmentType: 'pickup' } });
    expect(quote.json().problems).toContainEqual(expect.objectContaining({ code: 'restricted_item', optionId: bira }));
    const manual = (await panel('GET', '/orders/manual/menu')).json();
    expect(JSON.stringify(manual)).not.toContain(bira);
  });

  it('bayrak sessizce kaldırılamaz: düzenleme korur, sebep ister, sebep denetime yazılır', async () => {
    const list = (reason?: string) => ({ options: [{ id: bira, name: 'Bira', priceDeltaKurus: 15000, ...(reason === undefined ? {} : { waRestrictedReason: reason }) }, { id: ayran, name: 'Ayran', priceDeltaKurus: 0 }] });
    expect((await panel('PATCH', `/option-groups/${groupId}`, list())).json().options[0].waRestricted).toBe(true);
    expectError(await panel('PATCH', `/option-groups/${groupId}`, list('x')), 400, 'restriction_reason_required');
    expect((await panel('PATCH', `/option-groups/${groupId}`, list('Alkolsüz malt içecek'))).json().options[0].waRestricted).toBe(false);
    const logs = await restrictionLogs(bira);
    expect(logs.map((l) => l.data)).toContainEqual(expect.objectContaining({ from: true, to: false, reason: 'Alkolsüz malt içecek' }));
    // Ad değişmeden yeniden kaydedince izin korunur
    expect((await panel('PATCH', `/option-groups/${groupId}`, list())).json().options[0].waRestricted).toBe(false);
  });

  it('ad değişince yeniden bakılır (tek seçenek ucu ve grup adı dahil)', async () => {
    expect((await panel('PATCH', `/options/${ayran}`, { name: 'Efes Pilsen 50 cl' })).json().waRestricted).toBe(true);
    expect((await panel('PATCH', `/options/${ayran}`, { priceDeltaKurus: 100 })).json().waRestricted).toBe(true);
    expect((await panel('PATCH', `/options/${ayran}`, { name: 'Ayran' })).json().waRestricted).toBe(false);
    expect((await panel('POST', `/option-groups/${groupId}/options`, { name: 'Ev şarabı', priceDeltaKurus: 0 })).json().waRestricted).toBe(true);
    const renamed = (await panel('PATCH', `/option-groups/${groupId}`, { name: 'Bira çeşitleri' })).json();
    expect(renamed.options.every((o: { waRestricted: boolean }) => o.waRestricted)).toBe(true);
    expect((await panel('PATCH', `/option-groups/${groupId}`, { name: 'İçecek' })).json().options.map((o: { name: string; waRestricted: boolean }) => o.waRestricted)).toEqual([true, false, true]);
  });

  it('tenant yalıtımı: başka işletme seçeneği ve grubu değiştiremez', async () => {
    expectError(await panel('PATCH', `/options/${bira}`, { waRestrictedReason: 'deneme sebebi' }, other.ownerCookie), 404, 'not_found');
    expectError(await panel('PATCH', `/option-groups/${groupId}`, { name: 'X' }, other.ownerCookie), 404, 'not_found');
  });
});

describe('bayraksız kalmış şüpheli ürün panelde işaretlenir', () => {
  it('eski "Tuborg" ürünü sahibine gösterilir; sebep yazınca uyarı kalkar', async () => {
    const [p] = await ctx.db.insert(products).values({ tenantId: t.tenantId, categoryId: menu.catIcecek, name: 'Tuborg', priceKurus: 9000 }).returning();
    const find = async (cookie = t.ownerCookie) => (await panel('GET', '/menu', undefined, cookie)).json().products.find((x: { id: string }) => x.id === p!.id);
    expect(await find()).toMatchObject({ waRestricted: false, restrictionSuspect: true });
    expect((await panel('GET', '/menu')).json().products.find((x: { id: string }) => x.id === menu.ayran).restrictionSuspect).toBeUndefined();
    const [q] = await ctx.db.insert(products).values({ tenantId: t.tenantId, categoryId: menu.catIcecek, name: 'Konyak', priceKurus: 100 }).returning();
    await panel('PATCH', `/products/${q!.id}`, { waRestrictedReason: 'Tatlı adı' });
    expect((await panel('GET', '/menu')).json().products.find((x: { id: string }) => x.id === q!.id).restrictionSuspect).toBeUndefined();
    await panel('PATCH', `/products/${p!.id}`, { waRestricted: true });
    expect((await find()).restrictionSuspect).toBeUndefined();
    await panel('PATCH', `/products/${p!.id}`, { waRestricted: false, waRestrictedReason: 'Tatlının adı' });
    expect(await find()).toMatchObject({ waRestricted: false });
    expect((await find()).restrictionSuspect).toBeUndefined();
  });
});

describe('göç 0936: var olan seçeneklerin tek seferlik taraması', () => {
  it('SQL kuralı, sunucudaki kelime kuralıyla (suggestRestricted) aynı kararı verir; silinmişe dokunmaz, denetim yazar', async () => {
    expect(await listMigrationFiles()).toContain('0936_option_restriction_scan.sql');
    const names = [
      'Bira', 'BİRA 50 cl', 'Rakı', 'RAKI', 'Ev Şarabı', 'Tuborg', 'Efes Pilsen', 'Efes 50 cl', 'Efes 33cl', 'Efes Döner', 'Efes', 'Biraz acı', 'Rakip', 'Birasız', 'Ayran', 'Çin usulü', 'Çin böreği', 'Cin tonik',
      'Sigara böreği', 'Sigara Böreği ve sigara', 'Sigara', 'Kokteyl', 'Alkolsüz kokteyl', 'Meyve kokteyli', 'Karides Kokteyl', 'Kokteyl sos', 'Şampanya', 'Puff', 'Puff böreği', 'Puro', 'İlaç', 'IQOS', 'Tüp', 'Kaşar',
    ];
    const [g] = await ctx.db.insert(optionGroups).values({ tenantId: t.tenantId, name: 'Karışık', minSelect: 0, maxSelect: 1 }).returning();
    const [g2] = await ctx.db.insert(optionGroups).values({ tenantId: other.tenantId, name: 'Bira çeşitleri', minSelect: 0, maxSelect: 1 }).returning();
    const rows = await ctx.db.insert(options).values(names.map((name, sort) => ({ tenantId: t.tenantId, groupId: g!.id, name, sort }))).returning();
    const [deleted] = await ctx.db.insert(options).values({ tenantId: t.tenantId, groupId: g!.id, name: 'Bira', deletedAt: new Date() }).returning();
    const [byGroup] = await ctx.db.insert(options).values({ tenantId: other.tenantId, groupId: g2!.id, name: '50 cl' }).returning();
    await ctx.db.execute(sql.raw(readFileSync(join(MIGRATIONS_DIR, '0936_option_restriction_scan.sql'), 'utf8')));
    const after = new Map((await ctx.db.select().from(options)).map((o) => [o.id, o.waRestricted]));
    for (const r of rows) expect([r.name, after.get(r.id)]).toEqual([r.name, suggestRestricted(r.name)]);
    expect(after.get(deleted!.id)).toBe(false);
    expect(after.get(byGroup!.id)).toBe(true);
    const [log] = await restrictionLogs(byGroup!.id);
    expect(log).toMatchObject({ tenantId: other.tenantId, data: { to: true, auto: true, source: 'scan' } });
  });

  it('SQL listesi core listesinin tamamını içerir', async () => {
    const { RESTRICTED_KEYWORDS } = await import('@siparis/core/menu/contracts');
    const text = readFileSync(join(MIGRATIONS_DIR, '0936_option_restriction_scan.sql'), 'utf8');
    const missing = [...RESTRICTED_KEYWORDS].filter((w) => !new RegExp(`[|() ]${w}(?![a-z])`).test(text));
    expect(missing).toEqual([]);
  });
});

describe('alerjen bildirimi', () => {
  it('bildirilmedi (null), beyan ("içermez") ve liste ayrı taşınır; panelde yazılır, vitrinde görünür', async () => {
    expect((await storeProduct(menu.lahmacun)).allergens).toBeNull();
    const set = async (allergens: unknown) => panel('PATCH', `/products/${menu.lahmacun}`, { allergens });
    expect((await set(['gluten', 'tree_nuts', 'gluten'])).json().allergens).toEqual(['gluten', 'tree_nuts']);
    expect((await storeProduct(menu.lahmacun)).allergens).toEqual(['gluten', 'tree_nuts']);
    expect((await panel('PATCH', `/products/${menu.lahmacun}`, { priceKurus: 9500 })).json().allergens).toEqual(['gluten', 'tree_nuts']);
    expect((await set([])).json().allergens).toEqual([]);
    expect((await storeProduct(menu.lahmacun)).allergens).toEqual([]);
    expect((await set(null)).json().allergens).toBeNull();
    expectError(await set(['fistik']), 400, 'validation_error');
    expectError(await panel('PATCH', `/products/${menu.lahmacun}`, { allergens: [] }, other.ownerCookie), 404, 'not_found');
    const created = await panel('POST', '/products', { categoryId: menu.catPide, name: 'Baklava', priceKurus: 100, allergens: ['tree_nuts'] });
    expect(created.json().allergens).toEqual(['tree_nuts']);
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'menu.product_update'), eq(auditLog.entityId, menu.lahmacun))).orderBy(asc(auditLog.createdAt)).limit(1);
    expect(log!.data).toMatchObject({ changes: { allergens: { from: null, to: ['gluten', 'tree_nuts'] } } });
  });
});
