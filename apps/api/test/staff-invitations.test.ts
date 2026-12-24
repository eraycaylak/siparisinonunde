// Personel daveti (00 §4; denetim G1-02): var olan hesap ancak kişinin kendi onayıyla başka işletmenin personeli olur.
// Onaydan önce davet eden işletme kişinin kaydını görmez, kendi işletmesinin yönetimini kilitleyemez.

import { auditLog, memberships, sessions } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawAccountToken, issueAccountToken } from '../src/services/auth/account-tokens';
import { cookieFrom, createTestContext, expectError, type TestContext, type TestTenant } from './helpers';
import { resetMemberPassword } from '../src/services/admin/recovery';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';

let ctx: TestContext;
let home: TestTenant;
let rival: TestTenant;
let third: TestTenant;
let p: PlatformUsers;

const panel = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, cookie: string, body?: unknown) =>
  ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });
const answer = (cookie: string, tenantId: string, what: 'accept' | 'reject') =>
  ctx.request({ method: 'POST', url: `/api/v1/auth/invitations/${tenantId}/${what}`, cookie });
const me = async (cookie: string) => (await ctx.request({ method: 'GET', url: '/api/v1/auth/me', cookie })).json();
const membership = async (tenantId: string, userId: string) =>
  (await ctx.db.select().from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId))))[0];

