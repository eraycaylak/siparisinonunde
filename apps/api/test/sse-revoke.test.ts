// Açık canlı akışta yetki (denetim G1-04): çıkarılan, devre dışı kalan, rolü değişen kişinin ya da biten destek oturumunun
// açık sekmesi siparişleri izlemeyi sürdüremez. Veritabanı hatası akışı düşürmez.

import { memberships, sessions, users } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import streamRoutes from '../src/routes/panel/stream';
import { streamStillAllowed } from '../src/services/auth/sessions';
import { createPlatformUsers } from './admin-helpers';
import { createTestContext, sleep, type TestContext, type TestTenant } from './helpers';

let ctx: TestContext;
let base: string;
let t: TestTenant;

/** Akışı açar; `closed` sunucu kapatınca çözülür. */
async function open(cookie: string, prefix = 'panel-hizli') {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/v1/${prefix}/stream?branchId=${t.branchId}`, { headers: { cookie }, signal: ctrl.signal });
  expect(res.status).toBe(200);
  let ended = false;
  const reader = res.body!.getReader();
  void (async () => {
    try {
      while (!(await reader.read()).done);
      ended = true;
    } catch {
      /* istemci kapattı */
    }
  })();
  return {
    isEnded: () => ended,
    closed: () => vi.waitFor(() => expect(ended).toBe(true), { timeout: 2_000, interval: 20 }),
    close: () => ctrl.abort(),
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  await ctx.app.register(streamRoutes, { prefix: '/api/v1/panel-hizli', revalidateMs: 40 });
  base = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  t = await ctx.createTenantWithOwner();
});
afterAll(async () => {
  await ctx.close();
});

describe('açık akışta yetki', () => {
  it('yetkisi süren oturumun akışı açık kalır ve denetim oturumu "canlı" tutmaz', async () => {
    const cashier = await ctx.createStaff(t.tenantId, 'cashier');
    const seen = new Date(Date.now() - 3600_000);
    const stream = await open(cashier.cookie);
    await ctx.db.update(sessions).set({ lastSeenAt: seen }).where(eq(sessions.userId, cashier.user.id));
    await sleep(250);
    expect(stream.isEnded()).toBe(false);
    const [row] = await ctx.db.select().from(sessions).where(eq(sessions.userId, cashier.user.id));
    expect(row!.lastSeenAt.getTime()).toBe(seen.getTime());
    stream.close();
  });

  const revoke: [string, (userId: string) => Promise<unknown>][] = [
    ['oturum silinince', (id) => ctx.db.delete(sessions).where(eq(sessions.userId, id))],
    ['oturumun süresi dolunca', (id) => ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(sessions.userId, id))],
    ['üyelik devre dışı kalınca', (id) => ctx.db.update(memberships).set({ disabledAt: new Date() }).where(eq(memberships.userId, id))],
    ['üyelik kaldırılınca', (id) => ctx.db.delete(memberships).where(eq(memberships.userId, id))],
    ['rol değişince', (id) => ctx.db.update(memberships).set({ role: 'kitchen' }).where(eq(memberships.userId, id))],
    ['şube kısıtı değişince', (id) => ctx.db.update(memberships).set({ branchId: t.branchId }).where(eq(memberships.userId, id))],
    ['hesap kapatılınca', (id) => ctx.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id))],
  ];
  it.each(revoke)('%s akış kapanır', async (_name, change) => {
    const cashier = await ctx.createStaff(t.tenantId, 'cashier');
    const stream = await open(cashier.cookie);
    await change(cashier.user.id);
    await stream.closed();
  });

  it('destek oturumu bitiş anında kapanır (düzenli denetim beklenmeden)', async () => {
    const p = await createPlatformUsers(ctx);
    const res = await ctx.request({
      method: 'POST',
      url: `/api/v1/admin/tenants/${t.tenantId}/impersonate`,
      cookie: p.support_agent.cookie,
      body: { reason: 'Canlı ekran şikayeti, panel kontrolü' },
    });
    await ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() + 700) }).where(eq(sessions.id, res.json().sessionId));
    // Asıl uç: düzenli denetim 30 sn'de bir
    const stream = await open(`sid=${res.cookies.find((c) => c.name === 'sid')!.value}`, 'panel');
    expect(stream.isEnded()).toBe(false);
    await stream.closed();
  });

  it('başka işletmenin kimliğiyle ya da olmayan oturumla yetki verilmez', async () => {
    const cashier = await ctx.createStaff(t.tenantId, 'cashier');
    const other = await ctx.createTenantWithOwner();
    const [sess] = await ctx.db.select().from(sessions).where(and(eq(sessions.userId, cashier.user.id), eq(sessions.kind, 'user')));
    const grant = { sessionId: sess!.id, tenantId: t.tenantId, role: 'cashier' as const, branchId: null };
    expect(await streamStillAllowed(ctx.db, grant)).toBe(true);
    expect(await streamStillAllowed(ctx.db, { ...grant, tenantId: other.tenantId })).toBe(false);
    expect(await streamStillAllowed(ctx.db, { ...grant, role: 'owner' })).toBe(false);
  });

  it('veritabanı hatası akışı kapatmaz; sonraki turda yeniden sorulur', async () => {
    const cashier = await ctx.createStaff(t.tenantId, 'cashier');
    const stream = await open(cashier.cookie);
    const spy = vi.spyOn(ctx.app.db, 'select').mockImplementation(() => {
      throw new Error('bağlantı yok');
    });
    await sleep(150);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(stream.isEnded()).toBe(false);
    await ctx.db.delete(sessions).where(eq(sessions.userId, cashier.user.id));
    await stream.closed();
  });
});
