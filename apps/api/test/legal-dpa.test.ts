// Veri işleme sözleşmesi (DPA) kabul kaydı (00 §9 "DPA kabul kaydı"; 08 §2.2, §7.4, §7.5; 14 §6.3).
// Kayıtta kullanım koşulları + DPA ayrı kabul satırları; onaysız kayıt reddi; mevcut işletmede owner kabulü (bant
// durumu, denetim kaydı, idempotentlik); owner olmayan ve destek görünümü kabul edemez; TENANT YALITIMI; sürüm
// değişince bant geri gelir; admin işletme detayında durum.

import { LEGAL_DOCUMENT_VERSION } from '@siparis/core';
import { auditLog, legalAcceptances, users } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadDpaStatus } from '../src/services/legal/acceptances';
import { legalTextDigest } from '../src/services/orders/legal-gate';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, type TestContext, type TestTenant } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});

afterAll(async () => {
  await ctx.close();
});

const DIGEST = legalTextDigest(LEGAL_DOCUMENT_VERSION);
/** Yürürlükteki sürümden önceki bir taslak sürüm (içerik özeti de sabitlenmiş). */
const OLD_VERSION = '2026-09-28-taslak';

let ipSeq = 1;
const nextIp = () => `10.77.0.${ipSeq++}`;

const signupBody = (over: Record<string, unknown> = {}) => ({
  businessName: 'Bozok Pide Salonu',
  ownerName: 'Hasan Usta',
  phone: '0532 400 10 01',
  email: 'hasan@bozok.test',
  password: 'guclu-parola-1',
  city: 'Yozgat',
  acceptTerms: true,
  acceptDpa: true, acceptProductPolicy: true,
  ...over,
});

async function dpaRows(tenantId: string) {
  return ctx.db
    .select()
    .from(legalAcceptances)
    .where(and(eq(legalAcceptances.tenantId, tenantId), eq(legalAcceptances.document, 'dpa')));
}

const getStatus = (cookie: string) => ctx.request({ method: 'GET', url: '/api/v1/panel/legal/dpa', cookie });
const accept = (cookie: string, body: Record<string, unknown> = { version: LEGAL_DOCUMENT_VERSION, accept: true }) =>
  ctx.request({ method: 'POST', url: '/api/v1/panel/legal/dpa/accept', cookie, body, headers: { 'x-forwarded-for': nextIp(), 'user-agent': 'dpa-test/1.0' } });

describe('kayıt: kullanım koşulları + DPA ayrı kabul satırları', () => {
  it('iki sözleşme ayrı satır olarak sürüm + içerik özeti + işletme + kullanıcı + IP ile yazılır', async () => {
    expect(DIGEST).toMatch(/^[0-9a-f]{64}$/);
    const res = await ctx.request({ method: 'POST', url: '/api/v1/auth/signup', body: signupBody(), headers: { 'x-forwarded-for': '10.77.1.1', 'user-agent': 'kayit-tarayici' } });
    expect(res.statusCode, res.body).toBe(201);
    const tenantId = res.json().tenant.id as string;
    const userId = res.json().user.id as string;

    const rows = await ctx.db.select().from(legalAcceptances).where(eq(legalAcceptances.tenantId, tenantId));
    expect(rows.map((r) => r.document).sort()).toEqual(['abonelik', 'dpa', 'kvkk_aydinlatma']);
    const contracts = rows.filter((r) => r.document === 'abonelik' || r.document === 'dpa');
    expect(contracts).toHaveLength(2);
    for (const r of contracts) {
      expect(r).toMatchObject({ tenantId, userId, orderId: null, version: LEGAL_DOCUMENT_VERSION, textDigest: DIGEST, ip: '10.77.1.1', userAgent: 'kayit-tarayici' });
      expect(r.acceptedAt).toBeInstanceOf(Date);
    }

    const status = await loadDpaStatus(ctx.db, tenantId);
    expect(status).toMatchObject({ accepted: true, acceptedVersion: LEGAL_DOCUMENT_VERSION, acceptedByName: 'Hasan Usta', textDigest: DIGEST });
  });

  it('DPA ya da kullanım koşulları onaysız kayıt reddedilir ve hiçbir şey yazılmaz', async () => {
    const noDpa = await ctx.request({
      method: 'POST',
      url: '/api/v1/auth/signup',
      body: signupBody({ email: 'dpasiz@bozok.test', phone: '0532 400 10 02', acceptDpa: false }),
      headers: { 'x-forwarded-for': '10.77.1.2' },
    });
    expectError(noDpa, 400, 'validation_error');
    const missingDpa = { ...signupBody({ email: 'dpasiz2@bozok.test', phone: '0532 400 10 03' }) } as Record<string, unknown>;
    delete missingDpa.acceptDpa;
    expectError(await ctx.request({ method: 'POST', url: '/api/v1/auth/signup', body: missingDpa, headers: { 'x-forwarded-for': '10.77.1.3' } }), 400, 'validation_error');
    const noTerms = await ctx.request({
      method: 'POST',
      url: '/api/v1/auth/signup',
      body: signupBody({ email: 'kosulsuz@bozok.test', phone: '0532 400 10 04', acceptTerms: false }),
      headers: { 'x-forwarded-for': '10.77.1.4' },
    });
    expectError(noTerms, 400, 'validation_error');
    for (const email of ['dpasiz@bozok.test', 'dpasiz2@bozok.test', 'kosulsuz@bozok.test']) {
      expect(await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email))).toHaveLength(0);
    }
  });
});

