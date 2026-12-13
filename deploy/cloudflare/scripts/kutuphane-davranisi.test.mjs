// GERÇEK @cloudflare/containers (0.3.7) container.js ile davranış testi: 13.12.2026 kesintisinin düzeltmesi
// (src/baslatma-bekcisi.ts) kaynak biçimine (regex) değil kütüphanenin gerçekte ne yaptığına dayanmalı.
// Kütüphane `cloudflare:workers` saplamasıyla Node'da yüklenir (scripts/test-destek/); container, DO deposu ve
// `ctx` sahte. Kanıtlananlar:
//   1. Aday 1 mekanizması: kütüphanenin kendi seçenekleriyle container ÇALIŞIRKEN ping "not listening" dışı bir
//      hatayla düşerse başlatma sözü HİÇ bitmez ve sonraki her başlatma (container çalışıyor olsa da) ona katılır.
//   2. Önleme: bekçinin seçenekleri (kutuphaneSecenekleri) aynı durumda sözü sinyal süresinde reddettirir, takılı söz
//      kalmaz — ama kütüphanenin "Network connection lost" dalındaki ctx.abort çaresi de artık çalışmaz.
//   3. Bekçi bu çareyi kendisi uygular: gerçek kütüphaneyle "Network connection lost" → DO sıfırlama (sert yol).
// Çalıştır: npm test.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { BaslatmaBekcisi, baslatmaHatasiTuru, kutuphaneSecenekleri } from '../src/baslatma-bekcisi.ts';

register('./test-destek/kancalar.mjs', import.meta.url);
const { Container } = await import('@cloudflare/containers');

const PORTLAR = [3000, 4000];

/**
 * Sahte DO bağlamı. `ping`: null = port yanıt veriyor; dizgi = her ping bu iletiyle düşer. Container başlatılınca
 * ÇALIŞIR kalır (monitor hiç çözülmez: 13.12'deki gibi sağlıklı açılmış, çıkmayan container).
 */
function baglam(ping) {
  const depo = new Map();
  const d = { ping, abort: [], baslatma: 0 };
  const container = {
    running: false,
    start() {
      d.baslatma++;
      this.running = true;
    },
    monitor: () => new Promise(() => {}),
    getTcpPort: () => ({
      fetch: async (_url, init) => {
        await new Promise((r) => setTimeout(r, 2));
        if (init?.signal?.aborted) throw new Error('The operation was aborted');
        if (d.ping !== null) throw new Error(d.ping);
        return new Response('ok');
      },
    }),
    signal() {},
    setInactivityTimeout() {},
    interceptOutboundHttp: async () => {},
  };
  const storage = {
    get: async (k) => depo.get(k),
    put: async (k, v) => {
      depo.set(k, v);
    },
    delete: async (k) => depo.delete(k),
    setAlarm: async () => {},
    getAlarm: async () => null,
    deleteAlarm: async () => {},
    sync: async () => {},
    sql: { exec: () => ({ toArray: () => [], one: () => ({ count: 0 }), [Symbol.iterator]: function* () {} }) },
    kv: { get: () => undefined, put: () => {}, delete: () => {} },
  };
  d.ctx = {
    id: { toString: () => 'test', name: 'main' },
    container,
    storage,
    blockConcurrencyWhile: async (f) => f(),
    waitUntil: () => {},
    // Gerçekte DO'yu sıfırlar; burada yalnız kaydedilir
    abort: (neden) => d.abort.push(neden ?? 'kutuphane'),
  };
  d.container = container;
  return d;
}

class TestContainer extends Container {
  defaultPort = 3000;
  requiredPorts = PORTLAR;
}

function nesne(d) {
  return new TestContainer(d.ctx, {});
}

/** Sözü en çok `ms` bekler: 'ASILI' ya da sonuç. */
async function sonucu(soz, ms) {
  let z;
  const zaman = new Promise((r) => {
    z = setTimeout(() => r({ tur: 'ASILI' }), ms);
  });
  const r = await Promise.race([soz.then((deger) => ({ tur: 'bitti', deger }), (hata) => ({ tur: 'red', hata })), zaman]);
  clearTimeout(z);
  return r;
}

test('aday 1 (kütüphanenin kendi seçenekleri): çalışan container\'da ping zaman aşımıyla düşerse söz HİÇ bitmez ve sonraki başlatma ona katılır', async () => {
  const d = baglam('The operation was aborted due to timeout');
  const c = nesne(d);
  // 900 ms / 300 ms = 3 deneme: son denemede handleError çalışan container'ın ÇIKMASINI süresiz bekler
  const ilk = sonucu(c.startAndWaitForPorts({ ports: PORTLAR, cancellationOptions: { instanceGetTimeoutMS: 900 } }), 2_500);
  assert.equal((await ilk).tur, 'ASILI');
  assert.equal(d.container.running, true, 'container çalışıyor');
  assert.ok(c.startInFlight, 'takılı başlatma sözü bellekte');
  // Port artık yanıt verse bile (container sağlıklı açıldı) yeni başlatma takılı söze katılır — 13.12 belirtisi
  d.ping = null;
  const ikinci = await sonucu(c.startAndWaitForPorts({ ports: PORTLAR }), 1_000);
  assert.equal(ikinci.tur, 'ASILI');
  assert.equal(d.baslatma, 1);
  assert.deepEqual(d.abort, []);
});

