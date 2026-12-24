// Ayrılan işletmenin verisinin silinmesi (00 §9; 08 §2.8 satır 12/14). TEHLİKELİ İŞ: varsayılan kapalıdır, aktif
// işletmeye hiçbir koşulda dokunmaz, komşu işletmenin verisi satır satır aynı kalır, bildirim gitmeden silmez.

import { LEGAL_DOCUMENT_VERSION, planPrice } from '@siparis/core';
import { customers, emailMessages, legalAcceptances, orders, products, retentionRuns, subscriptionPayments, subscriptions, tenants, users } from '@siparis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAccountEmails } from '../src/services/account-email/schedule';
import { runSubscriptionWatch } from '../src/services/admin/billing';
import {
  DELETED_TABLES,
  KEPT_TABLES,
  OFFBOARDING_DRY_RUN_JOB,
  OFFBOARDING_JOB,
  deletionBlocker,
  noticeCounts,
  runTenantOffboarding,
  syncAllDataDeletionDates,
} from '../src/services/admin/offboarding';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, testConfig, type TestContext } from './helpers';
import { createLinkToken, orderBody, placeOrder, setupStore, type StoreFixture } from './orders-helpers';
import { silentLog } from './wa-helpers';

const DAY = 86_400_000;
const now = new Date();
const days = (d: number) => new Date(now.getTime() + d * DAY);

let ctx: TestContext;
let admin: PlatformUsers;
let gone: StoreFixture;
let stay: StoreFixture;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await createPlatformUsers(ctx);
});
afterAll(async () => ctx.close());

const tenantRow = async (id: string) => (await ctx.db.select().from(tenants).where(eq(tenants.id, id)))[0]!;
const run = (enabled = true, at = now) => runTenantOffboarding({ db: ctx.db, log: silentLog, enabled }, at);

/** Siparişi, müşterisi ve kabulü olan, 100 gün önce kapanmış ve süresi dolmuş işletme; bildirimi 31 gün önce gitmiş. */
async function leave(s: StoreFixture, over: Partial<typeof tenants.$inferInsert> = {}) {
  const dueAt = days(-1);
  await ctx.db.update(orders).set({ status: 'delivered', placedAt: days(-60) }).where(eq(orders.tenantId, s.tenantId));
  await ctx.db.update(tenants).set({ lifecycleStage: 'churned', dataDeletionAt: dueAt, taxNo: '1234567890', legalName: 'Örnek Ltd', ...over }).where(eq(tenants.id, s.tenantId));
  await ctx.db.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.tenantId, s.tenantId));
  await notify(s, dueAt);
}
const notify = (s: StoreFixture, dueAt: Date, sentAt = days(-31)) =>
  ctx.db.insert(emailMessages).values({
    tenantId: s.tenantId,
    purpose: 'data_deletion',
    status: 'sent',
    sentAt,
    createdAt: sentAt,
    giveUpAt: days(14),
    dedupeKey: `test:${s.tenantId}:${dueAt.getTime()}`,
    data: { deletionAt: dueAt.toISOString(), days: 30 },
  });

/** İşletmenin bütün tablolardaki satırlarının özeti (komşu değişmedi kanıtı). */
async function fingerprint(tenantId: string): Promise<Record<string, string>> {
  const cols = await ctx.sql<{ table_name: string }[]>`
    select c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
     where c.column_name = 'tenant_id' and c.table_schema = 'public' and t.table_type = 'BASE TABLE' order by 1`;
  const out: Record<string, string> = {};
  for (const { table_name } of cols) {
    const [r] = await ctx.sql.unsafe(`select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as h from ${table_name} x where tenant_id = '${tenantId}'`);
    out[table_name] = String(r!.h);
  }
  const [t] = await ctx.sql`select md5(t::text) as h from tenants t where id = ${tenantId}`;
  out.tenants = t!.h as string;
  const [u] = await ctx.sql`select md5(string_agg(u::text, '|' order by u.id)) as h from users u join memberships m on m.user_id = u.id where m.tenant_id = ${tenantId}`;
  out.users = u!.h as string;
  return out;
}

