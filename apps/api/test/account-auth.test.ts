// Otonom kabul — kayıt, parola, e-posta doğrulama (14 §12.2, §12.4, §12.5, §12.11; 00 §12a madde 12). Kanıtlananlar:
//   1. Kayıt parolasız tamamlanır; e-posta gitmese de parola ekranda belirlenir ve girilir (kimse kilitlenmez).
//   2. Ham bağlantı belirteci tabloda, iş yükünde, denetim kaydında ve GÜNLÜKTE yoktur; sormak onu tüketmez.
//   3. Kullanılmış, süresi dolmuş, iptal edilmiş, eski adresli, başka amaçlı belirteç reddedilir; yarışta biri kazanır.
//   4. "Parolamı unuttum" hesabın varlığını ne gövdeden, ne durumdan, ne süreden sızdırır.
//   5. Sıfırlama tüm oturumları kapatır, TOTP'yi atlatmaz; platform yöneticisine belirteç üretilmez/kullandırılmaz.

import type { EmailPurpose } from '@siparis/core';
import { accountTokens, auditLog, branches, emailMessages, jobs, legalAcceptances, sessions, tenants, users } from '@siparis/db';
import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { processDueJobs } from '../src/lib/jobs';
import { sha256Hex } from '../src/lib/tokens';
import { enqueueEmail, registerEmailRenderer, sendOutboxEmail } from '../src/services/account-email/index';
import { accountEmailLink, issueAccountToken, rawAccountToken } from '../src/services/auth/account-tokens';
import { SIGNUP_DAILY_PER_IP } from '../src/services/auth/signup-guard';
import { FORGOT_MIN_MS } from '../src/routes/account';
import { cookieFrom, createTestContext, expectError, testConfig, type TestContext } from './helpers';
import { silentLog } from './wa-helpers';

