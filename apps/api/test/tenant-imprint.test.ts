// İşletme künyesi ve ETBİS doğrulaması (00 §9 "İşletme künyesi"; 08 §4.3, §4.7; 0907): PATCH /panel/tenant
// doğrulamaları, ETBİS kimliğinin enjeksiyona kapalı olması, Kapı 1'in künye eksikken kapanması, zaten açık vitrinin
// sipariş almayı sürdürmesi, admin işareti ve TENANT YALITIMI (künye alanları yalnız oturumun işletmesine yazılır ve
// vitrin yalnız kendi künyesini döner).

import { tenants } from '@siparis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, type TestContext, type TestTenant } from './helpers';

let ctx: TestContext;
let a: TestTenant;
let b: TestTenant;
let p: PlatformUsers;

const patch = (cookie: string, body: unknown) => ctx.request({ method: 'PATCH', url: '/api/v1/panel/tenant', cookie, body });
const getTenant = (cookie: string) => ctx.request({ method: 'GET', url: '/api/v1/panel/tenant', cookie });
const store = (slug: string) => ctx.request({ method: 'GET', url: `/api/v1/store/${slug}` });

const FULL_MERCHANT = {
  legalEntityKind: 'merchant',
  legalName: 'A Pide Gıda Limited Şirketi',
  taxNo: '1234567890',
  mersisNo: '0123 4567 8901 2345',
  phone: '0354 212 34 56',
  email: 'iletisim@apide.test',
  address: 'Cumhuriyet Mah. Lise Cad. No 5, Yozgat',
  kepAddress: 'APide@HS01.KEP.TR',
  professionalChamber: 'Yozgat Ticaret ve Sanayi Odası',
  codeOfConductUrl: 'https://www.tobb.org.tr/meslek-kurallari',
  etbisVerificationId: 'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456',
  foodRegistrationNo: 'TR-66-K-000123',
} as const;

beforeAll(async () => {
  ctx = await createTestContext();
  a = await ctx.createTenantWithOwner({ name: 'A Pide' });
  b = await ctx.createTenantWithOwner({ name: 'B Kebap' });
  p = await createPlatformUsers(ctx);
});

afterAll(async () => {
  await ctx.close();
});

