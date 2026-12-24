// src/eposta.ts: container → Worker e-posta ucu (14 §12.7). Çalıştır: npm test.
// Son bölüm GERÇEK giriş dosyasını (src/index.ts) `cloudflare:workers` saplamasıyla yükler: ucun yalnız container'dan
// çıkan isteklere (ContainerProxy) açık olduğunu, `fetch` işleyicisinden ULAŞILAMADIĞINI davranışla kanıtlar.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { EPOSTA_GOVDE_SINIRI, epostaGonder, epostaIsaretleriniTemizle, hataSinifla } from '../src/eposta.ts';
import { EPOSTA_HOST } from '../src/mode.ts';

const ID = '11111111-2222-4333-8444-555555555555';
const TOKEN = '99999999-2222-4333-8444-555555555555';
const ISTEK = {
  idempotencyKey: ID,
  purpose: 'account_welcome',
  to: 'isletme.sahibi@ornek.com',
  subject: 'Yemek Gelsin hesabınız açıldı',
  text: 'Düz metin gövde',
  html: '<p>Gövde</p>',
};

function kova() {
  const m = new Map();
  return {
    m,
    get: async (k) => (m.has(k) ? { text: async () => m.get(k) } : null),
    put: async (k, v) => void m.set(k, v),
  };
}

function kur(ozel = {}) {
  const gonderilen = [];
  const gunluk = [];
  const k = kova();
  const d = {
    baglama: {
      send: async (ileti) => {
        gonderilen.push(ileti);
        return { messageId: 'cf-ileti-1' };
      },
    },
    gonderimAcik: true,
    kova: k,
    donemOneki: 'e3/',
    gonderen: { email: 'bilgi@yemekgelsin.net', name: 'Yemek Gelsin' },
    yanitAdresi: 'destek@yemekgelsin.net',
    simdi: () => Date.UTC(2026, 11, 24),
    gunluk: (s) => gunluk.push(s),
    ...ozel,
  };
  return { d, gonderilen, gunluk, kova: k };
}

