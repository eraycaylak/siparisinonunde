// Dilim 4 — müşteriler: liste (maskeli, arama, sayfalama), profil (tam telefon), not/kara liste, sipariş geçmişi,
// KVKK dışa aktarma ve silme/anonimleştirme (08 §2.10, SMS gönderim kayıtları dahil); yetki ve yalıtım.

import { businessDateString, DEFAULT_BUSINESS_DAY_CUTOFF, maskPhone } from '@siparis/core';
import { auditLog, cancellationRequests, conversations, customerAddresses, customers, jobs, legalAcceptances, messages, orderDeliveryAttempts, orderEvents, orderItems, orders, smsMessages, tenants, waAccounts } from '@siparis/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { SMS_REDACTED_BODY } from '../src/services/customers/index';
import { signCustomerCookie } from '../src/services/storefront/cookies';
import { findTenantCustomer } from '../src/services/storefront/session';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, expectError, type TestContext, type TestTenant } from './helpers';
import { createCustomer, insertOrder } from './settings-helpers';

let ctx: TestContext;
let a: TestTenant;
let b: TestTenant;
let manager: { cookie: string };
let cashier: { cookie: string };
let kitchen: { cookie: string };
let ayse: typeof customers.$inferSelect;
let foreign: typeof customers.$inferSelect;

const req = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie: string, body?: unknown) =>
  ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });

beforeAll(async () => {
  ctx = await createTestContext();
  a = await ctx.createTenantWithOwner();
  b = await ctx.createTenantWithOwner();
  manager = await ctx.createStaff(a.tenantId, 'manager');
  cashier = await ctx.createStaff(a.tenantId, 'cashier');
  kitchen = await ctx.createStaff(a.tenantId, 'kitchen');
  ayse = await createCustomer(ctx.db, a.tenantId, { name: 'Ayşe Yılmaz', phone: '+905321112233', bsuid: 'TR.bsuid.1', withAddress: true, notes: 'Acısız sever' });
  for (let i = 0; i < 25; i++) await createCustomer(ctx.db, a.tenantId, { name: `Müşteri ${i}`, phone: `+90533000${String(i).padStart(4, '0')}` });
  foreign = await createCustomer(ctx.db, b.tenantId, { name: 'Başka Tenant', phone: '+905321112233' });
  const now = Date.now();
  await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: ayse.id, totalKurus: 30000, itemName: 'Lahmacun', quantity: 3, placedAt: new Date(now - 3 * 86400000) });
  await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: ayse.id, totalKurus: 10000, itemName: 'Ayran', placedAt: new Date(now - 86400000) });
  await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: ayse.id, totalKurus: 99900, testKind: 'onboarding_test' });
  await ctx.db.update(customers).set({ orderCount: 2, lastOrderAt: new Date(now - 86400000) }).where(eq(customers.id, ayse.id));
});

afterAll(async () => {
  await ctx.close();
});

