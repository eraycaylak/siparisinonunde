// DB gerektirmeyen yardımcılar: parola, şifreleme, token, takip token'ı, hız sınırı, yapılandırma.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { devToolsAllowed, loadConfig, platformDisplayPhone, productionConfigWarnings } from '../src/config';
import { createEncryptor } from '../src/lib/encryption';
import { logSerializers, redactUrlForLog, safeErrorText } from '../src/lib/log';
import { hashPassword, verifyPassword } from '../src/lib/password';
import { createRateLimiter, rateLimitIpKey } from '../src/lib/rate-limit';
import { ORDER_CODE_ALPHABET, generateNumericCode, generateOrderCode, randomToken, sha256Hex } from '../src/lib/tokens';
import { createTrackingToken, parseTrackingToken, trackingUrl } from '../src/lib/tracking';
import { hashPasswordForSeed } from '@siparis/db';

describe('password (scrypt)', () => {
  it('özet ve doğrulama; seed biçimiyle uyumlu', async () => {
    const h = await hashPassword('demo1234');
    expect(h).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifyPassword('demo1234', h)).toBe(true);
    expect(await verifyPassword('demo12345', h)).toBe(false);
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', 'bozuk')).toBe(false);
    expect(await verifyPassword('kasa1234', await hashPasswordForSeed('kasa1234'))).toBe(true);
    expect(await hashPassword('a')).not.toBe(await hashPassword('a'));
  });
});

describe('encryption (AES-256-GCM)', () => {
  it('şifreler, çözer, kurcalamayı yakalar', () => {
    const enc = createEncryptor(Buffer.alloc(32, 1).toString('base64'));
    const c = enc.encrypt('gizli-api-anahtari');
    expect(c.startsWith('v1:')).toBe(true);
    expect(enc.decrypt(c)).toBe('gizli-api-anahtari');
    expect(enc.encrypt('x')).not.toBe(enc.encrypt('x'));
    const parts = c.split(':');
    parts[3] = Buffer.from('baska').toString('base64');
    expect(() => enc.decrypt(parts.join(':'))).toThrow();
    expect(() => createEncryptor('kisa')).toThrow();
  });
});

describe('tokens', () => {
  it('rastgele token ve kodlar', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sha256Hex('a')).toHaveLength(64);
    for (let i = 0; i < 200; i++) {
      const code = generateOrderCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
      expect(/[2-9]/.test(code)).toBe(true);
      for (const ch of code) expect(ORDER_CODE_ALPHABET).toContain(ch);
    }
    expect(generateNumericCode()).toMatch(/^\d{6}$/);
  });
});

describe('takip token\'ı (14 §7.4)', () => {
  const id = '3b8992b6-2475-464e-ab7a-bae14e2208c4';
  it('üretilir, doğrulanır, imza bozulursa reddedilir', () => {
    const token = createTrackingToken(id, 'sir');
    const [idPart, sig] = token.split('.');
    expect(Buffer.from(idPart!, 'base64url')).toHaveLength(16);
    expect(sig).toHaveLength(16);
    expect(parseTrackingToken(token, 'sir')).toBe(id);
    expect(parseTrackingToken(token, 'baska-sir')).toBeNull();
    expect(parseTrackingToken(`${idPart}.AAAAAAAAAAAAAAAA`, 'sir')).toBeNull();
    expect(parseTrackingToken('bozuk', 'sir')).toBeNull();
    expect(createTrackingToken(id.toUpperCase(), 'sir')).toBe(token);
    expect(trackingUrl('http://localhost:3000/', id, 'sir')).toBe(`http://localhost:3000/t/${token}`);
  });

  // AYNA TESTİ: vitrin, siparişten sonra token'ı sınırda doğrulayıp `/t/<token>`'a geçiyor
  // (apps/web/components/orders/track-link.ts → TOKEN_PATTERN). Desen burada üretilen biçimi kabul etmezse
  // Akış B'de müşteri "Takip sayfanız açılamadı" çıkmaz sokağına düşer — 05.10.2026'da canlıda tam bu oldu
  // (nokta kabul edilmiyordu). Desen dosyadan OKUNUR: iki taraf ayrışırsa test kırmızı yanar.
  it("vitrindeki token deseni gerçek token'ı kabul eder (track-link.ts aynası)", () => {
    const src = readFileSync(new URL('../../web/components/orders/track-link.ts', import.meta.url), 'utf8');
    const m = src.match(/const TOKEN_PATTERN = (\/.+\/);/);
    expect(m, 'track-link.ts içinde TOKEN_PATTERN bulunamadı').not.toBeNull();
    const pattern = new RegExp(m![1]!.slice(1, -1));
    for (const uuid of [id, '00000000-0000-4000-8000-000000000000', 'ffffffff-ffff-4fff-bfff-ffffffffffff']) {
      expect(pattern.test(createTrackingToken(uuid, 'sir')), `token deseni reddetti: ${uuid}`).toBe(true);
    }
    // Yol enjeksiyonu hâlâ kapalı
    expect(pattern.test('../../panel')).toBe(false);
    expect(pattern.test('//evil.example.com')).toBe(false);
  });
});