const post = (govde, yol = '/v1/gonder', init = {}) =>
  new Request(`http://${EPOSTA_HOST}${yol}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof govde === 'string' ? govde : JSON.stringify(govde),
    ...init,
  });

const kodlu = (code, mesaj = 'isletme.sahibi@ornek.com reddedildi') => Object.assign(new Error(mesaj), { code });

test('başarılı gönderim: gönderen ve yanıt adresi Worker\'dan, tek alıcı, izinli tek başlık; işaret kişisel veri taşımaz', async () => {
  const { d, gonderilen, kova: k, gunluk } = kur();
  // Container gönderen adresi seçmeye çalışsa da yok sayılır
  const r = await epostaGonder(post({ ...ISTEK, from: 'saldirgan@baska.com', replyTo: 'x@baska.com', cc: 'y@baska.com' }), d);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, messageId: 'cf-ileti-1', tekrar: false });
  assert.deepEqual(gonderilen, [
    {
      from: { email: 'bilgi@yemekgelsin.net', name: 'Yemek Gelsin' },
      to: 'isletme.sahibi@ornek.com',
      replyTo: 'destek@yemekgelsin.net',
      subject: ISTEK.subject,
      text: ISTEK.text,
      html: ISTEK.html,
      headers: { 'Auto-Submitted': 'auto-generated' },
    },
  ]);
  assert.deepEqual([...k.m.keys()], [`e3/eposta/${ID}.json`]);
  assert.deepEqual(JSON.parse(k.m.get(`e3/eposta/${ID}.json`)), { messageId: 'cf-ileti-1', at: '2026-12-24T00:00:00.000Z' });
  assert.ok(!gunluk.join('\n').includes('ornek.com'), 'günlükte adres olmamalı');
});

test('aynı idempotencyKey ikinci kez GÖNDERMEZ (yanıtı kaybolan istek, eski yedekten dönüş); yeni belirteç yeni e-postadır', async () => {
  const { d, gonderilen } = kur();
  await epostaGonder(post(ISTEK), d);
  const r = await epostaGonder(post(ISTEK), d);
  assert.deepEqual(await r.json(), { ok: true, messageId: 'cf-ileti-1', tekrar: true });
  assert.equal(gonderilen.length, 1);
  await epostaGonder(post({ ...ISTEK, idempotencyKey: `${ID}_${TOKEN}` }), d);
  assert.equal(gonderilen.length, 2);
});

test('R2 arızası e-postayı engellemez: işaret okunamasa/yazılamasa da gönderilir ve 200 döner', async () => {
  const bozuk = { get: async () => { throw new Error('r2'); }, put: async () => { throw new Error('r2'); } };
  const { d, gonderilen, gunluk } = kur({ kova: bozuk });
  assert.equal((await epostaGonder(post(ISTEK), d)).status, 200);
  assert.equal(gonderilen.length, 1);
  assert.equal(gunluk.filter((s) => s.includes('işareti')).length, 2);
});

test('hata kodu → sınıf → HTTP durumu; başarısız gönderim işaret YAZMAZ, günlükte adres ve hata metni yok', async () => {
  const TABLO = {
    E_SENDER_DOMAIN_NOT_AVAILABLE: ['not_ready', 503],
    E_SENDER_DOMAIN_NOT_CONFIGURED: ['not_ready', 503],
    E_EMAIL_SENDING_NOT_READY: ['not_ready', 503],
    E_RECIPIENT_PLAN_RESTRICTED: ['not_ready', 503],
    E_RECIPIENT_NOT_ALLOWED: ['not_ready', 503],
    E_ACCOUNT_SUSPENDED: ['not_ready', 503],
    E_RATE_LIMIT_EXCEEDED: ['transient', 502],
    E_DAILY_LIMIT_EXCEEDED: ['transient', 502],
    E_INTERNAL_SERVER_ERROR: ['transient', 502],
    E_DELIVERY_FAILED: ['transient', 502],
    E_RECIPIENT_SUPPRESSED: ['recipient', 422],
    E_VALIDATION_ERROR: ['permanent', 422],
    E_FIELD_MISSING: ['permanent', 422],
    E_SENDER_NOT_VERIFIED: ['permanent', 422],
    E_CONTENT_TOO_LARGE: ['permanent', 422],
    E_TOO_MANY_RECIPIENTS: ['permanent', 422],
    E_HEADER_NOT_ALLOWED: ['permanent', 422],
    E_HEADERS_TOO_MANY: ['permanent', 422],
    // Belgede olmayan yeni bir kod e-postayı kaybettirmez: geçici sayılır
    E_YENI_BIR_KOD: ['transient', 502],
  };
  for (const [kod, [sinif, durum]] of Object.entries(TABLO)) {
    const { d, kova: k, gunluk } = kur({ baglama: { send: async () => { throw kodlu(kod); } } });
    const r = await epostaGonder(post(ISTEK), d);
    assert.equal(r.status, durum, kod);
    assert.deepEqual(await r.json(), { ok: false, code: kod, sinif }, kod);
    assert.equal(k.m.size, 0, `${kod}: işaret yazılmamalı`);
    assert.ok(!/ornek\.com|reddedildi/.test(gunluk.join('\n')), `${kod}: günlük adres ya da hata metni taşımamalı`);
  }
  assert.deepEqual(hataSinifla(new TypeError('x')), { code: 'tur_hatasi', sinif: 'permanent' });
  assert.deepEqual(hataSinifla(new Error('x')), { code: 'bilinmeyen_hata', sinif: 'transient' });
  // Kod alanına gömülmüş adres/metin dışarı sızmaz
  assert.deepEqual(hataSinifla({ code: 'E_X ad@ornek.com' }), { code: 'bilinmeyen_hata', sinif: 'transient' });
});

test('bağlama yok ya da kip kapalı (gizli staging): 503 baglama_yok, hiçbir şey gönderilmez', async () => {
  const yok = kur({ baglama: undefined });
  const r1 = await epostaGonder(post(ISTEK), yok.d);
  assert.equal(r1.status, 503);
  assert.deepEqual(await r1.json(), { ok: false, code: 'baglama_yok', sinif: 'not_ready' });
  const kapali = kur({ gonderimAcik: false });
  assert.equal((await epostaGonder(post(ISTEK), kapali.d)).status, 503);
  assert.equal(kapali.gonderilen.length, 0);
});

test('geçersiz istek 400: dizi/çoklu alıcı, satır sonlu konu, biçimsiz anahtar, boş metin, büyük gövde, bozuk JSON', async () => {
  const kotu = [
    { ...ISTEK, to: ['a@ornek.com', 'b@ornek.com'] },
    { ...ISTEK, to: 'a@ornek.com, b@ornek.com' },
    { ...ISTEK, to: 'Ad <a@ornek.com>' },
    { ...ISTEK, to: 'adres-degil' },
    { ...ISTEK, subject: 'Konu\r\nBcc: x@ornek.com' },
    { ...ISTEK, subject: '  ' },
    { ...ISTEK, idempotencyKey: '../db/son' },
    { ...ISTEK, idempotencyKey: undefined },
    { ...ISTEK, purpose: 'Karşılama!' },
    { ...ISTEK, text: '' },
    { ...ISTEK, html: 5 },
    [ISTEK],
    'json değil',
    { ...ISTEK, text: 'x'.repeat(EPOSTA_GOVDE_SINIRI) },
  ];
  for (const g of kotu) {
    const { d, gonderilen } = kur();
    const r = await epostaGonder(post(g), d);
    assert.equal(r.status, 400, JSON.stringify(g).slice(0, 120));
    assert.deepEqual(await r.json(), { ok: false, code: 'gecersiz_istek', sinif: 'permanent' });
    assert.equal(gonderilen.length, 0);
  }
  const { d } = kur();
  assert.equal((await epostaGonder(post(ISTEK, '/v1/baska'), d)).status, 404);
  assert.equal((await epostaGonder(new Request(`http://${EPOSTA_HOST}/v1/gonder`), d)).status, 405);
});