describe('liste ve arama', () => {
  it('telefon maskeli; son siparişe göre sıralı; sayfalama', async () => {
    const res = await req('GET', '/customers?limit=10', cashier.cookie);
    expect(res.statusCode, res.body).toBe(200);
    const first = res.json();
    expect(first.items).toHaveLength(10);
    expect(first.items[0]).toMatchObject({ id: ayse.id, name: 'Ayşe Yılmaz', phoneMasked: '0*** *** 22 33', totalSpentKurus: 40000, avgBasketKurus: 20000, hasNotes: true, hasWhatsapp: true });
    expect(JSON.stringify(first)).not.toContain('5321112233');
    expect(first.nextCursor).toBeTruthy();
    const seen = new Set<string>(first.items.map((i: { id: string }) => i.id));
    let cursor = first.nextCursor as string | undefined;
    while (cursor) {
      const page = await req('GET', `/customers?limit=10&cursor=${encodeURIComponent(cursor)}`, cashier.cookie);
      for (const i of page.json().items) seen.add(i.id);
      cursor = page.json().nextCursor;
    }
    expect(seen.size).toBe(26);
    expect(seen.has(foreign.id)).toBe(false);
  });

  it('ada ve telefonun son hanelerine göre arama', async () => {
    const byName = await req('GET', `/customers?q=${encodeURIComponent('ayşe')}`, cashier.cookie);
    expect(byName.json().items.map((i: { id: string }) => i.id)).toEqual([ayse.id]);
    const byPhone = await req('GET', '/customers?q=2233', cashier.cookie);
    expect(byPhone.json().items.map((i: { id: string }) => i.id)).toEqual([ayse.id]);
    const full = await req('GET', `/customers?q=${encodeURIComponent('0532 111 22 33')}`, cashier.cookie);
    expect(full.json().items.map((i: { id: string }) => i.id)).toEqual([ayse.id]);
    // TÜRKÇE HARF KATLAMA: canlı container `C.UTF-8` ile açıldığı için `ilike`/`lower()` Türkçe harfleri
    // katlamıyordu — "ayse" yazan kullanıcı "Ayşe"yi bulamıyordu (telefon siparişi aramasıyla aynı kusur).
    for (const yazim of ['ayse', 'AYSE', 'AyŞe', 'ayş']) {
      const r = await req('GET', `/customers?q=${encodeURIComponent(yazim)}`, cashier.cookie);
      expect(r.json().items.map((i: { id: string }) => i.id), `"${yazim}" araması`).toEqual([ayse.id]);
    }
  });

  it('yetki: mutfak 403, oturumsuz 401', async () => {
    expectError(await req('GET', '/customers', kitchen.cookie), 403, 'forbidden');
    expectError(await ctx.request({ method: 'GET', url: '/api/v1/panel/customers' }), 401, 'unauthorized');
  });
});

describe('profil, not, kara liste, siparişler', () => {
  it('detay: tam telefon, adres, istatistik (test siparişi hariç), en çok sipariş edilenler', async () => {
    const res = await req('GET', `/customers/${ayse.id}`, cashier.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      phone: '+905321112233',
      notes: 'Acısız sever',
      orderCount: 2,
      totalSpentKurus: 40000,
      avgBasketKurus: 20000,
      openOrderCount: 0,
    });
    expect(res.json().addresses[0]).toMatchObject({ neighborhood: 'Aşağınohutlu', addressLine: 'Lise Cad. No: 12 D: 3' });
    expect(res.json().topProducts[0]).toEqual({ name: 'Lahmacun', quantity: 3 });
  });

  it('not ve kara liste (sebep zorunlu); audit', async () => {
    const note = await req('PATCH', `/customers/${ayse.id}`, cashier.cookie, { notes: 'Zili çalmayın' });
    expect(note.statusCode, note.body).toBe(200);
    expect(note.json().notes).toBe('Zili çalmayın');
    expectError(await req('PATCH', `/customers/${ayse.id}`, cashier.cookie, { isBlocked: true }), 400, 'validation_error');
    expectError(await req('PATCH', `/customers/${ayse.id}`, cashier.cookie, { notes: 'x'.repeat(141) }), 400, 'validation_error');
    const blocked = await req('PATCH', `/customers/${ayse.id}`, cashier.cookie, { isBlocked: true, blockReason: 'Sahte sipariş verdi' });
    expect(blocked.json().isBlocked).toBe(true);
    const unblocked = await req('PATCH', `/customers/${ayse.id}`, manager.cookie, { isBlocked: false });
    expect(unblocked.json().isBlocked).toBe(false);
    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, a.tenantId), eq(auditLog.action, 'customer.update')));
    expect(logs.length).toBe(3);
    expect(logs.some((l) => (l.data as { blockReason?: string }).blockReason === 'Sahte sipariş verdi')).toBe(true);
  });

  it('sipariş geçmişi (test siparişi hariç)', async () => {
    const res = await req('GET', `/customers/${ayse.id}/orders`, cashier.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().items).toHaveLength(2);
    expect(res.json().items[0]).toMatchObject({ totalKurus: 10000, items: [{ name: 'Ayran', quantity: 1 }] });
  });

  it('yalıtım: başka tenant\'ın müşterisi 404', async () => {
    expectError(await req('GET', `/customers/${foreign.id}`, a.ownerCookie), 404, 'not_found');
    expectError(await req('PATCH', `/customers/${foreign.id}`, a.ownerCookie, { notes: 'x' }), 404, 'not_found');
    expectError(await req('GET', `/customers/${foreign.id}/orders`, a.ownerCookie), 404, 'not_found');
    expectError(await req('POST', `/customers/${foreign.id}/export`, a.ownerCookie), 404, 'not_found');
    expectError(await req('POST', `/customers/${foreign.id}/erase`, a.ownerCookie), 404, 'not_found');
  });
});

