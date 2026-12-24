// Kritik uyarı e-postasının alıcısı ve yöneticinin adres doğrulaması (18 §5; denetim 24.12.2026 ISL-04).

import type { AdminOpsAlertStatus } from '@siparis/core/admin/ops-alerts';
import { accountTokens, auditLog, users } from '@siparis/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { processDueJobs, scheduleCronJobs } from '../src/lib/jobs';
import { opsAlertRecipient, syncOpsAlertRecipient } from '../src/services/admin/ops-alert';
import { accountTokensAllowed, issueAccountToken, rawAccountToken } from '../src/services/auth/account-tokens';
import { setHttpFetch } from '../src/wa/http';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, type TestContext } from './helpers';
import { silentLog } from './wa-helpers';

let ctx: TestContext;
let admins: PlatformUsers;
const URL_ = '/api/v1/admin/ops-alerts';
const PLATFORM = { APP_BASE_URL: 'https://www.platform.test', EMAIL_PROVIDER: 'cloudflare' as const, EMAIL_GATEWAY_URL: 'http://eposta.internal/' };

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await ctx.truncateAll();
  admins = await createPlatformUsers(ctx);
});
afterEach(() => setHttpFetch(null));

const owner = () => admins.platform_owner;
const setUser = (id: string, set: Partial<typeof users.$inferInsert>) => ctx.db.update(users).set(set).where(eq(users.id, id));

describe('alıcı seçimi', () => {
  it('doğrulanmamış yabancı adrese ve öteki platform rollerine gitmez; doğrulanınca gider', async () => {
    await setUser(admins.platform_admin.user.id, { emailVerifiedAt: new Date() });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBeNull();
    await setUser(owner().user.id, { emailVerifiedAt: new Date() });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBe(owner().user.email);
    await setUser(owner().user.id, { disabledAt: new Date() });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBeNull();
  });

  it('platformun kendi alan adındaki adres doğrulanmadan da kabul edilir; benzer alan adı edilmez; doğrulanmış olan önceliklidir', async () => {
    await setUser(owner().user.id, { email: 'yonetici@sahte-platform.test' });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBeNull();
    await setUser(owner().user.id, { email: 'yonetici@platform.test' });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBe('yonetici@platform.test');
    const other = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_owner', email: 'sahip@baska.test' });
    await setUser(other.id, { emailVerifiedAt: new Date() });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBe('sahip@baska.test');
  });

  it('işletme sahibi hiçbir koşulda alıcı olmaz', async () => {
    const t = await ctx.createTenantWithOwner();
    await setUser(t.owner.id, { emailVerifiedAt: new Date(), email: 'esnaf@platform.test' });
    expect(await opsAlertRecipient(ctx.db, PLATFORM)).toBeNull();
  });
});

describe('Worker’a bildirme', () => {
  it('adresi iç uca yollar, uygun yönetici yoksa null yollar; hata atmaz; e-posta ucu yoksa hiç çağırmaz', async () => {
    const calls: { url: string; body: unknown }[] = [];
    let fail = false;
    setHttpFetch(async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      if (fail) throw new Error('ağ yok');
      return new Response('{"ok":true}', { status: 200 });
    });
    const deps = { db: ctx.db, config: PLATFORM, log: silentLog };
    expect(await syncOpsAlertRecipient(deps)).toBe('ok');
    await setUser(owner().user.id, { emailVerifiedAt: new Date() });
    expect(await syncOpsAlertRecipient(deps)).toBe('ok');
    expect(calls).toEqual([
      { url: 'http://eposta.internal/v1/uyari-alicisi', body: { eposta: null } },
      { url: 'http://eposta.internal/v1/uyari-alicisi', body: { eposta: owner().user.email } },
    ]);
    fail = true;
    expect(await syncOpsAlertRecipient(deps)).toBe('failed');
    expect(await syncOpsAlertRecipient({ ...deps, config: { ...PLATFORM, EMAIL_PROVIDER: 'mock' } })).toBe('disabled');
    expect(calls).toHaveLength(3);
  });

  it('saatlik iş kayıtlıdır ve çalışır', async () => {
    await scheduleCronJobs(ctx.db, new Date());
    const done = await processDueJobs({ db: ctx.db, config: ctx.config, log: silentLog });
    expect(done).toBeTruthy();
    const [job] = await ctx.db.execute<{ status: string }>("select status from jobs where type = 'cron.ops_alert_recipient'" as never);
    expect(job?.status).toBe('done');
  });
});

describe('GET /admin/ops-alerts, POST /admin/ops-alerts/verify-email', () => {
  const get = (cookie: string) => ctx.request({ method: 'GET', url: URL_, cookie });
  const verify = (cookie: string) => ctx.request({ method: 'POST', url: `${URL_}/verify-email`, cookie });

  it('yalnız platform sahibi; işletme, kurye ve öteki platform rolleri giremez', async () => {
    const t = await ctx.createTenantWithOwner();
    const courier = await ctx.createStaff(t.tenantId, 'courier');
    for (const cookie of [t.ownerCookie, courier.cookie, admins.platform_admin.cookie, admins.support_agent.cookie]) {
      expect((await get(cookie)).statusCode).toBe(403);
      expect((await verify(cookie)).statusCode).toBe(403);
    }
    expect((await ctx.request({ method: 'GET', url: URL_ })).statusCode).toBe(401);
  });

  it('durum adresi maskeler; doğrulama bağlantısı yalnız adresi doğrular, parola yazamaz', async () => {
    const res = await get(owner().cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(owner().user.email);
    expect(res.json() as AdminOpsAlertStatus).toMatchObject({ webhookSet: false, recipientMasked: null, myEmailVerified: false, verificationPending: false });

    expect(((await verify(owner().cookie)).json() as AdminOpsAlertStatus).verificationPending).toBe(true);
    await processDueJobs({ db: ctx.db, config: ctx.config, log: silentLog });
    const [token] = await ctx.db.select().from(accountTokens).where(eq(accountTokens.userId, owner().user.id));
    expect(token?.purpose).toBe('verify_email');
    const raw = rawAccountToken(ctx.config, token!.id);
    const complete = await ctx.request({ method: 'POST', url: '/api/v1/auth/password/complete', body: { token: raw, password: 'ele-gecirme-1' } });
    expectError(complete, 400, 'token_invalid');
    const done = await ctx.request({ method: 'POST', url: '/api/v1/auth/email/verify', body: { token: raw } });
    expect(done.statusCode, done.body).toBe(200);
    const status = (await get(owner().cookie)).json() as AdminOpsAlertStatus;
    expect(status.myEmailVerified).toBe(true);
    expect(status.recipientMasked).not.toBeNull();
    expectError(await verify(owner().cookie), 409, 'email_verified');
    const audits = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'admin.ops_alert_verify_requested'));
    expect(audits).toHaveLength(1);
  });

  it('platform hesabına parola belirteci yine üretilemez', async () => {
    for (const purpose of ['set_password', 'reset_password'] as const) {
      await expect(ctx.db.transaction((tx) => issueAccountToken(tx, ctx.config, { userId: owner().user.id, purpose, now: new Date() }))).rejects.toThrow();
    }
    expect(accountTokensAllowed({ disabledAt: null, isPlatformAdmin: true, email: 'a@b.test' })).toBe(false);
  });
});
