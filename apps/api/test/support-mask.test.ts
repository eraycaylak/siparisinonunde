// Destek görünümünde müşteri verisi maskesi (05 A-09, DPA "Destek erişimi"; denetim KAN-06, AD-02, G1-06): bilinen telefon
// ve adresle tohumlanan işletmede panel uçları destek oturumuyla dolaşılır; sahibin yanıtı değişmez. Ayrıca fişin
// "basıldı" izi (G1-09) ve destek oturumundan çıkış (G1-07).

import { auditLog, customerAddresses, customers, messages, notifications, orderEvents, orders, sessions } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendBranchEvent } from '../src/lib/events';
import { maskForSupport } from '../src/services/admin/support-mask';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, type TestContext } from './helpers';
import { createHookedOrder, setupStore, stubExternalJobs, type StoreFixture } from './orders-helpers';
import { conversationFor, inbound } from './wa-helpers';
import { waAccounts } from '@siparis/db';

const PHONE = '+905321234567';
const STREET = 'Gizli Sk. No 7 D 3';
const DIRECTIONS = 'kapı kodu 1453';
/** Rastgele kimliklerin rakamları telefon sanılmasın. */
const withoutIds = (body: string) => body.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID');
const PHONE_ANYWHERE = /(?:\+?90|0)?[ (]*5\d{2}[ )]*\d{3} ?\d{2} ?\d{2}/;

let ctx: TestContext;
let p: PlatformUsers;
let s: StoreFixture;
let orderId: string;
let customerId: string;
let conversationId: string;

async function startSupport(who = p.support_agent) {
  const res = await ctx.request({
    method: 'POST',
    url: `/api/v1/admin/tenants/${s.tenantId}/impersonate`,
    cookie: who.cookie,
    body: { reason: 'Sipariş düşmüyor şikayeti, panel kontrolü' },
  });
  expect(res.statusCode, res.body).toBe(200);
  const jar = Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
  return { cookie: `sid=${jar.sid}`, stash: `sid_admin=${jar.sid_admin}`, sessionId: res.json().sessionId as string };
}
const get = (url: string, cookie: string) => ctx.request({ method: 'GET', url: `/api/v1/panel${url}`, cookie });

beforeAll(async () => {
  ctx = await createTestContext();
  stubExternalJobs();
  p = await createPlatformUsers(ctx);
  s = await setupStore(ctx, { wa: 'connected' });
  const [acc] = await ctx.db.select().from(waAccounts).where(eq(waAccounts.tenantId, s.tenantId));
  await inbound(ctx, acc!, { phone: PHONE, name: 'Zeynep Kaya' }, { type: 'text', text: 'Beni 0532 123 45 67 ya da 0(532)1234567 den arayın' });
  const conv = (await conversationFor(ctx.db, acc!, PHONE))!;
  conversationId = conv.id;
  customerId = conv.customerId;
  await ctx.db.insert(messages).values([
    { tenantId: s.tenantId, conversationId, direction: 'in', kind: 'location', payload: { lat: 39.82, lng: 34.81, name: STREET } },
    { tenantId: s.tenantId, conversationId, direction: 'out', kind: 'text', status: 'sent', body: 'Takip: https://ornek.test/t/abcDEF123456.xyz' },
  ] as (typeof messages.$inferInsert)[]);
  await ctx.db
    .insert(customerAddresses)
    .values({ tenantId: s.tenantId, customerId, neighborhood: 'Tekke', addressLine: STREET, directions: DIRECTIONS, lat: 39.82, lng: 34.81 } as typeof customerAddresses.$inferInsert);
  await ctx.db.update(customers).set({ orderCount: 1, lastOrderAt: new Date() }).where(eq(customers.id, customerId));
  const o = await createHookedOrder(ctx, s);
  orderId = o.id;
  await ctx.db
    .update(orders)
    .set({ customerId, customerPhone: PHONE, addressLine: STREET, directions: DIRECTIONS, lat: 39.82, lng: 34.81, note: 'Gelince 05321234567 arayın' })
    .where(eq(orders.id, orderId));
});
afterAll(async () => {
  await ctx.close();
});

