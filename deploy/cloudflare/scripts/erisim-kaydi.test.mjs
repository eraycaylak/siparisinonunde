// src/erisim-kaydi.ts: 5651 erişim (trafik) kaydı — maskeleme, sorgu dizesinin atılması, toplu yazım, 2 yıllık saklama
// temizliği ve gizli staging'de kapalı olması (00 §9 "Platform künyesi…" madde 5; 08 §2.8 satır 10; 15 §13).
// Çalıştır: npm test (node --test; Node .ts dosyasındaki türleri ayıklar).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import {
  BOSALTMA_ARALIGI_MS,
  ERKEN_BOSALTMA_SATIR,
  ERISIM_KAYDI_DIZINI,
  MASKE,
  OKUMA_BASINA_SATIR,
  SAKLAMA_GUN,
  UA_UZUNLUK,
  YOL_UZUNLUK,
  bekleyenSonrasi,
  erisimKaydiKokleri,
  erisimKaydiOlustur,
  erisimKaydiOneki,
  erisimKaydiniTemizle,
  erkenBosaltmaAlarmi,
  gunSilinirMi,
  maskeliYol,
  nesneAnahtari,
  saatGrubu,
  saklamaKesimiMs,
  silinecekGunler,
  tamponuBosalt,
  temizlikZamaniMi,
} from '../src/erisim-kaydi.ts';
import { modeSettings } from '../src/mode.ts';
import { stripJsonc } from './jsonc.mjs';

const GUN = 86_400_000;
const BELIRTEC = 'Gz7kQp2XyZ_aB9cD-eF';

// --- Maskeleme ------------------------------------------------------------------------------------------

test('maskeleme: her gizli belirteç kalıbı maskelenir', () => {
  const ornekler = [
    [`/m/${BELIRTEC}`, `/m/${MASKE}`],
    [`/t/${BELIRTEC}`, `/t/${MASKE}`],
    [`/api/v1/store/track/${BELIRTEC}`, `/api/v1/store/track/${MASKE}`],
    [`/api/v1/public/menu-link/${BELIRTEC}`, `/api/v1/public/menu-link/${MASKE}`],
    [`/api/v1/webhooks/wa/shared/${BELIRTEC}`, `/api/v1/webhooks/wa/shared/${MASKE}`],
    [`/api/v1/webhooks/wa/${BELIRTEC}`, `/api/v1/webhooks/wa/${MASKE}`],
  ];
  for (const [ham, beklenen] of ornekler) {
    const sonuc = maskeliYol(ham);
    assert.equal(sonuc, beklenen, ham);
    assert.ok(!sonuc.includes(BELIRTEC), `belirteç sızdı: ${ham}`);
  }
});

test('maskeleme: belirteçten sonraki bölümler korunur, yalnız belirteç gider', () => {
  assert.equal(maskeliYol(`/t/${BELIRTEC}/fis`), `/t/${MASKE}/fis`);
  assert.equal(maskeliYol(`/api/v1/webhooks/wa/shared/${BELIRTEC}/`), `/api/v1/webhooks/wa/shared/${MASKE}/`);
});

test('maskeleme: büyük harf, ardışık/ters eğik çizgi ve yüzde kodlaması maskeden kaçamaz', () => {
  const kacislar = [
    `/T/${BELIRTEC}`,
    `//t//${BELIRTEC}`,
    `/%74/${BELIRTEC}`, // %74 = t
    `/%2574/${BELIRTEC}`, // iç içe kodlama
    `/t%2F${BELIRTEC}`, // kodlanmış eğik çizgi
    `/API/V1/Webhooks/WA/Shared/${BELIRTEC}`,
    `/api/v1/webhooks/wa/shared%2F${BELIRTEC}`,
    `\\m\\${BELIRTEC}`,
    `/t/${encodeURIComponent(BELIRTEC + '/ek')}`,
  ];
  for (const ham of kacislar) {
    const sonuc = maskeliYol(ham);
    assert.ok(!sonuc.includes(BELIRTEC), `belirteç sızdı: ${ham} → ${sonuc}`);
    assert.ok(sonuc.includes(MASKE), `maske yok: ${ham} → ${sonuc}`);
  }
});

