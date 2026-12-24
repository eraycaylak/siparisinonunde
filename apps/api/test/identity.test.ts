// Kişinin kaydı ve parolası (00 §4 "Personel daveti"): davet eden işletme kayıtlı adı ve iletişimi hiçbir ekranda görmez,
// işverenin verdiği parola başka işletmeye giriş vermez, parolasını bilmeyen kişi çıkmaza düşmez.

import { accountTokens, auditLog, emailMessages, memberships, orderEvents, orders, users } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runUserRetention } from '../src/services/auth/user-retention';
import { rawAccountToken } from '../src/services/auth/account-tokens';
import { courierDisplayName } from '../src/services/staff/invitations';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { cookieFrom, createTestContext, expectError, type TestContext, type TestTenant } from './helpers';

let ctx: TestContext;
let home: TestTenant;
let rival: TestTenant;
let p: PlatformUsers;

const SECRET = /Gizli|gizli@|5332000004/;
const panel = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, cookie: string, body?: unknown) => ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });
let ipN = 1;
const auth = (method: 'GET' | 'POST', url: string, cookie?: string, body?: unknown) =>
  ctx.request({ method, url: `/api/v1/auth${url}`, cookie, body, headers: { 'x-forwarded-for': `10.91.0.${ipN++}` } });
const accept = (cookie: string, tenantId: string) => auth('POST', `/invitations/${tenantId}/accept`, cookie);
const userOf = async (id: string) => (await ctx.db.select().from(users).where(eq(users.id, id)))[0]!;
const memberOf = async (tenantId: string, id: string) => (await ctx.db.select().from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, id))))[0];
const staffRow = async (t: TestTenant, id: string) => (await panel('GET', '/staff', t.ownerCookie)).json().items.find((s: { userId: string }) => s.userId === id);
const resetMails = (id: string) => ctx.db.select().from(emailMessages).where(and(eq(emailMessages.userId, id), eq(emailMessages.purpose, 'password_reset')));