describe('destek görünümünde müşteri verisi', () => {
  it('sipariş, müşteri, telefon siparişi araması, fiş, sözleşme ve sohbet yanıtlarında telefon, açık adres, konum ve takip bağlantısı yok', async () => {
    const { cookie } = await startSupport();
    const urls = [
      '/orders/active',
      '/orders?range=today',
      `/orders/${orderId}`,
      `/orders/${orderId}/contract`,
      `/orders/${orderId}/receipt?type=delivery&format=json`,
      `/orders/${orderId}/receipt?type=delivery&format=html`,
      '/orders/manual/customers?q=zeynep',
      `/orders/manual/customers/${customerId}`,
      '/customers',
      `/customers/${customerId}`,
      '/conversations',
      `/conversations/${conversationId}`,
      `/conversations/${conversationId}/messages`,
    ];
    for (const url of urls) {
      const res = await get(url, cookie);
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      // İşletmenin kendi telefonu fişte kalır; kimlikler rakam dizisi içerebilir
      const body = withoutIds(res.body).replace(/"business":\{[^}]*\}/, '');
      expect(body, url).not.toContain('5321234567');
      expect(body, url).not.toContain('532 123 45 67');
      expect(body, url).not.toContain(STREET);
      expect(body, url).not.toContain(DIRECTIONS);
      expect(body, url).not.toContain('39.82');
      expect(body, url).not.toMatch(/\/t\/[A-Za-z0-9]/);
    }
    const detail = (await get(`/orders/${orderId}`, cookie)).json();
    expect(detail).toMatchObject({
      customerPhone: '0*** *** 45 67',
      neighborhood: 'Tekke',
      addressLine: null,
      directions: null,
      lat: null,
      lng: null,
      trackingPath: null,
      note: 'Gelince 0*** *** 45 67 arayın',
    });
    const msgs = withoutIds((await get(`/conversations/${conversationId}/messages`, cookie)).body);
    expect(msgs).toContain('Beni 0*** *** 45 67 ya da 0*** *** 45 67 den arayın');
    expect(msgs).not.toMatch(PHONE_ANYWHERE);
  });

  it('sahibin yanıtı değişmez', async () => {
    const detail = (await get(`/orders/${orderId}`, s.ownerCookie)).json();
    expect(detail).toMatchObject({ customerPhone: PHONE, addressLine: STREET, directions: DIRECTIONS, lat: 39.82, note: 'Gelince 05321234567 arayın' });
    expect(detail.trackingPath).toMatch(/^\/t\/.{8,}/);
    const customer = (await get(`/customers/${customerId}`, s.ownerCookie)).json();
    expect(JSON.stringify(customer)).toContain(PHONE);
    expect(JSON.stringify(customer)).toContain(STREET);
    expect((await get(`/conversations/${conversationId}/messages`, s.ownerCookie)).body).toContain('0(532)1234567');
    expect((await get(`/orders/${orderId}/receipt?type=delivery&format=html`, s.ownerCookie)).body).toContain(STREET);
  });

  it('canlı akış da maskelenir', async () => {
    const { cookie } = await startSupport();
    const base = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const seq = await ctx.db.transaction((tx) =>
      appendBranchEvent(tx, { tenantId: s.tenantId, branchId: s.branchId, type: 'order.updated', payload: { order: { id: orderId, note: `ara: ${PHONE}`, addressLine: STREET }, change: 'x' } }),
    );
    const read = async (c: string) => {
      const ctrl = new AbortController();
      const res = await fetch(`${base}/api/v1/panel/stream?branchId=${s.branchId}&lastEventId=${seq - 1}`, { headers: { cookie: c }, signal: ctrl.signal });
      const reader = res.body!.getReader();
      let text = '';
      while (!text.includes('"change":"x"')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      ctrl.abort();
      return text;
    };
    const masked = await read(cookie);
    expect(masked).not.toContain('5321234567');
    expect(masked).not.toContain(STREET);
    expect(await read(s.ownerCookie)).toContain(PHONE);
  });

  it('serbest metin: numara biçimleri maskelenir; kimlik, tutar ve saat bozulmaz', () => {
    const input = {
      id: '05321234-5678-4000-8000-053212345678',
      createdAt: '2026-12-24T05:32:12.345Z',
      totalKurus: 5321234567,
      body: '+90 532 123 45 67, 5321234567, 0532-123-45-67; tutar 1.532,00 TL, no 1051',
      phoneMasked: '0*** *** 45 67',
    };
    expect(maskForSupport(input)).toEqual({ ...input, body: '0*** *** 45 67, 0*** *** 45 67, 0*** *** 45 67; tutar 1.532,00 TL, no 1051' });
  });
});

describe('fişin "basıldı" izi', () => {
  it('destek oturumu olay yazmaz; mutfağın ilk gerçek fişi KOPYA çıkmaz', async () => {
    const o = await createHookedOrder(ctx, s);
    const url = `/orders/${o.id}/receipt?type=kitchen&format=json&print=1`;
    const { cookie } = await startSupport();
    expect((await get(url, cookie)).statusCode).toBe(200);
    const printed = () => ctx.db.select().from(orderEvents).where(and(eq(orderEvents.orderId, o.id), eq(orderEvents.type, 'printed')));
    expect(await printed()).toHaveLength(0);
    expect((await get(url, s.ownerCookie)).json().copy).toBe(false);
    expect(await printed()).toHaveLength(1);
    expect((await get(url, s.ownerCookie)).json().copy).toBe(true);
  });
});

describe('destek görünümünden çıkış', () => {
  it('yöneticinin oturumları da kapanır, saklanan çerezle yönetime dönülemez; denetim ve bitiş kaydı yazılır', async () => {
    const { cookie, stash, sessionId } = await startSupport(p.platform_admin);
    const out = await ctx.request({ method: 'POST', url: '/api/v1/auth/logout', cookie });
    expect(out.statusCode, out.body).toBe(200);
    expect(out.cookies.find((c) => c.name === 'sid_admin')).toMatchObject({ value: '', path: '/api/v1/admin/impersonation' });

    const back = await ctx.request({ method: 'POST', url: '/api/v1/admin/impersonation/end', cookie: stash, body: {} });
    if (back.statusCode === 200) expect(back.json().restored).toBe(false);
    else expect(back.statusCode).toBe(401);
    expectError(await ctx.request({ method: 'GET', url: '/api/v1/admin/overview', cookie: p.platform_admin.cookie }), 401, 'unauthorized');
    expect(await ctx.db.select().from(sessions).where(eq(sessions.id, sessionId))).toHaveLength(0);

    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'admin.impersonation_end'), eq(auditLog.entityId, sessionId)));
    expect(log).toMatchObject({ tenantId: s.tenantId, data: { endedBy: 'logout' } });
    const notes = await ctx.db.select().from(notifications).where(and(eq(notifications.tenantId, s.tenantId), eq(notifications.kind, 'support_access_ended')));
    expect(notes.some((n) => (n.payload as { sessionId?: string }).sessionId === sessionId)).toBe(true);
    // İşletmenin kendi oturumu etkilenmez
    expect((await get('/orders/active', s.ownerCookie)).statusCode).toBe(200);
  });
});