test('maskeleme: belirteç taşımayan yollar olduğu gibi kalır', () => {
  for (const yol of ['/', '/s/bozok-pide', '/s/bozok-pide/yasal/islem-rehberi', '/q/AB12', '/tarif', '/m', '/t/', '/api/v1/webhooks/wa', '/api/v1/store/bozok-pide', '/panel/siparisler']) {
    assert.equal(maskeliYol(yol), yol, yol);
  }
});

test('sorgu dizesi ve parça atılır (kurye ?t=, vitrin ?l= belirteçleri kayda girmez)', () => {
  assert.equal(maskeliYol(`/kurye/giris?t=${BELIRTEC}`), '/kurye/giris');
  assert.equal(maskeliYol(`/s/bozok-pide?l=${BELIRTEC}#sepet`), '/s/bozok-pide');
  const kayit = erisimKaydiOlustur(
    { url: `https://yemekgelsin.net/s/bozok-pide?l=${BELIRTEC}&src=qr`, method: 'GET', headers: new Headers() },
    200,
    0,
  );
  assert.equal(kayit.yol, '/s/bozok-pide');
  assert.ok(!JSON.stringify(kayit).includes(BELIRTEC));
  assert.ok(!JSON.stringify(kayit).includes('src=qr'));
});

test('uzun yol maskeden SONRA kısaltılır', () => {
  const uzun = `/t/${BELIRTEC}/${'x'.repeat(5000)}`;
  const sonuc = maskeliYol(uzun);
  assert.equal(sonuc.length, YOL_UZUNLUK);
  assert.ok(sonuc.startsWith(`/t/${MASKE}/`));
});

// --- Kayıt ----------------------------------------------------------------------------------------------

test('kayıt: asgari alanlar; IP tam, UA kısaltılmış; çerez ve authorization YOK', () => {
  const headers = new Headers({
    'cf-connecting-ip': '2a02:ff0:1234:5678::9',
    'user-agent': `Mozilla/5.0 ${'a'.repeat(1000)}`,
    'cf-ray': '8f1a2b3c4d5e6f7a-IST',
    cookie: 'yg_oturum=gizli',
    authorization: 'Basic Z2l6bGk=',
  });
  const kayit = erisimKaydiOlustur(
    { url: `https://yemekgelsin.net/t/${BELIRTEC}?x=1`, method: 'post', headers },
    302,
    Date.UTC(2026, 11, 12, 3, 4, 5, 6),
  );
  assert.deepEqual(Object.keys(kayit).sort(), ['durum', 'host', 'ip', 'ray', 'ua', 'yol', 'yontem', 'zaman']);
  assert.equal(kayit.zaman, '2026-12-12T03:04:05.006Z');
  assert.equal(kayit.ip, '2a02:ff0:1234:5678::9');
  assert.equal(kayit.yontem, 'POST');
  assert.equal(kayit.host, 'yemekgelsin.net');
  assert.equal(kayit.yol, `/t/${MASKE}`);
  assert.equal(kayit.durum, 302);
  assert.equal(kayit.ua.length, UA_UZUNLUK);
  assert.equal(kayit.ray, '8f1a2b3c4d5e6f7a-IST');
  const json = JSON.stringify(kayit);
  assert.ok(!json.includes('gizli') && !json.includes('Z2l6bGk='), 'çerez/authorization kayda girmemeli');
});

test('kayıt: başlık yoksa alanlar null', () => {
  const kayit = erisimKaydiOlustur({ url: 'https://x.workers.dev/', method: 'GET', headers: new Headers() }, 404, 0);
  assert.equal(kayit.ip, null);
  assert.equal(kayit.ua, null);
  assert.equal(kayit.ray, null);
  assert.equal(kayit.host, 'x.workers.dev');
});

// --- Anahtarlar -----------------------------------------------------------------------------------------

test('anahtar: dönem önekli, YYYY/MM/DD/<saat>-… biçiminde, gzip NDJSON', () => {
  assert.equal(erisimKaydiOneki('3'), `e3/${ERISIM_KAYDI_DIZINI}/`);
  assert.equal(erisimKaydiOneki(''), `${ERISIM_KAYDI_DIZINI}/`);
  assert.equal(erisimKaydiOneki('3x'), `${ERISIM_KAYDI_DIZINI}/`);
  assert.equal(saatGrubu('2026-01-05T07:59:59.999Z', 0), '2026/01/05/07');
  assert.equal(saatGrubu('bozuk', Date.UTC(2026, 0, 2, 23)), '2026/01/02/23');
  assert.equal(nesneAnahtari('3', '2026/01/05/07', 1767599999999, 'abcd1234'), 'e3/erisim-kaydi/2026/01/05/07-01767599999999-abcd1234.ndjson.gz');
});

