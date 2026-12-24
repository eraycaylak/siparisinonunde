// Dilim 4 — personel ve kuryeler: ekleme (mevcut kullanıcıya üyelik), rol, parola sıfırlama, devre dışı,
// kaldırma (son sahip korunur), kurye giriş bağlantısı + /auth/courier/exchange uyumu; yetki ve yalıtım.

import { auditLog, courierLoginLinks, emailMessages, memberships, sessions, tenants, users } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, createTestContext, expectError, type TestContext, type TestTenant } from './helpers';
import { insertOrder } from './settings-helpers';

let ctx: TestContext;
let a: TestTenant;
let b: TestTenant;
let manager: { user: { id: string }; cookie: string };
let cashier: { user: { id: string }; cookie: string };

const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, cookie: string, body?: unknown) =>
  ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });

beforeAll(async () => {
  ctx = await createTestContext();
  a = await ctx.createTenantWithOwner({ name: 'A Döner' });
  b = await ctx.createTenantWithOwner({ name: 'B Lahmacun' });
  manager = await ctx.createStaff(a.tenantId, 'manager');
  cashier = await ctx.createStaff(a.tenantId, 'cashier');
});

afterAll(async () => {
  await ctx.close();
});

describe('personel', () => {
  let newUserId: string;

  it('liste: sahip ve yönetici görür; kasiyer 403', async () => {
    const res = await req('GET', '/staff', a.ownerCookie);
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json().items as { role: string; isSelf: boolean }[];
    expect(items.map((i) => i.role)).toEqual(['owner', 'manager', 'cashier']);
    expect(items[0]!.isSelf).toBe(true);
    expect((await req('GET', '/staff', manager.cookie)).statusCode).toBe(200);
    expectError(await req('GET', '/staff', cashier.cookie), 403, 'forbidden');
  });

  it('ekleme: yeni kullanıcı parolayla giriş yapabilir; doğrulama hataları', async () => {
    const res = await req('POST', '/staff', manager.cookie, { name: 'Can Kasa', email: 'Can@Ornek.com', phone: '0532 111 22 33', role: 'cashier', password: 'kasa12345' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ existingUser: false, staff: { name: 'Can Kasa', email: 'can@ornek.com', phone: '+905321112233', role: 'cashier', disabled: false } });
    newUserId = res.json().staff.userId;
    const login = await ctx.loginAs('can@ornek.com', 'kasa12345');
    expect(login.res.json().memberships[0]).toMatchObject({ tenantId: a.tenantId, role: 'cashier' });

    expectError(await req('POST', '/staff', a.ownerCookie, { name: 'X Y', role: 'owner', email: 'x@y.com', password: '12345678' }), 400, 'validation_error');
    expectError(await req('POST', '/staff', a.ownerCookie, { name: 'X Y', role: 'cashier', password: '12345678' }), 400, 'validation_error');
    expectError(await req('POST', '/staff', a.ownerCookie, { name: 'X Y', role: 'cashier', email: 'kisa@y.com', password: '123' }), 400, 'validation_error');
    expectError(await req('POST', '/staff', a.ownerCookie, { name: 'X Y', role: 'kitchen', email: 'parolasiz@y.com' }), 400, 'validation_error');
    expectError(await req('POST', '/staff', a.ownerCookie, { name: 'X Y', role: 'cashier', phone: '123', password: '12345678' }), 400, 'validation_error');
    expectError(await req('POST', '/staff', a.ownerCookie, { name: 'Can Kasa', email: 'can@ornek.com', role: 'kitchen', password: '12345678' }), 409, 'already_member');
    expectError(await req('POST', '/staff', cashier.cookie, { name: 'X Y', role: 'kitchen', email: 'k@y.com', password: '12345678' }), 403, 'forbidden');
  });

  it('başka işletmede kayıtlı kullanıcı yalnız davet edilir; kabul edince üye olur, parolası değişmez, ad/parola buradan değiştirilemez', async () => {
    const res = await req('POST', '/staff', b.ownerCookie, { name: 'Başka Ad', email: 'can@ornek.com', role: 'kitchen', password: 'baskaparola' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ existingUser: true, staff: { name: 'Başka Ad', phone: null, role: 'kitchen', sharedAccount: true, invitePending: true, lastLoginAt: null } });
    // Yanıtlanmamış davet A'nın hesabı yönetmesini engellemez ve B'ye üyelik vermez
    const before = await ctx.loginAs('can@ornek.com', 'kasa12345');
    expect(before.res.json().memberships).toHaveLength(1);
    const me = await ctx.request({ method: 'GET', url: '/api/v1/auth/me', cookie: before.cookie });
    expect(me.json().invitations).toMatchObject([{ tenantId: b.tenantId, role: 'kitchen' }]);
    expect((await req('PATCH', `/staff/${newUserId}`, a.ownerCookie, { name: 'Can Kasa' })).statusCode).toBe(200);
    const answer = () => ctx.request({ method: 'POST', url: `/api/v1/auth/invitations/${b.tenantId}/accept`, cookie: before.cookie });
    // A'nın verdiği parola B'nin davetini kabul edemez (00 §4); kişi parolasını e-postadan belirleyince eder
    expectError(await answer(), 409, 'own_password_required');
    await ctx.db.update(users).set({ passwordSetByOtherAt: null, passwordSetByTenantId: null, emailVerifiedAt: new Date() }).where(eq(users.id, newUserId));
    const accept = await answer();
    expect(accept.statusCode, accept.body).toBe(200);
    expect(accept.json().invitations).toBeUndefined();
    // B'nin yazdığı parola kullanılmaz
    const login = await ctx.loginAs('can@ornek.com', 'kasa12345');
    expect(login.res.json().memberships).toHaveLength(2);
    // İşletmeler arası ele geçirme engeli: A sahibi ortak hesabın parolasını sıfırlayamaz
    expectError(await req('PATCH', `/staff/${newUserId}`, a.ownerCookie, { password: 'yeniparola1' }), 409, 'shared_account');
    expectError(await req('PATCH', `/staff/${newUserId}`, a.ownerCookie, { name: 'Değişti' }), 409, 'shared_account');
  });

  it('rol değiştirme, devre dışı bırakma (oturum düşer), yeniden etkinleştirme', async () => {
    const kitchen = await ctx.createStaff(a.tenantId, 'kitchen');
    const up = await req('PATCH', `/staff/${kitchen.user.id}`, manager.cookie, { role: 'cashier' });
    expect(up.statusCode, up.body).toBe(200);
    expect(up.json().role).toBe('cashier');

    const cookie = await ctx.sessionCookie(kitchen.user.id, { tenantId: a.tenantId });
    expect((await ctx.request({ method: 'GET', url: '/api/v1/panel/customers', cookie })).statusCode).toBe(200);
    const dis = await req('PATCH', `/staff/${kitchen.user.id}`, a.ownerCookie, { disabled: true });
    expect(dis.json().disabled).toBe(true);
    const left = await ctx.db.select().from(sessions).where(and(eq(sessions.userId, kitchen.user.id), eq(sessions.tenantId, a.tenantId)));
    expect(left).toHaveLength(0);
    expect((await ctx.request({ method: 'GET', url: '/api/v1/panel/customers', cookie })).statusCode).toBe(401);

    const en = await req('PATCH', `/staff/${kitchen.user.id}`, a.ownerCookie, { disabled: false, password: 'yenisifre99' });
    expect(en.statusCode, en.body).toBe(200);
    expect(en.json().disabled).toBe(false);
    const login = await ctx.loginAs(en.json().email, 'yenisifre99');
    expect(login.res.statusCode).toBe(200);

    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, a.tenantId), eq(auditLog.action, 'staff.update')));
    expect(logs.length).toBeGreaterThanOrEqual(3);
  });

  it('sahip koruması: yönetici sahibe dokunamaz, son sahip kaldırılamaz, kendini değiştiremez', async () => {
    expectError(await req('PATCH', `/staff/${a.owner.id}`, manager.cookie, { disabled: true }), 403, 'forbidden');
    expectError(await req('DELETE', `/staff/${a.owner.id}`, manager.cookie), 403, 'forbidden');
    expectError(await req('PATCH', `/staff/${manager.user.id}`, manager.cookie, { role: 'owner' }), 409, 'self_change');
    expectError(await req('PATCH', `/staff/${cashier.user.id}`, manager.cookie, { role: 'owner' }), 403, 'forbidden');
    expectError(await req('DELETE', `/staff/${a.owner.id}`, a.ownerCookie), 409, 'self_change');

    // İkinci sahip eklenirse ilk sahip kaldırılabilir ama son sahip kalamaz
    const second = await ctx.createStaff(a.tenantId, 'owner');
    const secondCookie = await ctx.sessionCookie(second.user.id, { tenantId: a.tenantId });
    const del = await req('DELETE', `/staff/${second.user.id}`, a.ownerCookie);
    expect(del.statusCode, del.body).toBe(200);
    const [m] = await ctx.db.select().from(memberships).where(and(eq(memberships.tenantId, a.tenantId), eq(memberships.userId, second.user.id)));
    expect(m).toBeUndefined();
    expect((await ctx.request({ method: 'GET', url: '/api/v1/panel/staff', cookie: secondCookie })).statusCode).toBe(401);
  });

  it('sahibin parola bildirimi: yalnız doğrulanmış adrese gider ve günde 3 ile sınırlıdır', async () => {
    const own = await ctx.createTenantWithOwner();
    const co = await ctx.createStaff(own.tenantId, 'owner');
    const change = (i: number) => req('PATCH', `/staff/${co.user.id}`, own.ownerCookie, { password: `yeni-parola-${i}` });
    const mails = () => ctx.db.select().from(emailMessages).where(eq(emailMessages.userId, co.user.id));
    expect((await change(0)).statusCode).toBe(200);
    expect(await mails()).toHaveLength(0);
    await ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, co.user.id));
    for (let i = 1; i <= 5; i++) expect((await change(i)).statusCode).toBe(200);
    expect((await mails()).filter((m) => m.status === 'pending')).toHaveLength(3);
  });

  it('parola yazma işlemi yapan kullanıcı başına sınırlıdır (saatte 20)', async () => {
    const own = await ctx.createTenantWithOwner();
    // Şema hatası handler'a ulaşmaz; var olmayan personel sınırı tüketir ama scrypt çalıştırmaz
    const ghost = '00000000-0000-4000-8000-000000000001';
    for (let i = 0; i < 20; i++) expect((await req('PATCH', `/staff/${ghost}`, own.ownerCookie, { password: 'bir-parola-1' })).statusCode).toBe(404);
    expectError(await req('PATCH', `/staff/${ghost}`, own.ownerCookie, { password: 'bir-parola-1' }), 429, 'rate_limited');
  });

  it('yalıtım: başka tenant\'ın personeli 404', async () => {
    expectError(await req('PATCH', `/staff/${b.owner.id}`, a.ownerCookie, { disabled: true }), 404, 'not_found');
    expectError(await req('DELETE', `/staff/${b.owner.id}`, a.ownerCookie), 404, 'not_found');
    const list = await req('GET', '/staff', b.ownerCookie);
    expect(list.json().items.map((i: { userId: string }) => i.userId)).not.toContain(manager.user.id);
  });
});

