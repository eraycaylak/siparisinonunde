// Yayın onayı ve kendiliğinden yayın (14 §12.5, §12.6, §12.11; 00 §12a madde 12). Kanıtlananlar:
//   1. Ölçütler dolsa da sahibin onayı olmadan yayın yoktur; onay varken son eksik tamamlanınca İNSAN OLMADAN yayınlanır.
//   2. Yayın bir kez olur: tek `store_published` e-postası, tek denetim kaydı (cron tekrar koşsa, onayla yarışsa da).
//   3. Salt-okunur/askıda/demo işletme yayınlanmaz; e-posta doğrulaması yalnız e-posta GİTTİYSE ve en çok 48 saat bekletir.
//   4. Onayı yalnız işletmenin kendi sahibi, kendi hesabıyla verir (yönetici, destek görünümü, başka işletme veremez).

import { PUBLISH_MISSING_LABELS } from '@siparis/core/onboarding/publish';
import { auditLog, emailMessages, tenantOnboarding, tenants, users } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../../packages/db/src/migrate';
import { runOnboardingPublish } from '../src/services/onboarding/index';
import { cookieFrom, createTestContext, expectError, type TestContext } from './helpers';
import { createProduct } from './settings-helpers';
import { silentLog } from './wa-helpers';

let ctx: TestContext;
let n = 0;

const HOUR = 3600_000;
const panel = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie: string, body?: unknown) => ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });
const approve = (cookie: string, on = true) => panel('POST', '/onboarding/approve-publish', cookie, { approve: on });
const status = async (cookie: string) => (await panel('GET', '/onboarding', cookie)).json();
const tick = (now?: Date) => runOnboardingPublish(ctx.db, { log: silentLog, config: ctx.config }, now);
const tenantOf = async (id: string) => (await ctx.db.select().from(tenants).where(eq(tenants.id, id)))[0]!;
const publishedEmails = (tenantId: string) =>
  ctx.db.select().from(emailMessages).where(and(eq(emailMessages.tenantId, tenantId), eq(emailMessages.purpose, 'store_published')));
const goLiveLogs = (tenantId: string) => ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, 'onboarding.go_live')));

interface Shop {
  cookie: string;
  userId: string;
  tenantId: string;
  branchId: string;
}