beforeEach(async () => {
  await ctx.db.delete(retentionRuns);
  await ctx.db.delete(tenants);
  await ctx.sql`truncate sms_messages, email_messages cascade`;
  gone = await setupStore(ctx, { wa: 'connected' });
  stay = await setupStore(ctx, { wa: 'connected' });
  for (const s of [gone, stay]) {
    const res = await placeOrder(ctx, s.slug, orderBody(s));
    expect(res.statusCode, res.body).toBe(200);
    // WhatsApp'tan yazmış, telefonu bilinen müşteri
    const { customerId } = await createLinkToken(ctx, s);
    await ctx.db.update(customers).set({ phoneE164: '+905327001020' }).where(eq(customers.id, customerId));
  }
});

it('şemadaki işletmeye bağlı HER tablo ya silinenler ya da gerekçeli kalanlar listesindedir', async () => {
  const cols = await ctx.sql<{ table_name: string }[]>`
    select c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
     where c.column_name = 'tenant_id' and c.table_schema = 'public' and t.table_type = 'BASE TABLE'`;
  const listed = [...DELETED_TABLES, ...Object.keys(KEPT_TABLES)].sort();
  expect(new Set(listed).size).toBe(listed.length);
  expect(cols.map((c) => c.table_name).sort()).toEqual(listed);
});

it('silme varsayılan olarak kapalıdır; yalnız açık bir 1/true değeri açar', () => {
  const enabled = (v?: string) => testConfig(v === undefined ? {} : { TENANT_DELETION_ENABLED: v }).TENANT_DELETION_ENABLED;
  for (const v of [undefined, '', '0', 'false', 'evet', 'on']) expect(enabled(v), String(v)).toBe(false);
  expect(enabled('1')).toBe(true);
});

