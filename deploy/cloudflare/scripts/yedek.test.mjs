// Yedek yazma yolu (src/yedek.ts; denetim 24.12.2026 G2-10, ISL-01, ISL-08, ISL-09). Çalıştır: node --test.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ACILIS_KOPYASI_ADET,
  BACKUP_BOYUT_HEADER,
  GUN_KOPYASI_ARALIK_MS,
  acilisKopyalariniTemizle,
  acilisKopyasiAl,
  yedekBoyutu,
  yedekYaz,
} from '../src/yedek.ts';

const SON = 'e3/db/son.dump';
const GUN = 'e3/db/gun-4.dump';
const DAKIKA = 60_000;

/** FixedLengthStream'in Node karşılığı: fazla ya da eksik bayt akışı hataya düşürür. */
function sabitAkis(bayt) {
  let gecen = 0;
  return new TransformStream({
    transform(parca, c) {
      gecen += parca.byteLength;
      if (gecen > bayt) throw new TypeError('fazla bayt');
      c.enqueue(parca);
    },
    flush() {
      if (gecen !== bayt) throw new TypeError(`eksik bayt (${gecen}/${bayt})`);
    },
  });
}

/** R2 taklidi: akış hatasında nesne YAZILMAZ (R2'nin davranışı). İçerik büyükse yalnız boyutu tutar. */
function kovaYap(saat = { ms: 0 }, icerikTut = true) {
  const nesneler = new Map();
  const kova = {
    nesneler,
    async head(k) {
      return nesneler.get(k) ?? null;
    },
    async get(k) {
      const n = nesneler.get(k);
      if (!n) return null;
      return { ...n, body: icerikTut ? new Blob([n.icerik]).stream() : new Blob([new Uint8Array(1)]).stream() };
    },
    async put(k, deger, secenek = {}) {
      const parcalar = [];
      let size = 0;
      if (deger instanceof ArrayBuffer) {
        size = deger.byteLength;
        parcalar.push(new Uint8Array(deger));
      } else {
        for await (const p of deger) {
          size += p.byteLength;
          if (icerikTut) parcalar.push(p);
        }
      }
      const n = { key: k, size, uploaded: new Date(saat.ms), customMetadata: secenek.customMetadata, icerik: icerikTut ? await new Blob(parcalar).text() : '' };
      nesneler.set(k, n);
      return n;
    },
    async list({ prefix = '', delimiter }) {
      const hepsi = [...nesneler.values()].filter((n) => n.key.startsWith(prefix));
      if (delimiter) return { objects: [], delimitedPrefixes: [...new Set(hepsi.filter((n) => n.key.includes('/')).map((n) => `${n.key.split('/')[0]}/`))], truncated: false };
      return { objects: hepsi, truncated: false };
    },
    async delete(anahtarlar) {
      for (const k of anahtarlar) nesneler.delete(k);
    },
  };
  return kova;
}

const istek = (govde, basliklar = {}) =>
  new Request('http://yedek.internal/e3/db', { method: 'PUT', body: govde, headers: basliklar, duplex: 'half' });
const akisYap = (...parcalar) =>
  new ReadableStream({
    start(c) {
      for (const p of parcalar) c.enqueue(new TextEncoder().encode(p));
      c.close();
    },
  });
const yaz = (kova, request, over = {}) =>
  yedekYaz(request, { kova, anahtar: SON, gunAnahtari: GUN, secenek: { customMetadata: { tur: 'dongu' } }, kapanis: false, sabitAkis, simdi: 0, ...over });

test('yedek akıtılarak yazılır; son kopya ve günün kopyası aynı içerik ve türü taşır', async () => {
  const kova = kovaYap();
  assert.equal(await yaz(kova, istek(akisYap('abc', 'def'), { 'content-length': '6' })), 204);
  for (const k of [SON, GUN]) {
    assert.equal(kova.nesneler.get(k).icerik, 'abcdef');
    assert.deepEqual(kova.nesneler.get(k).customMetadata, { tur: 'dongu' });
  }
});

test('150 MB gövde belleğe alınmadan geçer', async () => {
  const kova = kovaYap({ ms: 0 }, false);
  const PARCA = 256 * 1024;
  const ADET = 600; // 150 MiB
  let uretilen = 0;
  const govde = new ReadableStream(
    {
      pull(c) {
        if (uretilen === ADET) return c.close();
        uretilen++;
        c.enqueue(new Uint8Array(PARCA));
      },
    },
    { highWaterMark: 0 },
  );
  const request = istek(govde, { 'content-length': String(PARCA * ADET) });
  request.arrayBuffer = () => assert.fail('gövde belleğe alındı');
  let enCok = 0;
  const once = process.memoryUsage().arrayBuffers;
  const izle = setInterval(() => (enCok = Math.max(enCok, process.memoryUsage().arrayBuffers - once)), 1);
  try {
    assert.equal(await yaz(kova, request), 204);
  } finally {
    clearInterval(izle);
  }
  assert.equal(kova.nesneler.get(SON).size, 150 * 1024 * 1024);
  assert.ok(enCok < 100 * 1024 * 1024, `bellek ${Math.round(enCok / 1048576)} MB'a çıktı`);
});

test('yarım gelen gövde var olan iyi yedeğin üzerine yazılmaz', async () => {
  const kova = kovaYap();
  await yaz(kova, istek(akisYap('saglam'), { 'content-length': '6' }));
  assert.equal(await yaz(kova, istek(akisYap('yar'), { 'content-length': '6' }), { kapanis: true }), 502);
  assert.equal(kova.nesneler.get(SON).icerik, 'saglam');
  assert.equal(kova.nesneler.get(GUN).icerik, 'saglam');
});