test('önleme (bekçinin seçenekleri): aynı durumda söz sinyal süresinde reddedilir, takılı söz kalmaz, sonraki başlatma sağlıklı porta geçer', async () => {
  const d = baglam('The operation was aborted due to timeout');
  const c = nesne(d);
  const bas = performance.now();
  const r = await sonucu(c.startAndWaitForPorts(kutuphaneSecenekleri(PORTLAR, AbortSignal.timeout(800))), 5_000);
  const ms = performance.now() - bas;
  assert.equal(r.tur, 'red');
  assert.match(r.hata.message, /Aborted waiting|aborted/i);
  assert.ok(ms < 2_500, `sinyal süresinde (${Math.round(ms)} ms)`);
  assert.equal(c.startInFlight, undefined, 'takılı söz yok');
  assert.equal(d.container.running, true);
  assert.equal(baslatmaHatasiTuru(r.hata), 'diger');
  // Container sağlıklı açıldı: sonraki başlatma hızlı yoldan port beklemesine girer ve biter
  d.ping = null;
  const ikinci = await sonucu(c.startAndWaitForPorts(kutuphaneSecenekleri(PORTLAR, AbortSignal.timeout(800))), 3_000);
  assert.equal(ikinci.tur, 'bitti');
  assert.equal((await c.getState()).status, 'healthy');
  assert.equal(d.baslatma, 1, 'ikinci container açılmadı');
});

test('"Network connection lost": kütüphane kendi seçenekleriyle ctx.abort çağırır; bekçinin seçenekleriyle ÇAĞIRMAZ (çareyi bekçi üstlenmeli)', async () => {
  const k = baglam('Network connection lost.');
  const kc = nesne(k);
  void kc.startAndWaitForPorts({ ports: PORTLAR, cancellationOptions: { instanceGetTimeoutMS: 900 } }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal(k.abort.length, 1, 'kütüphanenin son deneme dalı');

  const b = baglam('Network connection lost.');
  const bc = nesne(b);
  const r = await sonucu(bc.startAndWaitForPorts(kutuphaneSecenekleri(PORTLAR, AbortSignal.timeout(800))), 5_000);
  assert.equal(r.tur, 'red');
  assert.deepEqual(b.abort, [], 'son deneme dalına varılmadı');
  assert.equal(baslatmaHatasiTuru(r.hata), 'kanal', 'asıl ping hatası cause zincirinde');
});

/** Gerçek kütüphaneyi başlatan bekçi (index.ts AppContainer'daki bağlamanın aynısı, kısa sürelerle). */
function bekciliNesne(d) {
  const c = nesne(d);
  const w = { sert: [], uyarilar: [], depo: undefined };
  w.bekci = new BaslatmaBekcisi({
    durum: async () => (await c.getState()).status,
    calisiyor: () => d.container.running === true,
    baslat: (sinyal) => c.startAndWaitForPorts(kutuphaneSecenekleri(PORTLAR, sinyal)),
    portYokla: async () => {
      try {
        await d.container.getTcpPort(4000).fetch('http://container/__yg-bekci-yoklama', {});
        return true;
      } catch {
        return false;
      }
    },
    portlar: PORTLAR,
    kayitOku: async () => w.depo,
    kayitYaz: async (k) => {
      w.depo = k;
    },
    yumusakIyilestir: async () => false,
    sertIyilestir: (neden) => {
      w.sert.push(neden);
      d.ctx.abort(neden);
    },
    uyar: async (olay, ayrinti) => {
      w.uyarilar.push({ olay, ayrinti });
    },
    simdi: () => Date.now(),
    log: () => {},
    hata: () => {},
    ayar: { baslatmaSinirMs: 800, kontrolAraligiMs: 0, zorlaAraligiMs: 0 },
  });
  return { c, w };
}

test('uçtan uca (gerçek kütüphane + bekçi): "Network connection lost" → başlatma sınırlı sürede basarisiz → DO sıfırlanır', async () => {
  const d = baglam('Network connection lost.');
  const { w } = bekciliNesne(d);
  assert.equal(await w.bekci.hazirla(5_000), 'basarisiz');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.sert.length, 1);
  assert.match(w.sert[0], /baslatma_basarisiz/);
  assert.deepEqual(d.abort, [w.sert[0]], 'yalnız bekçinin sıfırlaması (kütüphanenin değil)');
  assert.equal(w.uyarilar[0].olay, 'container_kendini_iyilestirdi');
});

test('uçtan uca: ping zaman aşımı + doğrudan yoklama da yanıtsız → 3. başarısız denemeden sonra DO sıfırlanır; port açılınca hazir', async () => {
  const d = baglam('The operation was aborted due to timeout');
  const { w } = bekciliNesne(d);
  for (let i = 0; i < 2; i++) {
    assert.equal(await w.bekci.hazirla(5_000), 'basarisiz');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.sert.length, 0);
  }
  assert.equal(await w.bekci.hazirla(5_000), 'basarisiz');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.sert.length, 1);
  assert.equal(d.baslatma, 1, 'container bir kez başlatıldı; bekçi ikincisini açmadı');

  // Ayrı senaryo: aynı takılma ama container sonunda dinliyor → hazir (takılı söz yok)
  const s = baglam('The operation was aborted due to timeout');
  const { w: ws } = bekciliNesne(s);
  assert.equal(await ws.bekci.hazirla(5_000), 'basarisiz');
  s.ping = null;
  assert.equal(await ws.bekci.hazirla(5_000), 'hazir');
});