describe('kuryeler ve giriş bağlantısı', () => {
  let courierId: string;

  it('kurye ekle (parolasız), liste ve aktif atamalar', async () => {
    const res = await req('POST', '/staff', a.ownerCookie, { name: 'Burak Kurye', phone: '0533 444 55 66', role: 'courier' });
    expect(res.statusCode, res.body).toBe(201);
    courierId = res.json().staff.userId;
    await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, status: 'on_the_way', deliveryFeeKurus: 1500, extra: { courierUserId: courierId } });
    await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, status: 'delivered', deliveryFeeKurus: 1500, extra: { courierUserId: courierId } });
    const list = await req('GET', '/couriers', cashier.cookie);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().items[0]).toMatchObject({ userId: courierId, name: 'Burak Kurye', deliveredToday: 1, activeSession: false });
    expect(list.json().items[0].activeOrders).toHaveLength(1);
    expect((await req('GET', '/couriers', b.ownerCookie)).json().items).toHaveLength(0);
  });

  it('giriş bağlantısı: 15 dk, tek kullanımlık, exchange ile kurye oturumu', async () => {
    const res = await req('POST', `/couriers/${courierId}/login-link`, manager.cookie);
    expect(res.statusCode, res.body).toBe(201);
    const { url, expiresAt } = res.json() as { url: string; expiresAt: string };
    expect(url.startsWith('http://localhost:3000/kurye/giris?t=')).toBe(true);
    const ttl = Date.parse(expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);
    const token = decodeURIComponent(new URL(url).searchParams.get('t')!);
    const [link] = await ctx.db.select().from(courierLoginLinks).where(eq(courierLoginLinks.userId, courierId));
    expect(link!.tokenHash).not.toBe(token);

    const ex = await ctx.request({ method: 'POST', url: '/api/v1/auth/courier/exchange', body: { token }, headers: { 'x-forwarded-for': '10.9.9.1' } });
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.json()).toMatchObject({ role: 'courier', tenant: { id: a.tenantId } });
    const courierCookie = cookieFrom(ex);
    const again = await ctx.request({ method: 'POST', url: '/api/v1/auth/courier/exchange', body: { token }, headers: { 'x-forwarded-for': '10.9.9.2' } });
    expectError(again, 400, 'invalid_link');

    const list = await req('GET', '/couriers', a.ownerCookie);
    expect(list.json().items[0].activeSession).toBe(true);
    const out = await req('POST', `/couriers/${courierId}/logout`, a.ownerCookie);
    expect(out.json()).toMatchObject({ ok: true, closedSessions: 1 });
    expectError(await ctx.request({ method: 'GET', url: '/api/v1/auth/me', cookie: courierCookie }), 401, 'unauthorized');
    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, a.tenantId), eq(auditLog.action, 'courier.login_link')));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs[0]!.data)).not.toContain(token);
  });

  it('yetki ve yalıtım: kasiyer bağlantı üretemez; kurye olmayan / başka tenant 404; devre dışı kurye 409', async () => {
    expectError(await req('POST', `/couriers/${courierId}/login-link`, cashier.cookie), 403, 'forbidden');
    expectError(await req('POST', `/couriers/${cashier.user.id}/login-link`, a.ownerCookie), 404, 'not_found');
    expectError(await req('POST', `/couriers/${courierId}/login-link`, b.ownerCookie), 404, 'not_found');
    await req('PATCH', `/staff/${courierId}`, a.ownerCookie, { disabled: true });
    expectError(await req('POST', `/couriers/${courierId}/login-link`, a.ownerCookie), 409, 'courier_disabled');
  });
});