describe('mevcut işletme: owner panelden kabul eder', () => {
  let t: TestTenant;
  beforeEach(async () => {
    t = await ctx.createTenantWithOwner();
  });

  it('kabul yoksa bant durumu döner; kabul satırı + denetim kaydı yazılır; ikinci kabul yeni satır yazmaz', async () => {
    const before = await getStatus(t.ownerCookie);
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json()).toMatchObject({ currentVersion: LEGAL_DOCUMENT_VERSION, accepted: false, acceptedVersion: null, canAccept: true });

    const res = await accept(t.ownerCookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ accepted: true, acceptedVersion: LEGAL_DOCUMENT_VERSION, acceptedByName: t.owner.name, textDigest: DIGEST });

    const rows = await dpaRows(t.tenantId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: t.owner.id, orderId: null, version: LEGAL_DOCUMENT_VERSION, textDigest: DIGEST, userAgent: 'dpa-test/1.0' });
    expect(rows[0]!.ip).toMatch(/^10\.77\.0\.\d+$/);

    const audits = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, t.tenantId), eq(auditLog.action, 'legal.dpa_accept')));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: t.owner.id, entityType: 'tenant', entityId: t.tenantId });
    expect(audits[0]!.data).toMatchObject({ document: 'dpa', version: LEGAL_DOCUMENT_VERSION, textDigest: DIGEST, previousVersion: null });

    const again = await accept(t.ownerCookie);
    expect(again.statusCode).toBe(200);
    expect(await dpaRows(t.tenantId)).toHaveLength(1);
    expect((await getStatus(t.ownerCookie)).json()).toMatchObject({ accepted: true });
  });

  it('owner olmayan kabul edemez ve durumu okuyamaz', async () => {
    for (const role of ['manager', 'cashier', 'kitchen'] as const) {
      const staff = await ctx.createStaff(t.tenantId, role);
      expectError(await accept(staff.cookie), 403, 'forbidden');
      expectError(await getStatus(staff.cookie), 403, 'forbidden');
    }
    const courier = await ctx.createStaff(t.tenantId, 'courier');
    expect((await accept(courier.cookie)).statusCode).toBe(403);
    expect(await dpaRows(t.tenantId)).toHaveLength(0);
  });

  it('destek görünümü (impersonation) kabul edemez', async () => {
    // Salt-okunur destek oturumu: yazma reddedilir; durum okunur ama kabul düğmesi yok
    const ro = await ctx.sessionCookie(t.owner.id, { tenantId: t.tenantId, kind: 'impersonation', readOnly: true });
    expect((await getStatus(ro)).json()).toMatchObject({ accepted: false, canAccept: false });
    expectError(await accept(ro), 403, 'read_only_session');
    // Yazılabilir olsa bile destek oturumu sözleşme kuramaz
    const rw = await ctx.sessionCookie(t.owner.id, { tenantId: t.tenantId, kind: 'impersonation', readOnly: false });
    expectError(await accept(rw), 403, 'impersonation_not_allowed');
    expect(await dpaRows(t.tenantId)).toHaveLength(0);
  });

  it('ekrandaki sürüm yürürlükteki değilse 409 legal_version_changed; onaysız gövde 400', async () => {
    expectError(await accept(t.ownerCookie, { version: OLD_VERSION, accept: true }), 409, 'legal_version_changed');
    expectError(await accept(t.ownerCookie, { version: LEGAL_DOCUMENT_VERSION, accept: false }), 400, 'validation_error');
    expectError(await accept(t.ownerCookie, { version: LEGAL_DOCUMENT_VERSION }), 400, 'validation_error');
    expect(await dpaRows(t.tenantId)).toHaveLength(0);
  });
});

