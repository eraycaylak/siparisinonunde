// Hesap e-postalarının tetikleyicileri (14 §12.6, §12.8, §12.11): GERÇEK şablonlar, giden kutusu ve `cron.account_emails`.
// Kanıtlananlar: her amacın şablonu bağlı; bağlantı çalışır; hatırlatma en çok 3, aralıklı ve iş bitince durur; deneme
// e-postaları tarih başına bir kez; durma koşulu GÖNDERİM anında da geçerli; işletme yalnız kendi verisini alır.

import { EMAIL_PURPOSES, type EmailPurpose } from '@siparis/core';
import { emailMessages, jobs, subscriptions, tenants, users, type EmailMessageRow } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { enqueueEmail, registeredEmailRenderers, runEmailOutbox, sendOutboxEmail } from '../src/services/account-email/index';
import { dueSetupReminder, runAccountEmails } from '../src/services/account-email/schedule';
import { enforceTrialEnds, trialStopsAt } from '../src/services/admin/trial';
import { runOnboardingPublish } from '../src/services/onboarding/index';
import { setHttpFetch } from '../src/wa/http';
import { cookieFrom, createTestContext, type TestContext } from './helpers';
import { createProduct } from './settings-helpers';
import { silentLog } from './wa-helpers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let ctx: TestContext;
let config: Config;
let n = 0;
let sent: { to: string; purpose: string; subject: string; text: string; html: string }[] = [];
let closed = false;