// Abonelik yazma kapısı (00 §9, 05 §A.2.1, 08 §6.3; denetim 04.10.2026 (C)): doküman salt-okunur modda
// "personel ekleme" kapalı diyordu; kod yalnız menüyü kapatıyordu, personel uçları açıktı.
describe('salt-okunur abonelikte personel düzenleme kapalı (tenantWritable)', () => {
  let ro: TestTenant;
  let staffUserId: string;
  let courierId: string;

  beforeAll(async () => {
    ro = await ctx.createTenantWithOwner({ name: 'Salt Okunur Personel' });
    // Kayıtlar yazılabilir aşamada oluşturulur: kapı sonradan kapanınca güncelleme/kaldırma da reddedilmeli
    const created = await req('POST', '/staff', ro.ownerCookie, { name: 'Zeki Kasa', phone: '0532 600 10 20', role: 'cashier', password: 'kasa12345' });
    expect(created.statusCode, created.body).toBe(201);
    staffUserId = created.json().staff.userId as string;
    const kurye = await req('POST', '/staff', ro.ownerCookie, { name: 'Kemal Kurye', phone: '0532 600 10 21', role: 'courier', password: 'kurye12345' });
    expect(kurye.statusCode, kurye.body).toBe(201);
    courierId = kurye.json().staff.userId as string;
    await ctx.db.update(tenants).set({ lifecycleStage: 'read_only' }).where(eq(tenants.id, ro.tenantId));
  });

  it('ekleme, düzenleme ve kaldırma 403 tenant_read_only döner; kayıt değişmez', async () => {
    const c = ro.ownerCookie;
    expectError(await req('POST', '/staff', c, { name: 'Olmaz', phone: '0532 600 10 22', role: 'cashier', password: 'olmaz12345' }), 403, 'tenant_read_only');
    expectError(await req('PATCH', `/staff/${staffUserId}`, c, { role: 'manager' }), 403, 'tenant_read_only');
    expectError(await req('DELETE', `/staff/${staffUserId}`, c), 403, 'tenant_read_only');

    const rows = await ctx.db.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.tenantId, ro.tenantId));
    expect(rows.find((r) => r.userId === staffUserId)?.role).toBe('cashier');
    expect(rows).toHaveLength(3);
  });

  it('okuma ve kurye oturum aksiyonları açık kalır (yoldaki siparişler tamamlanabilsin)', async () => {
    const c = ro.ownerCookie;
    expect((await req('GET', '/staff', c)).statusCode).toBe(200);
    expect((await req('GET', '/couriers', c)).statusCode).toBe(200);
    // Giriş bağlantısı ve çıkış personel KAYDINI değiştirmez; kapı bunları kapatsa kuryesi düşen işletme
    // hâlihazırda alınmış siparişleri teslim edemezdi ve oturum güvenlik gerekçesiyle kapatılamazdı
    const link = await req('POST', `/couriers/${courierId}/login-link`, c);
    expect(link.statusCode, link.body).toBe(201);
    const out = await req('POST', `/couriers/${courierId}/logout`, c);
    expect(out.statusCode, out.body).toBe(200);
  });

  it('askı ve kapanış da kapatır; ödeme alınınca personel düzenleme geri açılır', async () => {
    for (const stage of ['suspended', 'churned'] as const) {
      await ctx.db.update(tenants).set({ lifecycleStage: stage }).where(eq(tenants.id, ro.tenantId));
      expectError(await req('PATCH', `/staff/${staffUserId}`, ro.ownerCookie, { role: 'manager' }), 403, 'tenant_read_only');
    }
    await ctx.db.update(tenants).set({ lifecycleStage: 'active' }).where(eq(tenants.id, ro.tenantId));
    const ok = await req('PATCH', `/staff/${staffUserId}`, ro.ownerCookie, { role: 'manager' });
    expect(ok.statusCode, ok.body).toBe(200);
  });
});