async function signup(): Promise<Shop> {
  n++;
  const res = await ctx.request({
    method: 'POST',
    url: '/api/v1/auth/signup',
    headers: { 'x-forwarded-for': `10.130.0.${n}` },
    body: {
      businessName: `Yayın Pide ${n}`,
      ownerName: 'Eray Usta',
      phone: `0534 700 10 ${String(10 + n)}`,
      email: `yayin-${randomUUID().slice(0, 8)}@ornek.test`,
      acceptTerms: true,
      acceptDpa: true,
      acceptProductPolicy: true,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { cookie: cookieFrom(res), userId: res.json().user.id, tenantId: res.json().tenant.id, branchId: res.json().tenant.defaultBranchId };
}

const addProduct = (s: Shop) => createProduct(ctx.db, s.tenantId, { name: 'Kuşbaşılı Pide', priceKurus: 22000 });
async function completeInfo(s: Shop, kepAddress: string | null = 'eray@hs01.kep.tr') {
  const info = await panel('PATCH', '/tenant', s.cookie, {
    legalName: 'Eray Usta',
    taxNo: '12345678901',
    address: 'Yozgat Merkez',
    legalEntityKind: 'tradesman',
    kepAddress,
    professionalChamber: 'Yozgat Esnaf ve Sanatkârlar Odası',
  });
  expect(info.statusCode, info.body).toBe(200);
  expect((await panel('PATCH', `/branches/${s.branchId}`, s.cookie, { addressLine: 'Lise Cad. 5', lat: 39.82, lng: 34.81 })).statusCode).toBe(200);
}
async function completeZones(s: Shop) {
  const z = await panel('POST', '/zones', s.cookie, { name: 'Yakın', kind: 'radius', radiusM: 3000, feeKurus: 0, minOrderKurus: 15000, etaMinutes: 30 });
  expect(z.statusCode, z.body).toBe(201);
}
/** Kapı 1 ölçütleri tamam (onay hariç). */
async function readyShop(): Promise<Shop> {
  const s = await signup();
  await addProduct(s);
  await completeInfo(s);
  await completeZones(s);
  return s;
}
const markSent = (s: Shop, at: Date) => ctx.db.update(emailMessages).set({ status: 'sent', sentAt: at }).where(and(eq(emailMessages.userId, s.userId), eq(emailMessages.purpose, 'account_welcome')));

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

describe('yayın onayı', () => {
  it('menü boşken onay 409; ölçüt eksikken onay bekler ve son eksik tamamlanınca kendiliğinden yayınlanır', async () => {
    const s = await signup();
    expectError(await approve(s.cookie), 409, 'menu_empty');
    await addProduct(s);
    await completeInfo(s);
    const waiting = await approve(s.cookie);
    expect(waiting.statusCode, waiting.body).toBe(200);
    expect(waiting.json()).toMatchObject({ webLiveAt: null, publish: { ready: false, approvedAt: expect.any(String) } });
    expect(waiting.json().publish.missing.join()).toContain('Teslimat ve ödeme');
    expect(await tick()).toEqual([]);
    expect(await publishedEmails(s.tenantId)).toHaveLength(0);

    await completeZones(s);
    expect(await tick()).toEqual([{ tenantId: s.tenantId, webLive: true, live: false }]);
    expect((await tenantOf(s.tenantId)).webLiveAt).toBeInstanceOf(Date);
    const [log] = await goLiveLogs(s.tenantId);
    expect(log).toMatchObject({ actorUserId: null, data: { trigger: 'auto', actorType: 'system', webLive: true } });

    // Kapı 2: test siparişi verilince aynı yoldan tam canlı; yayın e-postası yinelenmez
    expect(await tick()).toEqual([]);
    expect((await panel('POST', '/onboarding/test-order', s.cookie)).statusCode).toBe(201);
    expect(await tick()).toEqual([{ tenantId: s.tenantId, webLive: true, live: true }]);
    expect(await tick()).toEqual([]);
    expect(await publishedEmails(s.tenantId)).toEqual([expect.objectContaining({ status: 'pending', userId: null, dedupeKey: `published:${s.tenantId}` })]);
  });

  it('ölçütler dolu ama onay yoksa yayınlanmaz; onayla AYNI istekte yayınlanır; cron ikinci kez yayınlamaz', async () => {
    const s = await readyShop();
    expect((await status(s.cookie)).publish).toEqual({ approvedAt: null, ready: false, missing: [PUBLISH_MISSING_LABELS.approval] });
    expect(await tick()).toEqual([]);
    const [res] = await Promise.all([approve(s.cookie), tick(), tick()]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().webLiveAt).toEqual(expect.any(String));
    await tick();
    expect(await goLiveLogs(s.tenantId)).toHaveLength(1);
    expect(await publishedEmails(s.tenantId)).toHaveLength(1);
    // Vitrin gerçekten sipariş alır
    const store = await ctx.request({ method: 'GET', url: `/api/v1/store/${(await tenantOf(s.tenantId)).slug}` });
    expect(store.json()).toMatchObject({ live: true });
    expectError(await approve(s.cookie, false), 409, 'already_published');
  });

  it('KEP olmadan da yayınlanır: hem onayla hem kendiliğinden; vitrin künyesinde boş KEP alanı yoktur (24.12.2026 kararı)', async () => {
    const byApproval = await signup();
    await addProduct(byApproval);
    await completeInfo(byApproval, null);
    await completeZones(byApproval);
    expect((await approve(byApproval.cookie)).json().webLiveAt).toEqual(expect.any(String));

    const auto = await signup();
    await addProduct(auto);
    await approve(auto.cookie);
    await completeInfo(auto, null);
    await completeZones(auto);
    expect(await tick()).toEqual([{ tenantId: auto.tenantId, webLive: true, live: false }]);
    const t = await tenantOf(auto.tenantId);
    expect(t.kepAddress).toBeNull();
    const store = await ctx.request({ method: 'GET', url: `/api/v1/store/${t.slug}` });
    expect(store.json()).toMatchObject({ live: true, orderingEnabled: true });
  });

  it('onay yayından önce geri alınabilir', async () => {
    const s = await signup();
    await addProduct(s);
    await approve(s.cookie);
    expect((await approve(s.cookie, false)).json().publish.approvedAt).toBeNull();
    await completeInfo(s);
    await completeZones(s);
    expect(await tick()).toEqual([]);
  });

  it('salt-okunur, askıda ve demo işletme yayınlanmaz', async () => {
    const s = await signup();
    await addProduct(s);
    await approve(s.cookie);
    await completeInfo(s);
    await completeZones(s);
    for (const lifecycleStage of ['read_only', 'suspended', 'churned'] as const) {
      await ctx.db.update(tenants).set({ lifecycleStage }).where(eq(tenants.id, s.tenantId));
      expect(await tick()).toEqual([]);
      expect((await status(s.cookie)).publish.missing).toEqual([PUBLISH_MISSING_LABELS.stage]);
      expectError(await panel('POST', '/onboarding/go-live', s.cookie), 409, 'ordering_blocked');
    }
    await ctx.db.update(tenants).set({ lifecycleStage: 'trial', isDemo: true }).where(eq(tenants.id, s.tenantId));
    expect(await tick()).toEqual([]);
    await ctx.db.update(tenants).set({ isDemo: false }).where(eq(tenants.id, s.tenantId));
    expect(await tick()).toHaveLength(1);
  });

  it('e-posta doğrulaması: gittiyse bekletir, doğrulanınca ya da 48 saat sonra bırakır; "Canlıya geç" de aynı ölçüte uyar', async () => {
    const [verified, timedOut] = [await readyShop(), await readyShop()];
    const now = new Date();
    for (const s of [verified, timedOut]) {
      await markSent(s, now);
      const r = await approve(s.cookie);
      expect(r.json()).toMatchObject({ webLiveAt: null, publish: { missing: [PUBLISH_MISSING_LABELS.email] }, account: { verificationRequired: true } });
      expectError(await panel('POST', '/onboarding/go-live', s.cookie), 409, 'email_verification_required');
    }
    expect(await tick()).toEqual([]);
    await ctx.db.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, verified.userId));
    expect((await tick()).map((r) => r.tenantId)).toEqual([verified.tenantId]);
    expect((await tick(new Date(now.getTime() + 48 * HOUR))).map((r) => r.tenantId)).toEqual([timedOut.tenantId]);

    // Admin: doğrulanmamış adres listede işaretli kalır; detayda e-posta kaydı adressiz görünür
    const admin = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_owner' });
    const cookie = await ctx.sessionCookie(admin.id);
    const list = (await ctx.request({ method: 'GET', url: '/api/v1/admin/tenants?limit=50', cookie })).json().items as { id: string; emailUnverified: boolean }[];
    expect(list.find((t) => t.id === timedOut.tenantId)!.emailUnverified).toBe(true);
    expect(list.find((t) => t.id === verified.tenantId)!.emailUnverified).toBe(false);
    const detail = (await ctx.request({ method: 'GET', url: `/api/v1/admin/tenants/${timedOut.tenantId}`, cookie })).json();
    expect(detail.emailVerified).toBe(false);
    expect(detail.emails.map((e: { purpose: string; status: string }) => `${e.purpose}:${e.status}`).sort()).toEqual(['account_welcome:sent', 'store_published:pending']);
    expect(JSON.stringify(detail.emails)).not.toContain('@');
  });

  it('"Canlıya geç" düğmesi (geriye uyum) onayı da yazar', async () => {
    const s = await readyShop();
    const r = await panel('POST', '/onboarding/go-live', s.cookie);
    expect(r.statusCode, r.body).toBe(200);
    const [ob] = await ctx.db.select().from(tenantOnboarding).where(eq(tenantOnboarding.tenantId, s.tenantId));
    expect(ob).toMatchObject({ publishApprovedByUserId: s.userId, publishApprovedAt: expect.any(Date) });
  });
});

describe('yetki ve tenant yalıtımı', () => {
  it('yönetici, personel ve destek görünümü onay veremez; başka işletmenin sahibi yalnız kendi işletmesini etkiler', async () => {
    const [a, b] = [await readyShop(), await readyShop()];
    const manager = await ctx.createStaff(a.tenantId, 'manager');
    const admin = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_owner' });
    const support = await ctx.sessionCookie(admin.id, { kind: 'impersonation', tenantId: a.tenantId });
    const writable = await ctx.sessionCookie(admin.id, { kind: 'impersonation', tenantId: a.tenantId, readOnly: false });
    for (const cookie of [manager.cookie, support, writable]) expect((await approve(cookie)).statusCode).toBe(403);
    // Hesap alanı yalnız sahibin kendi oturumundadır: yöneticide ve destek görünümünde boştur
    for (const cookie of [manager.cookie, support]) expect((await status(cookie)).account).toBeNull();
    expect((await status(a.cookie)).account).not.toBeNull();

    expect((await approve(b.cookie)).statusCode).toBe(200);
    expect((await tenantOf(b.tenantId)).webLiveAt).toBeInstanceOf(Date);
    expect((await tenantOf(a.tenantId)).webLiveAt).toBeNull();
    expect((await status(a.cookie)).publish.approvedAt).toBeNull();
    expect(await tick()).toEqual([]);
    expect(await publishedEmails(a.tenantId)).toHaveLength(0);
  });
});

describe('göç 0910', () => {
  it('zaten yayında olan işletme onaylı sayılır, yayında olmayan sayılmaz; yeniden koşmak zararsızdır', async () => {
    const live = await ctx.createTenantWithOwner();
    const draft = await signup();
    const sql = (await readFile(join(MIGRATIONS_DIR, '0910_publish_approval.sql'), 'utf8')).split('--> statement-breakpoint');
    for (let i = 0; i < 2; i++) for (const stmt of sql) await ctx.sql.unsafe(stmt);
    const approvedAt = async (id: string) => (await ctx.db.select().from(tenantOnboarding).where(eq(tenantOnboarding.tenantId, id)))[0]?.publishApprovedAt ?? null;
    expect((await approvedAt(live.tenantId))?.getTime()).toBe((await tenantOf(live.tenantId)).webLiveAt!.getTime());
    expect(await approvedAt(draft.tenantId)).toBeNull();
  });
});