/** Bugün 12:00 İstanbul (cron yalnız 10–20 arası üretir) + gün kayması */
const noon = new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00Z`);
const at = (days: number, hours = 0) => new Date(noon.getTime() + days * DAY + hours * HOUR);
const deps = () => ({ db: ctx.db, config, log: silentLog });
const cron = (now: Date) => runAccountEmails(deps(), now);
const rows = (tenantId: string, purpose: EmailPurpose) =>
  ctx.db.select().from(emailMessages).where(and(eq(emailMessages.tenantId, tenantId), eq(emailMessages.purpose, purpose)));
const setTenant = (id: string, set: Partial<typeof tenants.$inferInsert>) => ctx.db.update(tenants).set(set).where(eq(tenants.id, id));
/** Bekleyen satırların hepsini `now` anında gönderir. */
async function flush(now: Date) {
  for (const r of await ctx.db.select().from(emailMessages).where(eq(emailMessages.status, 'pending'))) await sendOutboxEmail(deps(), r.id, now);
}

interface Shop {
  tenantId: string;
  userId: string;
  branchId: string;
  email: string;
  cookie: string;
}
/** Gerçek kayıt ucuyla açılır, sonra bütün zaman damgaları `createdAt`'e çekilir. */
async function signup(createdAt: Date, name = 'Bozok Pide'): Promise<Shop> {
  n++;
  const email = `s-${randomUUID().slice(0, 8)}@ornek.test`;
  const res = await ctx.request({
    method: 'POST',
    url: '/api/v1/auth/signup',
    headers: { 'x-forwarded-for': `10.140.0.${n}` },
    body: { businessName: `${name} ${n}`, ownerName: 'Eray Usta', phone: `0535 700 10 ${String(10 + n)}`, email, acceptTerms: true, acceptDpa: true, acceptProductPolicy: true },
  });
  expect(res.statusCode, res.body).toBe(201);
  const s = { tenantId: res.json().tenant.id, userId: res.json().user.id, branchId: res.json().tenant.defaultBranchId, email, cookie: cookieFrom(res) };
  await ctx.db
    .update(emailMessages)
    .set({ createdAt, nextAttemptAt: createdAt, giveUpAt: new Date(createdAt.getTime() + 14 * DAY) })
    .where(eq(emailMessages.userId, s.userId));
  await setTenant(s.tenantId, { trialEndsAt: new Date(createdAt.getTime() + 14 * DAY) });
  await age(s, createdAt);
  return s;
}
/** Kurulumdaki bütün "son değişiklik" anlarını ayarlar (updated_at tetikleyicisi bu işlem boyunca kapalıdır). */
async function age(s: Shop, when: Date, createdAt = when) {
  const [created, updated] = [createdAt.toISOString(), when.toISOString()];
  await ctx.sql.begin(async (tx) => {
    for (const t of ['tenants', 'branches', 'opening_hours', 'tenant_onboarding', 'products', 'categories', 'delivery_zones']) {
      const cols = t === 'opening_hours' ? 'created_at = $2' : 'created_at = $2, updated_at = $3';
      await tx.unsafe(`alter table ${t} disable trigger user`);
      await tx.unsafe(`update ${t} set ${cols} where ${t === 'tenants' ? 'id' : 'tenant_id'} = $1`, t === 'opening_hours' ? [s.tenantId, created] : [s.tenantId, created, updated]);
      await tx.unsafe(`alter table ${t} enable trigger user`);
    }
  });
}
const verify = (s: Shop) => ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, s.userId));

beforeAll(async () => {
  ctx = await createTestContext();
  config = { ...ctx.config, NODE_ENV: 'production', DEPLOY_ENV: 'production', EMAIL_PROVIDER: 'cloudflare', APP_BASE_URL: 'https://yemekgelsin.net' };
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await ctx.db.delete(emailMessages);
  await ctx.db.delete(jobs);
  await ctx.sql`delete from tenants`;
  sent = [];
  closed = false;
  setHttpFetch(async (_url, init) => {
    if (closed) return Response.json({ ok: false, code: 'E_SENDER_DOMAIN_NOT_AVAILABLE', sinif: 'not_ready' }, { status: 503 });
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, messageId: `cf-${sent.length}`, tekrar: false });
  });
});
afterEach(() => setHttpFetch(null));

describe('şablon bağlama', () => {
  it('hesap e-postalarının HEPSİ API ve worker açılışında bağlıdır (no_renderer kalmaz)', () => {
    const unbound = EMAIL_PURPOSES.filter((p) => !registeredEmailRenderers().includes(p));
    expect([...unbound].sort()).toEqual(['invoice', 'kvkk_request', 'lead_notice', 'ops_test']);
  });

  it('kayıt → karşılama e-postası gider: kendi adresine, çalışan tek kullanımlık bağlantıyla, parola yazmadan', async () => {
    const s = await signup(new Date());
    await flush(new Date());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: s.email, purpose: 'account_welcome', subject: 'Yemek Gelsin hesabınız açıldı: parolanızı belirleyin' });
    const raw = /https:\/\/yemekgelsin\.net\/panel\/parola\?t=(\S+)/.exec(sent[0]!.text)![1]!;
    expect(sent[0]!.html).toContain(raw);
    const res = await ctx.request({ method: 'POST', url: '/api/v1/auth/password/complete', headers: { 'x-forwarded-for': '10.141.0.1' }, body: { token: raw, password: 'yeni-parolam-1' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.stringify(await ctx.db.select().from(emailMessages))).not.toContain(raw);
  });

  it('kanal geç açıldıysa: yayındaki işletmeye "yayın onayı verin" yazan karşılama yerine doğrulama gider', async () => {
    const s = await signup(new Date());
    await ctx.db.update(users).set({ passwordHash: 'x' }).where(eq(users.id, s.userId));
    await setTenant(s.tenantId, { webLiveAt: new Date() });
    await flush(new Date());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ purpose: 'account_welcome', subject: 'E-posta adresinizi doğrulayın' });
    expect(sent[0]!.text).toMatch(/\/panel\/parola\?t=\S+/);
    expect(sent[0]!.text).not.toMatch(/yayın onayı/i);
  });

  it('adını sonradan bağlantıya çeviren doğrulanmamış hesap, e-postamızla bağlantı dağıtamaz', async () => {
    const s = await signup(new Date());
    await setTenant(s.tenantId, { name: 'Ödül için kotu.example/x' });
    await ctx.db.update(users).set({ name: 'https://kotu.example' }).where(eq(users.id, s.userId));
    await flush(new Date());
    expect(JSON.stringify(sent)).not.toContain('kotu.example');
    expect(sent[0]!.text).toContain('Merhaba, işletmeniz için');
  });
});

describe('kurulum hatırlatması', () => {
  it('saf kural: 24 saat, 3 gün, 7 gün; arası en az 48 saat; son 24 saatte ilerleyene gitmez; en çok 3', () => {
    const t0 = at(0);
    const q = (h: number, o: Partial<Parameters<typeof dueSetupReminder>[0]> = {}) =>
      dueSetupReminder({ startedAt: t0, sent: 0, lastReminderAt: null, lastProgressAt: t0, now: new Date(t0.getTime() + h * HOUR), ...o });
    expect(q(23.9)).toBeNull();
    expect(q(24)).toBe(1);
    expect(q(71, { sent: 1, lastReminderAt: at(1) })).toBeNull();
    expect(q(73, { sent: 1, lastReminderAt: at(1) })).toBe(2);
    // İlki gecikti: ikincisi ondan 48 saat sonra
    expect(q(73, { sent: 1, lastReminderAt: at(2) })).toBeNull();
    expect(q(169, { sent: 2, lastReminderAt: at(3) })).toBe(3);
    expect(q(24 * 13, { sent: 3, lastReminderAt: at(7) })).toBeNull();
    expect(q(30, { lastProgressAt: at(1) })).toBeNull();
    expect(q(49, { lastProgressAt: at(1) })).toBe(1);
  });

  it('14 gün boyunca saatte bir koşan cron yalnız 3 hatırlatma üretir; 2. ve 3. için adres doğrulanmış olmalı', async () => {
    const s = await signup(at(-14));
    await flush(at(-14));
    expect(sent.map((m) => m.purpose)).toEqual(['account_welcome']);
    const run = async (from: number, to: number) => {
      for (let d = from; d < to; d++) for (const h of [0, 3]) {
        await cron(at(d, h));
        await flush(at(d, h));
        // Hatırlatma kurulum adımını hesaplarken satıra GERÇEK saatle dokunur; benzetilen saatte "ilerledi" sayılmasın
        await age(s, at(-14));
      }
    };
    await run(-14, -8);
    expect(await rows(s.tenantId, 'setup_reminder')).toHaveLength(1);
    await verify(s);
    await run(-8, 0);
    const got = await rows(s.tenantId, 'setup_reminder');
    expect(got.map((r) => r.dedupeKey).sort()).toEqual([1, 2, 3].map((i) => `setup:${s.tenantId}:${i}`));
    const times = got.map((r) => r.createdAt.getTime()).sort();
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(48 * HOUR);
    const reminder = sent.find((m) => m.purpose === 'setup_reminder')!;
    expect(reminder.to).toBe(s.email);
    expect(reminder.subject).toMatch(/^Kurulumda kalan \d adım$/);
    expect(reminder.text).toContain('KEP adresi');
  });

  it('gece üretmez; ilerleyen, yayında, engelli, demo ya da denemesi biten işletmeye gitmez', async () => {
    const t = at(0);
    const s = await signup(at(-2));
    await flush(at(-2));
    expect((await cron(new Date(t.getTime() + 11 * HOUR))).setupReminder).toBe(0); // 23:00
    expect((await cron(new Date(t.getTime() - 3 * HOUR))).setupReminder).toBe(0); // 09:00

    // 5 saat önce ilerledi: bu tur gitmez, 24 saat sessizlikten sonra gider
    await age(s, at(0, -5), at(-2));
    expect((await cron(t)).setupReminder).toBe(0);
    expect((await cron(at(1))).setupReminder).toBe(1);

    const cases: Partial<typeof tenants.$inferInsert>[] = [{ webLiveAt: t }, { lifecycleStage: 'suspended' }, { isDemo: true }, { trialEndsAt: at(-1) }];
    for (const set of cases) {
      const x = await signup(at(-3));
      await flush(at(-3));
      await setTenant(x.tenantId, set);
      await age(x, at(-3));
      await cron(t);
      expect(await rows(x.tenantId, 'setup_reminder'), JSON.stringify(set)).toHaveLength(0);
    }
  });

  it('kanal kapalıyken hatırlatma hakkı harcanmaz; kanal açılınca önce karşılama gider, hatırlatma ondan 24 saat sonra', async () => {
    closed = true;
    const s = await signup(at(-6));
    await flush(at(-6));
    for (let d = -5; d < -2; d++) await cron(at(d));
    expect(await rows(s.tenantId, 'setup_reminder')).toHaveLength(0);
    closed = false;
    await runEmailOutbox(deps(), at(-2));
    await flush(at(-2));
    expect(sent.map((m) => m.purpose)).toEqual(['account_welcome']);
    expect((await cron(at(-2, 1))).setupReminder).toBe(0);
    expect((await cron(at(-1, 1))).setupReminder).toBe(1);
  });

  it('durma koşulu GÖNDERİM anında da denetlenir: kuyruktayken yayına çıkan işletmeye gitmez', async () => {
    const s = await signup(at(-2));
    await flush(at(-2));
    await cron(at(0));
    await setTenant(s.tenantId, { webLiveAt: at(0) });
    await flush(at(0));
    expect((await rows(s.tenantId, 'setup_reminder'))[0]).toMatchObject({ status: 'skipped', lastErrorCode: 'not_needed' });
    expect(sent.filter((m) => m.purpose === 'setup_reminder')).toHaveLength(0);
  });

  it('tenant yalıtımı: iki işletmenin hatırlatması yalnız kendi sahibine, kendi eksikleriyle gider', async () => {
    const a = await signup(at(-2), 'Ada Lokanta');
    const b = await signup(at(-2), 'Bulut Döner');
    await createProduct(ctx.db, b.tenantId, { name: 'Döner', priceKurus: 10000 });
    await age(b, at(-2));
    await flush(at(-2));
    sent = [];
    await cron(at(0));
    await flush(at(0));
    const of = (s: Shop) => sent.filter((m) => m.to === s.email);
    expect(of(a)).toHaveLength(1);
    expect(of(b)).toHaveLength(1);
    // Adresler doğrulanmadı: işletme ve kişi adı (serbest metin) e-postaya basılmaz
    for (const s of [a, b]) for (const name of ['Ada Lokanta', 'Bulut Döner']) expect(of(s)[0]!.text).not.toContain(name);
    expect(of(a)[0]!.text).toContain('Menünüzü ve fiyatlarınızı ekleyin');
    expect(of(b)[0]!.text).not.toContain('Menünüzü ve fiyatlarınızı ekleyin');
  });
});

describe('yayın e-postası', () => {
  it('ilk yayında bir kez; menü ve QR bağlantısı işletmenin kendisinindir', async () => {
    const s = await signup(at(-1));
    await setTenant(s.tenantId, { webLiveAt: new Date() });
    const [t] = await ctx.db.select().from(tenants).where(eq(tenants.id, s.tenantId));
    const row = (await enqueueEmail(ctx.db, { purpose: 'store_published', tenantId: s.tenantId, dedupeKey: `published:${s.tenantId}` }))!;
    expect(await sendOutboxEmail(deps(), row.id)).toEqual({ status: 'sent' });
    expect(sent[0]!.text).toContain(`https://yemekgelsin.net/s/${t!.slug}`);
    expect(sent[0]!.text).toContain(`https://yemekgelsin.net/q/${t!.waCode}`);
    expect(await enqueueEmail(ctx.db, { purpose: 'store_published', tenantId: s.tenantId, dedupeKey: `published:${s.tenantId}` })).toBeNull();
    expect(await runOnboardingPublish(ctx.db, { log: silentLog, config })).toEqual([]);
  });
});