async function hire(t: TestTenant, body: Record<string, unknown>): Promise<string> {
  const res = await panel('POST', '/staff', t.ownerCookie, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().staff.userId;
}
async function openLink(t: TestTenant, id: string) {
  const link = await panel('POST', `/couriers/${id}/login-link`, t.ownerCookie);
  expect(link.statusCode, link.body).toBe(201);
  return auth('POST', '/courier/exchange', undefined, { token: new URL(link.json().url).searchParams.get('t') });
}
/** E-postadaki bağlantıyı kullanır: belirteç gerçek satırdan yeniden hesaplanır. */
async function useResetLink(id: string, password: string): Promise<void> {
  const mail = (await resetMails(id)).at(-1);
  expect(mail, 'sıfırlama e-postası yok').toBeDefined();
  const res = await auth('POST', '/password/complete', undefined, { token: rawAccountToken(ctx.config, mail!.tokenId!), password });
  expect(res.statusCode, res.body).toBe(200);
}

beforeAll(async () => {
  ctx = await createTestContext();
  home = await ctx.createTenantWithOwner({ name: 'Asıl Pide' });
  rival = await ctx.createTenantWithOwner({ name: 'Rakip Döner' });
  p = await createPlatformUsers(ctx);
});
afterAll(async () => {
  await ctx.close();
});

describe('kurye bağlantısıyla kabul edilen davet kişinin kaydını açmaz', () => {
  let id: string;
  let cookie: string;

  it('exchange, /auth/me ve panelin bütün ekranları yalnız davette yazılan adı verir', async () => {
    id = await hire(home, { name: 'Gizli Gerçekad', phone: '0533 200 00 04', email: 'gizli@ornek.com', role: 'courier' });
    expect(await hire(rival, { name: 'Bizim Kurye', phone: '0533 200 00 04', role: 'courier' })).toBe(id);
    const ex = await openLink(rival, id);
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.json().user).toMatchObject({ name: 'Bizim Kurye', email: null, phone: '+905332000004' });
    cookie = cookieFrom(ex);
    const order = await ctx.createOrder({ tenantId: rival.tenantId, branchId: rival.branchId, status: 'on_the_way', extra: { courierUserId: id } });
    await ctx.db.insert(orderEvents).values({ tenantId: rival.tenantId, orderId: order.id, type: 'status', toStatus: 'on_the_way', actorType: 'user', actorUserId: id });
    const screens = [
      ex,
      await auth('GET', '/me', cookie),
      await panel('GET', '/orders/couriers', rival.ownerCookie),
      await panel('GET', `/orders/${order.id}`, rival.ownerCookie),
      await panel('GET', '/couriers', rival.ownerCookie),
      await panel('GET', '/staff', rival.ownerCookie),
    ];
    for (const s of screens) {
      expect(s.statusCode, s.body).toBe(200);
      expect(s.body).not.toMatch(/Gizli|gizli@/);
    }
    expect(screens[2]!.body).toContain('Bizim Kurye');
    expect(screens[3]!.json()).toMatchObject({ card: { courierName: 'Bizim Kurye' } });
    expect(await courierDisplayName(ctx.db, rival.tenantId, id)).toBe('Bizim Kurye');
    // Asıl işletme kendi kuryesini kayıtlı adıyla görmeyi sürdürür
    expect(await courierDisplayName(ctx.db, home.tenantId, id)).toBe('Gizli Gerçekad');
  });

  it('kurye çıkarılınca eski siparişlerde gerçek ad belirmez; aynı işletme onu onaysız geri alamaz', async () => {
    const removed = await hire(home, { name: 'Gizli İkinci', phone: '0533 200 00 14', role: 'courier' });
    await hire(rival, { name: 'Kısa Süreli', phone: '0533 200 00 14', role: 'courier' });
    await openLink(rival, removed);
    const order = await ctx.createOrder({ tenantId: rival.tenantId, branchId: rival.branchId, status: 'delivered', extra: { courierUserId: removed, deliveredAt: new Date() } });
    for (const t of [rival, home]) expect((await panel('DELETE', `/staff/${removed}`, t.ownerCookie)).statusCode).toBe(200);
    const detail = await panel('GET', `/orders/${order.id}`, rival.ownerCookie);
    expect(detail.json()).toMatchObject({ card: { courierName: 'Kısa Süreli' } });
    // Hiç kaydını göstermemiş kişi "eski personel" sayılmaz: doğrudan üyelik kayıtlı adı açardı
    const again = await panel('POST', '/staff', rival.ownerCookie, { name: 'Kısa Süreli', phone: '0533 200 00 14', role: 'courier' });
    expect(again.json().staff.invitePending).toBe(true);
  });

  it('asıl işletme kilitlenmez; davet eden hesabın parolasını belirleyemez, adı yalnız kendi ekranında değişir', async () => {
    expect((await staffRow(home, id)).sharedAccount).toBe(false);
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { name: 'Gizli Yeniad' })).statusCode).toBe(200);
    expectError(await panel('PATCH', `/staff/${id}`, rival.ownerCookie, { password: 'ele-gecir-12' }), 409, 'shared_account');
    // Asıl işletmeden ayrılsa da davet eden hesabı ele geçiremez ve kayıtlı adını değiştiremez
    const solo = await hire(home, { name: 'Gizli Üçüncü', phone: '0533 200 00 24', role: 'courier' });
    await hire(rival, { name: 'Üç', phone: '0533 200 00 24', role: 'courier' });
    await openLink(rival, solo);
    await panel('DELETE', `/staff/${solo}`, home.ownerCookie);
    expectError(await panel('PATCH', `/staff/${solo}`, rival.ownerCookie, { password: 'ele-gecir-12' }), 409, 'shared_account');
    expect((await panel('PATCH', `/staff/${solo}`, rival.ownerCookie, { name: 'Üç Yeni' })).json().name).toBe('Üç Yeni');
    expect((await userOf(solo)).name).toBe('Gizli Üçüncü');
  });

  it('asıl işletmenin verdiği parola davet eden işletmenin paneline girmez; kurye oraya bağlantısıyla girer', async () => {
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'patron-verdi-1' })).statusCode).toBe(200);
    const { cookie: c } = await ctx.loginAs('gizli@ornek.com', 'patron-verdi-1');
    expect((await auth('GET', '/me', c)).body).not.toContain('Rakip Döner');
    // Asıl işletmeden çıkarılsa da eski patronun bildiği parola rakibe açılmaz
    await panel('DELETE', `/staff/${id}`, home.ownerCookie);
    const later = await ctx.loginAs('gizli@ornek.com', 'patron-verdi-1');
    expect(later.res.json().memberships).toEqual([]);
    expectError(await auth('POST', '/switch-tenant', later.cookie, { tenantId: rival.tenantId }), 404, 'not_found');
    expect((await openLink(rival, id)).statusCode).toBe(200);
  });

  it('parolasını henüz belirlememiş işletme sahibine bağlantı verilmez; başka işletmesi olduğu söylenmez', async () => {
    const [owner] = await ctx.db.insert(users).values({ name: 'Gizli Sahip', email: 'sahip-gizli@ornek.com', phone: '+905332000034' }).returning();
    await ctx.addMember(home.tenantId, owner!.id, 'owner');
    await hire(rival, { name: 'Kurye', phone: '0533 200 00 34', role: 'courier' });
    const res = await panel('POST', `/couriers/${owner!.id}/login-link`, rival.ownerCookie);
    expectError(res, 409, 'invite_pending');
    expect(res.body).not.toMatch(SECRET);
  });
});