test('boyut: content-length, yoksa entrypoint başlığı; ikisi de yoksa küçük gövde yine yazılır; boş gövde 400', async () => {
  assert.equal(yedekBoyutu(new Headers({ 'content-length': '10' })), 10);
  assert.equal(yedekBoyutu(new Headers({ [BACKUP_BOYUT_HEADER]: '12' })), 12);
  assert.equal(yedekBoyutu(new Headers({ [BACKUP_BOYUT_HEADER]: 'x' })), null);
  const kova = kovaYap();
  assert.equal(await yaz(kova, istek(akisYap('abc'))), 204);
  assert.equal(kova.nesneler.get(SON).icerik, 'abc');
  assert.equal(await yaz(kova, istek('', { 'content-length': '0' })), 400);
  assert.equal(await yaz(kova, istek(akisYap())), 400);
  assert.equal(kova.nesneler.get(SON).icerik, 'abc');
});

test('günün kopyası saatte en çok bir kez, kapanışta her zaman yenilenir; geçen haftanınki hemen yenilenir', async () => {
  const saat = { ms: 0 };
  const kova = kovaYap(saat);
  const yedekle = (metin, over) => yaz(kova, istek(akisYap(metin), { 'content-length': String(metin.length) }), { simdi: saat.ms, ...over });
  await yedekle('bir');
  saat.ms = 10 * DAKIKA;
  await yedekle('iki');
  assert.equal(kova.nesneler.get(SON).icerik, 'iki');
  assert.equal(kova.nesneler.get(GUN).icerik, 'bir');
  await yedekle('kapanis', { kapanis: true });
  assert.equal(kova.nesneler.get(GUN).icerik, 'kapanis');
  saat.ms += GUN_KOPYASI_ARALIK_MS;
  await yedekle('uc');
  assert.equal(kova.nesneler.get(GUN).icerik, 'uc');
  saat.ms += 7 * 24 * 60 * DAKIKA;
  await yedekle('dort');
  assert.equal(kova.nesneler.get(GUN).icerik, 'dort');
});

test('açılış kopyası: sürüm başına bir kez alınır, sonraki yedekler onu değiştirmez, en yeni beşi kalır', async () => {
  const saat = { ms: 0 };
  const kova = kovaYap(saat);
  assert.equal(await acilisKopyasiAl(kova, 'e3/', SON, 'abcdef0123456789'), null, 'yedek yoksa kopya yok');
  await yaz(kova, istek(akisYap('v1'), { 'content-length': '2' }));
  assert.equal(await acilisKopyasiAl(kova, 'e3/', SON, 'abcdef0123456789'), 'e3/db/acilis-abcdef012345.dump');
  await yaz(kova, istek(akisYap('v2'), { 'content-length': '2' }));
  assert.equal(await acilisKopyasiAl(kova, 'e3/', SON, 'abcdef0123456789'), null);
  assert.equal(kova.nesneler.get('e3/db/acilis-abcdef012345.dump').icerik, 'v1');
  assert.equal(await acilisKopyasiAl(kova, 'e3/', SON, undefined), null, 'sürüm bilinmiyorsa kopya yok');
  assert.equal(await acilisKopyasiAl(kova, 'e3/', SON, '../son'), null, 'yol kaçışı yok');
  for (let i = 1; i <= 7; i++) {
    saat.ms = i * DAKIKA;
    await acilisKopyasiAl(kova, 'e3/', SON, `surum${i}`);
  }
  const kalan = [...kova.nesneler.keys()].filter((k) => k.includes('acilis-'));
  assert.equal(kalan.length, ACILIS_KOPYASI_ADET);
  assert.ok(kalan.includes('e3/db/acilis-surum7.dump') && !kalan.includes('e3/db/acilis-abcdef012345.dump'));
  assert.ok(kova.nesneler.has(SON) && kova.nesneler.has(GUN));
});

test('açılış kopyaları 30 gün sonra silinir; son yedek ve gün kopyaları kalır', async () => {
  const saat = { ms: 0 };
  const kova = kovaYap(saat);
  for (const k of [SON, GUN, 'e3/db/acilis-eski.dump', 'e2/db/acilis-eski.dump', 'e3/uploads/son.tar.gz']) await kova.put(k, new ArrayBuffer(1));
  saat.ms = 31 * 86_400_000;
  await kova.put('e3/db/acilis-yeni.dump', new ArrayBuffer(1));
  assert.equal(await acilisKopyalariniTemizle(kova, saat.ms), 2);
  assert.deepEqual([...kova.nesneler.keys()].sort(), ['e3/db/acilis-yeni.dump', GUN, SON, 'e3/uploads/son.tar.gz'].sort());
});

test('bağ (src/index.ts): yedek belleğe alınmaz, açılış kopyası okumadan önce alınır ve hatası geri yüklemeyi durdurmaz', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function handleBackup('), src.indexOf('/** Geçersiz DATA_EPOCH'));
  assert.doesNotMatch(fn, /arrayBuffer\(/);
  assert.match(fn, /new FixedLengthStream\(/);
  assert.ok(fn.indexOf('acilisKopyasiAl(') > 0 && fn.indexOf('acilisKopyasiAl(') < fn.indexOf('BACKUPS.get(latestKey)'));
  assert.match(fn, /'acilis_yedegi_alinamadi'/);
  const sh = readFileSync(new URL('../entrypoint.sh', import.meta.url), 'utf8');
  assert.match(sh, new RegExp(`-H "${BACKUP_BOYUT_HEADER}: `));
  assert.match(sh, / -T "\$file"/, 'curl dosyayı belleğe almadan göndermeli');
  assert.doesNotMatch(sh, /--data-binary @"\$file"/);
});
