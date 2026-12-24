// Kritik uyarının e-posta yolu ve worker gözcüsü (src/uyari-eposta.ts, src/alert.ts; denetim 24.12.2026 ISL-04).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { test } from 'node:test';
import { UYARI_METNI, uyariGovdesi, workerGozcuTuru, workerSaglikliMi, workerUyariAyrinti } from '../src/alert.ts';
import {
  UYARI_ALICI_ANAHTARI,
  UYARI_EPOSTA_GUNLUK,
  UYARI_EPOSTA_SOGUMA_MS,
  uyariAdresiGecerli,
  uyariEpostasiGonder,
  uyariIstegiCoz,
} from '../src/uyari-eposta.ts';

const SAAT = 60 * 60_000;
const ALICI = 'yonetici@ornek.test';
const uyari = (olay = 'container_baslatilamadi', over = {}) => ({ kaynak: 'worker', olay, mesaj: UYARI_METNI[olay]?.metin ?? olay, ayrinti: { sonuc: 'zaman_asimi' }, ...over });

function kur(over = {}) {
  const m = new Map([[UYARI_ALICI_ANAHTARI, ALICI]]);
  const giden = [];
  const saat = { ms: Date.UTC(2026, 11, 24, 9) };
  const d = {
    depo: { get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v) },
    baglama: { send: async (i) => (giden.push(i), { messageId: 'x' }) },
    gonderen: { email: 'bilgi@ornek.test', name: 'Yemek Gelsin' },
    simdi: () => saat.ms,
    ...over,
  };
  return { m, giden, saat, d };
}

test('kritik uyarı kayıtlı yöneticiye gider; aynı uyarı 6 saat, farklı uyarı günde 5 ile sınırlı', async () => {
  const { giden, saat, d } = kur();
  assert.equal(await uyariEpostasiGonder(uyari(), d), 'gonderildi');
  assert.equal(giden[0].to, ALICI);
  assert.match(giden[0].subject, /^Kritik uyarı: Site başlatılamadı/);
  assert.match(giden[0].text, /Uyarı kodu: container_baslatilamadi/);
  assert.match(giden[0].text, /12:00 \(İstanbul\)/);
  assert.equal(await uyariEpostasiGonder(uyari(), d), 'soguma');
  saat.ms += UYARI_EPOSTA_SOGUMA_MS;
  assert.equal(await uyariEpostasiGonder(uyari(), d), 'gonderildi');
  for (let i = 1; i < UYARI_EPOSTA_GUNLUK; i++) assert.equal(await uyariEpostasiGonder(uyari(`tur_${i}`), d), 'gonderildi');
  assert.equal(await uyariEpostasiGonder(uyari('tur_son'), d), 'gunluk_sinir');
  // Worker'ın hakkı bitse de container'ınki ayrıdır (ve tersi)
  assert.equal(await uyariEpostasiGonder(uyari('baska', { kaynak: 'container' }), d), 'gonderildi');
  saat.ms += 24 * SAAT;
  assert.equal(await uyariEpostasiGonder(uyari('tur_son'), d), 'gonderildi');
});

test('gönderilemeyen uyarı hakkı harcamaz, hata atmaz ve günlüğe adres yazmaz', async () => {
  const satirlar = [];
  const eski = console.error;
  console.error = (...a) => satirlar.push(a.map(String).join(' '));
  try {
    const { d, giden } = kur({
      baglama: {
        send: async () => {
          throw Object.assign(new Error(`${ALICI} reddedildi`), { code: 'E_SENDER_DOMAIN_NOT_CONFIGURED' });
        },
      },
    });
    assert.equal(await uyariEpostasiGonder(uyari(), d), 'gonderilemedi');
    d.baglama = { send: async (i) => (giden.push(i), {}) };
    assert.equal(await uyariEpostasiGonder(uyari(), d), 'gonderildi');
    // Yanıt vermeyen sağlayıcı bekletmez
    d.baglama = { send: () => new Promise(() => {}) };
    d.zamanAsimiMs = 10;
    assert.equal(await uyariEpostasiGonder(uyari('baska'), d), 'gonderilemedi');
    // Depo bozuksa da hata yukarı çıkmaz
    d.depo = { get: async () => { throw new Error('depo'); }, put: async () => {} };
    assert.equal(await uyariEpostasiGonder(uyari('baska'), d), 'gonderilemedi');
  } finally {
    console.error = eski;
  }
  assert.equal(satirlar.join('\n').includes(ALICI), false);
  assert.match(satirlar[0], /E_SENDER_DOMAIN_NOT_CONFIGURED/);
});

test('alıcı bilinmiyorsa ya da bağlama yoksa gönderilmez', async () => {
  const { m, d, giden } = kur();
  m.delete(UYARI_ALICI_ANAHTARI);
  assert.equal(await uyariEpostasiGonder(uyari(), d), 'alici_yok');
  assert.equal(await uyariEpostasiGonder(uyari(), kur({ baglama: undefined }).d), 'kanal_yok');
  assert.equal(giden.length, 0);
  assert.equal(uyariAdresiGecerli('a@x.net, b@y.net'), false);
  assert.equal(uyariAdresiGecerli(ALICI), true);
});

test('container isteği: yalnız kritik ve geçerli gövde; telefon ve adres e-postaya girmez', async () => {
  const govde = { service: 'yemekgelsin-api', kind: 'jobs_dlq_threshold', severity: 'critical', message: 'Biriken iş: +905321234567, ali@ornek.com', data: { adet: 12, ic: { a: 1 } } };
  const u = uyariIstegiCoz(JSON.stringify(govde));
  assert.equal(u.kaynak, 'container');
  assert.deepEqual(u.ayrinti, { adet: 12 });
  const { d, giden } = kur();
  await uyariEpostasiGonder(u, d);
  assert.doesNotMatch(JSON.stringify(giden[0]).replaceAll(ALICI, ''), /905321234567|ali@ornek/);
  for (const bozuk of ['{', 'null', JSON.stringify({ ...govde, severity: 'warning' }), JSON.stringify({ ...govde, kind: 'A B' }), JSON.stringify({ ...govde, message: '' })]) {
    assert.equal(uyariIstegiCoz(bozuk), null, bozuk);
  }
});