async function hire(t: TestTenant, body: Record<string, unknown>): Promise<string> {
  const res = await panel('POST', '/staff', t.ownerCookie, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().staff.userId;
}

/** Kişi parolasını kendi e-postasındaki bağlantıyla belirler; bağlantı gerçek yoldan üretilir. */
async function setOwnPassword(userId: string, email: string, password: string): Promise<string> {
  const t = await ctx.db.transaction((tx) => issueAccountToken(tx, ctx.config, { userId, purpose: 'reset_password', now: new Date() }));
  const res = await ctx.request({ method: 'POST', url: '/api/v1/auth/password/complete', body: { token: rawAccountToken(ctx.config, t.id), password } });
  expect(res.statusCode, res.body).toBe(200);
  return (await ctx.loginAs(email, password)).cookie;
}

beforeAll(async () => {
  ctx = await createTestContext();
  home = await ctx.createTenantWithOwner({ name: 'Asıl Pide' });
  rival = await ctx.createTenantWithOwner({ name: 'Rakip Döner' });
  third = await ctx.createTenantWithOwner({ name: 'Üçüncü Kebap' });
  p = await createPlatformUsers(ctx);
});
afterAll(async () => {
  await ctx.close();
});

describe('personel daveti', () => {
  it('davet eden işletme kişinin adını, e-postasını ve son girişini görmez; asıl işletme yönetmeyi sürdürür', async () => {
    const id = await hire(home, { name: 'Selin Gerçek', phone: '0533 200 00 01', email: 'selin@ornek.com', role: 'courier', password: 'selin-parola' });
    const add = await panel('POST', '/staff', rival.ownerCookie, { name: 'Numara Sahibi', phone: '0533 200 00 01', role: 'manager', password: 'baska-parola' });
    expect(add.statusCode, add.body).toBe(201);
    expect(add.body).not.toMatch(/Selin|selin@/);
    const list = await panel('GET', '/staff', rival.ownerCookie);
    expect(list.body).not.toMatch(/Selin|selin@/);

    // Asıl işletme kilitlenmez: kurye bağlantısı ve parola sıfırlama çalışır
    expect((await panel('POST', `/couriers/${id}/login-link`, home.ownerCookie)).statusCode).toBe(201);
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'yeni-selin-parola' })).statusCode).toBe(200);
    // Davet eden adı, parolayı, durumu değiştiremez
    for (const body of [{ name: 'Yeni Ad' }, { password: 'ele-gecir-1' }, { disabled: false }]) {
      expectError(await panel('PATCH', `/staff/${id}`, rival.ownerCookie, body), 409, 'invite_pending');
    }
    const { cookie, res } = await ctx.loginAs('selin@ornek.com', 'yeni-selin-parola');
    expect(res.statusCode, res.body).toBe(200);
    // Kabul edilmeden yetki yok
    expectError(await ctx.request({ method: 'POST', url: '/api/v1/auth/switch-tenant', cookie, body: { tenantId: rival.tenantId } }), 403, 'forbidden');

    // Parolayı işletme değiştirdiği için eski davet geçersizdir; yenisi gelince kişi yanıtlar
    expectError(await answer(cookie, rival.tenantId, 'reject'), 404, 'not_found');
    expect((await panel('POST', '/staff', rival.ownerCookie, { name: 'Numara Sahibi', phone: '0533 200 00 01', role: 'manager' })).statusCode).toBe(201);
    expect((await answer(cookie, rival.tenantId, 'reject')).statusCode).toBe(200);
    expect(await membership(rival.tenantId, id)).toBeUndefined();
    expect((await me(cookie)).invitations).toBeUndefined();
  });

  it('yalıtım: davet yalnız davetlinin oturumundan yanıtlanır; başkası, davet eden ve üçüncü işletme 404', async () => {
    const id = await hire(home, { name: 'Emre Usta', email: 'emre@ornek.com', role: 'kitchen', password: 'emre-parola' });
    await panel('POST', '/staff', rival.ownerCookie, { name: 'Emre', email: 'emre@ornek.com', role: 'cashier', password: 'x-parola-123' });
    for (const cookie of [rival.ownerCookie, third.ownerCookie, home.ownerCookie]) {
      expectError(await answer(cookie, rival.tenantId, 'accept'), 404, 'not_found');
      expectError(await answer(cookie, rival.tenantId, 'reject'), 404, 'not_found');
      expect((await me(cookie)).invitations).toBeUndefined();
    }
    expect((await answer('', rival.tenantId, 'accept')).statusCode).toBe(401);
    const cookie = await setOwnPassword(id, 'emre@ornek.com', 'emre-kendi-1');
    // Davet etmeyen işletmeye "kabul" ile girilemez
    expectError(await answer(cookie, third.tenantId, 'accept'), 404, 'not_found');
    const ok = await answer(cookie, rival.tenantId, 'accept');
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().memberships).toHaveLength(2);
    expect(await membership(rival.tenantId, id)).toMatchObject({ disabledAt: null, invitePendingAt: null, inviteName: null, role: 'cashier' });
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, rival.tenantId), eq(auditLog.action, 'staff.invitation_accepted')));
    expect(log).toMatchObject({ actorUserId: id, entityId: id });
    expectError(await answer(cookie, rival.tenantId, 'accept'), 404, 'not_found');
  });

  it('geri çekilip yeniden eklenen davet onayı atlatmaz; eski personel ise onaysız geri döner', async () => {
    const id = await hire(home, { name: 'Deniz', phone: '0533 200 00 03', role: 'courier' });
    const body = { name: 'Deniz K.', phone: '0533 200 00 03', role: 'courier' };
    await panel('POST', '/staff', rival.ownerCookie, body);
    expect((await panel('DELETE', `/staff/${id}`, rival.ownerCookie)).statusCode).toBe(200);
    // Asıl işletmeden ayrılınca bile rakip hâlâ yalnız davet edebilir
    expect((await panel('DELETE', `/staff/${id}`, home.ownerCookie)).statusCode).toBe(200);
    expect((await panel('POST', '/staff', rival.ownerCookie, body)).json().staff.invitePending).toBe(true);
    await panel('DELETE', `/staff/${id}`, rival.ownerCookie);
    expect((await panel('POST', '/staff', home.ownerCookie, body)).json().staff.invitePending).toBe(false);
  });

  it('parolasız kurye daveti giriş bağlantısını açarak kabul eder; kişinin kaydı yine görünmez', async () => {
    const id = await hire(home, { name: 'Gizli Ad', phone: '0533 200 00 04', role: 'courier' });
    await panel('POST', '/staff', rival.ownerCookie, { name: 'Bizim Kurye', phone: '0533 200 00 04', role: 'courier' });
    const link = await panel('POST', `/couriers/${id}/login-link`, rival.ownerCookie);
    expect(link.statusCode, link.body).toBe(201);
    expect((await membership(rival.tenantId, id))!.disabledAt).not.toBeNull();
    const ex = await ctx.request({
      method: 'POST',
      url: '/api/v1/auth/courier/exchange',
      body: { token: new URL(link.json().url).searchParams.get('t') },
    });
    expect(ex.statusCode, ex.body).toBe(200);
    expect((await ctx.request({ method: 'GET', url: '/api/v1/courier/orders', cookie: cookieFrom(ex) })).statusCode).toBe(200);
    expect((await membership(rival.tenantId, id))!.disabledAt).toBeNull();
    expect((await panel('GET', '/couriers', rival.ownerCookie)).body).not.toContain('Gizli Ad');
    expect((await panel('GET', '/staff', rival.ownerCookie)).body).not.toContain('Gizli Ad');
  });

  it('çalıştığı işletme parolasını değiştirip o kişi adına başka işletmenin davetini kabul edemez', async () => {
    const id = await hire(home, { name: 'Kasiyer Can', email: 'can@ornek.com', role: 'cashier', password: 'can-parola-1' });
    await panel('POST', '/staff', rival.ownerCookie, { name: 'Can', email: 'can@ornek.com', role: 'manager', password: 'x-parola-123' });
    await panel('POST', '/staff', third.ownerCookie, { name: 'Can', email: 'can@ornek.com', role: 'cashier', password: 'x-parola-123' });

    // Ad değişikliği daveti etkilemez; parola değişikliği bütün işletmelerin bekleyen davetini geçersiz kılar
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { name: 'Can K.' })).statusCode).toBe(200);
    expect((await membership(rival.tenantId, id))!.inviteVoidedAt).toBeNull();
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'patronun-parolasi' })).statusCode).toBe(200);
    const { cookie } = await ctx.loginAs('can@ornek.com', 'patronun-parolasi');
    expect((await me(cookie)).invitations).toBeUndefined();
    for (const t of [rival, third]) {
      expectError(await answer(cookie, t.tenantId, 'accept'), 404, 'not_found');
      expectError(await answer(cookie, t.tenantId, 'reject'), 404, 'not_found');
      expectError(await ctx.request({ method: 'POST', url: '/api/v1/auth/switch-tenant', cookie, body: { tenantId: t.tenantId } }), 404, 'not_found');
      expect((await membership(t.tenantId, id))!.disabledAt).not.toBeNull();
    }
    // Davet eden görür; kimin değiştirdiği yazılmaz. Parolayı değiştiren işletme davetten haberdar olmaz
    const row = (await panel('GET', '/staff', rival.ownerCookie)).json().items.find((s: { userId: string }) => s.userId === id);
    expect(row).toMatchObject({ invitePending: true, inviteVoided: true, disabled: false });
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, rival.tenantId), eq(auditLog.action, 'staff.invitation_voided'), eq(auditLog.entityId, id)));
    expect(log).toMatchObject({ actorUserId: null, entityId: id });
    expect(JSON.stringify(log!.data)).not.toContain(home.tenantId);
    expectError(await panel('PATCH', `/staff/${id}`, rival.ownerCookie, { disabled: false }), 409, 'invite_pending');

    // Yeniden davet yeni satırdır. Patronun parolası onu da kabul edemez; kişi kendi parolasını belirleyince davet yaşar
    expect((await panel('POST', '/staff', rival.ownerCookie, { name: 'Can', email: 'can@ornek.com', role: 'manager' })).json().staff).toMatchObject({ invitePending: true, inviteVoided: false });
    expect((await me(cookie)).invitations).toHaveLength(1);
    expectError(await answer(cookie, rival.tenantId, 'accept'), 409, 'own_password_required');
    expect((await membership(rival.tenantId, id))!.disabledAt).not.toBeNull();
    const own = await setOwnPassword(id, 'can@ornek.com', 'can-kendi-parola');
    expect((await answer(own, rival.tenantId, 'accept')).statusCode).toBe(200);
    // Artık paylaşılan hesap: parolasını işletme değiştiremez
    expectError(await panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'yine-patron-1' }), 409, 'shared_account');
  });

  it('kurye bağlantısıyla açılan oturum başka işletmenin davetini görmez ve yanıtlayamaz', async () => {
    const id = await hire(home, { name: 'Parolasız Kurye', phone: '0533 200 00 05', role: 'courier' });
    await panel('POST', '/staff', rival.ownerCookie, { name: 'Kurye', phone: '0533 200 00 05', role: 'courier' });
    // Bağlantıyı işletmenin kendisi açıyor
    const link = await panel('POST', `/couriers/${id}/login-link`, home.ownerCookie);
    const ex = await ctx.request({ method: 'POST', url: '/api/v1/auth/courier/exchange', body: { token: new URL(link.json().url).searchParams.get('t') } });
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.body).not.toContain('Rakip Döner');
    expect(ex.json().invitations).toBeUndefined();
    for (const what of ['accept', 'reject'] as const) expectError(await answer(cookieFrom(ex), rival.tenantId, what), 403, 'forbidden');
    expect(await membership(rival.tenantId, id)).toMatchObject({ inviteVoidedAt: null });

    // Bu kolondan önce açılmış kurye oturumu da yanıtlayamaz
    await ctx.db.update(sessions).set({ viaLink: null }).where(eq(sessions.userId, id));
    expectError(await answer(cookieFrom(ex), rival.tenantId, 'accept'), 403, 'forbidden');

    // Parola yazılınca davet eden işletmenin bağlantısı da kabul sayılmaz
    const open = await panel('POST', `/couriers/${id}/login-link`, rival.ownerCookie);
    expect(open.statusCode).toBe(201);
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'kurye-parolasi' })).statusCode).toBe(200);
    expectError(await panel('POST', `/couriers/${id}/login-link`, rival.ownerCookie), 409, 'invite_voided');
    const late = await ctx.request({ method: 'POST', url: '/api/v1/auth/courier/exchange', body: { token: new URL(open.json().url).searchParams.get('t') } });
    expectError(late, 400, 'invalid_link');
    expect((await panel('GET', '/couriers', rival.ownerCookie)).json().items.find((c: { userId: string }) => c.userId === id)).toMatchObject({ inviteVoided: true });
  });

  it('destek görünümünden davet yanıtlanamaz', async () => {
    const session = await ctx.request({
      method: 'POST',
      url: `/api/v1/admin/tenants/${home.tenantId}/impersonate`,
      cookie: p.support_agent.cookie,
      body: { reason: 'Personel listesi şikayeti kontrolü' },
    });
    const imp = `sid=${session.cookies.find((c) => c.name === 'sid')!.value}`;
    expect((await answer(imp, rival.tenantId, 'accept')).statusCode).toBe(403);
  });
});