let ctx: TestContext;
let ipN = 1;
const ip = () => `10.120.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
const post = (url: string, body: unknown, opts: { cookie?: string; ip?: string } = {}) =>
  ctx.request({ method: 'POST', url: `/api/v1/auth${url}`, body, cookie: opts.cookie, headers: { 'x-forwarded-for': opts.ip ?? ip() } });

let phoneN = 1000000;
const signupBody = (over: Record<string, unknown> = {}) => ({
  businessName: 'Deneme Pide',
  ownerName: 'Ayşe Usta',
  phone: `0533 ${++phoneN}`.replace(/(\d{4}) (\d{3})(\d{4})/, '$1 $2 $3'),
  email: `k-${randomUUID().slice(0, 8)}@ornek.test`,
  city: 'Sivas',
  district: 'Zara',
  acceptTerms: true,
  acceptDpa: true,
  acceptProductPolicy: true,
  ...over,
});

async function signup(over: Record<string, unknown> = {}) {
  const body = signupBody(over);
  const res = await post('/signup', body);
  expect(res.statusCode, res.body).toBe(201);
  const j = res.json() as { user: { id: string }; tenant: { id: string; defaultBranchId: string }; account: Record<string, unknown> };
  return { cookie: cookieFrom(res), userId: j.user.id, tenantId: j.tenant.id, branchId: j.tenant.defaultBranchId, account: j.account, email: String(body.email).toLowerCase(), phone: body.phone };
}

/** Şablonların yerine: bağlantıyı gerçek yoldan (accountEmailLink) alır, "giden" bağlantıyı kaydeder. */
let outbox: { purpose: EmailPurpose; to: string; raw: string | null }[] = [];
const deps = () => ({ db: ctx.db, config: ctx.config, log: silentLog });
const drain = () => processDueJobs(deps());
const lastRaw = () => outbox.at(-1)!.raw!;
const userOf = async (id: string) => (await ctx.db.select().from(users).where(eq(users.id, id)))[0]!;
const tokensOf = (userId: string) => ctx.db.select().from(accountTokens).where(eq(accountTokens.userId, userId));
const me = (cookie: string) => ctx.request({ method: 'GET', url: '/api/v1/auth/me', cookie });
const inspect = async (token: string) => (await post('/token/inspect', { token })).json() as { valid: boolean; mode: string | null; emailMasked: string | null };

/** `buildApp` gerçek şablonları bağlar: her testten önce ve dosyanın açtığı ikinci uygulamadan sonra çağrılır. */
function bindTestRenderers(): void {
  for (const purpose of ['account_welcome', 'email_verify', 'password_reset'] as EmailPurpose[]) {
    registerEmailRenderer(purpose, async (c) => {
      const link = await accountEmailLink(c);
      if ('skip' in link) return link;
      outbox.push({ purpose, to: c.user.email!, raw: new URL(link.url).searchParams.get('t') });
      return { subject: purpose, text: link.url, html: `<a href="${link.url}">Aç</a>`, tokenId: link.tokenId };
    });
  }
  registerEmailRenderer('password_changed', (c) => {
    outbox.push({ purpose: 'password_changed', to: c.user.email!, raw: null });
    return { subject: 'x', text: 'x', html: 'x' };
  });
}

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  outbox = [];
  await ctx.db.delete(jobs);
  bindTestRenderers();
});

describe('kayıt (parolasız)', () => {
  it('hesap anında açılır; ilçe, beyan ve karşılama e-postası satırı yazılır; durum "gönderildi" demez', async () => {
    const s = await signup();
    expect(s.account).toEqual({ emailMasked: expect.stringMatching(/^k-\*\*\*@ornek\.test$/), emailVerified: false, hasPassword: false, welcomeEmail: 'pending', verificationRequired: false });
    const [b] = await ctx.db.select().from(branches).where(eq(branches.id, s.branchId));
    expect(b).toMatchObject({ city: 'Sivas', district: 'Zara' });
    const [t] = await ctx.db.select().from(tenants).where(eq(tenants.id, s.tenantId));
    expect(t).toMatchObject({ waMode: 'shared', lifecycleStage: 'trial', webLiveAt: null });
    const [log] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, s.tenantId), eq(auditLog.action, 'tenant.signup')));
    expect(log!.data).toMatchObject({ productPolicyAccepted: true });
    expect(await ctx.db.select().from(legalAcceptances).where(eq(legalAcceptances.tenantId, s.tenantId))).toHaveLength(3);
    const rows = await ctx.db.select().from(emailMessages).where(eq(emailMessages.userId, s.userId));
    expect(rows).toEqual([expect.objectContaining({ purpose: 'account_welcome', status: 'pending', tenantId: s.tenantId, dedupeKey: `welcome:${s.userId}` })]);
    // Parolasız hesaba hiçbir parolayla girilmez
    expectError(await post('/login', { login: s.email, password: 'herhangi-bir-sey' }), 401, 'invalid_credentials');
  });

  it('parola ekranda bir kez belirlenir; e-posta hiç gitmeden giriş çalışır', async () => {
    const s = await signup();
    // Panel bantları (14 §12.12): parolasız hesap ve henüz yayında olmayan sayfa /auth/me'den okunur
    expect((await me(s.cookie)).json()).toMatchObject({ hasPassword: false, tenant: { webLiveAt: null } });
    const res = await post('/password/first', { password: 'ekranda-belirledim' }, { cookie: s.cookie });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().account).toMatchObject({ hasPassword: true, welcomeEmail: 'pending' });
    expectError(await post('/password/first', { password: 'ikinci-parola-1' }, { cookie: s.cookie }), 409, 'password_already_set');
    expect((await post('/login', { login: s.email, password: 'ekranda-belirledim' })).statusCode).toBe(200);
    expect((await me(s.cookie)).json()).toMatchObject({ hasPassword: true });
  });

  it('eski istemci: parola verilirse yazılır', async () => {
    const s = await signup({ password: 'eski-istemci-1' });
    expect(s.account).toMatchObject({ hasPassword: true });
    expect((await post('/login', { login: s.email, password: 'eski-istemci-1' })).statusCode).toBe(200);
  });

  it('bal küpü, eksik beyan ve adda bağlantı → 400; hiçbir şey yazılmaz', async () => {
    const before = (await ctx.db.select({ id: users.id }).from(users)).length;
    const bad = [
      { website: 'http://spam.example' },
      { acceptProductPolicy: false },
      { acceptProductPolicy: undefined },
      { businessName: 'Kazandınız https://kotu.example' },
      { businessName: 'www.kotu.example' },
      { ownerName: 'ali@kotu.example' },
      { ownerName: 'Ali\r\nBcc: x' },
    ];
    for (const over of bad) expectError(await post('/signup', signupBody(over)), 400, 'validation_error');
    expect(await ctx.db.select({ id: users.id }).from(users)).toHaveLength(before);
  });

  it('aynı IP\'den (IPv6 /64) 24 saatte en çok 20 başarılı kayıt; başka IP etkilenmez', async () => {
    const day = ['2001:db8:1:2::1', '2001:db8:1:2:ffff::9'];
    await ctx.db.insert(auditLog).values(Array.from({ length: SIGNUP_DAILY_PER_IP }, (_, i) => ({ action: 'tenant.signup', ip: day[i % 2]! })));
    expectError(await post('/signup', signupBody(), { ip: '2001:db8:1:2:aaaa::5' }), 429, 'rate_limited');
    expect((await post('/signup', signupBody(), { ip: '2001:db8:1:3::5' })).statusCode).toBe(201);
    // 24 saatten eskiler sayılmaz
    await ctx.db.update(auditLog).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(auditLog.ip, day[0]!));
    expect((await post('/signup', signupBody(), { ip: '2001:db8:1:2:aaaa::6' })).statusCode).toBe(201);
  });
});

describe('karşılama bağlantısı', () => {
  it('ham belirteç hiçbir tabloda yok; sormak tüketmez; parola belirlenir, adres doğrulanır, TÜM oturumlar kapanır', async () => {
    const s = await signup();
    await drain();
    expect(outbox).toEqual([{ purpose: 'account_welcome', to: s.email, raw: expect.any(String) }]);
    const raw = lastRaw();
    const [tok] = await tokensOf(s.userId);
    expect(tok).toMatchObject({ purpose: 'set_password', tokenHash: sha256Hex(raw), usedAt: null, revokedAt: null });
    expect((tok!.expiresAt.getTime() - Date.now()) / 3600_000).toBeCloseTo(72, 0);
    const dump = JSON.stringify([
      await ctx.db.select().from(accountTokens),
      await ctx.db.select().from(emailMessages),
      await ctx.db.select().from(jobs),
      await ctx.db.select().from(auditLog),
    ]);
    expect(dump).not.toContain(raw);
    expect((await ctx.request({ method: 'GET', url: '/api/v1/panel/onboarding', cookie: s.cookie })).json().account).toMatchObject({ welcomeEmail: 'sent', verificationRequired: true });

    for (let i = 0; i < 3; i++) expect(await inspect(raw)).toMatchObject({ valid: true, mode: 'set_password', emailMasked: 'k-***@ornek.test' });
    // Parola belirleme bağlantısı "yalnız doğrula" ucunda harcanamaz
    expectError(await post('/email/verify', { token: raw }), 400, 'token_invalid');

    const res = await post('/password/complete', { token: raw, password: 'baglantiyla-1' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, signedIn: true });
    expect((await me(cookieFrom(res))).json()).toMatchObject({ user: { id: s.userId }, tenant: { id: s.tenantId } });
    expect((await me(s.cookie)).statusCode).toBe(401);
    expect((await userOf(s.userId)).emailVerifiedAt).toBeInstanceOf(Date);
    // İlk belirleme "parolanız değişti" e-postası üretmez
    await drain();
    expect(outbox.filter((o) => o.purpose === 'password_changed')).toHaveLength(0);
    // Yeniden kullanım
    expect(await inspect(raw)).toEqual({ valid: false, mode: null, emailMasked: null, expiresAt: null, otherMembers: [] });
    expectError(await post('/password/complete', { token: raw, password: 'yeniden-dene-1' }), 400, 'token_invalid');
  });

  it('parola ekranda belirlenince gönderilmiş bağlantı ölmez ama artık YALNIZ adresi doğrular', async () => {
    const s = await signup();
    await drain();
    const raw = lastRaw();
    await post('/password/first', { password: 'ekranda-belirledim' }, { cookie: s.cookie });
    expect(await inspect(raw)).toMatchObject({ valid: true, mode: 'verify_email' });
    expectError(await post('/password/complete', { token: raw, password: 'ele-gecirdim-1' }), 400, 'token_invalid');
    const v = await post('/email/verify', { token: raw });
    expect(v.statusCode, v.body).toBe(200);
    expect(v.cookies).toHaveLength(0);
    expect((await userOf(s.userId)).emailVerifiedAt).toBeInstanceOf(Date);
    expectError(await post('/email/verify', { token: raw }), 400, 'token_invalid');
    expect((await post('/login', { login: s.email, password: 'ekranda-belirledim' })).statusCode).toBe(200);
  });

  it('parola uygulama dışından yazılsa bile (belirteç dönüşmeden) bağlantı parolayı değiştiremez', async () => {
    const s = await signup();
    await drain();
    await ctx.db.update(users).set({ passwordHash: 'scrypt$dis$yol' }).where(eq(users.id, s.userId));
    expect(await inspect(lastRaw())).toMatchObject({ mode: 'verify_email' });
    expectError(await post('/password/complete', { token: lastRaw(), password: 'ele-gecirdim-1' }), 400, 'token_invalid');
  });

  it('e-posta gitmeden parola belirlendiyse karşılama e-postası doğrulama bağlantısı taşır', async () => {
    const s = await signup();
    await post('/password/first', { password: 'ekranda-belirledim' }, { cookie: s.cookie });
    await drain();
    expect(await inspect(lastRaw())).toMatchObject({ valid: true, mode: 'verify_email' });
  });

  it('süresi dolmuş ve kurcalanmış belirteç reddedilir', async () => {
    const s = await signup();
    await drain();
    const raw = lastRaw();
    expect(await inspect(`${raw.slice(0, -2)}xx`)).toMatchObject({ valid: false });
    await ctx.db.update(accountTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(accountTokens.userId, s.userId));
    expect(await inspect(raw)).toMatchObject({ valid: false });
    expectError(await post('/password/complete', { token: raw, password: 'gec-kaldim-12' }), 400, 'token_invalid');
    expect((await userOf(s.userId)).passwordHash).toBeNull();
  });

  it('aynı belirteçle eşzamanlı istekten yalnız biri kazanır', async () => {
    const s = await signup();
    await drain();
    const raw = lastRaw();
    const all = await Promise.all(['yaris-parola-1', 'yaris-parola-2', 'yaris-parola-3'].map((password) => post('/password/complete', { token: raw, password })));
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 400, 400]);
    const winner = ['yaris-parola-1', 'yaris-parola-2', 'yaris-parola-3'][all.findIndex((r) => r.statusCode === 200)]!;
    expect((await post('/login', { login: s.email, password: winner })).statusCode).toBe(200);
  });

  it('yeniden denenen e-posta AYNI bağlantıyı taşır; SESSION_SECRET değiştiyse yenisi üretilir', async () => {
    const s = await signup();
    await drain();
    const first = lastRaw();
    const [row] = await ctx.db.select().from(emailMessages).where(eq(emailMessages.userId, s.userId));
    // Yanıtı kaybolan gönderim: satır yeniden bekliyor, belirteci duruyor
    const again = () => ctx.db.update(emailMessages).set({ status: 'pending', nextAttemptAt: new Date(0) }).where(eq(emailMessages.id, row!.id));
    await again();
    await sendOutboxEmail(deps(), row!.id);
    expect(lastRaw()).toBe(first);
    await again();
    const rotated = { ...ctx.config, SESSION_SECRET: 'bambaska-bir-oturum-sirri-0123456789' };
    await sendOutboxEmail({ ...deps(), config: rotated }, row!.id);
    expect(lastRaw()).not.toBe(first);
    expect(await tokensOf(s.userId)).toHaveLength(2);
    expect((await tokensOf(s.userId)).filter((t) => !t.revokedAt)).toHaveLength(1);
  });
});

describe('POST /auth/password/forgot', () => {
  it('var olan, olmayan, kapalı, yönetici ve yalnız kurye hesapta AYNI yanıt; yalnız gerçek hesaba bağlantı', async () => {
    const real = await ctx.createTenantWithOwner();
    const closed = await ctx.createTenantWithOwner();
    await ctx.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, closed.owner.id));
    const admin = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_owner' });
    await ctx.addMember(real.tenantId, admin.id, 'manager');
    const courier = (await ctx.createStaff(real.tenantId, 'courier')).user;
    const lonely = await ctx.createUser();

    const answers: { status: number; body: string; ms: number }[] = [];
    for (const email of [real.owner.email.toUpperCase(), 'hic-yok@ornek.test', closed.owner.email, admin.email, courier.email, lonely.email]) {
      const t0 = Date.now();
      const res = await post('/password/forgot', { email });
      answers.push({ status: res.statusCode, body: res.body, ms: Date.now() - t0 });
    }
    expect(new Set(answers.map((a) => `${a.status} ${a.body}`))).toEqual(new Set(['200 {"ok":true,"emailChannel":"ready"}']));
    for (const a of answers) expect(a.ms).toBeGreaterThanOrEqual(FORGOT_MIN_MS - 5);

    const tokens = await ctx.db.select().from(accountTokens).where(eq(accountTokens.purpose, 'reset_password'));
    expect(tokens.map((t) => t.userId)).toEqual([real.owner.id]);
    await drain();
    expect(outbox).toEqual([{ purpose: 'password_reset', to: real.owner.email, raw: expect.any(String) }]);
  });

  it('sıfırlama: parola değişir, bütün oturumlar kapanır, bildirim gider, eski bağlantı ve ikinci kullanım ölür', async () => {
    const t = await ctx.createTenantWithOwner();
    const second = await ctx.sessionCookie(t.owner.id, { tenantId: t.tenantId });
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    const old = lastRaw();
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    const raw = lastRaw();
    expect(raw).not.toBe(old);
    expectError(await post('/password/complete', { token: old, password: 'eski-baglanti-1' }), 400, 'token_invalid');

    const [tok] = await ctx.db.select().from(accountTokens).where(and(eq(accountTokens.userId, t.owner.id), isNull(accountTokens.revokedAt)));
    expect((tok!.expiresAt.getTime() - Date.now()) / 60_000).toBeCloseTo(60, 0);
    const res = await post('/password/complete', { token: raw, password: 'yepyeni-parola-1' });
    expect(res.json()).toEqual({ ok: true, signedIn: true });
    for (const c of [t.ownerCookie, second]) expect((await me(c)).statusCode).toBe(401);
    expectError(await post('/login', { login: t.owner.email, password: t.owner.password }), 401, 'invalid_credentials');
    expect((await post('/login', { login: t.owner.email, password: 'yepyeni-parola-1' })).statusCode).toBe(200);
    expectError(await post('/password/complete', { token: raw, password: 'bir-daha-olmaz-1' }), 400, 'token_invalid');
    await drain();
    expect(outbox.at(-1)).toMatchObject({ purpose: 'password_changed', to: t.owner.email });
    const logs = await ctx.db.select().from(auditLog).where(and(eq(auditLog.entityId, t.owner.id), eq(auditLog.action, 'auth.password_reset')));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ tenantId: t.tenantId, data: { via: 'email_link', sessionsEnded: 2 } });
  });

  it('TOTP açık hesapta sıfırlama oturum AÇMAZ (ikinci adım atlatılamaz)', async () => {
    const t = await ctx.createTenantWithOwner();
    await ctx.db.update(users).set({ totpEnabledAt: new Date(), totpSecretEnc: 'sifreli' }).where(eq(users.id, t.owner.id));
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    const res = await post('/password/complete', { token: lastRaw(), password: 'yepyeni-parola-1' });
    expect(res.json()).toEqual({ ok: true, signedIn: false });
    expect(res.cookies).toHaveLength(0);
    expectError(await post('/login', { login: t.owner.email, password: 'yepyeni-parola-1' }), 401, 'totp_required');
  });

  it('platform yöneticisine belirteç üretilemez; sonradan yönetici olan hesabın belirteci kullanılamaz', async () => {
    const admin = await ctx.createUser({ isPlatformAdmin: true });
    await expect(ctx.db.transaction((tx) => issueAccountToken(tx, ctx.config, { userId: admin.id, purpose: 'reset_password', now: new Date() }))).rejects.toThrow();
    const t = await ctx.createTenantWithOwner();
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    await ctx.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, t.owner.id));
    expect(await inspect(lastRaw())).toMatchObject({ valid: false });
    expectError(await post('/password/complete', { token: lastRaw(), password: 'yonetici-oldum-1' }), 400, 'token_invalid');
  });

  it('sınırlar: IP başına saatte 5 → 429; adres başına saatte 3 → yanıt aynı ama e-posta gitmez', async () => {
    const t = await ctx.createTenantWithOwner();
    const from = ip();
    for (let i = 0; i < 5; i++) expect((await post('/password/forgot', { email: `yok${i}@ornek.test` }, { ip: from })).statusCode).toBe(200);
    expectError(await post('/password/forgot', { email: 'yok9@ornek.test' }, { ip: from }), 429, 'rate_limited');

    const bodies = [];
    for (let i = 0; i < 4; i++) bodies.push((await post('/password/forgot', { email: t.owner.email })).body);
    expect(new Set(bodies).size).toBe(1);
    const tokens = await tokensOf(t.owner.id);
    expect(tokens).toHaveLength(3);
    // Dördüncü istek elindeki geçerli bağlantıyı da öldürmez
    expect(tokens.filter((x) => !x.revokedAt)).toHaveLength(1);
  });

  it('başka e-postaların tavanı doluyken sıfırlama yine gider', async () => {
    const t = await ctx.createTenantWithOwner();
    for (let i = 0; i < 12; i++) await enqueueEmail(ctx.db, { purpose: 'ops_test', userId: t.owner.id, dedupeKey: `tavan:${t.owner.id}:${i}` });
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    expect(await inspect(lastRaw())).toMatchObject({ valid: true, mode: 'reset_password' });
  });

  it('sıfırlama sınırı doluyken (günde 5, sonra saatte 1) istek eldeki geçerli bağlantıyı öldürmez', async () => {
    const t = await ctx.createTenantWithOwner();
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    const raw = lastRaw();
    for (let i = 0; i < 4; i++) await enqueueEmail(ctx.db, { purpose: 'password_reset', userId: t.owner.id, dedupeKey: `pwreset:dolu:${t.owner.id}:${i}` });
    await post('/password/forgot', { email: t.owner.email });
    expect(await inspect(raw)).toMatchObject({ valid: true, mode: 'reset_password' });
  });

  it('adres değişirse eski adrese giden bağlantı geçersizdir', async () => {
    const t = await ctx.createTenantWithOwner();
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    await ctx.db.update(users).set({ email: `yeni-${randomUUID().slice(0, 6)}@ornek.test` }).where(eq(users.id, t.owner.id));
    expect(await inspect(lastRaw())).toMatchObject({ valid: false });
  });

  it('kanal kapalıyken not_ready, hiç gönderim denenmemişken unknown (hesaptan bağımsız) ve yine hiçbir şey sızmaz', async () => {
    const closed = await buildApp({ config: { ...ctx.config, NODE_ENV: 'production', DEPLOY_ENV: 'production', DEV_TOOLS: false } as never, db: ctx.handle, logger: false });
    try {
      const t = await ctx.createTenantWithOwner();
      const ask = (email: string) => closed.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', headers: { 'x-forwarded-for': ip() }, payload: { email } });
      const [a, b] = [await ask(t.owner.email), await ask('hic-yok@ornek.test')];
      expect(a.json()).toEqual({ ok: true, emailChannel: 'not_ready' });
      expect(b.body).toBe(a.body);
    } finally {
      await closed.close();
    }
    await ctx.db.delete(emailMessages);
    const fresh = await buildApp({ config: { ...ctx.config, EMAIL_PROVIDER: 'cloudflare' } as never, db: ctx.handle, logger: false });
    try {
      const r = await fresh.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', headers: { 'x-forwarded-for': ip() }, payload: { email: 'hic-yok@ornek.test' } });
      expect(r.json()).toEqual({ ok: true, emailChannel: 'unknown' });
    } finally {
      await fresh.close();
    }
  });
});

describe('e-posta yeniden gönderme ve adres düzeltme', () => {
  it('bekleyen e-posta varken ikincisi üretilmez; gittikten sonra yenisi üretilir ve eski bağlantı ölür; saatte 3', async () => {
    const s = await signup();
    const count = async () => (await ctx.db.select().from(emailMessages).where(eq(emailMessages.userId, s.userId))).length;
    expect((await post('/email/resend', undefined, { cookie: s.cookie })).statusCode).toBe(200);
    expect(await count()).toBe(1);
    await drain();
    const first = lastRaw();
    for (let i = 0; i < 3; i++) {
      const r = await post('/email/resend', undefined, { cookie: s.cookie });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().account).toMatchObject({ welcomeEmail: 'pending' });
      await drain();
    }
    expect(outbox.at(-1)!.purpose).toBe('account_welcome');
    expect(await inspect(first)).toMatchObject({ valid: false });
    expect(await inspect(lastRaw())).toMatchObject({ valid: true });
    expectError(await post('/email/resend', undefined, { cookie: s.cookie }), 429, 'rate_limited');
  });

  it('yanlış adres düzeltilir: künye e-postası birlikte değişir, bağlantı yeni adrese gider, eskisi ölür', async () => {
    const s = await signup();
    await drain();
    const old = lastRaw();
    const fixed = `dogru-${randomUUID().slice(0, 6)}@ornek.test`;
    const res = await ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie: s.cookie, body: { email: fixed.toUpperCase() } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().account).toMatchObject({ emailMasked: 'do***@ornek.test', welcomeEmail: 'pending' });
    expect((await ctx.db.select().from(tenants).where(eq(tenants.id, s.tenantId)))[0]!.email).toBe(fixed);
    expect(await inspect(old)).toMatchObject({ valid: false });
    await drain();
    expect(outbox.at(-1)).toMatchObject({ to: fixed });
    expect(JSON.stringify(await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.email_changed')))).not.toContain(fixed);

    // Başkasının adresi alınamaz; doğrulandıktan sonra buradan değişmez
    const other = await signup();
    expectError(await ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie: s.cookie, body: { email: other.email } }), 409, 'email_taken');
    const done = await post('/password/complete', { token: lastRaw(), password: 'dogru-adres-1' });
    const cookie = cookieFrom(done);
    expectError(await ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie, body: { email: 'baska@ornek.test' } }), 409, 'email_verified');
    expectError(await post('/email/resend', undefined, { cookie }), 409, 'email_verified');
  });

  it('günde en çok 3 adres değişimi', async () => {
    const s = await signup();
    const change = (i: number) => ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie: s.cookie, body: { email: `d${i}-${s.userId.slice(0, 6)}@ornek.test` } });
    for (let i = 0; i < 3; i++) expect((await change(i)).statusCode).toBe(200);
    expectError(await change(4), 429, 'rate_limited');
  });

  it('personel (sahip değil) bağlantı e-postası isteyemez, adres değiştiremez; künyeye dokunulmaz', async () => {
    const t = await ctx.createTenantWithOwner();
    const m = await ctx.createStaff(t.tenantId, 'manager');
    await ctx.db.update(tenants).set({ email: m.user.email }).where(eq(tenants.id, t.tenantId));
    expect((await post('/email/resend', undefined, { cookie: m.cookie })).statusCode).toBe(403);
    const res = await ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie: m.cookie, body: { email: `p-${randomUUID().slice(0, 6)}@ornek.test` } });
    expect(res.statusCode, res.body).toBe(403);
    expect((await ctx.db.select().from(tenants).where(eq(tenants.id, t.tenantId)))[0]!.email).toBe(m.user.email);
    expect(await ctx.db.select().from(emailMessages).where(eq(emailMessages.userId, m.user.id))).toHaveLength(0);
  });

  it('adres yoklama: "bu e-posta kayıtlı" yanıtı saatte 5 denemede kapanır', async () => {
    const [s, other] = [await signup(), await signup()];
    const probe = () => ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie: s.cookie, body: { email: other.email }, headers: { 'x-forwarded-for': ip() } });
    for (let i = 0; i < 5; i++) expectError(await probe(), 409, 'email_taken');
    expectError(await probe(), 429, 'rate_limited');
  });

  it('destek görünümü, kurye ve platform yöneticisi oturumu hesap uçlarını kullanamaz; oturumsuz 401', async () => {
    const t = await ctx.createTenantWithOwner();
    const courier = await ctx.createStaff(t.tenantId, 'courier');
    const support = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_admin' });
    const cookies = [courier.cookie, await ctx.sessionCookie(support.id, { kind: 'impersonation', tenantId: t.tenantId }), await ctx.sessionCookie(support.id)];
    for (const cookie of cookies) {
      expect((await post('/email/resend', undefined, { cookie })).statusCode).toBe(403);
      expect((await ctx.request({ method: 'PATCH', url: '/api/v1/auth/email', cookie, body: { email: 'z@ornek.test' } })).statusCode).toBe(403);
    }
    // Parolasız kurye, kurye oturumuyla kendine parola yazıp kişisel oturuma yükselemez
    await ctx.db.update(users).set({ passwordHash: null }).where(eq(users.id, courier.user.id));
    expect((await post('/password/first', { password: 'kurye-parolasi-1' }, { cookie: courier.cookie })).statusCode).toBe(403);
    expect((await post('/password/first', { password: 'oturumsuz-1234' })).statusCode).toBe(401);
  });
});

describe('hesabı adresin sahibinden önce bir başkası açtıysa (14 §12.4)', () => {
  /** Saldırgan hesabı kurbanın adresiyle açar, içine kendini sahip olarak ekler; kurban bağlantıyla parola belirler. */
  async function hijacked() {
    const s = await signup({ password: 'saldirganin-parolasi' });
    const intruder = await ctx.createStaff(s.tenantId, 'owner');
    const courier = await ctx.createStaff(s.tenantId, 'courier');
    await post('/password/forgot', { email: s.email });
    await drain();
    return { s, intruder, courier, raw: outbox.find((o) => o.purpose === 'password_reset' && o.to === s.email)!.raw! };
  }

  it('öteki üyeler listelenir ve seçim istenir; "kapat" onların oturumunu ve üyeliğini kapatır, başka işletmeye dokunmaz', async () => {
    const { s, intruder, courier, raw } = await hijacked();
    // Aynı kişi başka bir işletmede de üye: oradaki erişimi ve oturumu etkilenmez
    const elsewhere = await ctx.createTenantWithOwner();
    await ctx.addMember(elsewhere.tenantId, intruder.user.id, 'manager');
    const elsewhereCookie = await ctx.sessionCookie(intruder.user.id, { tenantId: elsewhere.tenantId });

    expect(await inspect(raw)).toMatchObject({
      valid: true,
      mode: 'reset_password',
      otherMembers: [
        { name: intruder.user.name, role: 'owner' },
        { name: courier.user.name, role: 'courier' },
      ],
    });
    expectError(await post('/password/complete', { token: raw, password: 'gercek-sahip-1' }), 409, 'access_review_required');
    // Reddedilen istek bağlantıyı tüketmez ve hiçbir şey değiştirmez
    expect((await me(intruder.cookie)).statusCode).toBe(200);
    const done = await post('/password/complete', { token: raw, password: 'gercek-sahip-1', otherMembers: 'remove' });
    expect(done.json()).toEqual({ ok: true, signedIn: true });

    for (const c of [s.cookie, intruder.cookie, courier.cookie]) expect((await me(c)).statusCode).toBe(401);
    expect((await me(elsewhereCookie)).json()).toMatchObject({ role: 'manager', tenant: { id: elsewhere.tenantId } });
    const staff = await ctx.request({ method: 'GET', url: '/api/v1/panel/staff', cookie: cookieFrom(done) });
    expect(staff.json().items.map((i: { userId: string; disabled: boolean }) => [i.userId, i.disabled])).toEqual([
      [s.userId, false],
      [intruder.user.id, true],
      [courier.user.id, true],
    ]);
    const log = await ctx.db.select().from(auditLog).where(and(eq(auditLog.tenantId, s.tenantId), eq(auditLog.action, 'staff.update')));
    expect(log.map((l) => l.entityId).sort()).toEqual([intruder.user.id, courier.user.id].sort());
  });

  it('"kalsın" seçilirse üyeler durur; adresi doğrulanmış hesapta ve tek kişilik hesapta soru sorulmaz', async () => {
    const { s, intruder, raw } = await hijacked();
    expect((await post('/password/complete', { token: raw, password: 'gercek-sahip-2', otherMembers: 'keep' })).statusCode).toBe(200);
    expect((await me(intruder.cookie)).statusCode).toBe(200);
    await post('/password/forgot', { email: s.email });
    await drain();
    expect(await inspect(lastRaw())).toMatchObject({ valid: true, otherMembers: [] });

    const lone = await signup();
    await drain();
    const own = outbox.find((o) => o.to === lone.email)!.raw!;
    expect(await inspect(own)).toMatchObject({ otherMembers: [] });
    expect((await post('/password/complete', { token: own, password: 'tek-kisilik-1' })).statusCode).toBe(200);
  });
});

describe('var olan parola yollarıyla uyum', () => {
  it('admin sıfırlaması ve personel ekranı bekleyen sıfırlama bağlantısını öldürür', async () => {
    const admin = await ctx.createUser({ isPlatformAdmin: true, platformRole: 'platform_owner' });
    const adminCookie = await ctx.sessionCookie(admin.id);
    const t = await ctx.createTenantWithOwner();
    await post('/password/forgot', { email: t.owner.email });
    await drain();
    const raw = lastRaw();
    const reset = await ctx.request({
      method: 'POST',
      url: `/api/v1/admin/tenants/${t.tenantId}/members/${t.owner.id}/reset-password`,
      cookie: adminCookie,
      body: { reason: 'E-postasına erişemiyor, kayıtlı telefondan arandı' },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    expect(await inspect(raw)).toMatchObject({ valid: false });
    await drain();
    expect(outbox.at(-1)).toMatchObject({ purpose: 'password_changed', to: t.owner.email });

    const m = await ctx.createStaff(t.tenantId, 'manager');
    await post('/password/forgot', { email: m.user.email });
    await drain();
    const staffRaw = lastRaw();
    const owner = await ctx.sessionCookie(t.owner.id, { tenantId: t.tenantId });
    const patch = await ctx.request({ method: 'PATCH', url: `/api/v1/panel/staff/${m.user.id}`, cookie: owner, body: { password: 'sahibin-verdigi-1' } });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(await inspect(staffRaw)).toMatchObject({ valid: false });
  });
});

describe('tenant yalıtımı ve günlük', () => {
  it('bir hesabın belirteci yalnız kendi hesabını etkiler', async () => {
    const [a, b] = [await signup(), await signup()];
    await drain();
    const rawA = outbox.find((o) => o.to === a.email)!.raw!;
    // B'nin oturumu açıkken A'nın bağlantısı: A'nın parolası yazılır, B'ye dokunulmaz, tarayıcı A'ya geçer
    const res = await post('/password/complete', { token: rawA, password: 'a-nin-parolasi' }, { cookie: b.cookie });
    expect((await me(cookieFrom(res))).json()).toMatchObject({ user: { id: a.userId }, tenant: { id: a.tenantId } });
    const ub = await userOf(b.userId);
    expect(ub).toMatchObject({ passwordHash: null, emailVerifiedAt: null });
    // Her sahip yalnız kendi hesap durumunu görür
    const obA = await ctx.request({ method: 'GET', url: '/api/v1/panel/onboarding', cookie: cookieFrom(res) });
    expect(obA.json().account).toMatchObject({ hasPassword: true, emailVerified: true });
    expect(await ctx.db.select().from(sessions).where(eq(sessions.userId, a.userId))).toHaveLength(1);
  });

  it('günlükte ham belirteç, parola ve açık adres yok', async () => {
    let logs = '';
    const logStream = new Writable({ write: (c, _e, cb) => ((logs += String(c)), cb()) });
    const app = await buildApp({ config: testConfig({ LOG_LEVEL: 'debug' }), db: ctx.handle, logStream });
    bindTestRenderers();
    try {
      const s = await signup();
      await drain();
      const raw = lastRaw();
      const call = (url: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/v1/auth${url}`, headers: { 'x-forwarded-for': ip() }, payload });
      await call('/token/inspect', { token: raw });
      expect((await call('/password/complete', { token: raw, password: 'gunluge-dusmesin-1' })).statusCode).toBe(200);
      await call('/password/forgot', { email: s.email });
      await call('/email/verify', { token: raw });
      expect(logs).toContain('/api/v1/auth/password/complete');
      for (const secret of [raw, 'gunluge-dusmesin-1', s.email, rawAccountToken(ctx.config, (await tokensOf(s.userId)).at(-1)!.id)]) expect(logs).not.toContain(secret);
    } finally {
      await app.close();
    }
  });
});