test('zaman aşımı 502 geçici; gönderim SONRADAN tamamlanırsa işaret yine yazılır (yeniden deneme çift göndermez)', async () => {
  let bitir;
  const { d, kova: k } = kur({
    baglama: { send: () => new Promise((r) => { bitir = () => r({ messageId: 'gec-gelen' }); }) },
    zamanAsimiMs: 10,
  });
  const r = await epostaGonder(post(ISTEK), d);
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { ok: false, code: 'zaman_asimi', sinif: 'transient' });
  assert.equal(k.m.size, 0);
  bitir();
  await new Promise((s) => setTimeout(s, 5));
  const r2 = await epostaGonder(post(ISTEK), d);
  assert.deepEqual(await r2.json(), { ok: true, messageId: 'gec-gelen', tekrar: true });
});

test('kimlik döndürmeyen "başarı" gönderildi sayılmaz', async () => {
  const { d, kova: k } = kur({ baglama: { send: async () => ({}) } });
  const r = await epostaGonder(post(ISTEK), d);
  assert.equal(r.status, 502);
  assert.equal((await r.json()).code, 'kimlik_yok');
  assert.equal(k.m.size, 0);
});

test('işaret temizliği: yalnız e<n>/eposta/ altında 30 günden eski nesneler silinir', async () => {
  const simdi = Date.UTC(2026, 11, 24);
  const gun = 86_400_000;
  const nesneler = new Map([
    ['e3/eposta/eski.json', simdi - 31 * gun],
    ['e3/eposta/yeni.json', simdi - 29 * gun],
    ['e2/eposta/eski.json', simdi - 90 * gun],
    ['e3/db/son.dump', simdi - 90 * gun],
    ['e3/erisim-kaydi/2024/12/31/x.gz', simdi - 90 * gun],
  ]);
  const silinen = [];
  const kovaSahte = {
    list: async ({ prefix = '', delimiter }) => {
      const eslesen = [...nesneler].filter(([k]) => k.startsWith(prefix));
      if (delimiter) return { objects: [], delimitedPrefixes: [...new Set(eslesen.map(([k]) => prefix + k.slice(prefix.length).split('/')[0] + '/'))], truncated: false };
      return { objects: eslesen.map(([key, ms]) => ({ key, uploaded: new Date(ms) })), truncated: false };
    },
    delete: async (a) => void silinen.push(...a),
  };
  assert.equal(await epostaIsaretleriniTemizle(kovaSahte, simdi), 2);
  assert.deepEqual(silinen.sort(), ['e2/eposta/eski.json', 'e3/eposta/eski.json']);
});

