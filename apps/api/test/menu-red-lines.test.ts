// Kırmızı çizgi korumaları — menü (00 §9 "Kırmızı çizgi korumaları" madde 1 ve 4; 08 §4.2):
//   - CSV içe aktarımı yalnız TASLAK üretir; yayın owner/manager'ın kişisel oturumuyla, açık onay + taslak özetiyle olur
//     ve onaylayanla birlikte denetim kaydına yazılır.
//   - Destek görünümü (impersonation; salt-okunur ya da yazılabilir) menüyü yayınlayamaz, fiyat değiştiremez.
//   - Alkol/tütün bayrağı sunucuda konur; istemci `false` göndererek atlatamaz; kaldırmak sebep ister; CSV kaldıramaz.
//   - Tenant yalıtımı: taslak özeti ve kapılar yalnız oturumun işletmesinde geçerlidir.

import type { MenuImportResponse, PanelProduct } from '@siparis/core/menu/contracts';
import { auditLog, categories, products } from '@siparis/db';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext, type TestTenant } from './helpers';
import { seedMenu, type SeededMenu } from './menu-helpers';

let ctx: TestContext;
let a: TestTenant;
let b: TestTenant;
let menuA: SeededMenu;
let menuB: SeededMenu;
let manager: string;
let cashier: string;
let supportRo: string;
let supportRw: string;

const P = '/api/v1/panel';

beforeAll(async () => {
  ctx = await createTestContext();
  a = await ctx.createTenantWithOwner({ name: 'Çizgi A', slug: 'cizgi-a' });
  b = await ctx.createTenantWithOwner({ name: 'Çizgi B', slug: 'cizgi-b' });
  menuA = await seedMenu(ctx, a.tenantId, a.branchId);
  menuB = await seedMenu(ctx, b.tenantId, b.branchId);
  manager = (await ctx.createStaff(a.tenantId, 'manager')).cookie;
  cashier = (await ctx.createStaff(a.tenantId, 'cashier')).cookie;
  supportRo = await ctx.sessionCookie(a.owner.id, { tenantId: a.tenantId, kind: 'impersonation', readOnly: true });
  supportRw = await ctx.sessionCookie(a.owner.id, { tenantId: a.tenantId, kind: 'impersonation', readOnly: false });
});

afterAll(async () => {
  await ctx.close();
});

const post = (url: string, cookie: string, body: unknown) => ctx.request({ method: 'POST', url: `${P}${url}`, cookie, body });
const patch = (url: string, cookie: string, body: unknown) => ctx.request({ method: 'PATCH', url: `${P}${url}`, cookie, body });

async function product(id: string) {
  const [row] = await ctx.db.select().from(products).where(eq(products.id, id));
  return row!;
}

async function lastAudit(tenantId: string, action: string) {
  const [row] = await ctx.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, action)))
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return row;
}