describe('PATCH /panel/tenant — künye alanları', () => {
  it('tacir: tüm alanlar normalize edilir, künye tam; ETBİS bağlantısından yalnız kimlik saklanır', async () => {
    const res = await patch(a.ownerCookie, FULL_MERCHANT);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      legalEntityKind: 'merchant',
      mersisNo: '0123456789012345',
      kepAddress: 'apide@hs01.kep.tr',
      professionalChamber: 'Yozgat Ticaret ve Sanayi Odası',
      codeOfConductUrl: 'https://www.tobb.org.tr/meslek-kurallari',
      etbisVerificationId: 'ABC123DEF456',
      foodRegistrationNo: 'TR-66-K-000123',
      imprintMissing: [],
    });
    const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, a.tenantId));
    expect(row!.etbisVerificationId).toBe('ABC123DEF456');
  });

  // Eksik listesi yayından ÖNCEKİ işletmede sınanır: yayındayken zorunlu alan boşaltılamaz (422 imprint_required)
  const beforeLaunch = async (fn: () => Promise<void>) => {
    const [row] = await ctx.db.select({ at: tenants.webLiveAt }).from(tenants).where(eq(tenants.id, a.tenantId));
    await ctx.db.update(tenants).set({ webLiveAt: null }).where(eq(tenants.id, a.tenantId));
    try {
      await fn();
    } finally {
      await ctx.db.update(tenants).set({ webLiveAt: row!.at }).where(eq(tenants.id, a.tenantId));
    }
  };

  it('yayındaki işletme zorunlu künye alanını boşaltamaz', async () => {
    expectError(await patch(a.ownerCookie, { mersisNo: null }), 422, 'imprint_required');
    expectError(await patch(a.ownerCookie, { email: null }), 422, 'imprint_required');
  });

  it('tacirde MERSİS zorunlu; esnafta isteğe bağlı', () => beforeLaunch(async () => {
    expect((await patch(a.ownerCookie, { mersisNo: null })).json().imprintMissing).toEqual(['MERSİS no']);
    const tradesman = await patch(a.ownerCookie, { legalEntityKind: 'tradesman' });
    expect(tradesman.json().imprintMissing).toEqual([]);
    const back = await patch(a.ownerCookie, { legalEntityKind: 'merchant', mersisNo: '0123456789012345' });
    expect(back.json().imprintMissing).toEqual([]);
  }));

  it('e-posta ve meslek odası zorunlu; KEP eksiği yayını durdurmaz', () => beforeLaunch(async () => {
    const res = await patch(a.ownerCookie, { email: null, kepAddress: null, professionalChamber: null });
    expect(res.json().imprintMissing).toEqual(['E-posta', 'Meslek odası']);
    expect((await patch(a.ownerCookie, { email: FULL_MERCHANT.email, kepAddress: FULL_MERCHANT.kepAddress, professionalChamber: FULL_MERCHANT.professionalChamber })).json().imprintMissing).toEqual([]);
  }));

  it('biçim doğrulamaları (Zod): MERSİS 16 hane, VKN 10 / TCKN 11, KEP alan adı, https bağlantı, tür', async () => {
    const bad: Record<string, unknown>[] = [
      { mersisNo: '123456789012345' },
      { mersisNo: '12345678901234567' },
      { mersisNo: 'ABCDEFGHIJKLMNOP' },
      { taxNo: '123456789' },
      { taxNo: '123456789012' },
      { taxNo: '01234567890' },
      { kepAddress: 'ahmet@gmail.com' },
      { kepAddress: 'ahmet@kep.tr.evil.com' },
      { kepAddress: '<script>@hs01.kep.tr' },
      { codeOfConductUrl: 'http://ornek.com/kurallar' },
      { codeOfConductUrl: 'javascript:alert(1)' },
      { legalEntityKind: 'ltd' },
      { foodRegistrationNo: '<b>1</b>' },
    ];
    for (const body of bad) expectError(await patch(a.ownerCookie, body), 400, 'validation_error');
    // TCKN ve VKN kabul
    expect((await patch(a.ownerCookie, { taxNo: '12345678901' })).statusCode).toBe(200);
    expect((await patch(a.ownerCookie, { taxNo: '1234567890' })).statusCode).toBe(200);
  });

  it('ETBİS: HTML, script, javascript:, data:, http, başka alan adı, sorgu dizgisi reddedilir; hiçbiri saklanmaz', async () => {
    const injections = [
      '<a href="https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456"><img src=x onerror=alert(1)></a>',
      '<script>alert(1)</script>',
      'javascript:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'http://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr.evil.com/sitedogrulama/ABC123DEF456',
      'https://evil.com/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456?x=<script>',
      'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456#"><script>',
      'https://user:pw@etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr:8443/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr/baska/ABC123DEF456',
      'ABC"onmouseover="x',
      'ABC123</a><script>',
    ];
    for (const v of injections) {
      expectError(await patch(a.ownerCookie, { etbisVerificationId: v }), 400, 'validation_error');
    }
    const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, a.tenantId));
    expect(row!.etbisVerificationId).toBe('ABC123DEF456');
    // Çıplak kimlik de kabul; null kaldırır
    expect((await patch(a.ownerCookie, { etbisVerificationId: 'ZX98KL76' })).json().etbisVerificationId).toBe('ZX98KL76');
    expect((await patch(a.ownerCookie, { etbisVerificationId: null })).json().etbisVerificationId).toBeNull();
    expect((await patch(a.ownerCookie, { etbisVerificationId: FULL_MERCHANT.etbisVerificationId })).statusCode).toBe(200);
  });

  it('veritabanı CHECK kısıtları ikinci savunma hattıdır', async () => {
    await expect(ctx.db.update(tenants).set({ etbisVerificationId: '<script>' }).where(eq(tenants.id, b.tenantId))).rejects.toThrow();
    await expect(ctx.db.update(tenants).set({ mersisNo: '12' }).where(eq(tenants.id, b.tenantId))).rejects.toThrow();
    await expect(ctx.db.update(tenants).set({ kepAddress: 'x@gmail.com' }).where(eq(tenants.id, b.tenantId))).rejects.toThrow();
    await expect(ctx.db.update(tenants).set({ codeOfConductUrl: 'javascript:alert(1)' }).where(eq(tenants.id, b.tenantId))).rejects.toThrow();
  });
});

describe('vitrin künyesi', () => {
  it('GET /store/:slug künyeyi ve yalnız ETBİS kimliğini döner (HTML yok)', async () => {
    const res = await store(a.slug);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().legal).toMatchObject({
      legalEntityKind: 'merchant',
      legalName: FULL_MERCHANT.legalName,
      mersisNo: '0123456789012345',
      kepAddress: 'apide@hs01.kep.tr',
      professionalChamber: 'Yozgat Ticaret ve Sanayi Odası',
      etbisVerificationId: 'ABC123DEF456',
    });
    expect(res.body).not.toMatch(/<script|onerror|sitedogrulama/);
  });
});