// --- Gerçek giriş dosyası (src/index.ts) ---------------------------------------------------------------------

register('./test-destek/kancalar.mjs', import.meta.url);
const giris = await import('../src/index.ts');

function workerOrtami(ozel = {}) {
  const gonderilen = [];
  const containeraGiden = [];
  const app = {
    istekDurumu: async () => ({ hazir: true }),
    surumEsitlemeOzeti: async () => null,
    drainWebhooks: async () => ({}),
    vekilZamanAsimi: async () => undefined,
    fetch: async (r) => {
      containeraGiden.push(r.url);
      return new Response('uygulama 404', { status: 404 });
    },
  };
  const env = {
    DEPLOY_MODE: 'domain',
    APP_BASE_URL: 'https://yemekgelsin.net',
    DATA_EPOCH: '3',
    EMAIL_FROM_ADDRESS: 'bilgi@yemekgelsin.net',
    EMAIL_FROM_NAME: 'Yemek Gelsin',
    EMAIL_REPLY_TO: 'destek@yemekgelsin.net',
    BACKUPS: kova(),
    APP: { idFromName: () => 'id', get: () => app },
    ERISIM_KAYDI: { idFromName: () => 'id', get: () => ({ ekle: async () => undefined }) },
    EPOSTA: { send: async (i) => { gonderilen.push(i); return { messageId: 'cf-1' }; } },
    ...ozel,
  };
  return { env, gonderilen, containeraGiden };
}

test('DIŞ DÜNYADAN ULAŞILAMAZ: Worker\'ın fetch işleyicisi hiçbir adres/başlıkla e-posta göndermez', async () => {
  const { env, gonderilen } = workerOrtami();
  const bekleyen = [];
  const ctx = { waitUntil: (p) => bekleyen.push(p), passThroughOnException: () => {} };
  const adresler = [
    'https://yemekgelsin.net/v1/gonder',
    'https://yemekgelsin.net/api/v1/gonder',
    'https://yemekgelsin.net/__yg/eposta',
    'https://siparisinonunde-dev.ornek.workers.dev/v1/gonder',
    // Sahte Host: istek Worker'a bu adla ulaşsa bile
    'http://eposta.internal/v1/gonder',
    'https://eposta.internal/v1/gonder',
  ];
  for (const url of adresler) {
    const r = await giris.default.fetch(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-host': EPOSTA_HOST },
        body: JSON.stringify(ISTEK),
      }),
      env,
      ctx,
    );
    assert.notEqual(r.status, 200, url);
  }
  await Promise.all(bekleyen);
  assert.equal(gonderilen.length, 0, 'dışarıdan gelen istek e-posta göndermemeli');
});

test('CONTAINER\'DAN ulaşılır: gerçek ContainerProxy eposta.internal isteğini bağlamaya, yedek.internal isteğini yedeğe verir', async () => {
  const { env, gonderilen } = workerOrtami();
  const vekil = new giris.ContainerProxy(
    { props: { className: 'AppContainer', containerId: 'test', enableInternet: true, interceptAll: false } },
    env,
  );
  const r = await vekil.fetch(post(ISTEK));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).messageId, 'cf-1');
  assert.equal(gonderilen.length, 1);
  assert.equal((await vekil.fetch(new Request('http://yedek.internal/e3/db'))).status, 404, 'yedek ucu bozulmamalı');
});

test('gizli staging kipinde bağlama yanlışlıkla dağıtılsa bile gerçek e-posta GİTMEZ', async () => {
  const { env, gonderilen } = workerOrtami({ DEPLOY_MODE: 'staging' });
  const r = await giris.AppContainer.outboundByHost[EPOSTA_HOST](post(ISTEK), env);
  assert.equal(r.status, 503);
  assert.equal(gonderilen.length, 0);
});