test('uyarı gövdesi Slack/Telegram (text) ve Discord (content) için tek satır Türkçe metin taşır', () => {
  for (const olay of Object.keys(UYARI_METNI)) {
    const g = uyariGovdesi(olay, { durum: 503 });
    assert.equal(g.text, g.content);
    assert.match(g.text, /^Yemek Gelsin: .+ \(.+; durum=503\)$/);
    assert.equal(g.text.includes('\n'), false);
  }
});

test('worker gözcüsü: tek kötü tur uyarı değildir, ikincisi uyarır, sonra saatte bir; düzelince sayaç sıfırlanır', () => {
  let ham;
  const tur = (saglikli, ms) => {
    const r = workerGozcuTuru(ham, saglikli, ms);
    ham = r.kayit;
    return r.uyar;
  };
  assert.equal(tur(false, 0), false);
  assert.equal(tur(false, 5 * 60_000), true);
  assert.equal(tur(false, 10 * 60_000), false);
  assert.equal(tur(false, 5 * 60_000 + SAAT), true);
  assert.equal(tur(true, 2 * SAAT + 60_000), false);
  assert.equal(tur(false, 4 * SAAT), false, 'düzeldikten sonra yeniden iki tur aranır');
  assert.equal(workerSaglikliMi({ ok: false }), false);
  assert.equal(workerSaglikliMi(null), null);
  assert.deepEqual(workerUyariAyrinti({ ok: false, db: 'up', jobLagSec: 900, stuckJobs: 1, jobType: 'x' }), { db: 'up', gecikmeSn: 900, takiliIs: 1 });
});

// --- Gerçek giriş dosyası --------------------------------------------------------------------------------
register('./test-destek/kancalar.mjs', import.meta.url);
const giris = await import('../src/index.ts');

function ortam(ozel = {}) {
  const cagrilar = [];
  const app = {
    uyariEpostasi: async (u) => (cagrilar.push(['uyari', u]), 'gonderildi'),
    uyariAlicisiYaz: async (e) => void cagrilar.push(['alici', e]),
  };
  return {
    cagrilar,
    env: {
      DEPLOY_MODE: 'domain',
      APP_BASE_URL: 'https://yemekgelsin.net',
      DATA_EPOCH: '3',
      APP: { idFromName: () => 'id', get: () => app },
      ERISIM_KAYDI: { idFromName: () => 'id', get: () => ({ ekle: async () => undefined }) },
      BACKUPS: { list: async () => { throw new Error('R2'); } },
      ...ozel,
    },
  };
}

test('container uçları: uyarı ve alıcı bildirimi DO\'ya gider; geçersiz adres 400', async () => {
  const { env, cagrilar } = ortam();
  const uc = (yol, govde) => giris.AppContainer.outboundByHost['eposta.internal'](new Request(`http://eposta.internal${yol}`, { method: 'POST', body: JSON.stringify(govde) }), env);
  assert.equal((await uc('/v1/uyari-alicisi', { eposta: ALICI })).status, 200);
  assert.equal((await uc('/v1/uyari-alicisi', { eposta: null })).status, 200);
  assert.equal((await uc('/v1/uyari-alicisi', { eposta: 'bozuk' })).status, 400);
  assert.equal((await uc('/v1/uyari-alicisi', {})).status, 400);
  assert.equal((await uc('/v1/uyari', { kind: 'x', severity: 'critical', message: 'm' })).status, 200);
  assert.equal((await uc('/v1/uyari', { kind: 'x', severity: 'info', message: 'm' })).status, 400);
  assert.deepEqual(cagrilar.map((c) => c[0]), ['alici', 'alici', 'uyari']);
});

test('dış dünyadan uyarı ucuna ulaşılamaz', async () => {
  const { env, cagrilar } = ortam();
  Object.assign(env.APP.get(), { istekDurumu: async () => ({ hazir: true }), surumEsitlemeOzeti: async () => null, vekilZamanAsimi: async () => undefined, fetch: async () => new Response('yok', { status: 404 }) });
  for (const url of ['https://yemekgelsin.net/v1/uyari', 'http://eposta.internal/v1/uyari-alicisi']) {
    const bekleyen = [];
    await giris.default.fetch(new Request(url, { method: 'POST', body: JSON.stringify({ eposta: ALICI }) }), env, { waitUntil: (p) => bekleyen.push(p), passThroughOnException() {} });
    await Promise.allSettled(bekleyen);
  }
  assert.equal(cagrilar.length, 0);
});

test('Worker uyarısı: webhook adresi yokken kritik olan e-postaya düşer, adres varken düşmez', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function uyariVer('), src.indexOf('/** Container → kritik uyarı'));
  assert.match(fn, /if \(await uyariGonder\(env\.ALERT_WEBHOOK_URL, olay, ayrinti\)\) return true;/);
  assert.match(fn, /if \(!kritik\) return false;/);
  // Uyarıların tamamı bu iki kapıdan geçer: doğrudan uyariGonder çağrısı kalmamalı
  assert.equal((src.match(/uyariGonder\(/g) ?? []).length, 2);
  const sched = src.slice(src.indexOf('async scheduled('));
  assert.match(sched, /'worker_takildi', workerUyariAyrinti\(govde\)/);
});