// --- Toplu yazım ----------------------------------------------------------------------------------------

/** Bellek içi tampon (DO SQLite taklidi). */
function bellekDeposu(satirlar = []) {
  let id = 0;
  const rows = satirlar.map((satir) => ({ id: ++id, satir }));
  return {
    rows,
    okumalar: 0,
    oku(limit) {
      this.okumalar++;
      return rows.slice(0, limit).map((r) => ({ ...r }));
    },
    sil(sonId) {
      while (rows.length && rows[0].id <= sonId) rows.shift();
    },
    ekle(satir) {
      rows.push({ id: ++id, satir });
    },
  };
}

/** Bellek içi R2 taklidi: put/list (prefix, delimiter, cursor)/delete. */
function sahteKova({ putHatasi = null } = {}) {
  const store = new Map();
  const sayac = { put: 0, list: 0, delete: 0 };
  return {
    store,
    sayac,
    async put(key, value, opts) {
      sayac.put++;
      if (putHatasi && putHatasi(key)) throw new Error('R2 yazılamadı');
      store.set(key, { value, opts });
    },
    async list({ prefix = '', delimiter, cursor, limit = 1000 } = {}) {
      sayac.list++;
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const objects = [];
      const prefixes = new Set();
      for (const k of keys) {
        if (delimiter) {
          const i = k.indexOf(delimiter, prefix.length);
          if (i >= 0) {
            prefixes.add(k.slice(0, i + 1));
            continue;
          }
        }
        objects.push({ key: k });
      }
      const all = [...objects.map((o) => ({ t: 'o', v: o })), ...[...prefixes].sort().map((p) => ({ t: 'p', v: p }))];
      const start = cursor ? Number(cursor) : 0;
      const page = all.slice(start, start + limit);
      const truncated = start + limit < all.length;
      return {
        objects: page.filter((x) => x.t === 'o').map((x) => x.v),
        delimitedPrefixes: page.filter((x) => x.t === 'p').map((x) => x.v),
        truncated,
        cursor: truncated ? String(start + limit) : undefined,
      };
    },
    async delete(keys) {
      sayac.delete++;
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  };
}

const satir = (zaman, yol = '/') => JSON.stringify({ zaman, ip: '203.0.113.9', yontem: 'GET', host: 'yemekgelsin.net', yol, durum: 200, ua: null, ray: null });
const nesneSatirlari = (kova, key) => gunzipSync(Buffer.from(kova.store.get(key).value)).toString('utf8').trimEnd().split('\n');

test('toplu yazım: bir turdaki bütün satırlar TEK nesneye yazılır, sonra tampondan silinir', async () => {
  const satirlar = Array.from({ length: 250 }, (_, i) => satir(`2026-12-12T10:15:${String(i % 60).padStart(2, '0')}.000Z`, `/s/a${i}`));
  const depo = bellekDeposu(satirlar);
  const kova = sahteKova();
  const ozet = await tamponuBosalt(depo, { kova, epoch: '3', simdi: () => Date.UTC(2026, 11, 12, 10, 16), rastgele: () => 'r1' });
  assert.equal(ozet.satir, 250);
  assert.equal(ozet.nesne, 1, 'istek başına değil, tur başına bir nesne');
  assert.equal(kova.sayac.put, 1);
  const [anahtar] = ozet.anahtarlar;
  assert.match(anahtar, /^e3\/erisim-kaydi\/2026\/12\/12\/10-\d{14}-r1\.ndjson\.gz$/);
  assert.deepEqual(nesneSatirlari(kova, anahtar), satirlar);
  assert.equal(kova.store.get(anahtar).opts.customMetadata.satir, '250');
  assert.equal(depo.rows.length, 0, 'yazılan satırlar tampondan silinmeli');
});

test('toplu yazım: saat/gün sınırındaki tur her saate ayrı nesne yazar', async () => {
  const depo = bellekDeposu([satir('2026-12-31T23:59:58.000Z'), satir('2027-01-01T00:00:01.000Z'), satir('2027-01-01T00:00:30.000Z')]);
  const kova = sahteKova();
  const ozet = await tamponuBosalt(depo, { kova, epoch: '3', simdi: () => Date.UTC(2027, 0, 1, 0, 1), rastgele: () => 'r' });
  assert.equal(ozet.nesne, 2);
  const anahtarlar = [...kova.store.keys()].sort();
  assert.ok(anahtarlar[0].startsWith('e3/erisim-kaydi/2026/12/31/23-'));
  assert.ok(anahtarlar[1].startsWith('e3/erisim-kaydi/2027/01/01/00-'));
  assert.equal(nesneSatirlari(kova, anahtarlar[1]).length, 2);
});

test('toplu yazım: boş tampon R2\'ye hiç yazmaz', async () => {
  const kova = sahteKova();
  const ozet = await tamponuBosalt(bellekDeposu(), { kova, epoch: '3', simdi: () => 0 });
  assert.deepEqual(ozet, { satir: 0, nesne: 0, anahtarlar: [] });
  assert.equal(kova.sayac.put, 0);
});

test('toplu yazım: R2 hatasında hiçbir satır silinmez (kayıp yok, sonraki tur yeniden dener)', async () => {
  const depo = bellekDeposu([satir('2026-12-12T10:00:00.000Z'), satir('2026-12-12T11:00:00.000Z')]);
  const kova = sahteKova({ putHatasi: (k) => k.includes('/11-') });
  await assert.rejects(tamponuBosalt(depo, { kova, epoch: '3', simdi: () => Date.UTC(2026, 11, 12, 11, 1) }));
  assert.equal(depo.rows.length, 2);
});

test('toplu yazım: tur sürerken eklenen satır silinmez (silme okunan son id\'ye kadardır)', async () => {
  const depo = bellekDeposu([satir('2026-12-12T10:00:00.000Z')]);
  const kova = sahteKova();
  const asilPut = kova.put.bind(kova);
  kova.put = async (...a) => {
    depo.ekle(satir('2026-12-12T10:00:59.000Z', '/sonra'));
    return asilPut(...a);
  };
  await tamponuBosalt(depo, { kova, epoch: '3', simdi: () => Date.UTC(2026, 11, 12, 10, 1) });
  // Okunan satır R2'de; yazım sırasında gelen satır tamponda kalır (sonraki alarm turu yazar)
  assert.equal(depo.rows.length, 1);
  assert.ok(depo.rows[0].satir.includes('/sonra'), 'yeni satır kaybolmamalı');
});

test('toplu yazım: birikmiş tampon birden çok okumada boşalır', async () => {
  const n = OKUMA_BASINA_SATIR + 7;
  const depo = bellekDeposu(Array.from({ length: n }, () => satir('2026-12-12T10:00:00.000Z')));
  const kova = sahteKova();
  const ozet = await tamponuBosalt(depo, { kova, epoch: '3', simdi: () => Date.UTC(2026, 11, 12, 10, 1) });
  assert.equal(ozet.satir, n);
  assert.equal(depo.okumalar, 2);
  assert.equal(depo.rows.length, 0);
});

// --- Saklama (2 yıl) ------------------------------------------------------------------------------------

test('saklama: kesim bugünün UTC başından 731 gün önce; günün tamamı kesimden önceyse silinir', () => {
  assert.equal(SAKLAMA_GUN, 731);
  const simdi = Date.UTC(2026, 11, 12, 3, 0);
  const kesim = saklamaKesimiMs(simdi);
  assert.equal(kesim, Date.UTC(2026, 11, 12) - 731 * GUN);
  assert.equal(new Date(kesim).toISOString().slice(0, 10), '2024-12-11');
  assert.equal(gunSilinirMi(2024, 12, 10, simdi), true, 'kesimden önceki gün silinir');
  assert.equal(gunSilinirMi(2024, 12, 11, simdi), false, 'kesim günü kalır (son kaydı henüz 731 günlük değil)');
  assert.equal(gunSilinirMi(2025, 6, 1, simdi), false);
  assert.equal(gunSilinirMi(2023, 2, 31, simdi), false, 'geçersiz tarih silinmez');
  // Silinen günün en yeni kaydı bile en az 731 gün eskidir
  const enYeni = Date.UTC(2024, 11, 10, 23, 59, 59, 999);
  assert.ok(simdi - enYeni >= 731 * GUN);
});

test('saklama: temizlik günde bir, 03:00 UTC cron turunda', () => {
  assert.equal(temizlikZamaniMi(Date.UTC(2026, 11, 12, 3, 0)), true);
  assert.equal(temizlikZamaniMi(Date.UTC(2026, 11, 12, 3, 5)), false);
  assert.equal(temizlikZamaniMi(Date.UTC(2026, 11, 12, 2, 55)), false);
  assert.equal(temizlikZamaniMi(Date.UTC(2026, 11, 12, 15, 0)), false);
  let tur = 0;
  for (let t = Date.UTC(2026, 11, 12); t < Date.UTC(2026, 11, 13); t += 5 * 60_000) if (temizlikZamaniMi(t)) tur++;
  assert.equal(tur, 1, '5 dakikalık cron günde tam bir kez temizler');
});

function kayitliKova(anahtarlar) {
  const kova = sahteKova();
  for (const k of anahtarlar) kova.store.set(k, { value: new Uint8Array([1]) });
  return kova;
}

test('saklama: anahtar hesabı — yalnız 2 yıldan eski günler, BÜTÜN dönemlerde; yedekler ve tampon dokunulmaz', async () => {
  const simdi = Date.UTC(2026, 11, 12, 3, 0);
  const kova = kayitliKova([
    'e3/erisim-kaydi/2024/12/10/23-00000000000001-aa.ndjson.gz', // silinir
    'e3/erisim-kaydi/2024/12/10/22-00000000000002-bb.ndjson.gz', // silinir
    'e3/erisim-kaydi/2024/12/11/00-00000000000003-cc.ndjson.gz', // kalır (kesim günü)
    'e3/erisim-kaydi/2024/11/30/10-00000000000004-dd.ndjson.gz', // silinir
    'e3/erisim-kaydi/2026/12/12/02-00000000000005-ee.ndjson.gz', // kalır
    'e2/erisim-kaydi/2023/05/01/00-00000000000006-ff.ndjson.gz', // eski dönem: silinir
    'erisim-kaydi/2022/01/01/00-00000000000007-gg.ndjson.gz', // öneksiz dönem: silinir
    'e3/db/son.dump',
    'e3/db/gun-1.dump',
    'e3/webhook-tampon/00000000000001-abc.json',
    'e3/erisim-kaydi/notlar/benioku.txt', // biçim dışı klasör: dokunulmaz
  ]);
  assert.deepEqual((await erisimKaydiKokleri(kova)).sort(), ['e2/erisim-kaydi/', 'e3/erisim-kaydi/', 'erisim-kaydi/']);
  assert.deepEqual((await silinecekGunler(kova, simdi)).sort(), [
    'e2/erisim-kaydi/2023/05/01/',
    'e3/erisim-kaydi/2024/11/30/',
    'e3/erisim-kaydi/2024/12/10/',
    'erisim-kaydi/2022/01/01/',
  ]);
  const ozet = await erisimKaydiniTemizle(kova, simdi);
  assert.deepEqual(ozet, { gun: 4, nesne: 5, yarim: false });
  assert.deepEqual([...kova.store.keys()].sort(), [
    'e3/db/gun-1.dump',
    'e3/db/son.dump',
    'e3/erisim-kaydi/2024/12/11/00-00000000000003-cc.ndjson.gz',
    'e3/erisim-kaydi/2026/12/12/02-00000000000005-ee.ndjson.gz',
    'e3/erisim-kaydi/notlar/benioku.txt',
    'e3/webhook-tampon/00000000000001-abc.json',
  ]);
  // İkinci koşu bir şey silmez (idempotent)
  assert.deepEqual(await erisimKaydiniTemizle(kova, simdi), { gun: 0, nesne: 0, yarim: false });
});

test('saklama: kesimden yeni yıl/aylara inilmez (liste işlemi az kalır)', async () => {
  const simdi = Date.UTC(2026, 11, 12, 3, 0);
  const kova = kayitliKova(['e3/erisim-kaydi/2026/12/12/00-1-a.ndjson.gz', 'e3/erisim-kaydi/2025/01/01/00-1-a.ndjson.gz']);
  const istenen = [];
  const asil = kova.list.bind(kova);
  kova.list = async (o) => {
    istenen.push(o.prefix);
    return asil(o);
  };
  assert.deepEqual(await silinecekGunler(kova, simdi), []);
  assert.ok(!istenen.some((p) => p.startsWith('e3/erisim-kaydi/2026/') || p.startsWith('e3/erisim-kaydi/2025/')), istenen.join(','));
});

test('saklama: tur sınırı aşılınca yarım kalır, kalan ertesi tura', async () => {
  const simdi = Date.UTC(2026, 11, 12, 3, 0);
  const anahtarlar = Array.from({ length: 30 }, (_, i) => `e3/erisim-kaydi/2024/01/0${(i % 3) + 1}/${String(i).padStart(2, '0')}-1-a.ndjson.gz`);
  const kova = kayitliKova(anahtarlar);
  const ilk = await erisimKaydiniTemizle(kova, simdi, 10);
  assert.equal(ilk.yarim, true);
  assert.ok(kova.store.size > 0);
  const ikinci = await erisimKaydiniTemizle(kova, simdi);
  assert.equal(ikinci.yarim, false);
  assert.equal(kova.store.size, 0);
});

// --- Kip ve kaynak denetimleri --------------------------------------------------------------------------

test('gizli staging\'de erişim kaydı KAPALI, canlı ortamda açık', () => {
  assert.equal(modeSettings('staging').erisimKaydi, false);
  assert.equal(modeSettings('domain').erisimKaydi, true);
});

const INDEX = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
const MODUL = readFileSync(new URL('../src/erisim-kaydi.ts', import.meta.url), 'utf8');

test('Worker: kayıt kipe bağlı, ctx.waitUntil ile (yanıtı bekletmez); temizlik cron\'da kipe ve saate bağlı', () => {
  const fetchGovdesi = INDEX.slice(INDEX.indexOf('async fetch(request, env, ctx)'), INDEX.indexOf('async scheduled('));
  assert.match(fetchGovdesi, /modeSettings\(normalizeDeployMode\(env\.DEPLOY_MODE\)\)\.erisimKaydi\) return istegiIsle/);
  assert.match(fetchGovdesi, /ctx\.waitUntil\(erisimKaydiniTamponaVer\(/);
  assert.ok(!/BACKUPS\.put/.test(fetchGovdesi), 'istek başına R2 yazımı yapılmamalı');
  const scheduled = INDEX.slice(INDEX.indexOf('async scheduled('));
  assert.match(scheduled, /if \(temizlikZamaniMi\(controller\.scheduledTime\)\)/);
});

test('saklama temizliği kipten bağımsız: gizli staging\'e geçen Worker canlı dönemin kayıtlarını da 2 yılda siler', () => {
  const scheduled = INDEX.slice(INDEX.indexOf('async scheduled('));
  const temizlik = scheduled.indexOf('erisimKaydiniTemizle(');
  const kipDonusu = scheduled.indexOf("if (mode !== 'domain') return;");
  assert.ok(temizlik > 0 && kipDonusu > 0, 'temizlik ve kip dönüşü bulunamadı');
  assert.ok(temizlik < kipDonusu, 'temizlik, staging kipinde erken dönüşten ÖNCE çalışmalı');
  // Temizlik kayıt tutma bayrağına (erisimKaydi) bağlı DEĞİL
  assert.ok(!/erisimKaydi && temizlikZamaniMi/.test(scheduled));
  // Kayıt tutma ise staging'de kapalı kalır
  assert.equal(modeSettings('staging').erisimKaydi, false);
});

test('erken boşaltma: R2 hatasından sonra 1 dk dolmadan alarm öne çekilmez (geri çekilme)', () => {
  const simdi = 1_800_000_000_000;
  // Eşik altında: kurulu alarm beklenir
  assert.equal(erkenBosaltmaAlarmi({ bekleyen: ERKEN_BOSALTMA_SATIR - 1, sonHataMs: null, simdi }), null);
  // Eşikte, hata yok: hemen
  assert.equal(erkenBosaltmaAlarmi({ bekleyen: ERKEN_BOSALTMA_SATIR, sonHataMs: null, simdi }), simdi);
  // Hatadan hemen sonra (R2 kesintisi): her `ekle` alarmı şimdiye çekmez
  assert.equal(erkenBosaltmaAlarmi({ bekleyen: ERKEN_BOSALTMA_SATIR * 3, sonHataMs: simdi - 1, simdi }), null);
  assert.equal(erkenBosaltmaAlarmi({ bekleyen: ERKEN_BOSALTMA_SATIR * 3, sonHataMs: simdi - BOSALTMA_ARALIGI_MS + 1, simdi }), null);
  // Aralık dolunca yeniden öne çekilebilir
  assert.equal(erkenBosaltmaAlarmi({ bekleyen: ERKEN_BOSALTMA_SATIR * 3, sonHataMs: simdi - BOSALTMA_ARALIGI_MS, simdi }), simdi);
});

test('bekleyen sayacı: başarılı turda yazılan düşülür, sıfırın altına inmez', () => {
  assert.equal(bekleyenSonrasi(7_000, 5_000), 2_000);
  assert.equal(bekleyenSonrasi(10, 10), 0);
  assert.equal(bekleyenSonrasi(3, 10), 0);
});

test('tampon sınıfı: sayaç her turda COUNT(*) ile yeniden taranmaz; hata zamanı tutulur ve ekle karara bağlıdır', () => {
  const sinif = INDEX.slice(INDEX.indexOf('export class ErisimKaydiTamponu'), INDEX.indexOf('// --- Worker ---'));
  const alarm = sinif.slice(sinif.indexOf('override async alarm()'));
  // Yalnız DO yüklendikten sonraki ilk turda (sayaç boşken) bir kez sayılır; koşulsuz yeniden sayım yok
  assert.ok(!/^\s*this\.#bekleyen = this\.#say\(\);/m.test(alarm), 'alarm her turda COUNT(*) yapmamalı');
  assert.match(alarm, /if \(this\.#bekleyen === null\) this\.#bekleyen = this\.#say\(\);/);
  assert.match(alarm, /this\.#sonHataMs = Date\.now\(\)/);
  assert.match(alarm, /bekleyenSonrasi\(/);
  const ekle = sinif.slice(sinif.indexOf('async ekle('), sinif.indexOf('override async alarm()'));
  assert.match(ekle, /erkenBosaltmaAlarmi\(\{ bekleyen: this\.#bekleyen, sonHataMs: this\.#sonHataMs/);
  assert.ok(!/setAlarm\(Date\.now\(\)\)/.test(ekle), 'ekle alarmı koşulsuz şimdiye çekmemeli');
});

test('kişisel veri: kayıt modülü hiçbir şey günlüğe basmaz; tampon sınıfı satırı/IP\'yi günlüğe yazmaz; okuma ucu yok', () => {
  assert.ok(!/console\./.test(MODUL), 'src/erisim-kaydi.ts günlüğe yazmamalı');
  const sinif = INDEX.slice(INDEX.indexOf('export class ErisimKaydiTamponu'), INDEX.indexOf('// --- Worker ---'));
  for (const satirKodu of sinif.split('\n').filter((l) => /console\./.test(l))) {
    assert.ok(!/\$\{(satir|kayit|.*\.ip|.*\.yol)\b/.test(satirKodu), `günlükte kayıt içeriği: ${satirKodu.trim()}`);
  }
  // RPC yüzeyi yalnız `ekle` (+ alarm): kaydı geri okuyan bir yöntem yok
  const yontemler = [...sinif.matchAll(/^ {2}(?:override )?async (\w+)\(/gm)].map((m) => m[1]).sort();
  assert.deepEqual(yontemler, ['alarm', 'ekle']);
  assert.ok(!/fetch\s*\(/.test(sinif), 'tampon sınıfında HTTP ucu olmamalı');
});

test('wrangler.jsonc: tampon bağlaması ve yalnız eklenen v2 göçü', () => {
  const cfg = JSON.parse(stripJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')));
  assert.deepEqual(cfg.durable_objects.bindings.find((b) => b.name === 'ERISIM_KAYDI'), { name: 'ERISIM_KAYDI', class_name: 'ErisimKaydiTamponu' });
  assert.deepEqual(cfg.migrations[0], { tag: 'v1', new_sqlite_classes: ['AppContainer'] }, 'v1 göçü değiştirilmemeli');
  assert.deepEqual(cfg.migrations[1], { tag: 'v2', new_sqlite_classes: ['ErisimKaydiTamponu'] });
  assert.ok(/export class ErisimKaydiTamponu extends DurableObject/.test(INDEX));
});