describe('bağlantıyla kabul edilmiş kuryenin rolü', () => {
  it('davet eden onu kurye dışı role geçiremez; asıl işletmenin giriş bağlantıları çalışmayı sürdürür', async () => {
    const id = await hire(home, { name: 'Ortak Kurye', phone: '0533 200 01 64', role: 'courier' });
    const earlier = await panel('POST', `/couriers/${id}/login-link`, home.ownerCookie);
    await hire(rival, { name: 'Kurye', phone: '0533 200 01 64', role: 'courier' });
    expect((await openLink(rival, id)).statusCode).toBe(200);
    expectError(await panel('PATCH', `/staff/${id}`, rival.ownerCookie, { role: 'cashier' }), 409, 'link_only_member');
    expect((await memberOf(rival.tenantId, id))!.role).toBe('courier');
    // Düzeltmeden önce değiştirilmiş satır da asıl işletmeyi kilitlemez
    await ctx.db.update(memberships).set({ role: 'cashier' }).where(and(eq(memberships.tenantId, rival.tenantId), eq(memberships.userId, id)));
    const old = await auth('POST', '/courier/exchange', undefined, { token: new URL(earlier.json().url).searchParams.get('t') });
    expect(old.statusCode, old.body).toBe(200);
    expect(old.json().tenant.id).toBe(home.tenantId);
    expect((await openLink(home, id)).statusCode).toBe(200);
    // Kuryeliğe geri alınabilir
    expect((await panel('PATCH', `/staff/${id}`, rival.ownerCookie, { role: 'courier' })).statusCode).toBe(200);
  });
});

describe('kurye bağlantısıyla giriş "son giriş" sayılır', () => {
  it('hesapta ve davetle çalıştığı işletmede görünür', async () => {
    const id = await hire(home, { name: 'Giren Kurye', phone: '0533 200 00 44', role: 'courier' });
    expect((await staffRow(home, id)).lastLoginAt).toBeNull();
    expect((await openLink(home, id)).statusCode).toBe(200);
    expect((await userOf(id)).lastLoginAt).not.toBeNull();
    expect((await staffRow(home, id)).lastLoginAt).not.toBeNull();
    await hire(rival, { name: 'Ortak', phone: '0533 200 00 44', role: 'courier' });
    // Başka işletmedeki girişi davet edene görünmez
    expect((await staffRow(rival, id)).lastLoginAt).toBeNull();
    await openLink(rival, id);
    expect((await staffRow(rival, id)).lastLoginAt).not.toBeNull();
    const couriers = (await panel('GET', '/couriers', rival.ownerCookie)).json().items;
    expect(couriers.find((c: { userId: string }) => c.userId === id).lastLoginAt).not.toBeNull();
  });
});

