// src/access.ts kuralları (15 §13). Çalıştır: npm test (node --test; Node 22 .ts dosyasındaki türleri ayıklar).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  backupLatestKey,
  epochPrefix,
  isDevToolsPath,
  isHealthPath,
  isNavigation,
  isWebhookPath,
  normalizeDeployMode,
  normalizeEpoch,
  normalizePathForAuth,
  parseBackupPath,
  redirectFor,
  requiresAuth,
} from '../src/access.ts';
import { stripJsonc } from './jsonc.mjs';

const SITE = 'https://yemekgelsin.net';
const HTML = 'text/html,application/xhtml+xml';

test('geliştirici araçları yolları (canlı ortamda Worker 404 döner)', () => {
  for (const p of ['/dev', '/dev/', '/dev/whatsapp', '/api/v1/dev', '/api/v1/dev/wa/accounts', '/DEV/whatsapp', '/api/v1/Dev/x']) {
    assert.equal(isDevToolsPath(p), true, p);
  }
  for (const p of ['/', '/s/bozok-pide', '/t/abc', '/panel/giris', '/admin/giris', '/api/v1/health', '/api/v1/webhooks/wa/x', '/devices', '/api/v1/devtools', '/yasal/gizlilik']) {
    assert.equal(isDevToolsPath(p), false, p);
  }
});

test('kodlanmış ya da çift eğik çizgili yollar engeli aşamaz', () => {
  for (const p of ['/api/v1/%64ev/x', '/api/v1/%2564ev/x', '//api/v1/dev/x', '/api//v1/dev', '/%64ev/whatsapp', '/dev;x', '/api/v1/dev%2Fx', '/api/v1/dev%']) {
    assert.equal(isDevToolsPath(p), true, p);
  }
  assert.equal(normalizePathForAuth('/A%20b//c'), '/a b/c');
});

test('www → kök alan adı 301 (yol ve sorgu korunur), gövdeli istek 308', () => {
  assert.deepEqual(redirectFor(new URL('https://www.yemekgelsin.net/fiyatlar?x=1'), 'GET', '*/*', SITE), {
    status: 301,
    location: 'https://yemekgelsin.net/fiyatlar?x=1',
  });
  assert.deepEqual(redirectFor(new URL('https://www.yemekgelsin.net/api/v1/x'), 'POST', null, SITE), {
    status: 308,
    location: 'https://yemekgelsin.net/api/v1/x',
  });
  assert.equal(redirectFor(new URL('https://yemekgelsin.net/'), 'GET', HTML, SITE), null);
  // Şifresiz istek (G2-05): aynı alan adında http → https; yöntem korunur
  assert.deepEqual(redirectFor(new URL('http://yemekgelsin.net/panel/giris?a=b'), 'GET', HTML, SITE), {
    status: 301,
    location: 'https://yemekgelsin.net/panel/giris?a=b',
  });
  assert.deepEqual(redirectFor(new URL('http://yemekgelsin.net/api/v1/auth/login'), 'POST', null, SITE), {
    status: 308,
    location: 'https://yemekgelsin.net/api/v1/auth/login',
  });
  // Webhook ve sağlık uçları yönlendirilmez (sağlayıcı/izleme yönlendirmeyi izlemeyebilir)
  assert.equal(redirectFor(new URL('http://yemekgelsin.net/api/v1/webhooks/wa/shared/x'), 'POST', null, SITE), null);
  assert.equal(redirectFor(new URL('http://yemekgelsin.net/api/v1/health'), 'GET', '*/*', SITE), null);
  assert.equal(redirectFor(new URL('http://yemekgelsin.net/api/v1/health/worker'), 'GET', '*/*', SITE), null);
  // Yerel geliştirme (site adresi http): yönlendirme döngüsü oluşmaz
  assert.equal(redirectFor(new URL('http://localhost/'), 'GET', HTML, 'http://localhost'), null);
});

