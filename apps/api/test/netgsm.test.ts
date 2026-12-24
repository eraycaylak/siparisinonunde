// Netgsm SMS API v3 (docs/18 §2): token yöneticisi (iki süreç yarışı, 401, bayat yedek, sel koruması), kanal seçimi,
// hata eşlemesi, mükerrer göndermeme, iletim raporu, uyarılar, gizli değer sızmaması. Ağ sahte (netgsm-helpers.ts).

import { createDb, smsMessages, smsProviderAccounts, type DbHandle } from '@siparis/db';
import { eq, sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { resetAlertCooldown } from '../src/lib/alert';
import { enqueueJob } from '../src/lib/jobs';
import { checkSmsAccount, probeSmsAccountIfNeeded, syncSmsReports } from '../src/services/messaging/sms-reports';
import { handleSmsSend } from '../src/services/messaging/sms-send';
import { SmsSendError } from '../src/sms/errors';
import { getNetgsmClient, NetgsmClient, NetgsmTokenManager } from '../src/sms/index';
import { isOtpChannelBlocked } from '../src/sms/otp-health';
import { setHttpFetch } from '../src/wa/http';
import { createTestContext, TEST_DATABASE_URL, type TestContext } from './helpers';
import { API_KEY, apiError, authError, FakeNetgsm, HEADER, json, netError } from './netgsm-helpers';

const TO = '+905321112233';
const ALERT_URL = 'https://uyari.test/kanca';

let ctx: TestContext;
let config: Config;
/** NETGSM_OTP_CHANNEL=otp (isteğe bağlı ayrı hizmet) */
let otpConfig: Config;
let net: FakeNetgsm;
/** Günlüğe düşen her şey (sızıntı denetimi) */
let logged: string[];
const log = pino({ level: 'trace' }, { write: (s: string) => void logged.push(s) });
const deps = (extra: Record<string, unknown> = {}) => ({ db: ctx.db, config, log, ...extra });

beforeAll(async () => {
  ctx = await createTestContext();
  config = { ...ctx.config, SMS_PROVIDER: 'netgsm', NETGSM_API_KEY: API_KEY, NETGSM_HEADER: HEADER, ALERT_WEBHOOK_URL: ALERT_URL };
  otpConfig = { ...config, NETGSM_OTP_CHANNEL: 'otp' };
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  logged = [];
  net = new FakeNetgsm().install();
  await ctx.db.delete(smsProviderAccounts);
  await ctx.db.delete(smsMessages);
  resetAlertCooldown();
});
afterEach(() => setHttpFetch(null));

const account = async () => (await ctx.db.select().from(smsProviderAccounts))[0];
const messages = () => ctx.db.select().from(smsMessages);
const alerts = async () => {
  await new Promise((r) => setTimeout(r, 20));
  return net.other.filter((o) => o.url === ALERT_URL).map((o) => (JSON.parse(o.body) as { kind: string }).kind);
};
const manager = (db = ctx.db, apiKey = API_KEY, encryptionKey = config.ENCRYPTION_KEY) => new NetgsmTokenManager({ db, apiKey, encryptionKey });
const fail = async (p: Promise<unknown>): Promise<SmsSendError> => {
  const e = await p.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(SmsSendError);
  return e as SmsSendError;
};

describe('token yöneticisi', () => {
  it('anahtar yalnız gövdede gider; token şifreli saklanır ve yeniden kullanılır', async () => {
    const m = manager();
    expect(await m.getToken()).toBe('jwt-1');
    expect(await m.getToken()).toBe('jwt-1');
    expect(net.of('refresh')).toHaveLength(1);
    expect(net.of('refresh')[0]).toMatchObject({ method: 'POST', body: { refresh_token: API_KEY } });
    expect(net.of('refresh')[0]!.url).not.toContain(API_KEY);
    const row = JSON.stringify(await account());
    expect(row).not.toContain('jwt-1');
    expect(row).not.toContain(API_KEY);
  });

  it('iki süreç aynı anda yeniler: TEK yenileme yapılır, ikisi de aynı (geçerli) token\'ı alır', async () => {
    // API ve worker: ayrı bağlantı havuzları, ayrı yöneticiler (paylaşılan tek şey veritabanı)
    const handles: DbHandle[] = [createDb(TEST_DATABASE_URL, { max: 3 }), createDb(TEST_DATABASE_URL, { max: 3 })];
    try {
      net.refreshDelayMs = 60;
      const [api, worker] = handles.map((h) => manager(h.db)) as [NetgsmTokenManager, NetgsmTokenManager];
      const first = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? api : worker).getToken()));
      expect(new Set(first)).toEqual(new Set(['jwt-1']));
      expect(net.refreshes).toBe(1);

      // Token dışarıda düştü, iki süreç de aynı anda 401 aldı: yine TEK yenileme
      net.stealToken();
      const second = await Promise.all([api, worker, api, worker].map((m) => m.getToken({ rejected: 'jwt-1' })));
      expect(new Set(second)).toEqual(new Set(['jwt-2']));
      expect(net.refreshes).toBe(2);
      expect(net.currentToken).toBe('jwt-2');
    } finally {
      await Promise.all(handles.map((h) => h.close()));
    }
  });

  it('öteki süreç yenilediyse 401 alan süreç yeniden yenilemez, veritabanındakini kullanır', async () => {
    const [a, b] = [manager(), manager()];
    await a.getToken();
    await a.getToken({ rejected: 'jwt-1' });
    expect(await b.getToken({ rejected: 'jwt-1' })).toBe('jwt-2');
    expect(net.refreshes).toBe(2);
  });

  it('süresi yaklaşan token erkenden yenilenir; yenileme başarısızsa eldeki token kullanılır ve bir süre denenmez', async () => {
    net.expiresIn = 3600; // yenileme penceresinin (2 saat) içinde
    const m = manager();
    expect(await m.getToken()).toBe('jwt-1');
    net.on('refresh', authError(502, 'service_misconfigured'));
    expect(await m.getToken()).toBe('jwt-1');
    expect(await m.getToken()).toBe('jwt-1');
    expect(net.of('refresh')).toHaveLength(2);
    await ctx.db.update(smsProviderAccounts).set({ authRetryAt: new Date(Date.now() - 1) });
    expect(await m.getToken()).toBe('jwt-2');
  });

  it.each<[string, () => Response | Error]>([
    ['zaman aşımı / kopan bağlantı', () => netError('ECONNRESET')],
    ['5xx', () => authError(502, 'service_misconfigured')],
  ])('erken yenilemenin yanıtı kayboldu ama eski token düştü (%s): ilk 401 beklemeden yeniler, SMS gider', async (_ad, lost) => {
    net.expiresIn = 3600;
    await manager().getToken();
    // Netgsm isteği işledi (eski token düştü), yanıt bize ulaşmadı
    net.on('refresh', () => {
      net.stealToken();
      return lost();
    });
    net.expiresIn = 86_400;
    expect(await handleSmsSend(deps(), { tenantId: null, to: TO, body: 'Kod 123456', purpose: 'otp' })).toMatchObject({ status: 'sent' });
    expect(net.of('refresh')).toHaveLength(3);
    // Token'ı düşüren kendi kayıp isteğimizdi: "başka sistem kullanıyor" sayacına yazılmaz
    expect(await account()).toMatchObject({ authErrorCode: null, authErrorKind: null, invalidatedCount: 0 });
  });

  it('kalıcı ret beklemesi 401\'de de geçerlidir (sel yok) ve reddedilen token canlı sayılmaz', async () => {
    net.expiresIn = 3600;
    await manager().getToken();
    net.validKeys.clear();
    expect(await manager().getToken()).toBe('jwt-1'); // erken yenileme reddedildi, eldeki token hâlâ geçerli
    expect(await isOtpChannelBlocked(ctx.db, config)).toBe(false);
    net.stealToken();
    for (let i = 0; i < 3; i++) expect(await handleSmsSend(deps(), { tenantId: null, to: TO, body: 'Kod', purpose: 'otp' })).toMatchObject({ reason: 'auth.invalid_refresh_token' });
    expect(net.of('refresh')).toHaveLength(2);
    expect(await isOtpChannelBlocked(ctx.db, config)).toBe(true);
  });

  it('veritabanı yedekten döndü: bayat token ve bayat refresh_token → ortamdaki anahtarla toparlanır', async () => {
    const m = manager();
    await m.getToken();
    const stale = (await account())!;
    // Netgsm anahtarı döndürmüş olsun: saklanan (eski) değer artık geçersiz
    const { createEncryptor } = await import('../src/lib/encryption');
    await ctx.db.update(smsProviderAccounts).set({ refreshTokenEnc: createEncryptor(config.ENCRYPTION_KEY).encrypt('eski-anahtar'), accessTokenEnc: stale.accessTokenEnc });
    net.stealToken();
    const client = new NetgsmClient(manager(), HEADER);
    expect((await client.sendOtp(TO, 'Kod 123456')).id).toBe('otp-1');
    expect(net.of('refresh').map((c) => c.body!.refresh_token)).toEqual([API_KEY, 'eski-anahtar', API_KEY]);
  });

  it('anahtar değişince eski token ve eski anahtarın hatası atılır', async () => {
    await manager().getToken();
    const yeni = '99999999-2222-3333-4444-555555555555';
    net.validKeys = new Set([yeni]);
    expect(await manager(ctx.db, yeni).getToken()).toBe('jwt-2');
    expect(net.of('refresh')[1]!.body).toEqual({ refresh_token: yeni });
    // ENCRYPTION_KEY değişirse saklanan değer çözülemez: hata değil, baştan alma
    expect(await manager(ctx.db, yeni, Buffer.alloc(32, 9).toString('base64')).getToken()).toBe('jwt-3');
  });

  it('invalid_refresh_token: kalıcı hata + tek uyarı, sel yok; yönetici denetimi beklemeyi aşar', async () => {
    net.validKeys.clear();
    for (let i = 0; i < 5; i++) {
      const r = await handleSmsSend(deps(), { tenantId: null, to: TO, body: 'x', purpose: 'alarm' });
      expect(r).toMatchObject({ status: 'failed', reason: 'auth.invalid_refresh_token' });
    }
    expect(net.of('refresh')).toHaveLength(1);
    expect(net.of('/send')).toHaveLength(0);
    expect((await alerts()).filter((k) => k === 'sms_auth_failed')).toHaveLength(1);
    expect(await account()).toMatchObject({ authErrorCode: 'invalid_refresh_token' });
    net.validKeys.add(API_KEY);
    expect(await getNetgsmClient(deps()).tokens.getToken({ ignoreBackoff: true })).toBe('jwt-1');
    expect(await account()).toMatchObject({ authErrorCode: null, authRetryAt: null });
  });

  it.each(['login_not_permitted', 'api_access_denied', 'ip_not_allowed', 'country_not_allowed', 'account_inactive', 'service_not_activated', 'sub_user_not_permitted'])(
    'token 403 %s: kalıcı, hesap sorunu, Türkçe açıklama',
    async (code) => {
      net.on('refresh', authError(403, code));
      const e = await fail(manager().getToken());
      expect(e).toMatchObject({ code: `auth.${code}`, outcome: 'permanent', accountProblem: 'auth' });
      expect(e.message).toMatch(/Netgsm|API/);
    },
  );

  it('token 429 / 5xx / ağ hatası: geçici (hiçbir SMS gönderilmedi); 429 bekleme süresine uyar', async () => {
    net.on('refresh', netError('ECONNRESET'));
    expect(await fail(manager().getToken())).toMatchObject({ code: 'auth.network', outcome: 'retryable' });
    net.on('refresh', authError(429, 'rate_limited', { 'retry-after': '42' }));
    expect(await fail(manager().getToken())).toMatchObject({ code: 'auth.rate_limited', outcome: 'retryable', retryAfterSec: 42 });
    expect(await fail(manager().getToken())).toMatchObject({ outcome: 'retryable' });
    expect(net.of('refresh')).toHaveLength(2);
  });

  it('aynı anahtarı başka sistem de kullanıyorsa (bir saatte 3 beklenmedik 401) uyarı gider', async () => {
    const send = () => handleSmsSend(deps(), { tenantId: null, to: TO, body: 'x', purpose: 'alarm' });
    await send();
    for (let i = 0; i < 3; i++) {
      net.stealToken();
      expect((await send()).status).toBe('sent');
    }
    expect((await alerts()).filter((k) => k === 'sms_token_contention')).toHaveLength(1);
  });
});