describe('işverenin belirlediği parola', () => {
  it('başka işletmenin davetini kabul edemez; kişi parolasını e-postadan belirleyince edebilir', async () => {
    const id = await hire(home, { name: 'Aylin', email: 'aylin@ornek.com', role: 'cashier', password: 'patron-verdi-1' });
    expect(await userOf(id)).toMatchObject({ passwordSetByTenantId: home.tenantId, passwordSetByOtherAt: expect.any(Date) });
    await hire(rival, { name: 'Aylin', email: 'aylin@ornek.com', role: 'manager', password: 'x-parola-123' });
    const { cookie } = await ctx.loginAs('aylin@ornek.com', 'patron-verdi-1');
    expectError(await accept(cookie, rival.tenantId), 409, 'own_password_required');
    expectError(await auth('POST', '/switch-tenant', cookie, { tenantId: rival.tenantId }), 404, 'not_found');
    expect((await memberOf(rival.tenantId, id))!.disabledAt).not.toBeNull();

    expect((await auth('POST', '/password/forgot', undefined, { email: 'aylin@ornek.com' })).statusCode).toBe(200);
    await useResetLink(id, 'aylin-kendisi-1');
    expect(await userOf(id)).toMatchObject({ passwordSetByOtherAt: null, passwordSetByTenantId: null });
    // Eski parolayla açılmış oturum kapanmıştır
    expect((await accept(cookie, rival.tenantId)).statusCode).toBe(401);
    const own = await ctx.loginAs('aylin@ornek.com', 'aylin-kendisi-1');
    expect((await accept(own.cookie, rival.tenantId)).statusCode).toBe(200);
  });

  it('oturum içinden değiştirilen parola kanıt sayılmaz (o oturumu ilk parolayı veren de açabilir)', async () => {
    const id = await hire(home, { name: 'Müdür', email: 'mudur@ornek.com', role: 'manager', password: 'patron-verdi-1' });
    await hire(rival, { name: 'Müdür', email: 'mudur@ornek.com', role: 'manager', password: 'x-parola-123' });
    const { cookie } = await ctx.loginAs('mudur@ornek.com', 'patron-verdi-1');
    expect((await panel('PATCH', `/staff/${id}`, cookie, { password: 'mudur-ekrandan-1' })).statusCode).toBe(200);
    expectError(await accept(cookie, rival.tenantId), 409, 'own_password_required');
  });

  it('eski iş yerinin verdiği parolayla, onaysız geri alınan personel olarak da girilemez', async () => {
    const id = await hire(rival, { name: 'Dönen', email: 'donen@ornek.com', role: 'cashier', password: 'rakip-verdi-1' });
    await panel('DELETE', `/staff/${id}`, rival.ownerCookie);
    // Parolayı kendisi belirlemişse eski iş yeri onu onaysız geri alır (eski davranış)
    expect((await panel('POST', '/staff', rival.ownerCookie, { name: 'Dönen', email: 'donen@ornek.com', role: 'cashier', password: 'x-parola-123' })).json().staff.invitePending).toBe(false);
    await panel('DELETE', `/staff/${id}`, rival.ownerCookie);
    await ctx.db.update(users).set({ passwordSetByTenantId: home.tenantId }).where(eq(users.id, id));
    expect((await panel('POST', '/staff', rival.ownerCookie, { name: 'Dönen', email: 'donen@ornek.com', role: 'cashier', password: 'x-parola-123' })).json().staff.invitePending).toBe(true);
  });
});