test('workers.dev: sayfa gezintisi özel alan adına 302, API ve webhook çalışmaya devam eder', () => {
  const dev = 'https://siparisinonunde-dev.ornek.workers.dev';
  assert.deepEqual(redirectFor(new URL(`${dev}/panel/giris?a=b`), 'GET', HTML, SITE), {
    status: 302,
    location: 'https://yemekgelsin.net/panel/giris?a=b',
  });
  assert.equal(redirectFor(new URL(`${dev}/api/v1/health`), 'GET', HTML, SITE), null);
  assert.equal(redirectFor(new URL(`${dev}/api/v1/health`), 'GET', '*/*', SITE), null);
  assert.equal(redirectFor(new URL(`${dev}/api/v1/webhooks/wa/shared/x`), 'POST', 'application/json', SITE), null);
  assert.equal(redirectFor(new URL(`${dev}/_next/static/a.js`), 'GET', '*/*', SITE), null);
  // Site adresi workers.dev ise (yedek yapılandırma) yönlendirme yok
  assert.equal(redirectFor(new URL(`${dev}/`), 'GET', HTML, dev), null);
});

test('gelen webhook yolları (container alamazsa yalnız bunlar R2 tamponuna yazılır; src/webhook-spool.ts)', () => {
  for (const p of [
    '/api/v1/webhooks/wa/abc123',
    '/api/v1/webhooks/wa/shared/abc123',
    '/API/v1/Webhooks/wa/x',
    '/api/v1/%77ebhooks/wa/x',
    '/api//v1/webhooks/wa/x',
  ]) {
    assert.equal(isWebhookPath(p), true, p);
  }
  for (const p of ['/api/v1/webhooks', '/api/v1/health', '/', '/panel/giris', '/api/v1/store/x/orders', '/webhooks/wa/x']) {
    assert.equal(isWebhookPath(p), false, p);
  }
});

test('gezinme tanımı', () => {
  assert.equal(isNavigation('GET', HTML), true);
  assert.equal(isNavigation('HEAD', HTML), true);
  assert.equal(isNavigation('POST', HTML), false);
  assert.equal(isNavigation('GET', '*/*'), false);
  assert.equal(isNavigation('GET', null), false);
});

test('veri dönemi (DATA_EPOCH) değeri', () => {
  assert.equal(normalizeEpoch('2'), '2');
  assert.equal(normalizeEpoch(' 3 '), '3');
  assert.equal(normalizeEpoch(''), '');
  assert.equal(normalizeEpoch(undefined), '');
  assert.throws(() => normalizeEpoch('../x'), /DATA_EPOCH/);
  assert.throws(() => normalizeEpoch('1234567'), /DATA_EPOCH/);
});

test('yedek yolu: dönem container\'ın yolundan okunur, dönemsiz yol eski öneksiz anahtarlara gider', () => {
  assert.deepEqual(parseBackupPath('/e2/db'), { prefix: 'e2/', kind: 'db' });
  assert.deepEqual(parseBackupPath('/e3/uploads'), { prefix: 'e3/', kind: 'uploads' });
  // İlk sürümün entrypoint'i (dönemsiz): yeniden dağıtımda kapanan eski container'ın son yedeği yeni döneme düşmez
  assert.deepEqual(parseBackupPath('/db'), { prefix: '', kind: 'db' });
  assert.deepEqual(parseBackupPath('/uploads'), { prefix: '', kind: 'uploads' });
  for (const p of ['/', '/x', '/e2', '/e2/x', '/ex/db', '/e1234567/db', '/../db', '/e2/../db', '/db/son.dump', '/E2/db']) {
    assert.equal(parseBackupPath(p), null, p);
  }
});