describe('tenant yalıtımı', () => {
  it('başka işletme adına kabul yazılamaz; durum yalnız kendi işletmesinin satırlarından okunur', async () => {
    const a = await ctx.createTenantWithOwner();
    const b = await ctx.createTenantWithOwner();

    // Gövdeye başka işletmenin kimliği konsa da kabul yalnız oturumun işletmesine yazılır
    const res = await accept(a.ownerCookie, { version: LEGAL_DOCUMENT_VERSION, accept: true, tenantId: b.tenantId });
    expect(res.statusCode, res.body).toBe(200);
    expect(await dpaRows(a.tenantId)).toHaveLength(1);
    expect(await dpaRows(b.tenantId)).toHaveLength(0);
    expect((await getStatus(b.ownerCookie)).json()).toMatchObject({ accepted: false, acceptedVersion: null });

    // A'nın sahibi B'de kasiyer: B'ye geçse bile B adına kabul edemez
    await ctx.addMember(b.tenantId, a.owner.id, 'cashier');
    const aOwnerInB = await ctx.sessionCookie(a.owner.id, { tenantId: b.tenantId });
    expectError(await accept(aOwnerInB), 403, 'forbidden');
    expectError(await getStatus(aOwnerInB), 403, 'forbidden');
    expect(await dpaRows(b.tenantId)).toHaveLength(0);

    // Üyeliği olmayan işletmeye bağlı oturum: işletme bağlamı çözülmez
    const c = await ctx.createTenantWithOwner();
    const foreign = await ctx.sessionCookie(a.owner.id, { tenantId: c.tenantId });
    expect([401, 403]).toContain((await accept(foreign)).statusCode);
    expect(await dpaRows(c.tenantId)).toHaveLength(0);

    // B kabul edince A'nın durumu B'nin satırını göstermez (kabul eden adı A'nın sahibi)
    await accept(b.ownerCookie);
    expect(await loadDpaStatus(ctx.db, a.tenantId)).toMatchObject({ accepted: true, acceptedByName: a.owner.name });
    expect(await loadDpaStatus(ctx.db, c.tenantId)).toMatchObject({ accepted: false, acceptedVersion: null });
  });

  it('son müşteri sipariş kabulleri işletmenin DPA durumuna karışmaz', async () => {
    const t = await ctx.createTenantWithOwner();
    const order = await ctx.createOrder({ tenantId: t.tenantId, branchId: t.branchId });
    await ctx.db.insert(legalAcceptances).values({ tenantId: t.tenantId, orderId: order.id, document: 'dpa', version: LEGAL_DOCUMENT_VERSION });
    expect(await loadDpaStatus(ctx.db, t.tenantId)).toMatchObject({ accepted: false });
  });
});

describe('sürüm değişince bant geri gelir', () => {
  it('eski sürüm kabulü yürürlükteki sürümü karşılamaz; yeni kabulden sonra bant kalkar', async () => {
    const t = await ctx.createTenantWithOwner();
    // Yalnız eski sürüm kabul edilmiş işletme (yeni sürüm yayını)
    await ctx.db.insert(legalAcceptances).values({
      tenantId: t.tenantId,
      userId: t.owner.id,
      document: 'dpa',
      version: OLD_VERSION,
      textDigest: legalTextDigest(OLD_VERSION)!,
      acceptedAt: new Date(Date.now() - 30 * 86400000),
    });
    const before = (await getStatus(t.ownerCookie)).json();
    expect(before).toMatchObject({ accepted: false, acceptedVersion: OLD_VERSION, currentVersion: LEGAL_DOCUMENT_VERSION, canAccept: true });

    const res = await accept(t.ownerCookie);
    expect(res.json()).toMatchObject({ accepted: true, acceptedVersion: LEGAL_DOCUMENT_VERSION });
    expect(await dpaRows(t.tenantId)).toHaveLength(2);
    const [audit] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, t.tenantId), eq(auditLog.action, 'legal.dpa_accept')));
    expect(audit!.data).toMatchObject({ previousVersion: OLD_VERSION });

    // Bir sonraki sürüm yayımlanınca (yürürlükteki sürüm değişir) bant yeniden açılır
    const next = await loadDpaStatus(ctx.db, t.tenantId, '2027-01-15');
    expect(next).toMatchObject({ accepted: false, currentVersion: '2027-01-15', acceptedVersion: LEGAL_DOCUMENT_VERSION });
  });
});

describe('admin işletme detayı', () => {
  let p: PlatformUsers;
  beforeAll(async () => {
    p = await createPlatformUsers(ctx);
  });

  it('DPA durumu görünür, IP ve tarayıcı bilgisi yanıtta yoktur', async () => {
    const t = await ctx.createTenantWithOwner();
    const get = () => ctx.request({ method: 'GET', url: `/api/v1/admin/tenants/${t.tenantId}`, cookie: p.support_agent.cookie });
    const before = await get();
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json().dpa).toMatchObject({ accepted: false, acceptedVersion: null, currentVersion: LEGAL_DOCUMENT_VERSION });

    await accept(t.ownerCookie);
    const after = await get();
    expect(after.json().dpa).toMatchObject({ accepted: true, acceptedVersion: LEGAL_DOCUMENT_VERSION, acceptedByName: t.owner.name, textDigest: DIGEST });
    expect(JSON.stringify(after.json().dpa)).not.toMatch(/10\.77\.|dpa-test/);
  });
});
