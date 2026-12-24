// Netgsm açıkken uçtan uca (sahte Netgsm HTTP): vitrin siparişi → SMS kodu → sipariş `new` → onay SMS'i → iletim raporu;
// SMS'in kapandığı hallerde müşteri yanıltılmaz; telefon doğrulama servisi; admin "SMS kurulumu".

import { auditLog, featureFlags, jobs, orders, otpVerifications, phoneVerifications, smsMessages, smsProviderAccounts, tenants, users } from '@siparis/db';
import { and, eq, like, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetAlertCooldown } from '../src/lib/alert';
import { runRetention } from '../src/jobs/system/index';
import { confirmPhoneVerification, consumePhoneVerification, isPhoneVerificationAvailable, startPhoneVerification } from '../src/services/auth/phone-verification';
import { checkSmsAccount, syncSmsReports } from '../src/services/messaging/sms-reports';
import { OTP_PLATFORM_PER_HOUR, OTP_TENANT_PER_HOUR } from '../src/services/orders/otp-limits';
import { smsUsageThisMonth } from '../src/sms/index';
import { setHttpFetch } from '../src/wa/http';
import { createPlatformUsers, type PlatformUsers } from './admin-helpers';
import { createTestContext, expectError, testConfig, type TestContext } from './helpers';
import { API_KEY, apiError, authError, FakeNetgsm, HEADER, json, netError } from './netgsm-helpers';
import { createHookedOrder, freshIp, orderBody, placeOrder, setupStore, type StoreFixture } from './orders-helpers';
import { runJobs, silentLog } from './wa-helpers';

let ctx: TestContext;
let s: StoreFixture;
let net: FakeNetgsm;
let p: PlatformUsers;

beforeAll(async () => {
  ctx = await createTestContext({ config: testConfig({ SMS_PROVIDER: 'netgsm', NETGSM_API_KEY: API_KEY, NETGSM_HEADER: HEADER }) });
  // WhatsApp'ı olmayan işletme: Akış B yalnız SMS ile doğrulanır
  s = await setupStore(ctx, { wa: 'none' });
  await ctx.db.update(tenants).set({ name: 'Bozok Pide ve Kebap Salonu' }).where(eq(tenants.id, s.tenantId));
  p = await createPlatformUsers(ctx);
});
afterAll(async () => {
  setHttpFetch(null);
  await ctx.close();
});
beforeEach(async () => {
  net = new FakeNetgsm().install();
  resetAlertCooldown();
  await ctx.db.delete(smsProviderAccounts);
  await ctx.db.delete(phoneVerifications);
});