describe('yönetici parola sıfırlaması', () => {
  it('bekleyen davet üzerinden 409; başka işletmede de etkin hesapta ayrı onay ister', async () => {
    const id = await hire(home, { name: 'Ortak', email: 'ortak@ornek.com', role: 'manager', password: 'ortak-parola' });
    await panel('POST', '/staff', rival.ownerCookie, { name: 'Ortak', email: 'ortak@ornek.com', role: 'cashier', password: 'x-parola-123' });
    const login = (password: string) =>
      ctx.request({ method: 'POST', url: '/api/v1/auth/login', body: { login: 'ortak@ornek.com', password }, headers: { 'x-forwarded-for': '10.88.0.7' } });
    const reset = (tenantId: string, body: Record<string, unknown> = {}) =>
      ctx.request({
        method: 'POST',
        url: `/api/v1/admin/tenants/${tenantId}/members/${id}/reset-password`,
        cookie: p.platform_admin.cookie,
        body: { reason: 'Kişi parolasını unuttu, telefonla doğrulandı', ...body },
      });
    expectError(await reset(rival.tenantId, { confirmOtherTenants: true }), 409, 'invite_pending');
    // Destek, kişinin çalıştığı işletme adına sıfırlarsa bekleyen davet geçersiz olur
    await ctx.db.transaction((tx) =>
      resetMemberPassword(tx, { userId: p.platform_admin.user.id, role: 'platform_admin', name: 'Yönetici', ip: null }, { tenantId: home.tenantId, userId: id, reason: 'Kişi parolasını unuttu' }),
    );
    expect((await membership(rival.tenantId, id))!.inviteVoidedAt).not.toBeNull();
    expect((await panel('PATCH', `/staff/${id}`, home.ownerCookie, { password: 'ortak-parola' })).statusCode).toBe(200);
    await panel('POST', '/staff', rival.ownerCookie, { name: 'Ortak', email: 'ortak@ornek.com', role: 'cashier' });
    expect((await answer(await setOwnPassword(id, 'ortak@ornek.com', 'ortak-parola'), rival.tenantId, 'accept')).statusCode).toBe(200);

    expectError(await reset(rival.tenantId), 409, 'shared_account_confirm');
    expect((await login('ortak-parola')).statusCode).toBe(200);
    expect((await reset(rival.tenantId, { confirmOtherTenants: true })).statusCode).toBe(200);
    expect((await login('ortak-parola')).statusCode).toBe(401);
  });
});