describe('e-postasını işverenin yazdığı hesap', () => {
  const REASON = 'Kişi kayıtlı telefonundan geri arandı (DST-140)';
  /** İşverenin kendi kutusunu yazdığı personel; bağlantıyı işveren açar ve parolayı o belirler. */
  async function hijacked(phone: string, box: string, role = 'cashier') {
    const id = await hire(home, { name: 'Personel', phone, email: box, role, password: 'patron-verdi-1' });
    await auth('POST', '/password/forgot', undefined, { email: box });
    await useResetLink(id, 'patron-kutudan-1');
    return { id, cookie: (await ctx.loginAs(box, 'patron-kutudan-1')).cookie };
  }

  it('işverenin kutusuna giden bağlantıyla belirlenen parola rakibin telefonla gönderdiği daveti kabul edemez', async () => {
    const box = 'patron-kutusu@ornek.com';
    const id = await hire(home, { name: 'Personel', phone: '0533 200 01 04', email: box, role: 'cashier', password: 'patron-verdi-1' });
    await hire(rival, { name: 'Personel', phone: '0533 200 01 04', role: 'manager', password: 'x-parola-123' });
    await auth('POST', '/password/forgot', undefined, { email: box });
    await useResetLink(id, 'patron-kutudan-1');
    const { cookie } = await ctx.loginAs(box, 'patron-kutudan-1');
    const res = await accept(cookie, rival.tenantId);
    expectError(res, 409, 'own_email_required');
    expect(res.body).not.toContain(box);
    expectError(await auth('POST', '/switch-tenant', cookie, { tenantId: rival.tenantId }), 404, 'not_found');
    expect((await memberOf(rival.tenantId, id))!.disabledAt).not.toBeNull();
    // Davet eden o adresi kendisi de yazarsa (kişiden aldı) bağlantı kanıttır
    await panel('DELETE', `/staff/${id}`, rival.ownerCookie);
    await hire(rival, { name: 'Personel', phone: '0533 200 01 04', email: box, role: 'manager', password: 'x-parola-123' });
    expect((await accept(cookie, rival.tenantId)).statusCode).toBe(200);
  });

  it('parolasız kurye hesabında da geçerlidir; bağlantıyla kabul edilmiş üyelik de o oturuma açılmaz', async () => {
    const id = await hire(home, { name: 'Kurye', phone: '0533 200 01 14', email: 'patron-kurye@ornek.com', role: 'courier' });
    await hire(rival, { name: 'Kurye', phone: '0533 200 01 14', role: 'cashier', password: 'x-parola-123' });
    await auth('POST', '/password/forgot', undefined, { email: 'patron-kurye@ornek.com' });
    await useResetLink(id, 'patron-kutudan-1');
    const { cookie } = await ctx.loginAs('patron-kurye@ornek.com', 'patron-kutudan-1');
    expectError(await accept(cookie, rival.tenantId), 409, 'own_email_required');

    const c2 = await hire(home, { name: 'Kurye', phone: '0533 200 01 24', email: 'patron-kurye2@ornek.com', role: 'courier' });
    await hire(rival, { name: 'Kurye', phone: '0533 200 01 24', role: 'courier' });
    expect((await openLink(rival, c2)).statusCode).toBe(200);
    await panel('PATCH', `/staff/${c2}`, home.ownerCookie, { role: 'cashier', password: 'patron-verdi-1' });
    await auth('POST', '/password/forgot', undefined, { email: 'patron-kurye2@ornek.com' });
    await useResetLink(c2, 'patron-kutudan-1');
    const s = await ctx.loginAs('patron-kurye2@ornek.com', 'patron-kutudan-1');
    expect((await auth('GET', '/me', s.cookie)).body).not.toContain('Rakip Döner');
    expectError(await auth('POST', '/switch-tenant', s.cookie, { tenantId: rival.tenantId }), 404, 'not_found');
  });

  it('eski iş yerinin adresini taşıyan kişi, başka işletmeye onaysız geri alınmaz', async () => {
    const { id } = await hijacked('0533 200 01 34', 'patron-eski@ornek.com');
    await panel('DELETE', `/staff/${id}`, home.ownerCookie);
    await ctx.db.insert(auditLog).values({ tenantId: rival.tenantId, action: 'staff.remove', entityType: 'user', entityId: id, data: {} });
    const again = await panel('POST', '/staff', rival.ownerCookie, { name: 'Personel', phone: '0533 200 01 34', role: 'cashier', password: 'x-parola-123' });
    expect(again.json().staff.invitePending).toBe(true);
  });

  it('başkasının verdiği parolayla açılan oturum hesabın e-postasını değiştiremez (sahip yapılmış olsa da)', async () => {
    const id = await hire(home, { name: 'Ortak', phone: '0533 200 01 44', email: 'ortak-gercek@ornek.com', role: 'cashier', password: 'patron-verdi-1' });
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { role: 'owner' })).statusCode).toBe(200);
    const { cookie } = await ctx.loginAs('ortak-gercek@ornek.com', 'patron-verdi-1');
    const res = await ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie, body: { email: 'patron-kutusu3@ornek.com' } });
    expectError(res, 409, 'own_password_required');
    expect((await userOf(id)).email).toBe('ortak-gercek@ornek.com');
  });

  it('destek kişinin kendi adresini ekler: eski kutudan belirlenen parola daveti açmaz, yeni bağlantı açar', async () => {
    const { id, cookie } = await hijacked('0533 200 01 54', 'patron-dorduncu@ornek.com');
    await hire(rival, { name: 'Personel', phone: '0533 200 01 54', role: 'cashier', password: 'x-parola-123' });
    const admin = ctx.sessionCookie((await ctx.createUser({ name: 'Yönetici E', isPlatformAdmin: true, platformRole: 'platform_admin' })).id);
    const add = async (extra: object) =>
      ctx.request({ method: 'POST', url: `/api/v1/admin/tenants/${rival.tenantId}/members/${id}/recovery-email`, cookie: await admin, body: { email: 'kendi-adresim@ornek.com', reason: REASON, identityConfirmed: true, ...extra } });
    const detail = await ctx.request({ method: 'GET', url: `/api/v1/admin/tenants/${rival.tenantId}`, cookie: await admin });
    // Adresi işveren yazdı: yönetim ekranı "doğrulanmış" demez, "E-posta ekle" açık kalır
    expect(detail.json().members.find((m: { userId: string }) => m.userId === id).emailVerified).toBe(false);
    expectError(await add({}), 409, 'unverified_email_confirm');
    const ok = await add({ replaceUnverified: true });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await userOf(id)).toMatchObject({ email: 'kendi-adresim@ornek.com', emailVerifiedAt: null, emailSetByTenantId: null, passwordSetByOtherAt: expect.any(Date) });
    expectError(await accept(cookie, rival.tenantId), 409, 'own_password_required');
    await useResetLink(id, 'kisi-kendisi-1');
    const own = await ctx.loginAs('kendi-adresim@ornek.com', 'kisi-kendisi-1');
    expect((await accept(own.cookie, rival.tenantId)).statusCode).toBe(200);
  });
});

