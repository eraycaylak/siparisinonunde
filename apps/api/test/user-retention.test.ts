// retention.users (08 §2.8 satır 14): hiçbir işletmede üyeliği ve daveti kalmayan panel hesabı 30 gün sonra anonimleşir.
// Yanlış hesabın silinmesi geri alınamaz: korunanların hepsi tek tek sınanır.

import { auditLog, courierLoginLinks, legalAcceptances, memberships, retentionRuns, sessions, users } from '@siparis/db';
import { MIGRATIONS_DIR } from '@siparis/db/migrate';
import { and, desc, eq, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runRetention } from '../src/jobs/system/index';
import { enqueueJob, processDueJobs } from '../src/lib/jobs';
import { DELETED_USER_NAME } from '../src/services/auth/anonymize';
import { UserRetentionStopped, runUserRetention } from '../src/services/auth/user-retention';
import { createTestContext, testConfig, type TestContext, type TestTenant } from './helpers';
import { silentLog } from './wa-helpers';

const DAY = 86_400_000;
let ctx: TestContext;
let t: TestTenant;
let other: TestTenant;

const panel = (method: 'POST' | 'DELETE' | 'GET', url: string, cookie: string, body?: unknown) => ctx.request({ method, url: `/api/v1/panel${url}`, cookie, body });
const userOf = async (id: string) => (await ctx.db.select().from(users).where(eq(users.id, id)))[0]!;
const at = (days: number) => new Date(Date.now() + days * DAY);
const sweep = (days = 0, maxPerRun?: number) => runUserRetention(ctx.db, { now: at(days), maxPerRun });
let phone = 5334000000;
async function leaver(role = 'courier', extra: Record<string, unknown> = {}): Promise<string> {
  const add = await panel('POST', '/staff', t.ownerCookie, { name: 'Ayrılan Personel', phone: `0${++phone}`, role, password: 'ayrilan-1234', ...extra });
  expect(add.statusCode, add.body).toBe(201);
  const id = add.json().staff.userId as string;
  expect((await panel('DELETE', `/staff/${id}`, t.ownerCookie)).statusCode).toBe(200);
  return id;
}

beforeAll(async () => {
  ctx = await createTestContext();
  t = await ctx.createTenantWithOwner({ name: 'Ayrılık Pide' });
  other = await ctx.createTenantWithOwner({ name: 'Öteki Pide' });
});
beforeEach(async () => {
  // Önceki testin üyeliksiz hesapları bu testin sayısını bozmasın
  await ctx.db.execute(sql`delete from users u where not exists (select 1 from memberships m where m.user_id = u.id)`);
});
afterAll(async () => {
  await ctx.close();
});