describe('silme', () => {
  it('bayrak kapalıyken hiçbir satır değişmez; yalnız ne olacağı tutanağa yazılır', async () => {
    await leave(gone);
    const before = await fingerprint(gone.tenantId);
    expect(await run(false)).toEqual([{ tenantId: gone.tenantId, status: 'dry_run' }]);
    const { retention_runs: _a, ...after } = await fingerprint(gone.tenantId);
    const { retention_runs: _b, ...want } = before;
    expect(after).toEqual(want);
    const runs = await ctx.db.select().from(retentionRuns).where(eq(retentionRuns.jobName, OFFBOARDING_DRY_RUN_JOB));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ tenantId: gone.tenantId, affectedCount: 0, error: null });
  });

  it('ayrılan işletmenin verisi gider; komşu işletme bit bit aynı kalır; ödeme ve kabul kayıtları durur; ikinci tur no-op', async () => {
    // Ortak çalışan ve platform yöneticisi korunur; yalnız bu işletmenin sahibi anonimleşir
    const shared = await ctx.createStaff(gone.tenantId, 'cashier');
    await ctx.addMember(stay.tenantId, shared.user.id, 'kitchen');
    await ctx.addMember(gone.tenantId, admin.support_agent.user.id, 'manager');
    await ctx.db.insert(subscriptionPayments).values({
      tenantId: gone.tenantId, planCode: 'esnaf', billingPeriod: 'monthly', amountKurus: 118_800, method: 'bank_transfer',
      paidAt: days(-120), periodStart: days(-120), periodEnd: days(-90),
    });
    await ctx.db.insert(legalAcceptances).values({ tenantId: gone.tenantId, userId: gone.owner.id, document: 'dpa', version: '2026-12-14', ip: '10.1.1.1' });
    await ctx.db.update(tenants).set({ waCode: 'GIDEN1' }).where(eq(tenants.id, gone.tenantId));
    await leave(gone);
    const neighbour = await fingerprint(stay.tenantId);

    const out = await run();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ tenantId: gone.tenantId, status: 'deleted', users: 1, customers: 1 });
    expect(out[0]!.rows).toBeGreaterThan(20);
    expect(await fingerprint(stay.tenantId)).toEqual(neighbour);

    const left = await fingerprint(gone.tenantId);
    for (const table of DELETED_TABLES) expect(left[table], table).toMatch(/^0:/);
    expect(left.subscription_payments).toMatch(/^1:/);
    const accepted = await ctx.db.select().from(legalAcceptances).where(eq(legalAcceptances.tenantId, gone.tenantId));
    expect(accepted.find((r) => r.document === 'dpa')).toMatchObject({ ip: '10.1.1.1' });
    expect(accepted.filter((r) => r.orderId !== null).every((r) => r.ip === null && r.userAgent === null)).toBe(true);
    expect(await ctx.db.select().from(orders).where(eq(orders.tenantId, gone.tenantId))).toHaveLength(0);

    const t = await tenantRow(gone.tenantId);
    expect(t).toMatchObject({ name: 'Silinmiş işletme', legalName: null, taxNo: null, phone: null, waCode: null, webLiveAt: null, lifecycleStage: 'churned', orderingEnabled: false });
    expect(t.dataDeletedAt).not.toBeNull();
    const user = async (id: string) => (await ctx.db.select().from(users).where(eq(users.id, id)))[0]!;
    expect(await user(gone.owner.id)).toMatchObject({ name: 'Silinmiş kullanıcı', email: null, phone: null, passwordHash: null });
    expect((await user(gone.owner.id)).disabledAt).not.toBeNull();
    expect(await user(shared.user.id)).toMatchObject({ email: shared.user.email, disabledAt: null });
    expect(await user(admin.support_agent.user.id)).toMatchObject({ email: admin.support_agent.user.email, disabledAt: null });

    // Vitrin ve basılı QR 404; kod başka işletmeye verilemez; kayıt artık değiştirilemez
    expect((await ctx.request({ method: 'GET', url: `/api/v1/store/${gone.slug}` })).statusCode).toBe(404);
    expect((await ctx.request({ method: 'GET', url: `/api/v1/store/${t.slug}` })).statusCode).toBe(404);
    expect((await ctx.request({ method: 'GET', url: '/api/v1/public/qr/GIDEN1' })).statusCode).toBe(404);
    const patch = (id: string, body: unknown) => ctx.request({ method: 'PATCH', url: `/api/v1/admin/tenants/${id}`, cookie: admin.platform_owner.cookie, body });
    expectError(await patch(stay.tenantId, { waCode: 'GIDEN1', reason: 'kod deneme isteği' }), 409, 'wa_code_taken');
    expectError(await patch(gone.tenantId, { lifecycleStage: 'onboarding', reason: 'geri alma isteği' }), 409, 'tenant_data_deleted');
    const detail = await ctx.request({ method: 'GET', url: `/api/v1/admin/tenants/${gone.tenantId}`, cookie: admin.platform_owner.cookie });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().dataDeletion.deletedAt).not.toBeNull();

    expect(await run()).toEqual([]);
    const runs = await ctx.db.select().from(retentionRuns).where(eq(retentionRuns.jobName, OFFBOARDING_JOB));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.affectedCount).toBe(out[0]!.rows);
  });

  it('tarih bozuk yazılmış olsa bile hizmet alan işletmeye DOKUNMAZ', async () => {
    for (const stage of ['onboarding', 'pilot', 'trial', 'active', 'past_due'] as const) {
      await ctx.db.delete(emailMessages);
      await leave(gone, { lifecycleStage: stage });
      const before = await fingerprint(gone.tenantId);
      const out = await run();
      expect(out, stage).toEqual([{ tenantId: gone.tenantId, status: 'blocked', blocker: 'stage' }]);
      const { retention_runs: _a, ...after } = await fingerprint(gone.tenantId);
      const { retention_runs: _b, ...want } = before;
      expect(after, stage).toEqual(want);
    }
  });

  it('engeller: aktif abonelik, ödenmiş dönem, açık ya da yeni sipariş, gitmemiş ya da başka tarihe ait bildirim, politika askısı', async () => {
    const blocker = async () => (await run())[0]?.blocker;
    const reset = async () => {
      await ctx.db.delete(emailMessages);
      await leave(gone);
    };
    await reset();
    await ctx.db.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.tenantId, gone.tenantId));
    expect(await blocker()).toBe('stage');
    await reset();
    await ctx.db.update(subscriptions).set({ currentPeriodEnd: days(5) }).where(eq(subscriptions.tenantId, gone.tenantId));
    expect(await blocker()).toBe('paid_period');
    await ctx.db.update(subscriptions).set({ currentPeriodEnd: null }).where(eq(subscriptions.tenantId, gone.tenantId));
    await ctx.db.update(orders).set({ status: 'preparing' }).where(eq(orders.tenantId, gone.tenantId));
    expect(await blocker()).toBe('open_orders');
    await ctx.db.update(orders).set({ status: 'delivered', placedAt: days(-3) }).where(eq(orders.tenantId, gone.tenantId));
    expect(await blocker()).toBe('recent_orders');
    await reset();
    await ctx.db.delete(emailMessages);
    expect(await blocker()).toBe('notice_missing');
    await notify(gone, days(-40));
    expect(await blocker()).toBe('notice_missing');
    await notify(gone, days(-1), days(-29));
    expect(await blocker()).toBe('notice_missing');
    await reset();
    await ctx.db.update(tenants).set({ lifecycleStage: 'suspended', suspensionReason: 'abuse' }).where(eq(tenants.id, gone.tenantId));
    expect(await blocker()).toBe('stage');
    await reset();
    await ctx.db.update(tenants).set({ dataDeletionAt: days(1) }).where(eq(tenants.id, gone.tenantId));
    expect(await run()).toEqual([]);
    expect(await deletionBlocker(ctx.db, await tenantRow(gone.tenantId), now)).toBe('not_due');
    expect(await ctx.db.select().from(customers).where(eq(customers.tenantId, gone.tenantId))).not.toHaveLength(0);
    expect(await ctx.db.select().from(products).where(eq(products.tenantId, gone.tenantId))).not.toHaveLength(0);
  });

  it('paket seçmiş (ödemesi beklenen) işletme silinmez; talep kapanınca en az 30 gün daha verilir', async () => {
    await leave(gone, { lifecycleStage: 'read_only', trialEndsAt: days(-91) });
    await ctx.db.update(subscriptions).set({ status: 'read_only' }).where(eq(subscriptions.tenantId, gone.tenantId));
    const res = await ctx.request({
      method: 'POST',
      url: '/api/v1/panel/subscription/plan-request',
      cookie: gone.ownerCookie,
      body: { planCode: 'esnaf', billingPeriod: 'monthly', shownGrossKurus: planPrice('esnaf', 'monthly').grossKurus, documentVersion: LEGAL_DOCUMENT_VERSION, acceptTerms: true },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await run()).toEqual([{ tenantId: gone.tenantId, status: 'blocked', blocker: 'pending_plan_request' }]);
    expect(await ctx.db.select().from(products).where(eq(products.tenantId, gone.tenantId))).not.toHaveLength(0);

    // Ödeme gelmeyecekse yönetici talebi gerekçeyle kapatır; engel kalkar ama veri ertesi gün silinmez
    const close = (id: string, cookie = admin.platform_owner.cookie) =>
      ctx.request({ method: 'POST', url: `/api/v1/admin/tenants/${id}/plan-request/close`, cookie, body: { reason: 'işletme vazgeçtiğini yazdı' } });
    expect((await close(gone.tenantId, admin.support_agent.cookie)).statusCode).toBe(403);
    expectError(await close(stay.tenantId), 409, 'no_pending_request');
    const closed = await close(gone.tenantId);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().billing.pendingRequest).toBeNull();
    expect((await tenantRow(gone.tenantId)).dataDeletionAt!.getTime()).toBeGreaterThanOrEqual(now.getTime() + 30 * DAY);
    expect(await run()).toEqual([]);
  });

  it('yönetici ileri tarihli iptal yazınca bekleyen talep kapanır ama veri o gece silinmez: en az iptal günü + 30 gün', async () => {
    await leave(gone, { lifecycleStage: 'read_only', trialEndsAt: days(-91) });
    await ctx.db.update(subscriptions).set({ status: 'read_only' }).where(eq(subscriptions.tenantId, gone.tenantId));
    const req = await ctx.request({
      method: 'POST',
      url: '/api/v1/panel/subscription/plan-request',
      cookie: gone.ownerCookie,
      body: { planCode: 'esnaf', billingPeriod: 'monthly', shownGrossKurus: planPrice('esnaf', 'monthly').grossKurus, documentVersion: LEGAL_DOCUMENT_VERSION, acceptTerms: true },
    });
    expect(req.statusCode, req.body).toBe(200);
    const cancelAt = days(10);
    const res = await ctx.request({
      method: 'POST',
      url: `/api/v1/admin/tenants/${gone.tenantId}/cancellation`,
      cookie: admin.platform_owner.cookie,
      body: { action: 'schedule', cancelAt: cancelAt.toISOString(), reason: 'işletme e-postayla iptal istedi' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await runSubscriptionWatch(ctx.db, now)).churned).toEqual([]);
    expect(await run()).toEqual([]);
    expect((await tenantRow(gone.tenantId)).dataDeletionAt).toEqual(new Date(cancelAt.getTime() + 30 * DAY));
    expect(await ctx.db.select().from(customers).where(eq(customers.tenantId, gone.tenantId))).not.toHaveLength(0);
  });

  it('bildirim ancak 30 gün önce gittiyse ya da alıcı kalıcı olarak yoksa sayılır', () => {
    const base = { status: 'sent' as const, lastErrorClass: null, lastErrorCode: null, sentAt: days(-31), createdAt: days(-31) };
    expect(noticeCounts(base, now)).toBe(true);
    expect(noticeCounts({ ...base, sentAt: days(-29) }, now)).toBe(false);
    expect(noticeCounts({ ...base, status: 'pending', sentAt: null }, now)).toBe(false);
    expect(noticeCounts({ ...base, status: 'failed', sentAt: null, lastErrorCode: 'gave_up' }, now)).toBe(false);
    expect(noticeCounts({ ...base, status: 'failed', sentAt: null, lastErrorClass: 'recipient' }, now)).toBe(true);
    expect(noticeCounts({ ...base, status: 'skipped', sentAt: null, lastErrorCode: 'no_recipient' }, now)).toBe(true);
  });
});