describe('kendi açtığı hesapta davetin geldiği iletişim doğrulanır', () => {
  const victimPhone = '0533 200 02 01';
  /** Saldırgan, kurbanın numarasını kendi kaydına yazmış; e-postası kendisinin. */
  const claimed = async (email: string, phone: string) => {
    const t = await ctx.createTenantWithOwner({ name: 'Sahte Kayıt' });
    await ctx.db.update(users).set({ email, phone: `+90${phone.replace(/\D/g, '').slice(1)}` }).where(eq(users.id, t.owner.id));
    return t;
  };

  it('başkasının telefonuyla kayıt açan kişi o telefona gelen daveti kabul edemez; e-postası doğrulanmış olsa da', async () => {
    const fake = await claimed('saldirgan@ornek.com', victimPhone);
    await ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, fake.owner.id));
    expect(await hire(rival, { name: 'Gerçek Kişi', phone: victimPhone, role: 'manager', password: 'x-parola-123' })).toBe(fake.owner.id);
    const res = await accept(fake.ownerCookie, rival.tenantId);
    expectError(res, 409, 'contact_not_verified');
    expect((await memberOf(rival.tenantId, fake.owner.id))!.disabledAt).not.toBeNull();
    expectError(await auth('POST', '/switch-tenant', fake.ownerCookie, { tenantId: rival.tenantId }), 404, 'not_found');
    // Numara SMS koduyla (ya da destek geri aramasıyla) doğrulanınca aynı davet açılır
    await ctx.db.update(users).set({ phoneVerifiedAt: new Date() }).where(eq(users.id, fake.owner.id));
    expect((await accept(fake.ownerCookie, rival.tenantId)).statusCode).toBe(200);
  });

  it('başkasının e-postasıyla açılmış doğrulanmamış hesap da kabul edemez; bağlantıyla doğrulanınca eder', async () => {
    const fake = await claimed('kurban@ornek.com', '0533 200 02 02');
    await hire(rival, { name: 'Gerçek Kişi', email: 'kurban@ornek.com', role: 'cashier', password: 'x-parola-123' });
    expectError(await accept(fake.ownerCookie, rival.tenantId), 409, 'contact_not_verified');
    await auth('POST', '/password/forgot', undefined, { email: 'kurban@ornek.com' });
    await useResetLink(fake.owner.id, 'gercek-kisi-1');
    const { cookie } = await ctx.loginAs('kurban@ornek.com', 'gercek-kisi-1');
    expect((await accept(cookie, rival.tenantId)).statusCode).toBe(200);
  });
});

describe('eski iş yerinden ayrılmış, parolasını bilmeyen kişi', () => {
  it('bekleyen davetiyle "Parolamı unuttum" bağlantısı alır; daveti olmayana ve geçersiz davete gitmez', async () => {
    const id = await hire(home, { name: 'Nesrin', email: 'nesrin@ornek.com', role: 'cashier', password: 'eski-patron-1' });
    await panel('DELETE', `/staff/${id}`, home.ownerCookie);
    const forgot = () => auth('POST', '/password/forgot', undefined, { email: 'nesrin@ornek.com' });
    const none = await forgot();
    expect(await resetMails(id)).toHaveLength(0);

    await hire(rival, { name: 'Nesrin', email: 'nesrin@ornek.com', role: 'cashier', password: 'yeni-parola-1' });
    await ctx.db.update(memberships).set({ inviteVoidedAt: new Date() }).where(eq(memberships.userId, id));
    await forgot();
    expect(await resetMails(id)).toHaveLength(0);
    await ctx.db.update(memberships).set({ inviteVoidedAt: null }).where(eq(memberships.userId, id));
    const sent = await forgot();
    // Yanıt hesabın ya da davetin varlığını söylemez
    expect(sent.json()).toEqual(none.json());
    await useResetLink(id, 'nesrin-kendisi-1');
    const { cookie } = await ctx.loginAs('nesrin@ornek.com', 'nesrin-kendisi-1');
    const ok = await accept(cookie, rival.tenantId);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().tenant.id).toBe(rival.tenantId);
  });

  it('parolalı kurye de davetini kabul edebilmek için bağlantı alır; parolasız kurye almaz (giriş bağlantısı var)', async () => {
    const withPw = await hire(home, { name: 'Parolalı', email: 'parolali@ornek.com', role: 'courier', password: 'patron-verdi-1' });
    const without = await hire(home, { name: 'Parolasız', email: 'parolasiz@ornek.com', role: 'courier' });
    for (const email of ['parolali@ornek.com', 'parolasiz@ornek.com']) {
      await hire(rival, { name: 'Kurye', email, role: 'courier' });
      await auth('POST', '/password/forgot', undefined, { email });
    }
    expect(await resetMails(withPw)).toHaveLength(1);
    expect(await resetMails(without)).toHaveLength(0);
  });
});