describe('tenant yalıtımı', () => {
  it('A\'nın künyesi B\'ye yazılmaz; gövdeye tenantId konamaz; B\'nin vitrini kendi künyesini döner', async () => {
    expectError(await patch(a.ownerCookie, { tenantId: b.tenantId, kepAddress: 'b@hs01.kep.tr' }), 400, 'validation_error');
    const [rowB] = await ctx.db.select().from(tenants).where(eq(tenants.id, b.tenantId));
    expect(rowB).toMatchObject({ legalEntityKind: null, mersisNo: null, kepAddress: null, professionalChamber: null, etbisVerificationId: null });
    const sb = (await store(b.slug)).json();
    expect(sb.legal).toMatchObject({ kepAddress: null, mersisNo: null, etbisVerificationId: null });
    expect(JSON.stringify(sb)).not.toContain('apide@hs01.kep.tr');
    expect(JSON.stringify(sb)).not.toContain('ABC123DEF456');
    // B'nin panel okuması kendi (boş) künyesini döner
    const gb = (await getTenant(b.ownerCookie)).json();
    expect(gb).toMatchObject({ id: b.tenantId, kepAddress: null, etbisVerificationId: null });
    expect(gb.imprintMissing.length).toBeGreaterThan(0);
  });

  it('başka işletmede kasiyer olan sahip oraya geçince künye yazamaz', async () => {
    const user = a.owner;
    await ctx.addMember(b.tenantId, user.id, 'cashier');
    const cookie = await ctx.sessionCookie(user.id, { tenantId: b.tenantId });
    expectError(await patch(cookie, { kepAddress: 'saldiri@hs01.kep.tr' }), 403, 'forbidden');
    const [rowB] = await ctx.db.select().from(tenants).where(eq(tenants.id, b.tenantId));
    expect(rowB!.kepAddress).toBeNull();
  });

  it('salt-okunur destek oturumu künye yazamaz', async () => {
    const ro = await ctx.sessionCookie(b.owner.id, { tenantId: b.tenantId, readOnly: true });
    expectError(await patch(ro, { kepAddress: 'x@hs01.kep.tr' }), 403, 'read_only_session');
  });
});

describe('zaten açık vitrin ve admin işareti (00 §9 "İşletme künyesi" madde 2)', () => {
  it('künyesi eksik canlı işletmenin vitrini sipariş almaya devam eder', async () => {
    const res = await store(b.slug);
    expect(res.json()).toMatchObject({ live: true, orderingEnabled: true });
  });

  it('admin listesi ve detayı künye eksikliğini gösterir, yalnız ilgili işletmede', async () => {
    const list = await ctx.request({ method: 'GET', url: '/api/v1/admin/tenants?limit=100', cookie: p.support_agent.cookie });
    expect(list.statusCode, list.body).toBe(200);
    const items = list.json().items as { id: string; imprintIncomplete: boolean }[];
    expect(items.find((t) => t.id === a.tenantId)!.imprintIncomplete).toBe(false);
    expect(items.find((t) => t.id === b.tenantId)!.imprintIncomplete).toBe(true);

    const detA = (await ctx.request({ method: 'GET', url: `/api/v1/admin/tenants/${a.tenantId}`, cookie: p.support_agent.cookie })).json();
    expect(detA.tenant).toMatchObject({ legalEntityKind: 'merchant', kepAddress: 'apide@hs01.kep.tr', imprintMissing: [] });
    const detB = (await ctx.request({ method: 'GET', url: `/api/v1/admin/tenants/${b.tenantId}`, cookie: p.support_agent.cookie })).json();
    expect(detB.tenant.kepAddress).toBeNull();
    expect(detB.tenant.imprintMissing).toEqual(expect.arrayContaining(['Meslek odası', 'E-posta']));
  });
});

describe('Kapı 1: künye eksikken yeni giriş kapalı', () => {
  it('vitrini açılmamış işletmede eksik künye go-live\'ı 409 ile durdurur; tamamlanınca künye eksikleri kalkar', async () => {
    const c = await ctx.createTenantWithOwner({ name: 'C Lahmacun' });
    await ctx.db.update(tenants).set({ webLiveAt: null }).where(eq(tenants.id, c.tenantId));
    const res = await ctx.request({ method: 'POST', url: '/api/v1/panel/onboarding/go-live', cookie: c.ownerCookie });
    expectError(res, 409, 'onboarding_incomplete');
    const missing = res.json().error.details.missing as string[];
    expect(missing.join(' | ')).toContain('Meslek odası');
    expect(missing.join(' | ')).not.toContain('KEP');
    expect(missing.join(' | ')).toContain('İşletme türü');

    const filled = await patch(c.ownerCookie, { ...FULL_MERCHANT, legalEntityKind: 'tradesman', mersisNo: null, kepAddress: null, etbisVerificationId: null });
    expect(filled.json().imprintMissing).toEqual([]);
    const status = (await ctx.request({ method: 'GET', url: '/api/v1/panel/onboarding', cookie: c.ownerCookie })).json();
    // Künye artık eksik değil; adımda kalan yalnız şubenin kendi adresi (künye dışı kural)
    expect(status.steps.find((s: { code: string }) => s.code === 'business_info').missing).toEqual(['Şube adresi']);
    const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, c.tenantId));
    expect(row!.webLiveAt).toBeNull();
  });
});