describe('gönderim', () => {
  const send = (purpose: 'otp' | 'status' | 'alarm', body = 'Doğrulama kodunuz: 123456.', extra = {}) =>
    handleSmsSend(deps(extra), { tenantId: null, to: TO, body, purpose });

  it('doğrulama kodu varsayılan olarak normal SMS: ASCII, DEFAULT kodlama, İYS filtresi yok, referans = kayıt kimliği', async () => {
    expect(config.NETGSM_OTP_CHANNEL).toBe('sms');
    expect((await send('otp', 'Köşk Pide “sipariş” doğrulama kodunuz: 123456.\n5£ geçerli')).status).toBe('sent');
    expect(net.of('/send/otp')).toHaveLength(0);
    const [row] = await messages();
    expect(net.of('/send')[0]!.body).toEqual({
      sender: HEADER,
      messages: [{ text: 'Kosk Pide "siparis" dogrulama kodunuz: 123456. 5 gecerli', recipient: TO }],
      encoding: 'DEFAULT',
      iysFilter: 'NONE',
      appName: 'yemekgelsin',
      referenceId: row!.id,
    });
    expect(row).toMatchObject({ status: 'sent', providerMessageId: 'job-1' });
    expect(row!.body).toContain('******');
  });

  it('NETGSM_OTP_CHANNEL=otp: ayrı hizmet, ASCII, TEK SATIR (WebOTP satır sonu "\\n" olarak görünmez), E.164', async () => {
    expect((await send('otp', 'Bozok Pide “sipariş” doğrulama kodunuz: 123456.\n@bozok.yemekgelsin.net #123456', { config: otpConfig })).status).toBe('sent');
    expect(net.of('/send')).toHaveLength(0);
    const [c] = net.of('/send/otp');
    expect(c!.body).toEqual({ sender: HEADER, recipient: TO, appName: 'yemekgelsin', text: 'Bozok Pide "siparis" dogrulama kodunuz: 123456. @bozok.yemekgelsin.net #123456' });
    expect(c!.headers['x-client']).toBeUndefined();
    expect((await messages())[0]).toMatchObject({ status: 'sent', provider: 'netgsm', providerMessageId: 'otp-1' });
  });

  it('durum ve alarm: bilgilendirme kanalı, İYS filtresi yok, referans = kayıt kimliği, Türkçe harfler ek SMS harcatmıyorsa korunur', async () => {
    await send('status', 'Siparişiniz onaylandı');
    await send('alarm', 'ş'.repeat(100));
    const [a, b] = net.of('/send');
    const rows = await messages();
    expect(a!.body).toMatchObject({ sender: HEADER, iysFilter: 'NONE', encoding: 'TURKISH', messages: [{ text: 'Siparişiniz onaylandı', recipient: TO }] });
    expect(rows.map((r) => r.id)).toContain(a!.body!.referenceId);
    expect(b!.body!.encoding).toBe('DEFAULT');
  });

  it('kod metni 155 karakteri aşarsa hiçbir kanala istek yapılmaz', async () => {
    for (const c of [config, otpConfig]) expect(await send('otp', 'a'.repeat(156), { config: c })).toMatchObject({ status: 'failed', reason: 'text_too_long' });
    expect(net.calls).toHaveLength(0);
  });

  it('yabancı ve sabit numara: Netgsm\'e istek gitmez (istemci düzeyinde de reddedilir)', async () => {
    for (const to of ['+447700900123', '+4915112345678', '+903122222222', '+9705321112233', '05321112233x']) {
      expect(await handleSmsSend(deps(), { tenantId: null, to, body: 'x', purpose: 'otp' })).toMatchObject({ status: 'skipped', reason: 'invalid_phone' });
      expect(await fail(getNetgsmClient(deps()).sendOtp(to, 'x'))).toMatchObject({ code: 'invalid_phone' });
      expect(await fail(getNetgsmClient(deps()).sendCode(to, 'x'))).toMatchObject({ code: 'invalid_phone' });
      expect(await fail(getNetgsmClient(deps()).sendInfo(to, 'x'))).toMatchObject({ code: 'invalid_phone' });
    }
    expect(net.calls).toHaveLength(0);
  });

  it('401: token bir kez yenilenir ve istek BİR kez tekrarlanır; yine 401 ise durur', async () => {
    await send('otp');
    net.stealToken();
    expect((await send('otp')).status).toBe('sent');
    expect(net.of('/send')).toHaveLength(3);
    expect(net.refreshes).toBe(2);

    net.on('/send', apiError(401, 'UNAUTHENTICATED'), apiError(401, 'UNAUTHENTICATED'));
    const e = await fail(handleSmsSend(deps(), { tenantId: null, to: TO, body: 'x', purpose: 'otp' }));
    expect(e).toMatchObject({ code: 'token_rejected', outcome: 'retryable' });
    expect(net.of('/send')).toHaveLength(5);
  });

  it('kurumsal OTP hesabı: 403 "operator is not served" → x-client: enterprise ile bir kez denenir ve hatırlanır', async () => {
    const client = new NetgsmClient(manager(), HEADER);
    net.on('/send/otp', apiError(403, 'FORBIDDEN', 'account operator is not served for this operation'));
    expect((await client.sendOtp(TO, 'Kod')).id).toBe('otp-1');
    await client.sendOtp(TO, 'Kod');
    expect(net.of('/send/otp').map((c) => c.headers['x-client'])).toEqual([undefined, 'enterprise', 'enterprise']);
  });

  it('kurumsal OTP hesabında eşzamanlı ilk iki kod: ikisi de gider, öğrenilen kip geri çevrilmez', async () => {
    const client = new NetgsmClient(manager(), HEADER);
    const enterpriseOnly = (c: { headers: Record<string, string> }) =>
      c.headers['x-client'] === 'enterprise' ? json(202, { jobId: 'k' }) : apiError(403, 'FORBIDDEN', 'account operator is not served for this operation');
    net.on('/send/otp', ...Array.from({ length: 5 }, () => enterpriseOnly));
    await Promise.all([client.sendOtp(TO, 'Kod'), client.sendOtp(TO, 'Kod')]);
    await client.sendOtp(TO, 'Kod');
    expect(net.of('/send/otp').at(-1)!.headers['x-client']).toBe('enterprise');
    expect(net.of('/send/otp')).toHaveLength(5);
  });

  it('doğrulama kodu gönderim kaydında maskelidir; diğer metinler olduğu gibi durur', async () => {
    await send('otp', 'Kodunuz: 987654.');
    net.on('/send', apiError(422, 'INSUFFICIENT_CREDIT'));
    await send('otp', 'Kodunuz: 987654.');
    await send('status', 'Siparişiniz onaylandı 123456');
    expect((await messages()).map((m) => m.body).sort()).toEqual(['Kodunuz: ******.', 'Kodunuz: ******.', 'Siparişiniz onaylandı 123456']);
  });

  // [kanal, yanıt, kod, sonuç, hesap sorunu]
  const cases: [string, 'otp' | 'alarm', () => Response | Error, string, string, string | null][] = [
    ['400', 'otp', () => apiError(400, 'INVALID_REQUEST', 'recipient is not a valid number'), 'http_400', 'permanent', null],
    ['403 etkin değil', 'otp', () => apiError(403, 'FORBIDDEN', 'account is not activated for this operation'), 'forbidden.not_activated', 'permanent', 'service'],
    ['403 alt kullanıcı', 'alarm', () => apiError(403, 'FORBIDDEN', 'sub user may not use the sms api'), 'forbidden.sub_user', 'permanent', 'service'],
    ['413', 'alarm', () => apiError(413, 'INVALID_REQUEST'), 'http_413', 'permanent', null],
    ['422 başlık yok', 'otp', () => apiError(422, 'REJECTED_HEADER', 'NO_HEADERS_REGISTERED'), 'header.NO_HEADERS_REGISTERED', 'permanent', 'sender'],
    ['422 kayıtlı değil (ekli metin)', 'alarm', () => apiError(422, 'REJECTED_HEADER', 'NOT_REGISTERED (subscriber number headers were not offered)'), 'header.NOT_REGISTERED', 'permanent', 'sender'],
    ['422 harf farkı', 'alarm', () => apiError(422, 'REJECTED_HEADER', 'CASE_MISMATCH'), 'header.CASE_MISMATCH', 'permanent', 'sender'],
    ['422 yönlendirme kodu', 'otp', () => apiError(422, 'REJECTED_HEADER', 'ROUTING_CODE_MISSING'), 'header.ROUTING_CODE_MISSING', 'permanent', 'sender'],
    ['422 abone numarası', 'otp', () => apiError(422, 'REJECTED_HEADER', 'SUBSCRIBER_NUMBER_RESTRICTED'), 'header.SUBSCRIBER_NUMBER_RESTRICTED', 'permanent', 'sender'],
    ['422 bakiye', 'otp', () => apiError(422, 'INSUFFICIENT_CREDIT', 'no credit, package or campaign to pay for the otp'), 'insufficient_credit', 'permanent', 'credit'],
    ['422 İYS', 'alarm', () => apiError(422, 'REJECTED_IYS', 'sender header has no iys brand code'), 'rejected_iys', 'permanent', 'service'],
    ['422 alıcı', 'alarm', () => apiError(422, 'NO_DELIVERABLE_MESSAGES', 'all 1 messages rejected', { rejectedItems: [{ index: 0, recipient: TO, reason: 'INVALID_RECIPIENT' }] }), 'rejected.INVALID_RECIPIENT', 'permanent', null],
    ['429 sınır', 'otp', () => apiError(429, 'RATE_LIMITED', 'otp send rate limit exceeded', {}, { 'retry-after': '7' }), 'rate_limited', 'retryable', null],
    ['429 askı', 'alarm', () => apiError(429, 'RATE_LIMITED', 'sending is suspended for this account'), 'suspended', 'permanent', 'suspended'],
    ['503 OTP (hiçbir şey gönderilmedi)', 'otp', () => apiError(503, 'SERVICE_UNAVAILABLE'), 'service_unavailable', 'retryable', null],
    ['503 bilgilendirme (kesin değil)', 'alarm', () => apiError(503, 'SERVICE_UNAVAILABLE'), 'http_503', 'unknown', null],
    ['500', 'otp', () => apiError(500, 'INTERNAL_ERROR', 'internal error'), 'http_500', 'unknown', null],
    ['502 ağ geçidi (JSON değil)', 'alarm', () => new Response('<html>', { status: 502 }), 'http_502', 'unknown', null],
    ['403 etkin değil (normal SMS)', 'alarm', () => apiError(403, 'FORBIDDEN', 'account is not activated for this operation'), 'forbidden.not_activated', 'permanent', 'service'],
    ['bağlantı kurulamadı', 'alarm', () => netError('ENOTFOUND'), 'network', 'retryable', null],
    ['bağlantı yanıttan önce koptu', 'otp', () => netError('ECONNRESET'), 'no_response', 'unknown', null],
  ];
  it.each(cases)('hata eşlemesi — %s', async (_ad, purpose, reply, code, outcome, problem) => {
    const client = new NetgsmClient(manager(), HEADER);
    net.on(purpose === 'otp' ? '/send/otp' : '/send', reply());
    const e = await fail(purpose === 'otp' ? client.sendOtp(TO, 'Kod') : client.sendInfo(TO, 'Metin'));
    expect(e).toMatchObject({ code, outcome, accountProblem: problem });
    expect(e.message).not.toContain('532');
  });

  it('kuyrukta: yalnız "hiçbir şey gönderilmedi" kesinse yeniden denenir', async () => {
    const enqueue = () => enqueueJob(ctx.db, { queue: 'notify', type: 'sms.send', payload: { tenantId: null, to: TO, body: 'Sipariş bekliyor', purpose: 'alarm' } });
    const run = async () => {
      await ctx.db.execute(sql`update jobs set run_at = now() - interval '1 second' where status = 'pending' and type = 'sms.send'`);
      const { getJobHandler } = await import('../src/lib/jobs');
      const rows = (await ctx.db.execute(sql`update jobs set attempts = attempts + 1 where status = 'pending' and type = 'sms.send' returning id, payload, attempts, max_attempts`)) as unknown as { id: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }[];
      const errors: unknown[] = [];
      for (const r of rows) {
        const job = { id: r.id, queue: 'notify', type: 'sms.send', payload: r.payload, runAt: new Date(), attempts: r.attempts, maxAttempts: r.max_attempts, tenantId: null, dedupeKey: null } as never;
        try {
          await getJobHandler('sms.send')!(r.payload, { ...deps(), job });
          await ctx.db.execute(sql`update jobs set status = 'done', finished_at = now() where id = ${r.id}`);
        } catch (err) {
          errors.push(err);
        }
      }
      return errors;
    };
    // Bağlantı kurulamadı → iş hata verir (yeniden denenecek), kayıt silinir; ikinci denemede gider: TEK SMS
    await enqueue();
    net.on('/send', netError('ECONNREFUSED'));
    expect(await run()).toHaveLength(1);
    expect(await messages()).toHaveLength(0);
    expect(await run()).toHaveLength(0);
    expect((await messages()).map((m) => m.status)).toEqual(['sent']);
    expect(net.of('/send')).toHaveLength(2);

    // Yanıt gelmedi → iş BİTER (yeniden denenmez), kayıt "sonucu belirsiz", uyarı gider
    await ctx.db.delete(smsMessages);
    await enqueue();
    net.on('/send', netError('UND_ERR_SOCKET'));
    expect(await run()).toHaveLength(0);
    expect(await run()).toHaveLength(0);
    expect(net.of('/send')).toHaveLength(3);
    expect((await messages())[0]).toMatchObject({ status: 'unknown', providerMessageId: null });
    expect(await alerts()).toContain('sms_outcome_unknown');
  });

  it('yanıt zaman aşımı: istek kesilir, sonuç belirsizdir, ikinci istek yapılmaz', async () => {
    const { netgsmRequest, NetgsmNetworkError } = await import('../src/sms/netgsm/http');
    let calls = 0;
    setHttpFetch((_url, init) => {
      calls++;
      return new Promise((_r, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    });
    const e = await netgsmRequest('https://ext-api.netgsm.com.tr/sms/v3/send', { method: 'POST' }, 30).catch((err: unknown) => err);
    expect(e).toBeInstanceOf(NetgsmNetworkError);
    expect(e).toMatchObject({ reached: true, reason: 'zaman aşımı' });
    expect(calls).toBe(1);
  });

  it('aynı iş ikinci kez çalışırsa (worker gönderirken öldü) ikinci SMS gitmez', async () => {
    await send('alarm', 'Bekleyen sipariş', { idempotencyKey: 'is-1' });
    expect(await send('alarm', 'Bekleyen sipariş', { idempotencyKey: 'is-1' })).toMatchObject({ status: 'skipped', reason: 'duplicate_job' });
    // Yanıt yazılamadan ölmüş: kayıt `queued` kalmış → belirsiz olarak işaretlenir
    await ctx.db.insert(smsMessages).values({ toPhone: TO, body: 'x', purpose: 'alarm', provider: 'netgsm', status: 'queued', idempotencyKey: 'is-2' });
    expect(await send('alarm', 'x', { idempotencyKey: 'is-2' })).toMatchObject({ status: 'skipped', reason: 'duplicate_job' });
    expect(net.of('/send')).toHaveLength(1);
    const [r] = await ctx.db.select().from(smsMessages).where(eq(smsMessages.idempotencyKey, 'is-2'));
    expect(r!.status).toBe('unknown');
  });

  it('doğrulama kodu normal SMS\'te de mükerrer gitmez: aynı iş tekrarlanmaz, yanıt gelmezse belirsiz kalır', async () => {
    net.on('/send', netError('UND_ERR_SOCKET'));
    expect(await send('otp', 'Kodunuz: 123456.', { idempotencyKey: 'kod-1' })).toMatchObject({ status: 'unknown', reason: 'no_response' });
    expect(await send('otp', 'Kodunuz: 123456.', { idempotencyKey: 'kod-1' })).toMatchObject({ status: 'skipped', reason: 'duplicate_job' });
    // 503: normal SMS'te hiçbir şeyin gitmediği kesin değildir → yeniden gönderilmez (OTP hizmetinde yeniden denenirdi)
    net.on('/send', apiError(503, 'SERVICE_UNAVAILABLE'));
    expect(await send('otp')).toMatchObject({ status: 'unknown', reason: 'http_503' });
    expect(net.of('/send')).toHaveLength(2);
  });

  it('süresi dolmuş doğrulama kodu gönderilmez (geciken iş)', async () => {
    const r = await handleSmsSend(deps(), { tenantId: null, to: TO, body: 'Kod', purpose: 'otp', notAfter: new Date(Date.now() - 1000).toISOString() });
    expect(r).toMatchObject({ status: 'skipped', reason: 'expired' });
    expect(net.calls).toHaveLength(0);
  });

  it('hesap sorunu: uyarı bir kez gider (sel yok) ve metni gizli değer/telefon taşımaz', async () => {
    net.on('/send', ...Array.from({ length: 4 }, () => apiError(422, 'INSUFFICIENT_CREDIT')));
    for (let i = 0; i < 4; i++) await send('otp');
    expect((await alerts()).filter((k) => k === 'sms_credit_empty')).toHaveLength(1);
  });

  it('gizli değer, token, kod ve açık telefon günlüğe, uyarıya ve kayda SIZMAZ', async () => {
    await send('otp', 'Kodunuz: 987654.');
    net.on('/send', netError('UND_ERR_SOCKET'));
    await send('alarm', 'Sipariş');
    net.on('/send', apiError(422, 'REJECTED_HEADER', 'NOT_REGISTERED'));
    await send('otp', 'Kodunuz: 987654.');
    net.validKeys.clear();
    net.stealToken();
    await send('alarm', 'Sipariş');
    await alerts();
    const errors = (await messages()).map((m) => m.error ?? '').join('\n');
    const out = [...logged, ...net.other.map((o) => o.body), errors].join('\n');
    expect(logged.length).toBeGreaterThan(3);
    for (const secret of [API_KEY, 'jwt-', '987654', '5321112233', '905321112233']) expect(out, secret).not.toContain(secret);
    for (const c of net.calls) expect(c.url).not.toMatch(/11111111|jwt-|532111/);
  });
});

describe('iletim raporu ve hesap gözcüsü', () => {
  const old = () => new Date(Date.now() - 10 * 60_000);
  const seed = (v: Partial<typeof smsMessages.$inferInsert>) =>
    ctx.db.insert(smsMessages).values({ toPhone: TO, body: 'x', purpose: 'status', provider: 'netgsm', status: 'sent', createdAt: old(), sentAt: old(), ...v }).returning().then((r) => r[0]!);
  const report = (over: Record<string, unknown>) => ({ jobId: null, number: TO, status: 'DELIVERED', operator: 'TURKCELL', messageLength: 1, deliveredAt: '2026-12-23T12:34:56+03:00', failReason: null, referenceId: null, ...over });

  it('doğrulama kodu normal SMS ise raporu okunur (delivered / failed); OTP hizmetinde sorulmaz ve `sent` kalır', async () => {
    const a = await seed({ providerMessageId: 'k1', purpose: 'otp' });
    const b = await seed({ providerMessageId: 'k2', purpose: 'otp' });
    expect(await syncSmsReports(deps({ config: otpConfig }))).toMatchObject({ checked: 0 });
    expect(net.calls).toHaveLength(0);
    net.on('/report', json(200, { count: 2, page: 0, reports: [report({ jobId: 'k1' }), report({ jobId: 'k2', status: 'NOT_DELIVERED', deliveredAt: null, failReason: 'SMS_DISABLED_ON_DEVICE' })] }));
    expect(await syncSmsReports(deps())).toEqual({ checked: 2, delivered: 1, failed: 1 });
    const by = Object.fromEntries((await messages()).map((m) => [m.id, m.status]));
    expect(by).toEqual({ [a.id]: 'delivered', [b.id]: 'failed' });
  });

  it('delivered / failed yazılır; bekleyen kayıt değişmez; aynı görev hemen yeniden sorulmaz', async () => {
    const ok = await seed({ providerMessageId: 'j1' });
    const bad = await seed({ providerMessageId: 'j2' });
    const wait = await seed({ providerMessageId: 'j3' });
    net.on('/report', json(200, { count: 2, page: 0, reports: [report({ jobId: 'j1' }), report({ jobId: 'j2', status: 'NOT_DELIVERED', deliveredAt: null, failReason: 'INSUFFICIENT_CREDIT' })] }));
    expect(await syncSmsReports(deps())).toEqual({ checked: 3, delivered: 1, failed: 1 });
    const q = new URL(net.of('/report')[0]!.url).searchParams;
    expect(q.get('jobIds')!.split(',').sort()).toEqual(['j1', 'j2', 'j3']);
    expect(q.get('startAt')).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+03:00$/);
    const by = Object.fromEntries((await messages()).map((m) => [m.id, m]));
    expect(by[ok.id]).toMatchObject({ status: 'delivered', deliveredAt: new Date('2026-12-23T09:34:56Z') });
    expect(by[bad.id]).toMatchObject({ status: 'failed', error: 'report.INSUFFICIENT_CREDIT: kredi yetersiz' });
    expect(by[wait.id]!.status).toBe('sent');
    expect(await alerts()).toContain('sms_credit_empty');
    expect(await syncSmsReports(deps())).toMatchObject({ checked: 0 });
    expect(net.of('/report')).toHaveLength(1);
  });

  it('sonucu belirsiz gönderim, referans kimliğiyle rapordan netleşir (yeniden gönderilmeden)', async () => {
    const lost = await seed({ status: 'unknown', providerMessageId: null });
    net.on('/report', json(200, { count: 2, page: 0, reports: [report({ jobId: 'baska', referenceId: 'baska-proje' }), report({ jobId: 'j9', referenceId: lost.id })] }));
    expect(await syncSmsReports(deps())).toMatchObject({ delivered: 1 });
    expect((await messages())[0]).toMatchObject({ status: 'delivered', providerMessageId: 'j9' });
    expect(net.of('/send')).toHaveLength(0);
  });

  it('taklit sağlayıcıda gözcüler hiçbir istek yapmaz', async () => {
    const mock = { ...deps(), config: { ...config, SMS_PROVIDER: 'mock' as const } };
    expect(await syncSmsReports(mock)).toMatchObject({ checked: 0 });
    await checkSmsAccount(mock);
    expect(net.calls).toHaveLength(0);
  });

  it('başlık kayıtlı değilse ve bakiye azsa uyarı; faturalı hesapta bakiye uyarısı yok', async () => {
    await checkSmsAccount(deps());
    expect(await alerts()).toEqual([]);
    net.on('/senders', json(200, { count: 1, senders: [{ name: 'BASKA', type: 'ALPHANUMERIC', brandCode: 0, usable: true, reason: null }] }));
    net.on('/balance', json(200, { code: '00', balance: '12', type: 'AdetSMS' }), json(200, { balance: [{ amount: '12', balance_name: 'Adet SMS' }, { amount: '0,000', balance_name: 'Kredi Bakiye' }] }));
    await checkSmsAccount(deps());
    expect((await alerts()).sort()).toEqual(['sms_balance_low', 'sms_sender_rejected']);
    resetAlertCooldown();
    net.other = [];
    net.on('/balance', json(200, { code: '00', balance: '0' }), json(200, { balance: [{ amount: '0,000', balance_name: 'Kredi Bakiye' }] }));
    await checkSmsAccount(deps());
    expect(await alerts()).toEqual([]);
  });

  describe('gözcü sorunu görünce doğrulama kodunun kanalını kapatır', () => {
    const blocked = (at = new Date()) => isOtpChannelBlocked(ctx.db, config, at);
    const later = (min: number) => new Date(Date.now() + min * 60_000);
    const probe = () => probeSmsAccountIfNeeded(deps());
    const wrongHeader = () => json(200, { count: 1, senders: [{ name: 'BASKA', type: 'ALPHANUMERIC', brandCode: 0, usable: true, reason: null }] });

    it('yeni bağlanan hesap ilk turda denetlenir; sorun yoksa bir daha beklemeden sorulmaz', async () => {
      expect(await probe()).toBe(true);
      expect(await blocked()).toBe(false);
      expect(await probe()).toBe(false);
      expect(net.of('/senders')).toHaveLength(1);
      expect(net.of('/send')).toHaveLength(0);
    });

    it('yanlış başlık: hiçbir kod yanmadan kapanır, sorun sürdükçe kapalı kalır, düzelince açılır', async () => {
      net.on('/senders', wrongHeader(), wrongHeader());
      await probe();
      expect(await blocked()).toBe(true);
      // 9 dakika sonra gözcü yeniden bakar: bekleme uzar
      await ctx.db.update(smsProviderAccounts).set({ otpRetryAt: later(1) });
      expect(await probe()).toBe(true);
      expect(await blocked(later(5))).toBe(true);
      // Başlık onaylandı: bekleme uzamaz, kendi süresinde dolar
      expect(await probe()).toBe(true);
      expect(await blocked(later(11))).toBe(false);
    });

    it('SMS paketi ve kredi yok: kapanır; faturalı hesapta kapanmaz', async () => {
      const empty = (summary: Record<string, unknown>) => [json(200, { code: '00', ...summary }), json(200, { balance: [{ amount: '0,000', balance_name: 'Kredi Bakiye' }] })];
      net.on('/balance', ...empty({ balance: '0' }), ...empty({}));
      await checkSmsAccount(deps());
      expect(await blocked()).toBe(false);
      await checkSmsAccount(deps());
      expect(await blocked()).toBe(true);
    });

    it('OTP paketinin boş olması yalnız NETGSM_OTP_CHANNEL=otp iken engeldir ve uyarıdır', async () => {
      const noOtp = (withOtp: boolean) => [
        json(200, { code: '00', balance: '518' }),
        json(200, { balance: [{ amount: 518, balance_name: 'Adet SMS' }, { amount: '0,000', balance_name: 'Kredi Bakiye' }] }),
        ...(withOtp ? [json(200, { balance: [] })] : []),
      ];
      net.on('/balance', ...noOtp(false));
      await checkSmsAccount(deps());
      expect(await blocked()).toBe(false);
      expect(await alerts()).toEqual([]);
      expect(net.of('/balance').some((c) => c.url.includes('service=otp'))).toBe(false);
      net.on('/balance', ...noOtp(true));
      await checkSmsAccount(deps({ config: otpConfig }));
      expect(await isOtpChannelBlocked(ctx.db, otpConfig)).toBe(true);
      expect(await alerts()).toEqual(['sms_balance_low']);
      // `sms`e dönülünce OTP hizmetine ait engel kendiliğinden düşer
      expect(await blocked()).toBe(false);
    });

    it('normal SMS\'te kanal ortaktır: durum SMS\'i reddi kodu da kapatır, kabulü açar; kredi yetersizliği raporla kapanır ve kabulle açılmaz', async () => {
      const send = (extra = {}) => handleSmsSend(deps(extra), { tenantId: null, to: TO, body: 'Siparişiniz onaylandı', purpose: 'status' });
      const refuse = () => net.on('/send', apiError(403, 'FORBIDDEN', 'account is not activated for this operation'));
      refuse();
      await send();
      expect(await blocked()).toBe(true);
      await send();
      expect(await blocked()).toBe(false);
      // Ayrı OTP hizmetinde durum SMS'inin izni kodu etkilemez
      refuse();
      await send({ config: otpConfig });
      expect(await isOtpChannelBlocked(ctx.db, otpConfig)).toBe(false);

      await seed({ providerMessageId: 'k9' });
      net.on('/report', json(200, { count: 1, page: 0, reports: [report({ jobId: 'k9', status: 'NOT_DELIVERED', deliveredAt: null, failReason: 'INSUFFICIENT_CREDIT' })] }));
      await syncSmsReports(deps());
      expect(await blocked()).toBe(true);
      await send();
      expect(await blocked()).toBe(true);
    });

    it('anahtar/erişim reddi: başarılı token alınana kadar kapalı (süre dolunca açılmaz); gözcü kendiliğinden açar', async () => {
      net.on('refresh', authError(403, 'country_not_allowed'), authError(403, 'country_not_allowed'));
      await probe();
      expect(await blocked()).toBe(true);
      expect(await blocked(later(24 * 60))).toBe(true);
      expect(await probe()).toBe(false); // token beklemesi sürüyor: istek yok
      expect(net.of('refresh')).toHaveLength(1);
      const due = () => ctx.db.update(smsProviderAccounts).set({ authRetryAt: new Date(Date.now() - 1) });
      await due();
      await probe();
      expect(await blocked()).toBe(true);
      await due();
      await probe();
      expect(await blocked()).toBe(false);
      expect((await alerts()).filter((k) => k === 'sms_auth_failed')).toHaveLength(1);
    });
  });
});