describe('KVKK: dışa aktarma ve silme', () => {
  let convId: string;
  /** Silmenin kapsaması gereken (otp, status) ve kapsamaması gereken (işletme alarmı, başka tenant) SMS kayıtları */
  let sms: { otp: string; status: string; alarm: string; otherTenant: string };

  beforeAll(async () => {
    const [acc] = await ctx.db
      .insert(waAccounts)
      .values({ tenantId: a.tenantId, branchId: a.branchId, provider: 'mock', webhookToken: `wh-${a.tenantId}`, status: 'connected', displayPhone: '+905550000009' })
      .returning();
    const [conv] = await ctx.db.insert(conversations).values({ tenantId: a.tenantId, branchId: a.branchId, waAccountId: acc!.id, customerId: ayse.id }).returning();
    convId = conv!.id;
    await ctx.db.insert(messages).values({ tenantId: a.tenantId, conversationId: convId, direction: 'in', kind: 'text', body: 'Adresim Lise Cad. 12' });

    const [ord] = await ctx.db.select({ id: orders.id }).from(orders).where(and(eq(orders.customerId, ayse.id), isNull(orders.testKind))).limit(1);
    const rows = await ctx.db
      .insert(smsMessages)
      .values([
        { tenantId: a.tenantId, orderId: ord!.id, toPhone: '+905321112233', body: 'Doğrulama kodunuz: 123456', purpose: 'otp', provider: 'mock', status: 'sent', countsTowardQuota: true },
        { tenantId: a.tenantId, orderId: null, toPhone: '+905321112233', body: 'Siparişiniz yolda: https://yemekgelsin.net/t/abc', purpose: 'status', provider: 'mock', status: 'sent', countsTowardQuota: true },
        // İşletme sahibine giden alarm SMS'i müşterinin verisi değildir: dokunulmaz
        { tenantId: a.tenantId, orderId: ord!.id, toPhone: '+905339998877', body: 'Yemek Gelsin: sipariş onay bekliyor', purpose: 'alarm', provider: 'mock', status: 'sent', countsTowardQuota: true },
        // Başka tenant'ta aynı telefona giden kayıt (yalıtım)
        { tenantId: b.tenantId, orderId: null, toPhone: '+905321112233', body: 'Doğrulama kodunuz: 999888', purpose: 'otp', provider: 'mock', status: 'sent', countsTowardQuota: true },
      ])
      .returning({ id: smsMessages.id });
    sms = { otp: rows[0]!.id, status: rows[1]!.id, alarm: rows[2]!.id, otherTenant: rows[3]!.id };
  });

  it('dışa aktarma: yalnız sahip/yönetici; JSON içerik ve audit', async () => {
    expectError(await req('POST', `/customers/${ayse.id}/export`, cashier.cookie), 403, 'forbidden');
    const res = await req('POST', `/customers/${ayse.id}/export`, manager.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    const data = res.json();
    expect(data.customer).toMatchObject({ name: 'Ayşe Yılmaz', phone: '+905321112233' });
    expect(data.addresses).toHaveLength(1);
    expect(data.orders).toHaveLength(2);
    expect(data.orders[0].items[0]).toMatchObject({ name: 'Lahmacun', quantity: 3 });
    expect(data.messages[0]).toMatchObject({ direction: 'in', body: 'Adresim Lise Cad. 12' });
    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, a.tenantId), eq(auditLog.action, 'customer.export')));
    expect(logs).toHaveLength(1);
  });

  it('açık siparişi varken silinemez (409)', async () => {
    const open = await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: ayse.id, status: 'accepted', totalKurus: 5000 });
    expectError(await req('POST', `/customers/${ayse.id}/erase`, a.ownerCookie), 409, 'open_orders');
    await ctx.db.update(orders).set({ status: 'delivered', deliveredAt: new Date() }).where(eq(orders.id, open.id));
  });

  it('silme: kimlik/adres/mesaj anonim, sipariş tutarları korunur, aramada çıkmaz; kasiyer yapamaz', async () => {
    expectError(await req('POST', `/customers/${ayse.id}/erase`, cashier.cookie), 403, 'forbidden');
    const before = await ctx.db.select({ total: orders.totalKurus }).from(orders).where(eq(orders.customerId, ayse.id));
    const res = await req('POST', `/customers/${ayse.id}/erase`, a.ownerCookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, orderCount: 4, messageCount: 1 });

    const [c] = await ctx.db.select().from(customers).where(eq(customers.id, ayse.id));
    expect(c).toMatchObject({ name: 'Silinmiş müşteri', phoneE164: null, waBsuid: null, notes: null });
    expect(await ctx.db.select().from(customerAddresses).where(eq(customerAddresses.customerId, ayse.id))).toHaveLength(0);
    const ords = await ctx.db.select().from(orders).where(eq(orders.customerId, ayse.id));
    expect(ords.every((o) => o.customerName === 'Anonim müşteri' && o.customerPhone === null && o.addressLine === null)).toBe(true);
    expect(ords.map((o) => o.totalKurus).sort()).toEqual(before.map((x) => x.total).sort());
    const [m] = await ctx.db.select().from(messages).where(eq(messages.conversationId, convId));
    expect(m!.body).toBeNull();

    const search = await req('GET', '/customers?q=2233', a.ownerCookie);
    expect(search.json().items).toHaveLength(0);
    const all = await req('GET', '/customers?limit=100', a.ownerCookie);
    expect(all.json().items.map((i: { id: string }) => i.id)).not.toContain(ayse.id);
    expectError(await req('GET', `/customers/${ayse.id}`, a.ownerCookie), 404, 'not_found');
    // SMS gönderim kayıtları (08 §2.8 satır 19): kayıt kalır, telefon maskelenir, gövde (düz OTP, takip linki) boşaltılır
    const smsRows = await ctx.db.select().from(smsMessages).where(inArray(smsMessages.id, [sms.otp, sms.status, sms.alarm, sms.otherTenant]));
    expect(smsRows).toHaveLength(4);
    for (const id of [sms.otp, sms.status]) {
      const row = smsRows.find((x) => x.id === id)!;
      expect(row.toPhone).toBe(maskPhone('+905321112233'));
      expect(row.toPhone).not.toContain('5321112233');
      expect(row.body).toBe(SMS_REDACTED_BODY);
      expect(row.body).not.toContain('123456');
      expect(row.body).not.toContain('/t/abc');
      expect(row).toMatchObject({ status: 'sent', provider: 'mock', countsTowardQuota: true });
    }
    // İşletme alarmı ve başka tenant'ın kaydı olduğu gibi kalır
    expect(smsRows.find((x) => x.id === sms.alarm)).toMatchObject({ toPhone: '+905339998877', body: 'Yemek Gelsin: sipariş onay bekliyor' });
    expect(smsRows.find((x) => x.id === sms.otherTenant)).toMatchObject({ toPhone: '+905321112233', body: 'Doğrulama kodunuz: 999888' });

    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, a.tenantId), eq(auditLog.action, 'customer.erase')));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs[0]!.data)).not.toContain('5321112233');
    // İmha tutanağı: kaç SMS kaydı temizlendi
    expect(logs[0]!.data).toMatchObject({ smsCount: 2 });
    // Başka tenant'taki aynı telefonlu kayıt etkilenmez
    const [f] = await ctx.db.select().from(customers).where(eq(customers.id, foreign.id));
    expect(f!.phoneE164).toBe('+905321112233');
  });

  it('silinen müşteri: rapor ciro/sayıları korunur (mali kayıt); sipariş kartı/detayında ve storefront "hatırla" çerezinde müşteri yok', async () => {
    // Rapor: dünkü (anonimleşmiş) sipariş ciroda kalır
    const yesterday = businessDateString(new Date(Date.now() - 86400000), DEFAULT_BUSINESS_DAY_CUTOFF);
    const daily = await req('GET', `/reports/daily?date=${yesterday}`, a.ownerCookie);
    expect(daily.statusCode, daily.body).toBe(200);
    expect(daily.json()).toMatchObject({ deliveredCount: 1, revenueKurus: 10000 });
    // Müşteri sayımı: silinen müşteri listede yok (26 → 25)
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await req('GET', `/customers?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, a.ownerCookie);
      for (const i of page.json().items) seen.add(i.id);
      cursor = page.json().nextCursor;
    } while (cursor);
    expect(seen.size).toBe(25);
    expect(seen.has(ayse.id)).toBe(false);

    // Sipariş detayı: müşteri bölümü (sayaç, geçmiş) gösterilmez
    const [ord] = await ctx.db.select().from(orders).where(and(eq(orders.customerId, ayse.id), isNull(orders.testKind))).limit(1);
    const detail = await req('GET', `/orders/${ord!.id}`, a.ownerCookie);
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().customer).toBeNull();
    expect(detail.json().customerName).toBe('Anonim müşteri');

    // Storefront: silinen müşterinin imzalı "Bu cihazda hatırla" çerezi tanınmaz
    const [t] = await ctx.db.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, a.tenantId));
    const session = await ctx.request({
      method: 'POST',
      url: `/api/v1/store/${t!.slug}/session`,
      body: {},
      headers: { cookie: `sf_cust_${t!.slug}=${signCustomerCookie(ctx.config.SESSION_SECRET, ayse.id)}` },
    });
    expect(session.statusCode, session.body).toBe(200);
    expect(session.json()).toMatchObject({ customer: null, lastOrder: null });
    expect(await findTenantCustomer(ctx.db, a.tenantId, ayse.id)).toBeNull();
    const [other] = await ctx.db.select().from(customers).where(and(eq(customers.tenantId, a.tenantId), eq(customers.name, 'Müşteri 1')));
    expect((await findTenantCustomer(ctx.db, a.tenantId, other!.id))?.id).toBe(other!.id);
  });
});

describe('KVKK: aynı kişinin başka müşteri kaydındaki siparişleri ve serbest metinler', () => {
  it('telefonla kayıt A silinince, WhatsApp kaydı B\'deki aynı telefonlu sipariş de anonimleşir; müşteri notları temizlenir', async () => {
    const phone = '+905337778899';
    const recA = await createCustomer(ctx.db, a.tenantId, { name: 'Fatma Kaya', phone });
    const recB = await createCustomer(ctx.db, a.tenantId, { name: 'Fatma', phone: null, bsuid: 'TR.bsuid.fatma' });
    const other = await createCustomer(ctx.db, a.tenantId, { name: 'Başka Kişi', phone: '+905337770000' });
    const web = await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: recA.id, extra: { customerPhone: phone } });
    const wa = await insertOrder(ctx.db, {
      tenantId: a.tenantId,
      branchId: a.branchId,
      customerId: recB.id,
      status: 'cancelled',
      extra: { customerPhone: phone, customerName: 'Fatma Kaya', directions: 'Eczanenin üstü', note: 'Zili çalmayın', internalNote: 'Fatma Hanım titiz', cancelNote: 'Adresim Yeni Mah.' },
    });
    const untouched = await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: other.id, extra: { customerPhone: '+905337770000' } });
    await ctx.db.update(orderItems).set({ note: 'Fatma Kaya için, kapıcı Mehmet' }).where(eq(orderItems.orderId, wa.id));
    await ctx.db.insert(cancellationRequests).values({ tenantId: a.tenantId, orderId: wa.id, reason: 'Adresim Yeni Mah. 5. sok no 3' });
    await ctx.db.insert(orderEvents).values([
      { tenantId: a.tenantId, orderId: wa.id, type: 'cancel_requested', actorType: 'customer', note: 'Adresim Yeni Mah. 5. sok no 3' },
      { tenantId: a.tenantId, orderId: wa.id, type: 'note', actorType: 'user', note: 'Kurye aradı' },
      // Kuryenin "teslim edilemedi" açıklaması: kullanıcı yazmış olsa da müşteriyi anlatır (04 §9.2)
      { tenantId: a.tenantId, orderId: wa.id, type: 'delivery_failed', actorType: 'user', reason: 'other', note: 'Fatma Kaya 3. katta oturuyor' },
    ]);
    await ctx.db
      .insert(orderDeliveryAttempts)
      .values({ tenantId: a.tenantId, orderId: wa.id, reason: 'other', note: 'Fatma Kaya 3. katta oturuyor' });

    // Dışa aktarma iki siparişi de içerir
    const exp = await req('POST', `/customers/${recA.id}/export`, a.ownerCookie);
    expect(exp.statusCode, exp.body).toBe(200);
    expect((exp.json().orders as { number: number }[]).map((o) => o.number).sort()).toEqual([web.number, wa.number].sort());

    const res = await req('POST', `/customers/${recA.id}/erase`, a.ownerCookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ orderCount: 2 });
    const [w] = await ctx.db.select().from(orders).where(eq(orders.id, wa.id));
    expect(w).toMatchObject({ customerName: 'Anonim müşteri', customerPhone: null, directions: null, note: null, internalNote: null, cancelNote: null });
    const items = await ctx.db.select({ note: orderItems.note }).from(orderItems).where(eq(orderItems.orderId, wa.id));
    expect(items.every((i) => i.note === null)).toBe(true);
    const [cr] = await ctx.db.select().from(cancellationRequests).where(eq(cancellationRequests.orderId, wa.id));
    expect(cr!.reason).toBeNull();
    const evs = await ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, wa.id));
    expect(evs.find((e) => e.actorType === 'customer')!.note).toBeNull();
    expect(evs.find((e) => e.type === 'note')!.note).toBe('Kurye aradı');
    // Teslim edilemedi açıklaması İKİ kopyadan da silinir (biri kalırsa silme talebi yarım kalır)
    expect(evs.find((e) => e.type === 'delivery_failed')!.note).toBeNull();
    const attempts = await ctx.db.select().from(orderDeliveryAttempts).where(eq(orderDeliveryAttempts.orderId, wa.id));
    expect(attempts.every((x) => x.note === null)).toBe(true);
    const [u] = await ctx.db.select().from(orders).where(eq(orders.id, untouched.id));
    expect(u!.customerPhone).toBe('+905337770000');
  });
});

describe('KVKK: onay kaydındaki IP, SMS ve iş kuyruğu yükü', () => {
  const PHONE = '+905339990011';
  const IP = '198.51.100.23';
  const UA = 'Deneme Tarayıcısı 1.0';

  it('dışa aktarma onayları, IP/tarayıcıyı, SMS gönderimini ve konumu gösterir; silmeden sonra telefon ve IP hiçbir tabloda kalmaz', async () => {
    const c = await createCustomer(ctx.db, a.tenantId, { name: 'Hasan Demir', phone: PHONE });
    // Doğrulanmamış web siparişi müşteri kaydına bağlanmaz (customer_id boş); kişiye telefonla bağlanır
    const o = await insertOrder(ctx.db, { tenantId: a.tenantId, branchId: a.branchId, customerId: null, status: 'cancelled', extra: { customerPhone: PHONE, confirmationIp: IP, confirmationUserAgent: UA, lat: 39.82, lng: 34.81 } });
    const foreignOrder = await insertOrder(ctx.db, { tenantId: b.tenantId, branchId: b.branchId, customerId: null, extra: { customerPhone: PHONE, confirmationIp: IP } });
    await ctx.db.insert(legalAcceptances).values([
      { tenantId: a.tenantId, orderId: o.id, document: 'mesafeli_satis', version: 'v1', textDigest: 'ozet', ip: IP, userAgent: UA },
      { tenantId: b.tenantId, orderId: foreignOrder.id, document: 'mesafeli_satis', version: 'v1', ip: IP, userAgent: UA },
    ]);
    await ctx.db.insert(smsMessages).values({ tenantId: a.tenantId, orderId: o.id, toPhone: PHONE, body: 'Kod 123456', purpose: 'otp', provider: 'log', status: 'sent' });
    const payload = (tenantId: string, orderId: string | null) => ({ tenantId, orderId, to: PHONE, body: 'Kod 123456', purpose: 'otp' });
    await ctx.db.insert(jobs).values([
      { queue: 'notify', type: 'sms.send', status: 'done', tenantId: a.tenantId, payload: payload(a.tenantId, o.id) },
      { queue: 'notify', type: 'sms.send', status: 'failed', tenantId: a.tenantId, payload: payload(a.tenantId, null), lastError: `${PHONE} reddedildi` },
      { queue: 'notify', type: 'sms.send', status: 'done', tenantId: b.tenantId, payload: payload(b.tenantId, foreignOrder.id) },
    ] as never);

    const exp = (await req('POST', `/customers/${c.id}/export`, a.ownerCookie)).json();
    expect(exp.orders).toEqual([expect.objectContaining({ number: o.number, lat: 39.82, lng: 34.81, confirmationIp: IP, confirmationUserAgent: UA })]);
    expect(exp.legalAcceptances).toEqual([expect.objectContaining({ orderNumber: o.number, document: 'mesafeli_satis', version: 'v1', ip: IP, userAgent: UA })]);
    expect(exp.sms).toEqual([expect.objectContaining({ orderNumber: o.number, to: PHONE, purpose: 'otp', status: 'sent' })]);
    expect(JSON.stringify(exp)).not.toContain('123456');

    expect((await req('POST', `/customers/${c.id}/erase`, a.ownerCookie)).statusCode).toBe(200);
    const left = async (tenantId: string) => {
      const out: string[] = [];
      for (const t of ['customers', 'orders', 'legal_acceptances', 'sms_messages', 'jobs', 'messages', 'order_events', 'otp_verifications']) {
        const [r] = (await ctx.db.execute(
          sql`select count(*)::int as n from ${sql.raw(t)} x where x.tenant_id = ${tenantId}::uuid and (x::text like ${`%${PHONE}%`} or x::text like ${`%${IP}%`} or x::text like ${`%${UA}%`})`,
        )) as unknown as { n: number }[];
        if (r!.n) out.push(t);
      }
      return out;
    };
    expect(await left(a.tenantId)).toEqual([]);
    // Kabulün kanıtı kalır; başka işletmenin kayıtlarına dokunulmaz
    const [acc] = await ctx.db.select().from(legalAcceptances).where(eq(legalAcceptances.orderId, o.id));
    expect(acc).toMatchObject({ document: 'mesafeli_satis', version: 'v1', textDigest: 'ozet', ip: null, userAgent: null });
    expect(await left(b.tenantId)).toEqual(['orders', 'legal_acceptances', 'jobs']);
  });
});