describe('rate limiter', () => {
  it('kova dolunca reddeder, anahtarlar bağımsız', () => {
    const rl = createRateLimiter({ limit: 3, windowMs: 60_000 });
    expect([1, 2, 3].map(() => rl.take('a').ok)).toEqual([true, true, true]);
    const r = rl.take('a');
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBeGreaterThan(0);
    expect(rl.take('b').ok).toBe(true);
    rl.reset('a');
    expect(rl.take('a').ok).toBe(true);
  });
});

describe('oran sınırı IP anahtarı (IPv6 /64)', () => {
  it('IPv4 olduğu gibi; IPv6 /64 önekine indirgenir; aynı /64 içindeki adresler tek kova', () => {
    expect(rateLimitIpKey('203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitIpKey('2001:db8:abcd:12::1')).toBe('2001:db8:abcd:12::/64');
    expect(rateLimitIpKey('2001:0DB8:abcd:0012:ffff:1:2:3')).toBe('2001:db8:abcd:12::/64');
    expect(rateLimitIpKey('2001:db8:abcd:12:aaaa::9')).toBe(rateLimitIpKey('2001:db8:abcd:12:bbbb::7'));
    expect(rateLimitIpKey('2001:db8:abcd:13::1')).not.toBe(rateLimitIpKey('2001:db8:abcd:12::1'));
    expect(rateLimitIpKey('::1')).toBe('0:0:0:0::/64');
    expect(rateLimitIpKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(rateLimitIpKey('::ffff:198.51.100.4')).toBe('198.51.100.4');
    expect(rateLimitIpKey('64:ff9b::192.0.2.33')).toBe('64:ff9b:0:0::/64');
  });

  it('ayrıştırılamayan değer olduğu gibi kalır (unknown, bozuk adres)', () => {
    expect(rateLimitIpKey('unknown')).toBe('unknown');
    expect(rateLimitIpKey('1::2::3')).toBe('1::2::3');
    expect(rateLimitIpKey('zz::1')).toBe('zz::1');
  });
});

describe('config', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    SESSION_SECRET: '0123456789abcdef',
    TRACKING_SECRET: '12345678',
    ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
  };
  it('varsayılanlar ve DEV_TOOLS', () => {
    const c = loadConfig({ ...base, DEV_TOOLS: '1' });
    expect(c.API_PORT).toBe(4000);
    expect(c.WA_DEFAULT_PROVIDER).toBe('mock');
    expect(c.DEV_TOOLS).toBe(true);
    expect(c.cookieSecure).toBe(false);
    expect(loadConfig({ ...base, DEV_TOOLS: '0' }).DEV_TOOLS).toBe(false);
    expect(loadConfig({ ...base, APP_BASE_URL: 'https://yemekgelsin.net' }).cookieSecure).toBe(true);
  });
  it('platform WhatsApp numarası kimliği şemada (boş → undefined)', () => {
    expect(loadConfig({ ...base, PLATFORM_WA_PHONE_NUMBER_ID: ' 1234567890 ' }).PLATFORM_WA_PHONE_NUMBER_ID).toBe('1234567890');
    expect(loadConfig({ ...base, PLATFORM_WA_PHONE_NUMBER_ID: '' }).PLATFORM_WA_PHONE_NUMBER_ID).toBeUndefined();
    expect(loadConfig(base).PLATFORM_WA_PHONE_NUMBER_ID).toBeUndefined();
  });
  it('geçersiz anahtar hata verir', () => {
    expect(() => loadConfig({ ...base, ENCRYPTION_KEY: 'kisa' })).toThrow(/ENCRYPTION_KEY/);
    expect(() => loadConfig({ ...base, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });
  describe('üretim (fail-fast)', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      SESSION_SECRET: 'q9Vd1x7Wm2Lp8Zr4Tn6Yb3Kc5Hs0Jf1Ga9Ue7Io2',
      TRACKING_SECRET: 'Rt5Yh8Nm2Kq7Wx3Zc9Vb1Lp4Sd6Fg0Hj8Aa',
      WA_VERIFY_TOKEN: '3f9c1a7e5b2d4c6e8a0b1c2d3e4f5a6b',
      DEV_TOOLS: '0',
    };
    it('geçerli üretim yapılandırması yüklenir; taklit sağlayıcılar yalnız uyarı', () => {
      const c = loadConfig(prod);
      expect(c.DEV_TOOLS).toBe(false);
      // Taklit sağlayıcıların her biri ayrı bir uyarı üretir; sayı değil İÇERİK sabitlenir
      const uyarilar = productionConfigWarnings(c);
      expect(uyarilar).toHaveLength(4);
      expect(uyarilar.map((u) => u.split(':')[0])).toEqual(['SMS_PROVIDER=mock', 'PLATFORM_WA_PROVIDER=mock', 'WA_DEFAULT_PROVIDER=mock', 'EMAIL_PROVIDER=mock']);
      expect(productionConfigWarnings(loadConfig({ ...base, DEV_TOOLS: '1' }))).toEqual([]);
    });
    it('DEV_TOOLS=1 üretimde reddedilir', () => {
      expect(() => loadConfig({ ...prod, DEV_TOOLS: '1' })).toThrow(/DEV_TOOLS/);
      expect(() => loadConfig({ ...prod, DEV_TOOLS: 'true' })).toThrow(/DEV_TOOLS/);
    });
    it('örnek/kısa gizli anahtarlar ve boş doğrulama belirteci reddedilir', () => {
      expect(() => loadConfig({ ...prod, SESSION_SECRET: 'dev-only-change-me-32chars-minimum' })).toThrow(/SESSION_SECRET/);
      expect(() => loadConfig({ ...prod, TRACKING_SECRET: 'dev-only-tracking-secret' })).toThrow(/TRACKING_SECRET/);
      expect(() => loadConfig({ ...prod, WA_VERIFY_TOKEN: '' })).toThrow(/WA_VERIFY_TOKEN/);
      expect(() => loadConfig({ ...prod, WA_VERIFY_TOKEN: undefined })).toThrow(/WA_VERIFY_TOKEN/);
    });
    it('seçilen gerçek sağlayıcının anahtarları eksikse reddedilir', () => {
      expect(() => loadConfig({ ...prod, SMS_PROVIDER: 'netgsm', NETGSM_API_KEY: '', NETGSM_HEADER: 'H' })).toThrow(/NETGSM/);
      expect(loadConfig({ ...prod, SMS_PROVIDER: 'netgsm', NETGSM_API_KEY: 'k', NETGSM_HEADER: 'YEMEKGELSIN' }).SMS_PROVIDER).toBe('netgsm');
      expect(() => loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: '' })).toThrow(/PLATFORM_WA_API_KEY/);
      expect(() => loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'cloud', PLATFORM_WA_API_KEY: 'k' })).toThrow(/PLATFORM_WA_PHONE_NUMBER_ID/);
      // Ortak numara (00 §12a madde 8): gerçek platform sağlayıcısında gösterim numarası ve webhook belirteci zorunlu
      const shared = { PLATFORM_WA_DISPLAY_PHONE: '+908501234567', PLATFORM_WA_WEBHOOK_TOKEN: 'a'.repeat(32) };
      expect(() => loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k', PLATFORM_WA_WEBHOOK_TOKEN: shared.PLATFORM_WA_WEBHOOK_TOKEN })).toThrow(
        /PLATFORM_WA_DISPLAY_PHONE/,
      );
      expect(() => loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k', PLATFORM_WA_DISPLAY_PHONE: shared.PLATFORM_WA_DISPLAY_PHONE })).toThrow(
        /PLATFORM_WA_WEBHOOK_TOKEN/,
      );
      expect(() => loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k', ...shared, PLATFORM_WA_WEBHOOK_TOKEN: 'dev-shared-webhook-token' })).toThrow(
        /PLATFORM_WA_WEBHOOK_TOKEN/,
      );
      expect(() => loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k', ...shared, PLATFORM_WA_DISPLAY_PHONE: '0850 123 45 67' })).toThrow(
        /PLATFORM_WA_DISPLAY_PHONE/,
      );
      expect(loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k', ...shared }).PLATFORM_WA_PROVIDER).toBe('d360');
      // mock'ta zorunlu değil; üretimde geliştirme numarası (+905550000000) GÖSTERİLMEZ (kimse okumaz): numara yok
      expect(platformDisplayPhone(loadConfig(prod))).toBeNull();
      expect(platformDisplayPhone(loadConfig({ ...prod, PLATFORM_WA_DISPLAY_PHONE: '+908501234567' }))).toBe('+908501234567');
      expect(platformDisplayPhone(loadConfig({ ...prod, DEPLOY_ENV: 'dev', DEV_TOOLS: '1' }))).toBe('+905550000000');
      expect(platformDisplayPhone(loadConfig({ ...base }))).toBe('+905550000000');
      expect(platformDisplayPhone(loadConfig({ ...prod, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k', ...shared }))).toBe('+908501234567');
    });
    it('Cloud API ortak numarasında webhook imzası (WA_APP_SECRET) zorunlu', () => {
      const cloud = { ...prod, PLATFORM_WA_PROVIDER: 'cloud', PLATFORM_WA_API_KEY: 'k', PLATFORM_WA_PHONE_NUMBER_ID: '123', PLATFORM_WA_DISPLAY_PHONE: '+908501234567', PLATFORM_WA_WEBHOOK_TOKEN: 'a'.repeat(32) };
      expect(() => loadConfig(cloud)).toThrow(/WA_APP_SECRET/);
      expect(loadConfig({ ...cloud, WA_APP_SECRET: 'meta-app-secret' }).PLATFORM_WA_PROVIDER).toBe('cloud');
    });
    it('dev dağıtımı (DEPLOY_ENV=dev): DEV_TOOLS yalnız tüm sağlayıcılar mock iken kabul edilir', () => {
      const dev = { ...prod, DEPLOY_ENV: 'dev', DEV_TOOLS: '1' };
      const c = loadConfig(dev);
      expect(c.DEV_TOOLS).toBe(true);
      expect(devToolsAllowed(c)).toBe(true);
      expect(() => loadConfig({ ...dev, SMS_PROVIDER: 'netgsm', NETGSM_API_KEY: 'k', NETGSM_HEADER: 'H' })).toThrow(/DEV_TOOLS/);
      expect(() => loadConfig({ ...dev, PLATFORM_WA_PROVIDER: 'd360', PLATFORM_WA_API_KEY: 'k' })).toThrow(/DEV_TOOLS/);
      expect(() => loadConfig({ ...dev, WA_DEFAULT_PROVIDER: 'd360' })).toThrow(/DEV_TOOLS/);
      // Dev dağıtımı zayıf gizli anahtarları affetmez
      expect(() => loadConfig({ ...dev, SESSION_SECRET: 'dev-only-change-me-32chars-minimum' })).toThrow(/SESSION_SECRET/);
      expect(() => loadConfig({ ...dev, DEPLOY_ENV: 'staging' })).toThrow(/DEPLOY_ENV/);
      expect(devToolsAllowed(loadConfig(prod))).toBe(false);
    });
    it('geliştirme/test ortamında bu kurallar uygulanmaz', () => {
      expect(loadConfig({ ...base, DEV_TOOLS: '1', SMS_PROVIDER: 'netgsm' }).DEV_TOOLS).toBe(true);
    });
  });
});

describe('log URL maskeleme', () => {
  it('sorgu değerleri ve yol belirteçleri maskelenir', () => {
    expect(redactUrlForLog('/api/v1/panel/orders/manual/customers?phone=05321234567')).toBe('/api/v1/panel/orders/manual/customers?phone=***');
    expect(redactUrlForLog('/api/v1/panel/conversations?q=0532&limit=20')).toBe('/api/v1/panel/conversations?q=***&limit=***');
    expect(redactUrlForLog('/api/v1/store/track/abc.def/cancel')).toBe('/api/v1/store/track/***/cancel');
    expect(redactUrlForLog('/api/v1/webhooks/wa/wh-token-1?hub.verify_token=x')).toBe('/api/v1/webhooks/wa/***?hub.verify_token=***');
    // Ortak numara: belirteç "shared/" parçasından sonra gelir
    expect(redactUrlForLog('/api/v1/webhooks/wa/shared/gizli-ortak-belirtec-0123456789?hub.mode=subscribe')).toBe(
      '/api/v1/webhooks/wa/shared/***?hub.mode=***',
    );
    expect(redactUrlForLog('/api/v1/webhooks/wa/shared/gizli-ortak-belirtec-0123456789')).not.toContain('gizli');
    expect(redactUrlForLog('/api/v1/health')).toBe('/api/v1/health');
    expect(redactUrlForLog('/api/v1/health?')).toBe('/api/v1/health');
  });

  it("Worker'ın erişim kaydında maskelediği her API yolu API günlüğünde de maskelenir (iki liste ayrışmasın)", async () => {
    const { MASKELI_YOLLAR } = (await import('../../../deploy/cloudflare/src/erisim-kaydi')) as { MASKELI_YOLLAR: readonly (readonly string[])[] };
    const apiPaths = MASKELI_YOLLAR.filter((x) => x[0] === 'api');
    expect(apiPaths.length).toBeGreaterThanOrEqual(4);
    for (const parts of apiPaths) {
      const prefix = `/${parts.join('/')}/`;
      expect(redactUrlForLog(`${prefix}gizli-belirtec-123?x=1`), prefix).toBe(`${prefix}***?x=***`);
    }
  });

  it('Caddy erişim logu kuralı (Caddyfile) ortak numara belirtecini de maskeler', () => {
    const caddyfile = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../Caddyfile'), 'utf8');
    const rules = [...caddyfile.matchAll(/request>uri regexp "([^"]+)" "([^"]+)"/g)];
    expect(rules.length).toBeGreaterThanOrEqual(2);
    for (const [, pattern, replacement] of rules) {
      // RE2 sözdizimi burada JS ile aynı; Caddy'nin ${1} → JS'de $1
      const re = new RegExp(pattern!, 'g');
      const repl = replacement!.replace(/\$\{(\d)\}/g, '$$$1');
      expect('/api/v1/webhooks/wa/shared/gizli-ortak-belirtec-0123'.replace(re, repl)).toBe('/api/v1/webhooks/wa/shared/***');
      expect('/wa/shared/gizli-ortak-belirtec-0123'.replace(re, repl)).toBe('/wa/shared/***');
      expect('/api/v1/webhooks/wa/wh-token-1'.replace(re, repl)).toBe('/api/v1/webhooks/wa/***');
      expect('/api/v1/store/track/abc.def/cancel'.replace(re, repl)).toBe('/api/v1/store/track/***/cancel');
      expect('/kurye/giris?t=gizli&x=1'.replace(re, repl)).toBe('/kurye/giris?t=***&x=1');
    }
  });
});

describe('hata günlüğü kişisel veri taşımaz (CLAUDE.md kural 7)', () => {
  it('veritabanı hatasında sorgu değerleri, satır ayrıntısı ve ileti yazılmaz; kod, kısıt ve çağrı satırları kalır', () => {
    const pg = Object.assign(new Error('duplicate key value violates unique constraint'), {
      name: 'PostgresError',
      severity: 'ERROR',
      code: '23505',
      constraint_name: 'users_email_uk',
      table_name: 'users',
      detail: 'Key (email)=(ayse@ornek.test) already exists.',
    });
    const err = Object.assign(new Error('Failed query: update users set email = $1\nparams: ayse@ornek.test,+905321234567', { cause: pg }), {
      query: 'update users set email = $1',
      params: ['ayse@ornek.test', '+905321234567'],
    });
    const wrapped = new Error('dış hata ayse@ornek.test', { cause: err });
    for (const e of [err, pg, wrapped]) {
      const out = `${JSON.stringify(logSerializers.err(e))} ${safeErrorText(e)}`;
      expect(out).not.toContain('ayse@ornek.test');
      expect(out).not.toContain('5321234567');
      expect(out).toContain('23505');
      expect(out).toContain('users_email_uk');
    }
    expect(logSerializers.err(err)).toMatchObject({ code: '23505', table: 'users', query: 'update users set email = $1', stack: expect.stringContaining('at ') });
  });

  it('başka hatalar olduğu gibi kalır', () => {
    expect(safeErrorText(new TypeError('x tanımsız'))).toBe('TypeError: x tanımsız');
    expect(logSerializers.err(new TypeError('x tanımsız'))).toMatchObject({ type: 'TypeError', message: 'x tanımsız' });
  });
});