describe('deneme süresi e-postaları', () => {
  const only = async (s: Shop, purpose: EmailPurpose): Promise<EmailMessageRow[]> => rows(s.tenantId, purpose);

  it('bitişe 3 gün kala bir, bitince bir; tarih başına yinelenmez; uzatılınca yeni tarih için yeniden', async () => {
    const s = await signup(at(-20));
    const end = at(3);
    await setTenant(s.tenantId, { trialEndsAt: end, webLiveAt: at(-19) });
    expect((await cron(at(0, -1))).trialEnding).toBe(0);
    expect((await cron(at(0))).trialEnding).toBe(1);
    expect((await cron(at(1))).trialEnding).toBe(0);
    await flush(at(1));
    expect(sent.at(-1)).toMatchObject({ purpose: 'trial_ending', to: s.email });
    expect((await cron(at(3, 1))).trialEnded).toBe(1);
    expect((await cron(at(4))).trialEnded).toBe(0);
    // Deneme uzatıldı: gitmemiş "bitti" e-postası artık yanlıştır
    await setTenant(s.tenantId, { trialEndsAt: at(12) });
    await flush(at(4));
    expect((await only(s, 'trial_ended'))[0]).toMatchObject({ status: 'skipped', lastErrorCode: 'not_needed' });
    expect((await cron(at(9))).trialEnding).toBe(1);
  });

  it('ücretli pakete geçene ve demo işletmeye gitmez; kuyruktayken paket seçilirse atlanır', async () => {
    const paid = await signup(at(-12));
    await ctx.db.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.tenantId, paid.tenantId));
    const demo = await signup(at(-12));
    await setTenant(demo.tenantId, { isDemo: true });
    const late = await signup(at(-12));
    expect((await cron(at(0))).trialEnding).toBe(1);
    expect(await only(paid, 'trial_ending')).toHaveLength(0);
    await ctx.db.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.tenantId, late.tenantId));
    await flush(at(0));
    expect((await only(late, 'trial_ending'))[0]).toMatchObject({ status: 'skipped' });
  });

  it('salt-okunura düşünce aynı transaction\'da "sipariş alma durdu"; ikinci tur yinelemez', async () => {
    const s = await signup(at(-20));
    await setTenant(s.tenantId, { trialEndsAt: at(-4), webLiveAt: at(-19) });
    expect(await enforceTrialEnds(ctx.db, at(0))).toHaveLength(1);
    expect(await enforceTrialEnds(ctx.db, at(0))).toHaveLength(0);
    await flush(at(0));
    expect(sent.filter((m) => m.purpose === 'trial_paused')).toEqual([expect.objectContaining({ to: s.email, subject: 'Online sipariş alma durdu' })]);
  });

  it('yazılan duruş günü cron\'un gerçekten durdurduğu gündür (bandın dolmasından sonraki ilk 04:00)', () => {
    // 7 Ocak 12:30 + 3 gün = 10 Ocak 12:30 → 11 Ocak 04:00
    expect(trialStopsAt(new Date('2027-01-07T09:30:00Z')).toISOString()).toBe('2027-01-11T01:00:00.000Z');
    // 7 Ocak 02:00 + 3 gün = 10 Ocak 02:00 → aynı gün 04:00
    expect(trialStopsAt(new Date('2027-01-06T23:00:00Z')).toISOString()).toBe('2027-01-10T01:00:00.000Z');
  });
});