describe('POST /admin/tenants/:id/members/:userId/recovery-email', () => {
  const REASON = 'Kişi aradı, kayıtlı telefonundan geri arandı (DST-131)';
  let n = 0;
  /** Sınır yönetici başınadır: her test kendi yöneticisiyle çalışır. */
  const freshAdmin = async () =>
    ctx.sessionCookie((await ctx.createUser({ name: `Yönetici ${++n}`, isPlatformAdmin: true, platformRole: 'platform_admin' })).id);
  const add = (cookie: string | undefined, tenantId: string, userId: string, email: string, over: Record<string, unknown> = {}) =>
    ctx.request({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/members/${userId}/recovery-email`,
      cookie,
      body: { email, reason: REASON, identityConfirmed: true, ...over },
    });

  it('e-postası olmayan kişi için bütün yol: davet, destek, bağlantı, kendi parolası, kabul', async () => {
    const id = await hire(home, { name: 'Epostasız', phone: '0533 200 00 54', role: 'kitchen', password: 'patron-verdi-1' });
    await hire(rival, { name: 'Usta', phone: '0533 200 00 54', role: 'kitchen', password: 'x-parola-123' });
    await panel('DELETE', `/staff/${id}`, home.ownerCookie);
    const { cookie } = await ctx.loginAs('0533 200 00 54', 'patron-verdi-1');
    expect((await accept(cookie, rival.tenantId)).json().error).toMatchObject({ code: 'own_password_required', message: expect.stringContaining('Destek ekibimize') });

    const admin = await freshAdmin();
    const res = await add(admin, rival.tenantId, id, 'Usta@Ornek.com');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, emailMasked: 'us***@ornek.com' });
    const [token] = await ctx.db.select().from(accountTokens).where(eq(accountTokens.userId, id));
    expect(res.body).not.toContain(rawAccountToken(ctx.config, token!.id));
    expect(await userOf(id)).toMatchObject({ email: 'usta@ornek.com', emailVerifiedAt: null });
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'admin.user_recovery_email'), eq(auditLog.entityId, id)));
    expect(log).toMatchObject({ tenantId: rival.tenantId, data: { reason: REASON, identityConfirmed: true, to: 'us***@ornek.com', from: null } });
    expect(JSON.stringify(log!.data)).not.toContain('usta@ornek.com');
    // Davet eden işletme eklenen adresi görmez
    expect((await panel('GET', '/staff', rival.ownerCookie)).body).not.toContain('usta@ornek.com');

    await useResetLink(id, 'usta-kendisi-1');
    const own = await ctx.loginAs('usta@ornek.com', 'usta-kendisi-1');
    expect((await accept(own.cookie, rival.tenantId)).statusCode).toBe(200);
  });

  it('yetki: destek, finans ve işletme sahibi 403, oturumsuz 401; hesap değişmez', async () => {
    const id = await hire(home, { name: 'Yetki', phone: '0533 200 00 64', role: 'courier' });
    expect((await add(undefined, home.tenantId, id, 'yetki@ornek.com')).statusCode).toBe(401);
    for (const cookie of [p.support_agent.cookie, p.finance.cookie, home.ownerCookie]) expect((await add(cookie, home.tenantId, id, 'yetki@ornek.com')).statusCode).toBe(403);
    expect((await userOf(id)).email).toBeNull();
    expect(await resetMails(id)).toHaveLength(0);
  });

  it('kimlik doğrulaması ve gerekçe zorunlu; başka işletmenin üyesi 404; platform hesabı ve doğrulanmış adres 409', async () => {
    const admin = await freshAdmin();
    const id = await hire(home, { name: 'Kural', phone: '0533 200 00 74', role: 'courier' });
    expect((await add(admin, home.tenantId, id, 'kural@ornek.com', { identityConfirmed: false })).statusCode).toBe(400);
    expect((await add(admin, home.tenantId, id, 'kural@ornek.com', { reason: 'kısa' })).statusCode).toBe(400);
    expectError(await add(admin, rival.tenantId, id, 'kural@ornek.com'), 404, 'not_found');
    const adminUser = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'support_agent' });
    await ctx.addMember(home.tenantId, adminUser.id, 'cashier');
    expectError(await add(admin, home.tenantId, adminUser.id, 'kural@ornek.com'), 409, 'platform_account');
    const verified = await ctx.createStaff(home.tenantId, 'cashier');
    await ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, verified.user.id));
    expectError(await add(admin, home.tenantId, verified.user.id, 'kural@ornek.com', { replaceUnverified: true }), 409, 'email_verified');
    expect((await userOf(verified.user.id)).email).toBe(verified.user.email);
  });

  it('kayıtlı adres 409 döner ama kime ait olduğunu söylemez; doğrulanmamış adres yalnız onayla değişir ve eski bağlantı ölür', async () => {
    const admin = await freshAdmin();
    const id = await hire(home, { name: 'Adresli', phone: '0533 200 00 84', email: 'eski-adres@ornek.com', role: 'cashier', password: 'patron-verdi-1' });
    const taken = await add(admin, home.tenantId, id, rival.owner.email, { replaceUnverified: true });
    expectError(taken, 409, 'email_taken');
    expect(taken.body).not.toMatch(/Rakip|Test Sahip/);
    expect((await userOf(id)).email).toBe('eski-adres@ornek.com');
    expect(await resetMails(id)).toHaveLength(0);

    await auth('POST', '/password/forgot', undefined, { email: 'eski-adres@ornek.com' });
    const old = (await resetMails(id))[0]!;
    expectError(await add(admin, home.tenantId, id, 'yeni-adres@ornek.com'), 409, 'unverified_email_confirm');
    expect((await add(admin, home.tenantId, id, 'yeni-adres@ornek.com', { replaceUnverified: true })).statusCode).toBe(200);
    expect((await auth('POST', '/password/complete', undefined, { token: rawAccountToken(ctx.config, old.tokenId!), password: 'eski-kutu-12' })).statusCode).toBe(400);
  });
});

describe('aynı anda gelen istekler', () => {
  it('davet kabulü ile asıl işletmenin parola değişimi: ikisi birden geçmez', async () => {
    for (let i = 0; i < 8; i++) {
      const email = `yaris-${i}@ornek.com`;
      const id = await hire(home, { name: 'Yarış', email, role: 'cashier', password: 'patron-verdi-1' });
      await auth('POST', '/password/forgot', undefined, { email });
      await useResetLink(id, 'kisi-kendisi-1');
      await hire(rival, { name: 'Yarış', email, role: 'cashier', password: 'x-parola-123' });
      const { cookie } = await ctx.loginAs(email, 'kisi-kendisi-1');
      const [a, p2] = await Promise.all([accept(cookie, rival.tenantId), panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'patron-yeni-1' })]);
      const active = (await memberOf(rival.tenantId, id))!.disabledAt === null;
      expect([a.statusCode, p2.statusCode].filter((c) => c === 200), `${a.body} ${p2.body}`).toHaveLength(1);
      expect(active).toBe(a.statusCode === 200);
    }
  });

  it('üyeliksiz hesabın anonimleşmesi ile yeniden eklenmesi: silinmiş hesapta üyelik kalmaz', async () => {
    for (let i = 0; i < 8; i++) {
      const phone = `0533 210 00 0${i}`;
      const id = await hire(home, { name: 'Ayrılan', phone, role: 'courier' });
      await panel('DELETE', `/staff/${id}`, home.ownerCookie);
      await ctx.db.update(users).set({ memberlessSince: new Date(Date.now() - 31 * 86_400_000) }).where(eq(users.id, id));
      const [add] = await Promise.all([panel('POST', '/staff', rival.ownerCookie, { name: 'Dönen', phone, role: 'courier' }), runUserRetention(ctx.db, { now: new Date(), maxPerRun: 50 })]);
      const u = await userOf(id);
      if (u.disabledAt) expect(await memberOf(rival.tenantId, id)).toBeUndefined();
      else expect(add.statusCode, add.body).toBe(201);
      expect([201, 409]).toContain(add.statusCode);
    }
  });
});

it('raporda da davetle çalışan kuryenin yalnız davette yazılan adı görünür', async () => {
  const id = await hire(home, { name: 'Gizli Raporlu', phone: '0533 200 00 94', role: 'courier' });
  await hire(rival, { name: 'Rapor Kuryesi', phone: '0533 200 00 94', role: 'courier' });
  await openLink(rival, id);
  const o = await ctx.createOrder({ tenantId: rival.tenantId, branchId: rival.branchId, status: 'delivered', extra: { courierUserId: id, deliveredAt: new Date() } });
  await ctx.db.update(orders).set({ fulfillmentType: 'delivery' }).where(eq(orders.id, o.id));
  const res = await panel('GET', '/reports/daily', rival.ownerCookie);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.body).toContain('Rapor Kuryesi');
  expect(res.body).not.toContain('Gizli Raporlu');
});