test('son yedek anahtarı: yedek işleyicisi ve sürüm eşitlemenin kapanış yedeği kanıtı AYNI anahtarı okur', () => {
  assert.equal(epochPrefix('3'), 'e3/');
  assert.equal(epochPrefix(''), '');
  assert.equal(backupLatestKey('e3/', 'db'), 'e3/db/son.dump');
  assert.equal(backupLatestKey('e3/', 'uploads'), 'e3/uploads/son.tar.gz');
  assert.equal(backupLatestKey('', 'db'), 'db/son.dump');
  // Container'ın yolundan çözülen önek ile Worker'ın döneminden kurulan önek aynı anahtarı verir
  const hedef = parseBackupPath('/e3/db');
  assert.equal(backupLatestKey(hedef.prefix, hedef.kind), backupLatestKey(epochPrefix(normalizeEpoch('3')), 'db'));
  // handleBackup anahtarı elle kurmaz, bu tek kaynaktan alır (ikinci bir kopya ayrışırdı)
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(index, /const latestKey = backupLatestKey\(prefix, kind\);/);
});

test('gizli staging (DEPLOY_MODE=staging): sağlık uçları dışında her yol parolalı; canlı ortamda (alan adı kipi) parola yok', () => {
  assert.equal(normalizeDeployMode('staging'), 'staging');
  assert.equal(normalizeDeployMode(undefined), 'domain');
  assert.equal(normalizeDeployMode('x'), 'domain');
  for (const p of ['/api/v1/health', '/api/v1/health/', '/api/v1/health/worker', '/API/v1/Health']) assert.equal(isHealthPath(p), true, p);
  for (const p of ['/api/v1/healthx', '/api/v1/health/worker/x', '/', '/health']) assert.equal(isHealthPath(p), false, p);
  for (const p of ['/', '/s/bozok-pide', '/panel/giris', '/api/v1/auth/login', '/api/v1/webhooks/wa/x', '/dev/whatsapp', '/_next/static/a.js']) {
    assert.equal(requiresAuth(p, 'staging'), true, p);
  }
  assert.equal(requiresAuth('/api/v1/health', 'staging'), false);
  assert.equal(requiresAuth('/api/v1/%68ealth', 'staging'), false);
  for (const p of ['/', '/panel/giris', '/admin/giris', '/s/x', '/api/v1/auth/login', '/dev/whatsapp', '/api/v1/dev/wa/accounts']) {
    assert.equal(requiresAuth(p, 'domain'), false, p);
  }
});

test('wrangler.jsonc: alan adı kipi = canlı ortam (demo verisi yok, lead formu açık, simülatör yok), DATA_EPOCH geçerli, özel alan adları ve workers.dev yedeği tanımlı', () => {
  const config = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  assert.match(String(config.vars.DATA_EPOCH), /^[0-9]{1,6}$/);
  assert.match(String(config.vars.STAGING_DATA_EPOCH), /^[0-9]{1,6}$/);
  assert.notEqual(config.vars.STAGING_DATA_EPOCH, config.vars.DATA_EPOCH);
  assert.equal(config.vars.DEPLOY_MODE, 'domain');
  assert.equal(config.vars.SEED_MODE, 'admin');
  assert.equal(config.containers[0].image_vars.NEXT_PUBLIC_DEMO_BANNER, '0');
  assert.equal(config.containers[0].image_vars.NEXT_PUBLIC_DEMO_STORE_SLUG, '');
  assert.equal(config.containers[0].image_vars.NEXT_PUBLIC_LEAD_FORM, '1');
  assert.equal(config.containers[0].image_vars.NEXT_PUBLIC_DEV_TOOLS, '0');
  // DEPLOY_ENV kipten türetilir (src/mode.ts); canlı veri dönemi korunur
  assert.equal('DEPLOY_ENV' in config.vars, false);
  assert.equal(config.vars.DATA_EPOCH, '3');
  assert.equal(config.workers_dev, true);
  const host = new URL(config.vars.APP_BASE_URL).hostname;
  const patterns = config.routes.filter((r) => r.custom_domain).map((r) => r.pattern);
  assert.ok(patterns.includes(host), `routes ${host} içermeli`);
});