describe('silme tarihi ve bildirim', () => {
  it('günlük iş tarihi yazar, uygun olmayınca temizler ve söylenen günü öne çekmez', async () => {
    await ctx.db.update(tenants).set({ lifecycleStage: 'read_only', trialEndsAt: days(-10) }).where(eq(tenants.id, gone.tenantId));
    expect(await syncAllDataDeletionDates(ctx.db, now)).toBe(1);
    expect((await tenantRow(gone.tenantId)).dataDeletionAt).toEqual(days(80));
    expect((await tenantRow(stay.tenantId)).dataDeletionAt).toBeNull();
    await ctx.db.update(tenants).set({ lifecycleStage: 'churned' }).where(eq(tenants.id, gone.tenantId));
    expect(await syncAllDataDeletionDates(ctx.db, now)).toBe(0);
    await ctx.db.update(tenants).set({ lifecycleStage: 'active' }).where(eq(tenants.id, gone.tenantId));
    expect(await syncAllDataDeletionDates(ctx.db, now)).toBe(1);
    expect((await tenantRow(gone.tenantId)).dataDeletionAt).toBeNull();
  });

  it('silme günü yaklaşmışken iptal eden işletmede tarih kapanıştan 30 gün sonraya kayar; sonraki turlarda sabit kalır, ileri tarih öne çekilmez', async () => {
    await ctx.db.update(tenants).set({ lifecycleStage: 'read_only', trialEndsAt: days(-88), dataDeletionAt: days(2) }).where(eq(tenants.id, gone.tenantId));
    const res = await ctx.request({ method: 'POST', url: '/api/v1/panel/subscription/cancel', cookie: gone.ownerCookie, body: { confirm: true } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await runSubscriptionWatch(ctx.db, days(1))).churned).toEqual([gone.tenantId]);
    expect((await tenantRow(gone.tenantId)).dataDeletionAt).toEqual(days(31));
    for (const d of [2, 3, 10]) await syncAllDataDeletionDates(ctx.db, days(d));
    expect((await tenantRow(gone.tenantId)).dataDeletionAt).toEqual(days(31));

    // Yönetici kapatırsa da aynı kural; daha ileri (ertelenmiş) tarih korunur
    const churn = async (at: Date) => {
      await ctx.db.update(tenants).set({ lifecycleStage: 'read_only', trialEndsAt: days(-88), dataDeletionAt: at }).where(eq(tenants.id, stay.tenantId));
      const r = await ctx.request({ method: 'PATCH', url: `/api/v1/admin/tenants/${stay.tenantId}`, cookie: admin.platform_owner.cookie, body: { lifecycleStage: 'churned', reason: 'işletme kapandı' } });
      expect(r.statusCode, r.body).toBe(200);
      return (await tenantRow(stay.tenantId)).dataDeletionAt!;
    };
    expect((await churn(days(2))).getTime()).toBeGreaterThanOrEqual(now.getTime() + 30 * DAY);
    expect(await churn(days(200))).toEqual(days(200));
  });

  it('30 ve 7 gün kala birer bildirim; ertelenince yeni tarih için yeniden; öne çekilemez, yetkisiz erteleyemez', async () => {
    const noon = new Date(`${now.toISOString().slice(0, 10)}T09:00:00Z`);
    const cron = (d: number) => runAccountEmails({ db: ctx.db, config: ctx.config, log: silentLog }, new Date(noon.getTime() + d * DAY));
    const at = new Date(noon.getTime() + 40 * DAY);
    await ctx.db.update(tenants).set({ lifecycleStage: 'churned', dataDeletionAt: at }).where(eq(tenants.id, gone.tenantId));
    expect((await cron(9)).dataDeletion).toBe(0);
    expect((await cron(10)).dataDeletion).toBe(1);
    expect((await cron(11)).dataDeletion).toBe(0);
    expect((await cron(33)).dataDeletion).toBe(1);
    expect((await cron(45)).dataDeletion).toBe(0);

    const postpone = (until: Date, cookie = admin.platform_owner.cookie) =>
      ctx.request({ method: 'POST', url: `/api/v1/admin/tenants/${gone.tenantId}/data-deletion/postpone`, cookie, body: { until: until.toISOString(), reason: 'işletme süre istedi' } });
    expectError(await postpone(new Date(at.getTime() - DAY)), 400, 'invalid_deletion_date');
    expectError(await postpone(days(500)), 400, 'invalid_deletion_date');
    expect((await postpone(days(90), admin.sales_rep.cookie)).statusCode).toBe(403);
    const res = await postpone(days(90));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().dataDeletion).toMatchObject({ at: days(90).toISOString(), postponed: true, enabled: false });
    expect((await cron(65)).dataDeletion).toBe(1);
    expectError(await ctx.request({ method: 'POST', url: `/api/v1/admin/tenants/${stay.tenantId}/data-deletion/postpone`, cookie: admin.platform_owner.cookie, body: { until: days(90).toISOString(), reason: 'yanlış işletme' } }), 409, 'no_deletion_date');
  });
});