describe('CSV içe aktarımı: taslak → yetkili onayı → yayın', () => {
  const csv = ['kategori;ürün;açıklama;fiyat', 'Pideler;Kıymalı Pide;Taş fırında;230,00', 'Tatlılar;Kazandibi;;80,00'].join('\n');

  it('önizleme taslak üretir: özet döner, menü değişmez, denetim kaydı yazılmaz', async () => {
    const before = await lastAudit(a.tenantId, 'menu.csv_import');
    const res = await post('/menu/import.csv', a.ownerCookie, { csv, preview: true });
    expect(res.statusCode, res.body).toBe(200);
    const draft = res.json<MenuImportResponse>();
    expect(draft.preview).toBe(true);
    expect(draft.draftDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(draft.rows[0]).toMatchObject({ action: 'update', previousPriceKurus: 20000, priceKurus: 23000 });
    expect((await product(menuA.pide)).priceKurus).toBe(20000);
    expect(await lastAudit(a.tenantId, 'menu.csv_import')).toEqual(before);
    // Aynı dosya + aynı menü → aynı özet
    const again = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    expect(again.draftDigest).toBe(draft.draftDigest);
  });

  it('onaysız yayın 400 import_approval_required; menü değişmez', async () => {
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    expectError(await post('/menu/import.csv', a.ownerCookie, { csv, preview: false }), 400, 'import_approval_required');
    expectError(await post('/menu/import.csv', a.ownerCookie, { csv, preview: false, draftDigest: draft.draftDigest }), 400, 'import_approval_required');
    expectError(await post('/menu/import.csv', a.ownerCookie, { csv, preview: false, approve: true }), 400, 'import_approval_required');
    expect((await product(menuA.pide)).priceKurus).toBe(20000);
  });

  it('taslaktan sonra menü değişirse 409 import_draft_changed; menü taslaktaki gibi yazılmaz', async () => {
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    // Taslak gösterildikten sonra fiyat panelden değişti
    expect((await patch(`/products/${menuA.pide}`, a.ownerCookie, { priceKurus: 21000 })).statusCode).toBe(200);
    expectError(
      await post('/menu/import.csv', a.ownerCookie, { csv, preview: false, approve: true, draftDigest: draft.draftDigest }),
      409,
      'import_draft_changed',
    );
    expect((await product(menuA.pide)).priceKurus).toBe(21000);
    expect((await patch(`/products/${menuA.pide}`, a.ownerCookie, { priceKurus: 20000 })).statusCode).toBe(200);
  });

  it('kasiyer taslak da üretemez; destek görünümü (salt-okunur ve yazılabilir) yayınlayamaz', async () => {
    expectError(await post('/menu/import.csv', cashier, { csv, preview: true }), 403, 'forbidden');
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    const publish = { csv, preview: false, approve: true, draftDigest: draft.draftDigest };
    expectError(await post('/menu/import.csv', supportRo, publish), 403, 'read_only_session');
    expectError(await post('/menu/import.csv', supportRw, publish), 403, 'impersonation_not_allowed');
    expectError(await post('/menu/import.csv', supportRw, { csv, preview: true }), 403, 'impersonation_not_allowed');
    expect((await product(menuA.pide)).priceKurus).toBe(20000);
  });

  it('yönetici onaylayıp yayınlar: denetim kaydında onaylayan, rol, taslak özeti ve eski/yeni fiyatlar', async () => {
    const draft = (await post('/menu/import.csv', manager, { csv, preview: true })).json<MenuImportResponse>();
    const res = await post('/menu/import.csv', manager, { csv, preview: false, approve: true, draftDigest: draft.draftDigest });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<MenuImportResponse>();
    expect(body).toMatchObject({ preview: false, draftDigest: draft.draftDigest });
    expect((await product(menuA.pide)).priceKurus).toBe(23000);
    const row = await lastAudit(a.tenantId, 'menu.csv_import');
    expect(row).toBeDefined();
    expect(row!.impersonatorUserId).toBeNull();
    expect(row!.actorUserId).not.toBe(a.owner.id);
    const data = row!.data as Record<string, unknown>;
    expect(data).toMatchObject({ source: 'csv', approved: true, approvedByRole: 'manager', draftDigest: draft.draftDigest, create: 1, update: 1 });
    const prices = data.prices as Record<string, [number | null, number]>;
    expect(prices[menuA.pide]).toEqual([20000, 23000]);
    expect(Object.values(prices)).toContainEqual([null, 8000]);
  });

  it('tenant yalıtımı: A\'nın taslak özeti B\'de geçmez; B\'nin menüsü değişmez', async () => {
    const csvB = ['kategori;ürün;açıklama;fiyat', 'Pideler;Kıymalı Pide;Taş fırında;250,00'].join('\n');
    const draftA = (await post('/menu/import.csv', a.ownerCookie, { csv: csvB, preview: true })).json<MenuImportResponse>();
    const draftB = (await post('/menu/import.csv', b.ownerCookie, { csv: csvB, preview: true })).json<MenuImportResponse>();
    expect(draftA.draftDigest).not.toBe(draftB.draftDigest);
    expectError(
      await post('/menu/import.csv', b.ownerCookie, { csv: csvB, preview: false, approve: true, draftDigest: draftA.draftDigest }),
      409,
      'import_draft_changed',
    );
    expect((await product(menuB.pide)).priceKurus).toBe(20000);
    // Gövdeye başka işletmenin kimliği konamaz: bilinmeyen alan atılır, yazım oturumun işletmesine gider
    const res = await post('/menu/import.csv', b.ownerCookie, { csv: csvB, preview: true, tenantId: a.tenantId });
    expect(res.statusCode).toBe(200);
    expect((res.json<MenuImportResponse>()).draftDigest).toBe(draftB.draftDigest);
  });
});

describe('destek görünümü menüye ve fiyata yazamaz', () => {
  it('ürün fiyatı, toplu fiyat, kategori ve ürün ekleme 403; menü okunur ve düzenlenemez görünür', async () => {
    expectError(await patch(`/products/${menuA.ayran}`, supportRw, { priceKurus: 1 }), 403, 'impersonation_not_allowed');
    expectError(await patch(`/products/${menuA.ayran}`, supportRo, { priceKurus: 1 }), 403, 'read_only_session');
    expectError(
      await post('/menu/bulk-price', supportRw, { productIds: [menuA.ayran], kind: 'percent', value: 10, rounding: 'none', preview: false }),
      403,
      'impersonation_not_allowed',
    );
    expectError(await post('/categories', supportRw, { name: 'Destek Kategorisi' }), 403, 'impersonation_not_allowed');
    expectError(
      await post('/products', supportRw, { categoryId: menuA.catPide, name: 'Destek Ürünü', priceKurus: 100 }),
      403,
      'impersonation_not_allowed',
    );
    expect((await product(menuA.ayran)).priceKurus).toBe(3000);
    const cats = await ctx.db.select().from(categories).where(and(eq(categories.tenantId, a.tenantId), eq(categories.name, 'Destek Kategorisi')));
    expect(cats).toHaveLength(0);
    const menu = await ctx.request({ method: 'GET', url: `${P}/menu`, cookie: supportRw });
    expect(menu.statusCode).toBe(200);
    expect((menu.json<{ canEdit: boolean }>()).canEdit).toBe(false);
    const own = await ctx.request({ method: 'GET', url: `${P}/menu`, cookie: a.ownerCookie });
    expect((own.json<{ canEdit: boolean }>()).canEdit).toBe(true);
  });
});

describe('alkol/tütün bayrağı sunucuda konur ve gevşetilemez', () => {
  it('anahtar kelimeli yeni ürün istemci false gönderse de bayraklı eklenir; kategori adı da sayılır', async () => {
    const beer = await post('/products', a.ownerCookie, { categoryId: menuA.catIcecek, name: 'Efes Pilsen Bira', priceKurus: 12000, waRestricted: false });
    expect(beer.statusCode, beer.body).toBe(201);
    expect((beer.json<PanelProduct>()).waRestricted).toBe(true);
    const audit = await lastAudit(a.tenantId, 'menu.product_create');
    expect((audit!.data as Record<string, unknown>).restrictionAutoFlagged).toBe(true);

    const cat = await post('/categories', a.ownerCookie, { name: 'Alkollü İçecekler' });
    expect(cat.statusCode, cat.body).toBe(201);
    const catId = (cat.json<{ id: string }>()).id;
    const plain = await post('/products', a.ownerCookie, { categoryId: catId, name: 'Efes 50 cl', priceKurus: 12000 });
    expect((plain.json<PanelProduct>()).waRestricted).toBe(true);

    const cig = await post('/products', a.ownerCookie, { categoryId: menuA.catPide, name: 'Sigara (paket)', priceKurus: 9000, waRestricted: false });
    expect((cig.json<PanelProduct>()).waRestricted).toBe(true);
  });

  it('yanlış pozitif yalnız sebeple bayraksız eklenir ve denetim kaydına geçer', async () => {
    expectError(
      await post('/products', a.ownerCookie, { categoryId: menuA.catPide, name: 'Çin Böreği', priceKurus: 9000, waRestricted: false, waRestrictedReason: 'x' }),
      400,
      'restriction_reason_required',
    );
    const res = await post('/products', a.ownerCookie, {
      categoryId: menuA.catPide,
      name: 'Çin Böreği',
      priceKurus: 9000,
      waRestricted: false,
      waRestrictedReason: 'Börek, alkol değil',
    });
    expect(res.statusCode, res.body).toBe(201);
    const p = res.json<PanelProduct>();
    expect(p.waRestricted).toBe(false);
    const audit = await lastAudit(a.tenantId, 'menu.product_restriction_change');
    expect(audit!.entityId).toBe(p.id);
    expect(audit!.data).toMatchObject({ from: true, to: false, reason: 'Börek, alkol değil', override: 'keyword' });
    // Yalnız fiyat değişince bayrak yeniden konmaz (metin değişmedi)
    const upd = await patch(`/products/${p.id}`, a.ownerCookie, { priceKurus: 9500 });
    expect((upd.json<PanelProduct>()).waRestricted).toBe(false);
  });

  it('bayrağı kaldırmak sebep ister; sebeple kaldırma denetim kaydına yazılır', async () => {
    expectError(await patch(`/products/${menuA.bira}`, a.ownerCookie, { waRestricted: false }), 400, 'restriction_reason_required');
    expectError(await patch(`/products/${menuA.bira}`, manager, { waRestricted: false, waRestrictedReason: '  ' }), 400, 'restriction_reason_required');
    expect((await product(menuA.bira)).waRestricted).toBe(true);
    // Bayraklı ürünün başka alanı değişince bayrak kalır
    const price = await patch(`/products/${menuA.bira}`, a.ownerCookie, { priceKurus: 9500 });
    expect((price.json<PanelProduct>()).waRestricted).toBe(true);
    expectError(await patch(`/products/${menuA.bira}`, cashier, { waRestricted: false, waRestrictedReason: 'Alkolsüz bira' }), 403, 'forbidden');
    expectError(
      await patch(`/products/${menuA.bira}`, supportRw, { waRestricted: false, waRestrictedReason: 'Alkolsüz bira' }),
      403,
      'impersonation_not_allowed',
    );
    const ok = await patch(`/products/${menuA.bira}`, a.ownerCookie, { waRestricted: false, waRestrictedReason: 'Alkolsüz bira' });
    expect(ok.statusCode, ok.body).toBe(200);
    const audit = await lastAudit(a.tenantId, 'menu.product_restriction_change');
    expect(audit!.data).toMatchObject({ from: true, to: false, reason: 'Alkolsüz bira' });
    // Geri koy (sonraki testler için)
    expect(((await patch(`/products/${menuA.bira}`, a.ownerCookie, { waRestricted: true })).json<PanelProduct>()).waRestricted).toBe(true);
  });

  it('ürün adı, açıklaması ya da kategorisi anahtar kelimeye dönerse bayrak otomatik konur', async () => {
    const renamed = await patch(`/products/${menuA.lahmacun}`, a.ownerCookie, { name: 'Lahmacun + Rakı', waRestricted: false });
    expect((renamed.json<PanelProduct>()).waRestricted).toBe(true);
    expect((await lastAudit(a.tenantId, 'menu.product_restriction_change'))!.data).toMatchObject({ from: false, to: true, auto: true });

    const cat = await post('/categories', a.ownerCookie, { name: 'Nargile' });
    const moved = await patch(`/products/${menuA.ayran}`, a.ownerCookie, { categoryId: (cat.json<{ id: string }>()).id });
    expect((moved.json<PanelProduct>()).waRestricted).toBe(true);
  });

  it('CSV içe aktarımı bayrağı kaldırmaz; açıklaması alkole dönen ürünü işaretler', async () => {
    const csv = ['kategori;ürün;açıklama;fiyat', 'İçecekler;Bira;50 cl;99,00', 'Pideler;Kıymalı Pide;Taş fırında, yanında alkollü kokteyl;230,00'].join('\n');
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    expect(draft.rows[1]).toMatchObject({ action: 'update', restrictedSuggested: true });
    const res = await post('/menu/import.csv', a.ownerCookie, { csv, preview: false, approve: true, draftDigest: draft.draftDigest });
    expect(res.statusCode, res.body).toBe(200);
    expect((await product(menuA.bira)).waRestricted).toBe(true);
    expect((await product(menuA.bira)).priceKurus).toBe(9900);
    expect((await product(menuA.pide)).waRestricted).toBe(true);
  });

  it('yanlış pozitifler: "Çin Mutfağı" kategorisi ve "Sigara Böreği" bayraklanmaz; "Biralar" kategorisi bayraklar', async () => {
    const csv = [
      'kategori;ürün;açıklama;fiyat',
      'Çin Mutfağı;Tavuklu Noodle;Sebzeli;180,00',
      'Çin Mutfağı;Çin Usulü Tavuk;;190,00',
      'Börekler;Sigara Böreği;Peynirli;90,00',
      'Biralar;Efes 50 cl;;120,00',
    ].join('\n');
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    expect(draft.rows.map((r) => r.restrictedSuggested === true)).toEqual([false, false, false, true]);
  });

  it('CSV, sahibin sebeple bayraksız bıraktığı ürünü açıklama güncellemesinde yeniden bayraklamaz', async () => {
    const [cleared] = await ctx.db
      .select()
      .from(products)
      .where(and(eq(products.tenantId, a.tenantId), eq(products.name, 'Çin Böreği')));
    expect(cleared?.waRestricted).toBe(false);
    const csv = ['kategori;ürün;açıklama;fiyat', 'Pideler;Çin Böreği;Yeni tarif, ıspanaklı;95,00'].join('\n');
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    expect(draft.rows[0]).toMatchObject({ action: 'update', productId: cleared!.id });
    expect(draft.rows[0]!.restrictedSuggested).toBeUndefined();
    const res = await post('/menu/import.csv', a.ownerCookie, { csv, preview: false, approve: true, draftDigest: draft.draftDigest });
    expect(res.statusCode, res.body).toBe(200);
    expect((await product(cleared!.id)).waRestricted).toBe(false);
    expect((await product(cleared!.id)).description).toBe('Yeni tarif, ıspanaklı');
  });

  it('tenant yalıtımı: başka işletmenin denetim kaydı A\'nın ürünü için "sahip kararı" sayılmaz', async () => {
    // A'da P5 öncesinden kalmış, anahtar kelimeli ama bayraksız ürün (sahip kararı yok)
    const [legacy] = await ctx.db
      .insert(products)
      .values({ tenantId: a.tenantId, categoryId: menuA.catPide, name: 'Rakı Tabağı', description: 'Meze', priceKurus: 9000, waRestricted: false, sort: 99 })
      .returning({ id: products.id });
    // B'nin işletmesine yazılmış, A'nın ürün kimliğini taşıyan "to: false" kaydı A'yı etkilememeli
    await ctx.db.insert(auditLog).values({
      tenantId: b.tenantId,
      actorUserId: b.owner.id,
      action: 'menu.product_restriction_change',
      entityType: 'product',
      entityId: legacy!.id,
      data: { from: true, to: false, reason: 'başka işletme' },
    });
    const csv = ['kategori;ürün;açıklama;fiyat', 'Pideler;Rakı Tabağı;Meze tabağı;90,00'].join('\n');
    const draft = (await post('/menu/import.csv', a.ownerCookie, { csv, preview: true })).json<MenuImportResponse>();
    expect(draft.rows[0]).toMatchObject({ action: 'update', productId: legacy!.id, restrictedSuggested: true });
  });

  it('tenant yalıtımı: A, B\'nin ürününün bayrağını kaldıramaz (404); B\'nin bayrağı yerinde', async () => {
    expectError(await patch(`/products/${menuB.bira}`, a.ownerCookie, { waRestricted: false, waRestrictedReason: 'Alkolsüz bira' }), 404, 'not_found');
    expect((await product(menuB.bira)).waRestricted).toBe(true);
  });
});

describe('işletme adına toplu link/kampanya gönderim yolu yok (00 §9 "Kırmızı çizgi korumaları" madde 2)', () => {
  it('API\'de toplu gönderim, kampanya ya da yayın ucu tanımlı değil', () => {
    const routes = ctx.app.printRoutes({ commonPrefix: false });
    expect(routes).toContain('import.csv');
    expect(routes).not.toMatch(/broadcast|campaign|kampanya|bulk[-_]?(send|message)|send[-_]?all|mass[-_]?send|toplu/i);
  });
});