describe('üyeliksiz hesap', () => {
  it('30 gün dolunca kişisel bilgisi ve girişi gider, satır kalır; 29. günde dokunulmaz; ikinci koşu hiçbir şey yapmaz', async () => {
    const id = await leaver('cashier', { email: 'ayrilan@ornek.com' });
    const order = await ctx.createOrder({ tenantId: t.tenantId, branchId: t.branchId, status: 'delivered', extra: { courierUserId: id } });
    await ctx.sessionCookie(id);
    expect(await sweep()).toBe(0);
    expect((await userOf(id)).memberlessSince).not.toBeNull();
    expect(await sweep(29)).toBe(0);
    expect(await userOf(id)).toMatchObject({ name: 'Ayrılan Personel', email: 'ayrilan@ornek.com' });
    expect(await sweep(30)).toBe(1);
    expect(await userOf(id)).toMatchObject({
      name: DELETED_USER_NAME, email: null, phone: null, passwordHash: null, passwordSetByOtherAt: null, emailSetByTenantId: null, lastLoginAt: null, memberlessSince: null, disabledAt: expect.any(Date),
    });
    expect(await ctx.db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
    const detail = await panel('GET', `/orders/${order.id}`, t.ownerCookie);
    expect(detail.body).not.toContain('Ayrılan Personel');
    expect(await sweep(90)).toBe(0);
    // Aynı e-posta ve telefonla yeniden işe alınabilir: yeni hesap açılır
    const again = await panel('POST', '/staff', t.ownerCookie, { name: 'Yeni', email: 'ayrilan@ornek.com', role: 'cashier', password: 'yeni-parola-1' });
    expect(again.json()).toMatchObject({ existingUser: false });
  });

  it('ASLA dokunulmayanlar: platform, etkin/devre dışı/bekleyen/geçersiz üyelik, işletme sahipliği yapmış olan', async () => {
    const keep: Record<string, string> = {};
    keep.platformAdmin = (await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_admin' })).id;
    // Yetkisi alınmış ama rolü yazılı kalan ekip üyesi
    keep.platformRole = (await ctx.createUser({ platformRole: 'sales_rep' })).id;
    keep.active = (await ctx.createStaff(t.tenantId, 'kitchen')).user.id;
    keep.disabled = (await ctx.createStaff(t.tenantId, 'cashier')).user.id;
    await ctx.db.update(memberships).set({ disabledAt: at(-400) }).where(eq(memberships.userId, keep.disabled));
    keep.pending = await leaver('courier');
    keep.voided = await leaver('courier');
    for (const id of [keep.pending, keep.voided]) {
      await ctx.db.insert(memberships).values({ tenantId: other.tenantId, userId: id, role: 'courier', invitePendingAt: at(-60), disabledAt: at(-60), inviteVoidedAt: id === keep.voided ? at(-50) : null });
    }
    // Ayrılan (kapanmış) işletmenin sahibi: üyeliği durur
    const closed = await ctx.createTenantWithOwner({ name: 'Kapanan Pide' });
    await ctx.db.execute(sql`update tenants set lifecycle_stage = 'churned' where id = ${closed.tenantId}`);
    keep.churnedOwner = closed.owner.id;
    // Üyeliği hiç kalmamış eski sahipler: sözleşmeyi kabul etmiş, kaydı açmış, sahipken çıkarılmış
    keep.signer = (await ctx.createUser()).id;
    await ctx.db.insert(legalAcceptances).values({ userId: keep.signer, tenantId: t.tenantId, document: 'abonelik', version: '1' });
    keep.signup = (await ctx.createUser()).id;
    await ctx.db.insert(auditLog).values({ tenantId: t.tenantId, actorUserId: keep.signup, action: 'tenant.signup' });
    const coOwner = await ctx.createStaff(t.tenantId, 'owner');
    keep.removedOwner = coOwner.user.id;
    expect((await panel('DELETE', `/staff/${keep.removedOwner}`, t.ownerCookie)).statusCode).toBe(200);
    // Damga yanlışlıkla dolu olsa bile korunurlar
    await ctx.db.update(users).set({ memberlessSince: at(-400) });
    const before = new Map((await ctx.db.select().from(users)).map((u) => [u.id, [u.name, u.email, u.phone, u.passwordHash, u.disabledAt]]));

    expect(await sweep()).toBe(0);
    expect(await sweep(365)).toBe(0);
    for (const [who, id] of Object.entries(keep)) {
      const u = await userOf(id);
      expect([u.name, u.email, u.phone, u.passwordHash, u.disabledAt], who).toEqual(before.get(id));
    }
  });

  it('yeniden işe alınınca süre sıfırlanır (aynı gün çıkarılsa bile)', async () => {
    const id = await leaver();
    await sweep(-29);
    const p = (await userOf(id)).phone!;
    expect((await panel('POST', '/staff', t.ownerCookie, { name: 'Ayrılan Personel', phone: p, role: 'courier' })).statusCode).toBe(201);
    expect((await userOf(id)).memberlessSince).toBeNull();
    await panel('DELETE', `/staff/${id}`, t.ownerCookie);
    expect(await sweep(1)).toBe(0);
    expect((await userOf(id)).name).toBe('Ayrılan Personel');
  });
});

describe('toplu silme sigortası', () => {
  it('bir turda beklenenden çok hesap düşerse hiçbirine dokunulmaz; iş hata verir ve kritik uyarı gider', async () => {
    const ids = [await leaver(), await leaver(), await leaver()];
    await ctx.db.update(users).set({ memberlessSince: at(-40) }).where(sql`id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    await expect(sweep(0, 2)).rejects.toThrow(UserRetentionStopped);

    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response('{}', { status: 200 });
    }));
    try {
      const config = testConfig({ USER_ANONYMIZE_MAX_PER_RUN: '2', ALERT_WEBHOOK_URL: 'https://uyari.example.test/kanca' });
      const id = await enqueueJob(ctx.db, { queue: 'cron', type: 'cron.retention' });
      await processDueJobs({ db: ctx.db, config, log: silentLog, now: new Date(Date.now() + 1000), where: sql`type = 'cron.retention'` });
      const [job] = (await ctx.db.execute(sql`select status, last_error from jobs where id = ${id}`)) as unknown as { status: string; last_error: string }[];
      expect(job!.last_error).toContain('retention.users');
      await vi.waitFor(() => expect(sent.join()).toContain('user_retention_stopped'));
    } finally {
      vi.unstubAllGlobals();
    }
    const [run] = await ctx.db.select().from(retentionRuns).where(eq(retentionRuns.jobName, 'retention.users')).orderBy(desc(retentionRuns.startedAt)).limit(1);
    expect(run).toMatchObject({ affectedCount: 0, error: expect.stringContaining('durduruldu: 3 hesap') });
    for (const id of ids) expect((await userOf(id)).name).toBe('Ayrılan Personel');
    // İncelenip sınır yükseltilince aynı iş sürer ve tutanağa yazılır
    const done = await runRetention(ctx.db, silentLog, { userAnonymizeMax: 3 });
    expect(done.find((s) => s.jobName === 'retention.users')).toMatchObject({ affected: 3, error: null });
  });

  it('sınır verilmezse 10 (boş ortam değişkeni de)', () => {
    expect(testConfig({ USER_ANONYMIZE_MAX_PER_RUN: '' }).USER_ANONYMIZE_MAX_PER_RUN).toBe(10);
  });
});

describe('göç: mevcut hesaplar', () => {
  const runMigration = async (file: string) => {
    for (const s of readFileSync(join(MIGRATIONS_DIR, file), 'utf8').split('--> statement-breakpoint')) await ctx.db.execute(sql.raw(s));
  };
  it('parolasını işvereni belirlemiş hesap işaretlenir; kendisi belirleyen, sahip ve platform hesabı işaretlenmez', async () => {
    const mk = async (o: Parameters<TestContext['createUser']>[0] = {}) => (await ctx.createUser(o)).id;
    const log = (entityId: string, action: string, data: Record<string, unknown>, actor: string | null, days: number) =>
      ctx.db.insert(auditLog).values({ tenantId: t.tenantId, actorUserId: actor, action, entityType: 'user', entityId, data, createdAt: at(days) });
    const [hired, owned, reset, self, byReset, admin, owner] = [await mk(), await mk(), await mk(), await mk(), await mk(), await mk({ isPlatformAdmin: true }), await mk()];
    await log(hired, 'staff.create', { existingUser: false }, t.owner.id, -30);
    await log(owned, 'staff.create', { existingUser: false }, t.owner.id, -30);
    await log(owned, 'auth.password_reset', { via: 'email_link' }, owned, -10);
    await log(reset, 'staff.create', { existingUser: true }, t.owner.id, -30);
    await log(reset, 'staff.update', { changes: ['password'] }, t.owner.id, -5);
    await log(self, 'staff.update', { changes: ['password'] }, self, -5);
    await log(byReset, 'admin.user_password_reset', { reason: 'x' }, admin, -5);
    await log(admin, 'staff.create', { existingUser: false }, t.owner.id, -5);
    await runMigration('0961_password_set_by_other.sql');
    expect(await userOf(hired)).toMatchObject({ passwordSetByOtherAt: expect.any(Date), passwordSetByTenantId: t.tenantId });
    expect(await userOf(reset)).toMatchObject({ passwordSetByOtherAt: expect.any(Date), passwordSetByTenantId: t.tenantId });
    expect(await userOf(byReset)).toMatchObject({ passwordSetByOtherAt: expect.any(Date), passwordSetByTenantId: null });
    for (const id of [owned, self, admin, owner]) expect((await userOf(id)).passwordSetByOtherAt).toBeNull();
  });

  it('e-postasını işletmenin yazdığı hesap işaretlenir; davetle eklenen, desteğin adres yazdığı ve e-postasız hesap işaretlenmez', async () => {
    const log = (entityId: string, action: string, data: Record<string, unknown>) =>
      ctx.db.insert(auditLog).values({ tenantId: t.tenantId, actorUserId: t.owner.id, action, entityType: 'user', entityId, data });
    const [hired, invited, helped, noEmail] = await Promise.all([1, 2, 3, 4].map(async () => (await ctx.createUser()).id)) as [string, string, string, string];
    await log(hired, 'staff.create', { existingUser: false });
    await log(invited, 'staff.create', { existingUser: true });
    await log(helped, 'staff.create', { existingUser: false });
    await log(helped, 'admin.user_recovery_email', { reason: 'x' });
    await log(noEmail, 'staff.create', { existingUser: false });
    await ctx.db.update(users).set({ email: null }).where(eq(users.id, noEmail));
    await runMigration('0965_email_set_by_tenant.sql');
    expect((await userOf(hired)).emailSetByTenantId).toBe(t.tenantId);
    for (const id of [invited, helped, noEmail]) expect((await userOf(id)).emailSetByTenantId).toBeNull();
  });

  it('kuryenin kayıtlı son bağlantı girişi taşınır', async () => {
    const c = await ctx.createStaff(t.tenantId, 'courier');
    await ctx.db.insert(courierLoginLinks).values({ tenantId: t.tenantId, userId: c.user.id, tokenHash: `t-${c.user.id}`, expiresAt: at(-1), usedAt: at(-2) });
    await runMigration('0962_membership_link_login.sql');
    const [m] = await ctx.db.select().from(memberships).where(and(eq(memberships.tenantId, t.tenantId), eq(memberships.userId, c.user.id)));
    expect(m!.linkLoginAt).not.toBeNull();
  });
});