const deps = () => ({ db: ctx.db, config: ctx.config, log: silentLog });
const requestCode = (orderId: string, phone: string) =>
  ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-otp`, body: { phone }, headers: { 'x-forwarded-for': freshIp() } });
const textOf = (c: { body: Record<string, unknown> | null }) => (c.body!.messages as { text: string }[])[0]!.text;
const lastText = () => textOf(net.of('/send').at(-1)!);
/** Normal SMS olarak giden doğrulama kodları */
const codeSends = () => net.of('/send').filter((c) => /dogrulama kodunuz/.test(textOf(c)));
/** Kod isteme ucundan geçen her test normal SMS'tedir: OTP hizmetine hiç istek gitmemeli */
afterEach(() => expect(net.of('/send/otp')).toHaveLength(0));
const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)![1]!;

describe('Akış B — SMS doğrulaması siparişi tamamlar', () => {
  it('kod normal SMS olarak gider (ASCII, tek SMS, işletme adıyla), doğru kod siparişi `new` yapar, onay SMS\'i gider; ikisi de "iletildi" olur', async () => {
    const body = orderBody(s);
    const res = await placeOrder(ctx, s.slug, body);
    expect(res.statusCode, res.body).toBe(200);
    const { orderId, verification, trackingUrl } = res.json();
    expect(verification).toMatchObject({ required: true, method: 'sms_otp', smsAvailable: true });

    const otp = await requestCode(orderId, String(body.customerPhone));
    expect(otp.statusCode, otp.body).toBe(200);
    expect(await runJobs(ctx, ['sms.send'])).toBe(1);
    expect(net.of('/send')[0]!.body).toMatchObject({ encoding: 'DEFAULT', iysFilter: 'NONE' });
    const text = lastText();
    expect(text).toMatch(/^Bozok Pide ve Kebap Salonu siparis dogrulama kodunuz: \d{6}\. 5 dakika gecerlidir, kimseyle paylasmayin\.$/);

    const wrong = await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-verify`, body: { code: codeIn(text) === '000000' ? '111111' : '000000' } });
    expect(wrong.statusCode).toBe(422);
    const ok = await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-verify`, body: { code: codeIn(text) } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, status: 'new' });
    const [o] = await ctx.db.select().from(orders).where(eq(orders.id, orderId));
    expect(o).toMatchObject({ status: 'new', verificationMethod: 'sms_otp', statusNotifyChannel: 'sms' });

    const accept = await ctx.request({ method: 'POST', url: `/api/v1/panel/orders/${orderId}/accept`, cookie: s.ownerCookie, body: { etaMinutes: 30 } });
    expect(accept.statusCode, accept.body).toBe(200);
    await runJobs(ctx, ['order.notify_customer', 'order.received_debounced', 'sms.send']);
    const status = lastText();
    expect(status).toContain('Bozok Pide');
    expect(status).toContain(`#${o!.number} numaralı siparişiniz onaylandı`);
    expect(status).toContain(trackingUrl);
    expect(net.of('/send')).toHaveLength(2);

    const rows = await ctx.db.select().from(smsMessages).where(eq(smsMessages.orderId, orderId));
    expect(rows.map((r) => [r.purpose, r.status, r.countsTowardQuota]).sort()).toEqual([['otp', 'sent', true], ['status', 'sent', true]]);
    expect(await smsUsageThisMonth(ctx.db, s.tenantId)).toBe(2);

    // İletim raporu
    net.on('/report', json(200, { count: 2, page: 0, reports: rows.map((r) => ({ jobId: r.providerMessageId, status: 'DELIVERED', deliveredAt: '2026-12-23T12:00:00+03:00', failReason: null, referenceId: r.id })) }));
    await syncSmsReports(deps(), new Date(Date.now() + 10 * 60_000));
    const after = await ctx.db.select().from(smsMessages).where(eq(smsMessages.orderId, orderId));
    expect(after.map((r) => r.status)).toEqual(['delivered', 'delivered']);
  });

  it('5. dakika işletme alarmı Netgsm bilgilendirme kanalından işletme sahibine gider', async () => {
    const o = await createHookedOrder(ctx, s);
    const { runAlarmStep } = await import('../src/jobs/order/index');
    await runAlarmStep(ctx.db, { orderId: o.id, tenantId: s.tenantId, step: 4 } as never, ctx.config);
    await runJobs(ctx, ['sms.send']);
    expect(lastText()).toMatch(new RegExp(`^Yemek Gelsin: Bozok Pide.* #${o.number} numaralı sipariş`));
    expect(net.of('/send')[0]!.body).toMatchObject({ iysFilter: 'NONE' });
  });

  it('Netgsm hesabı kodu reddederse vitrin SMS\'i teklif etmeyi bırakır; sorun giderilince yeniden açılır', async () => {
    const place = async () => (await placeOrder(ctx, s.slug, orderBody(s))).json() as { orderId: string; verification: { smsAvailable: boolean; method?: string } };
    const first = await place();
    const phone = '0532 700 10 01';
    net.on('/send', apiError(422, 'INSUFFICIENT_CREDIT'));
    expect((await requestCode(first.orderId, phone)).statusCode).toBe(200);
    await runJobs(ctx, ['sms.send']);
    // Aynı müşteri yeniden isterse artık açık bir yanıt alır, ikinci siparişte SMS hiç önerilmez
    expectError(await requestCode(first.orderId, phone), 409, 'sms_unavailable');
    expect((await place()).verification).toMatchObject({ required: true, smsAvailable: false });
    // Yönetici hesabı denetler (başlık + bakiye tamam) → kanal yeniden açılır
    expect((await ctx.request({ method: 'POST', url: '/api/v1/admin/sms/setup/check', cookie: p.platform_owner.cookie })).statusCode).toBe(200);
    expect((await place()).verification).toMatchObject({ method: 'sms_otp', smsAvailable: true });
  });

  it('SMS gönderim izni kapalı (403): hesap denetimi göremez, engeli kaldırmaz; başarılı test kodu kaldırır', async () => {
    const place = async () => (await placeOrder(ctx, s.slug, orderBody(s))).json() as { orderId: string; verification: { smsAvailable: boolean } };
    const o = await place();
    net.on('/send', apiError(403, 'FORBIDDEN', 'account is not activated for this operation'));
    await requestCode(o.orderId, '0532 700 10 02');
    await runJobs(ctx, ['sms.send']);
    const admin = (path: string, body = {}) => ctx.request({ method: 'POST', url: `/api/v1/admin/sms/setup${path}`, cookie: p.platform_owner.cookie, body });
    expect((await admin('/check')).statusCode).toBe(200);
    expect((await place()).verification.smsAvailable).toBe(false);
    const st = await ctx.request({ method: 'GET', url: '/api/v1/admin/sms/setup', cookie: p.platform_owner.cookie });
    expect(st.json().problems.join()).toContain('Bana test kodu gönder');
    expect((await admin('/test-otp', { phone: '0533 111 22 55' })).statusCode).toBe(200);
    expect((await place()).verification.smsAvailable).toBe(true);
  });

  it('erişim reddi bilinirken müşteriye SMS teklif edilmez (hiç kod yanmadan)', async () => {
    net.on('refresh', authError(403, 'country_not_allowed'));
    await checkSmsAccount(deps());
    const r = (await placeOrder(ctx, s.slug, orderBody(s))).json();
    expect(r.verification.smsAvailable).toBe(false);
    expectError(await requestCode(r.orderId, '0532 700 10 03'), 409, 'sms_unavailable');
    expect(net.of('/send')).toHaveLength(0);
  });

  it('yeni kod istendiyse yeniden denenen eski kod GİTMEZ: müşteri tek (geçerli) kod alır; kayıtta kod maskelidir', async () => {
    const { orderId } = (await placeOrder(ctx, s.slug, orderBody(s))).json();
    const phone = '0532 700 10 04';
    net.on('/send', netError('ENOTFOUND'));
    await requestCode(orderId, phone);
    await expect(runJobs(ctx, ['sms.send'])).rejects.toMatchObject({ outcome: 'retryable' }); // iş yeniden denenecek
    await ctx.db.update(otpVerifications).set({ createdAt: sql`${otpVerifications.createdAt} - interval '61 seconds'` }).where(eq(otpVerifications.orderId, orderId));
    expect((await requestCode(orderId, phone)).statusCode).toBe(200);
    await ctx.db.update(jobs).set({ runAt: new Date(Date.now() - 1000) }).where(and(eq(jobs.type, 'sms.send'), eq(jobs.status, 'pending')));
    await runJobs(ctx, ['sms.send']);
    const texts = codeSends().map(textOf);
    expect(texts).toHaveLength(2); // başarısız ilk deneme + yeni kod
    expect(codeIn(texts[1]!)).not.toBe(codeIn(texts[0]!));
    const ok = await ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-verify`, body: { code: codeIn(texts[1]!) } });
    expect(ok.statusCode, ok.body).toBe(200);
    const [row] = await ctx.db.select().from(smsMessages).where(and(eq(smsMessages.orderId, orderId), eq(smsMessages.purpose, 'otp')));
    expect(row!.body).toContain('******');
  });

  it('SMS pompalama: IPv6\'da /64 bloğu tek adres sayılır; işletme ve platform saatlik tavanı veritabanındadır', async () => {
    const order = async () => ((await placeOrder(ctx, s.slug, orderBody(s))).json() as { orderId: string }).orderId;
    const ask = (orderId: string, phone: string, ip: string) =>
      ctx.request({ method: 'POST', url: `/api/v1/store/orders/${orderId}/sms-otp`, body: { phone }, headers: { 'x-forwarded-for': ip } });
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await ask(await order(), `053270020${String(i).padStart(2, '0')}`, `2a02:1:2:3::${i + 1}`)).statusCode);
    expect(codes).toEqual([...Array<number>(10).fill(200), 429]);

    const target = await order();
    const fill = (n: number) =>
      ctx.db.insert(otpVerifications).values(Array.from({ length: n }, () => ({ tenantId: s.tenantId, orderId: target, phoneE164: '+905327003000', codeHash: 'dolgu', expiresAt: new Date(), createdAt: new Date(Date.now() - 5 * 60_000) })));
    try {
      await fill(OTP_TENANT_PER_HOUR);
      const r = await ask(target, '0532 700 30 01', freshIp());
      expectError(r, 429, 'rate_limited');
      expect(r.json().error.message).toContain('işletmeyi arayın');
      // Öteki işletme etkilenmez; platform tavanı dolunca o da durur
      const other = await setupStore(ctx, { wa: 'none' });
      const place = async () => ((await placeOrder(ctx, other.slug, orderBody(other))).json() as { orderId: string }).orderId;
      expect((await ask(await place(), '0532 700 30 02', freshIp())).statusCode).toBe(200);
      await fill(OTP_PLATFORM_PER_HOUR);
      expectError(await ask(await place(), '0532 700 30 03', freshIp()), 429, 'rate_limited');
    } finally {
      await ctx.db.delete(otpVerifications).where(eq(otpVerifications.codeHash, 'dolgu'));
    }
  });

  it('bayrak ya da işletme ayarı kapalıysa SMS teklif edilmez ve Netgsm\'e istek gitmez', async () => {
    const available = async () => ((await placeOrder(ctx, s.slug, orderBody(s))).json() as { verification: { smsAvailable: boolean } }).verification.smsAvailable;
    await ctx.db.insert(featureFlags).values({ key: 'sms_fallback', enabled: false, kind: 'kill_switch' }).onConflictDoUpdate({ target: featureFlags.key, set: { enabled: false } });
    expect(await available()).toBe(false);
    await ctx.db.update(featureFlags).set({ enabled: true }).where(eq(featureFlags.key, 'sms_fallback'));
    await ctx.db.update(tenants).set({ smsFallbackEnabled: false }).where(eq(tenants.id, s.tenantId));
    expect(await available()).toBe(false);
    await ctx.db.update(tenants).set({ smsFallbackEnabled: true }).where(eq(tenants.id, s.tenantId));
    expect(await available()).toBe(true);
    expect(net.calls).toHaveLength(0);
  });
});

describe('telefon doğrulama servisi (işletme kaydı için)', () => {
  const start = (phone: string, extra: Record<string, unknown> = {}) => startPhoneVerification(deps(), { purpose: 'signup', phone, ip: '10.0.0.1', ...extra });
  const age = (ms: number) => ctx.db.execute(`update phone_verifications set created_at = created_at - interval '${ms} milliseconds'`);
  const status = (e: Promise<unknown>) => e.then(() => null, (err: { statusCode: number; code: string }) => [err.statusCode, err.code]);

  it('kod → doğrula → tek kullanımlık harca; kod ve IP açık saklanmaz', async () => {
    const v = await start('0532 555 11 22');
    expect(v).toMatchObject({ confirmed: true, resendAfterSec: 60 });
    expect(v.phoneMasked).not.toContain('555');
    const code = codeIn(textOf(codeSends().at(-1)!));
    const stored = JSON.stringify(await ctx.db.select().from(phoneVerifications));
    expect(stored).not.toContain(code);
    expect(stored).not.toContain('10.0.0.1');
    const c = { purpose: 'signup' as const, verificationId: v.verificationId };
    expect(await consumePhoneVerification(ctx.db, { ...c, phone: '05325551122' })).toBe(false); // henüz doğrulanmadı
    expect(await confirmPhoneVerification(deps(), { ...c, code })).toEqual({ phone: '+905325551122' });
    expect(await consumePhoneVerification(ctx.db, { ...c, phone: '05329999999' })).toBe(false); // başka numara
    expect(await consumePhoneVerification(ctx.db, { ...c, phone: '05325551122' })).toBe(true);
    expect(await consumePhoneVerification(ctx.db, { ...c, phone: '05325551122' })).toBe(false); // ikinci kez olmaz
  });

  it('5 hatalı deneme kilitler (paralel tahminler dahil); süresi dolan kod geçmez', async () => {
    const v = await start('0532 555 11 33');
    const code = codeIn(textOf(codeSends().at(-1)!));
    const bad = code === '000000' ? '111111' : '000000';
    const c = { purpose: 'signup' as const, verificationId: v.verificationId };
    const r = await Promise.all(Array.from({ length: 12 }, () => status(confirmPhoneVerification(deps(), { ...c, code: bad }))));
    expect(r.filter((x) => x![1] === 'invalid_code')).toHaveLength(4);
    expect(await status(confirmPhoneVerification(deps(), { ...c, code }))).toEqual([422, 'code_locked']);
    await ctx.db.update(phoneVerifications).set({ attempts: 0, expiresAt: new Date(Date.now() - 1) });
    expect(await status(confirmPhoneVerification(deps(), { ...c, code }))).toEqual([410, 'code_expired']);
  });

  it('60 sn bekleme, 10 dk\'da 3, günde 5; eşzamanlı isteklerde tek SMS; yeni kod eskisini geçersiz kılar', async () => {
    const phone = '0532 555 11 44';
    const both = await Promise.allSettled([start(phone), start(phone), start(phone)]);
    expect(both.filter((b) => b.status === 'fulfilled')).toHaveLength(1);
    expect(codeSends()).toHaveLength(1);
    const first = (both.find((b) => b.status === 'fulfilled') as PromiseFulfilledResult<{ verificationId: string }>).value;
    const firstCode = codeIn(textOf(codeSends().at(-1)!));
    await age(61_000);
    await start(phone);
    expect(await status(confirmPhoneVerification(deps(), { purpose: 'signup', verificationId: first.verificationId, code: firstCode }))).toEqual([410, 'code_expired']);
    await age(61_000);
    await start(phone);
    await age(61_000);
    expect(await status(start(phone))).toEqual([429, 'rate_limited']);
    await age(11 * 60_000);
    await start(phone);
    await age(11 * 60_000);
    await start(phone);
    await age(11 * 60_000);
    expect(await status(start(phone))).toEqual([429, 'rate_limited']);
    expect(codeSends()).toHaveLength(5);
  });

  it('IP başına saatte 10; yabancı ve sabit numara reddedilir', async () => {
    for (let i = 0; i < 10; i++) await start(`053266600${String(i).padStart(2, '0')}`);
    expect(await status(start('05326660099'))).toEqual([429, 'rate_limited']);
    await start('05326660099', { ip: '10.0.0.2' });
    for (const x of ['+447700900123', '0312 222 22 22', 'abc']) expect(await status(start(x, { ip: '10.0.0.3' }))).toEqual([422, 'validation_error']);
    expect(codeSends()).toHaveLength(11);
  });

  it('SMS gitmediyse "gönderildi" denmez; yanıt gelmediyse belirsiz denir; SMS kapalıysa hiç başlamaz', async () => {
    net.on('/send', netError('ENOTFOUND'));
    expect(await status(start('0532 555 11 55'))).toEqual([502, 'sms_send_failed']);
    const [row] = await ctx.db.select().from(phoneVerifications);
    expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    net.on('/send', netError('UND_ERR_SOCKET'));
    expect(await start('0532 555 11 66')).toMatchObject({ confirmed: false });

    expect(await isPhoneVerificationAvailable(deps())).toBe(true);
    const live = { ...ctx.config, NODE_ENV: 'production' as const, DEPLOY_ENV: 'production' as const, SMS_PROVIDER: 'mock' as const };
    expect(await isPhoneVerificationAvailable({ db: ctx.db, config: live })).toBe(false);
    expect(await status(startPhoneVerification({ ...deps(), config: live }, { purpose: 'signup', phone: '05325551177' }))).toEqual([409, 'sms_unavailable']);
  });

  it('30 günden eski doğrulama kayıtları saklama işinde silinir', async () => {
    await start('0532 555 11 88');
    await age(31 * 86_400_000);
    await start('0532 555 11 99');
    await runRetention(ctx.db, silentLog);
    expect((await ctx.db.select().from(phoneVerifications)).map((r) => r.phoneE164)).toEqual(['+905325551199']);
  });
});

describe('admin > SMS (Netgsm) kurulumu', () => {
  const base = '/api/v1/admin/sms/setup';
  const call = (method: 'GET' | 'POST', path = '', body?: Record<string, unknown>, cookie = p.platform_owner.cookie) => ctx.request({ method, url: `${base}${path}`, cookie, body });

  it('yalnız platform sahibi: diğer roller 403, oturumsuz 401, işletme 403', async () => {
    for (const role of ['platform_admin', 'support_agent', 'finance', 'sales_rep'] as const) {
      for (const [m, path] of [['GET', ''], ['POST', '/check'], ['POST', '/test-otp'], ['POST', '/test-info']] as const) {
        expect((await call(m, path, m === 'POST' ? {} : undefined, p[role].cookie)).statusCode, `${role} ${path}`).toBe(403);
      }
    }
    expect((await ctx.request({ method: 'GET', url: base })).statusCode).toBe(401);
    expect((await call('POST', '/test-otp', { phone: '05321234567' }, s.ownerCookie)).statusCode).toBe(403);
    expect(net.calls).toHaveLength(0);
  });

  it('durum ve denetim: anahtar hiçbir yanıtta yok (son karakterleri bile); başlık ve bakiye okunur; SMS gitmez', async () => {
    const st = await call('GET');
    expect(st.json()).toMatchObject({ provider: 'netgsm', delivers: true, apiKeySet: true, header: HEADER, codeChannel: 'sms', token: { state: 'none' } });
    const chk = await call('POST', '/check');
    expect(chk.json()).toMatchObject({ headerOk: true, senders: [{ name: HEADER, usable: true }], balance: { smsCount: 1277, otpCount: null, creditTl: 920.15, postpaid: false, low: false } });
    expect((await call('GET')).json().token.state).toBe('ok');
    net.on('/senders', json(200, { count: 1, senders: [{ name: 'YemekGelsin', type: 'ALPHANUMERIC', brandCode: 0, usable: true, reason: null }] }));
    const mismatch = await call('POST', '/check');
    expect(mismatch.json()).toMatchObject({ headerOk: false });
    expect(mismatch.json().headerMessage).toContain('"YemekGelsin"');
    for (const r of [st, chk, mismatch]) expect(r.body).not.toContain(API_KEY.slice(-4));
    expect(net.of('/send')).toHaveLength(0);
  });

  it('hatalı anahtar: denetim Türkçe nedeni söyler, durum ekranında görünür', async () => {
    net.validKeys.clear();
    const r = await call('POST', '/check');
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatchObject({ code: 'netgsm_error', details: { code: 'auth.invalid_refresh_token' } });
    expect(r.json().error.message).toContain('API anahtarı geçersiz');
    expect((await call('GET')).json().token).toMatchObject({ state: 'error' });
  });

  it('kendi numarası: doğrulanmadan bilgilendirme gitmez; kod → doğrula → bilgilendirme; hepsi denetim kaydında, numara/kod yok', async () => {
    expectError(await call('POST', '/test-info'), 409, 'phone_not_verified');
    const otp = await call('POST', '/test-otp', { phone: '0533 111 22 33' });
    expect(otp.statusCode, otp.body).toBe(200);
    expect(codeSends()[0]!.body!.messages).toMatchObject([{ recipient: '+905331112233' }]);
    const code = codeIn(textOf(codeSends().at(-1)!));
    const v = await call('POST', '/test-otp/verify', { verificationId: otp.json().verificationId, code });
    expect(v.json()).toMatchObject({ ok: true });
    const info = await call('POST', '/test-info');
    expect(info.statusCode, info.body).toBe(200);
    expect(net.of('/send').at(-1)!.body!.messages).toMatchObject([{ recipient: '+905331112233' }]);
    expect(lastText()).toContain('bilgilendirme');

    const audit = await ctx.db.select().from(auditLog).where(like(auditLog.action, 'admin.sms_setup_test%'));
    expect(new Set(audit.map((a) => a.action))).toEqual(new Set(['admin.sms_setup_test_otp', 'admin.sms_setup_test_verify', 'admin.sms_setup_test_info']));
    const text = JSON.stringify(audit);
    for (const secret of [code, '5331112233', API_KEY]) expect(text).not.toContain(secret);
  });

  it('profilinde numara olan yönetici yalnız ona gönderebilir (gövdedeki numara yok sayılır); sınırlar uygulanır', async () => {
    await ctx.db.update(users).set({ phone: '+905340001122' }).where(eq(users.id, p.platform_owner.user.id));
    try {
      expect((await call('POST', '/test-otp', { phone: '05329998877' })).statusCode).toBe(200);
      expect(codeSends()).toHaveLength(1);
      expectError(await call('POST', '/test-otp', {}), 429, 'rate_limited');
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await call('POST', '/test-info')).statusCode);
      expect(codes.at(-1)).toBe(429);
      expect(net.of('/send').every((c) => (c.body!.messages as { recipient: string }[])[0]!.recipient === '+905340001122')).toBe(true);
    } finally {
      await ctx.db.update(users).set({ phone: null }).where(eq(users.id, p.platform_owner.user.id));
    }
  });

  it('gönderim izni kapalıysa yönetici gerçek nedeni görür; metin OTP hizmetinden söz etmez', async () => {
    net.on('/send', apiError(403, 'FORBIDDEN', 'account is not activated for this operation'));
    const r = await call('POST', '/test-otp', { phone: '0533 111 22 44' });
    expect(r.statusCode).toBe(502);
    expect(r.json().error.message).toContain('SMS gönderimi etkin değil');
    expect(r.json().error.message).not.toContain('OTP');
    expect((await call('GET')).json().otpBlocked).toMatchObject({ code: 'forbidden.not_activated' });
    const [row] = await ctx.db.select().from(smsMessages).where(and(eq(smsMessages.toPhone, '+905331112244')));
    expect(row).toMatchObject({ status: 'failed', tenantId: null });
  });
});
