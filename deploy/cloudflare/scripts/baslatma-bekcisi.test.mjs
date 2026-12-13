// src/baslatma-bekcisi.ts: 13.12.2026 kesintisinin (≈22 dk; container sağlıklıyken her /api isteği asıldı) düzeltmesi.
// Sahte container + elle ilerletilen saat ile denenir: takılı başlatma sözü varken istek yolu SINIRLI sürede 503 alır,
// başlatma DO'da tek sözdür (birleştirilir), takılma görülünce kendini iyileştirme (önce yumuşak, yinelenirse sert)
// tetiklenir, döngü/sel koruması iyileştirmeyi sınırlar ve uyarı üretir, kanal kilitlenmesi yalnız sert yolla iyileşir.
// Ayrıca kütüphane (0.3.7) kaynağının bu düzeltmenin dayandığı biçimde olduğu denetlenir (yükseltmede kırmızı yanar).
// Çalıştır: npm test (node --test; Node .ts dosyasındaki türleri ayıklar).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  BEKCI_AYAR_VARSAYILAN,
  BaslatmaBekcisi,
  STARTING_PAGE,
  WEBHOOK_YANIT_SINIRI_MS,
  baslatmaHatasiTuru,
  hataZinciri,
  istekIcinHazirla,
  iyilestirmeKaydiCoz,
  iyilestirmeKarari,
  sinirli,
} from '../src/baslatma-bekcisi.ts';

const DK = 60_000;
const SAAT = 3_600_000;
const hicBitmeyen = () => new Promise(() => {});

/**
 * Sahte DO: `baslatinca` başlatma sözünün nasıl biteceğini söyler ('takili' = hiç bitmez — 13.12'deki kütüphane
 * durumu; 'basarili' = container açılır, durum healthy). Saat elle ilerler; yalnız `sinirli`'nin kısa zamanlayıcıları
 * gerçektir.
 */
function dunya({
  baslatinca = 'takili',
  calisiyor = false,
  durum = 'stopped',
  portlar = true,
  yumusakOlur = true,
  ayar = {},
  depo = undefined,
  baslatHatasi = undefined,
  saglik = undefined,
  kapanisKaydi = undefined,
} = {}) {
  const w = {
    t: 1_000_000_000,
    c: { calisiyor, durum },
    portlar,
    depo,
    baslatma: 0,
    yumusak: 0,
    sert: [],
    uyarilar: [],
    hatalar: [],
    loglar: [],
    yoklama: 0,
    saglik,
    kapanisKaydi,
    surumTakili: false,
    sira: [],
  };
  w.bekci = new BaslatmaBekcisi({
    durum: async () => w.c.durum,
    calisiyor: () => w.c.calisiyor,
    baslat: async (sinyal) => {
      w.baslatma++;
      assert.ok(sinyal instanceof AbortSignal, 'kütüphaneye her zaman duvar saati sinyali verilir');
      w.sinyalMs = w.sinyalMsIstenen;
      if (baslatinca === 'takili') {
        // 13.12: container açıldı (çalışıyor, portlar yanıt veriyor) ama kütüphanenin sözü hiç bitmedi
        w.c = { calisiyor: true, durum: 'running' };
        return hicBitmeyen();
      }
      if (baslatinca === 'hata') throw new Error('Container did not start');
      if (baslatinca === 'calisirken_hata') {
        // Container açık kaldı ama kütüphane sinyalle düştü (son ping hatası `cause`)
        w.c = { calisiyor: true, durum: 'running' };
        throw w.baslatHatasi;
      }
      w.c = { calisiyor: true, durum: 'healthy' };
    },
    portYokla: async (p) => {
      w.yoklama++;
      if (w.yoklamaGecikmeMs) await new Promise((r) => setTimeout(r, w.yoklamaGecikmeMs));
      return typeof w.portlar === 'object' ? Boolean(w.portlar[p]) : w.portlar;
    },
    portlar: [3000, 4000],
    ...(saglik === undefined ? {} : { saglikYokla: async () => (w.yoklama++, w.saglik) }),
    ...(kapanisKaydi === undefined ? {} : { kapanisKaydi: async () => w.kapanisKaydi }),
    surumTuruTakili: () => w.surumTakili,
    kayitOku: async () => structuredClone(w.depo),
    kayitYaz: async (k) => {
      w.sira.push('kayit');
      w.depo = structuredClone(k);
    },
    yumusakIyilestir: async () => {
      w.yumusak++;
      if (!yumusakOlur) return false;
      w.c.durum = 'healthy';
      return true;
    },
    sertIyilestir: (neden) => {
      w.sira.push('sert');
      w.sert.push(neden);
    },
    uyar: async (olay, ayrinti) => {
      w.uyarilar.push({ olay, ayrinti });
      return true;
    },
    simdi: () => w.t,
    zamanAsimiSinyali: (ms) => {
      w.sinyalMsIstenen = ms;
      return new AbortController().signal;
    },
    log: (s) => w.loglar.push(s),
    hata: (s) => w.hatalar.push(s),
    ayar: { kontrolAraligiMs: 0, zorlaAraligiMs: 0, ...ayar },
  });
  w.baslatHatasi = baslatHatasi;
  return w;
}

/** Arka planda koşan kontrolün bitmesi için olay döngüsüne birkaç tur ver. */
const bekle = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function sureliOlc(fn) {
  const bas = performance.now();
  const sonuc = await fn();
  return { sonuc, ms: performance.now() - bas };
}

// --- sinirli ---------------------------------------------------------------------------------------------------

test('sinirli: biten söz değeriyle, bitmeyen söz süresinde {bitti:false}, reddedilen söz hatasıyla döner', async () => {
  assert.deepEqual(await sinirli(Promise.resolve(7), 50), { bitti: true, deger: 7 });
  const { sonuc, ms } = await sureliOlc(() => sinirli(hicBitmeyen(), 30));
  assert.deepEqual(sonuc, { bitti: false });
  assert.ok(ms < 500, `zaman aşımı sınırlı olmalı (${ms} ms)`);
  await assert.rejects(sinirli(Promise.reject(new Error('x')), 50), /x/);
});

// --- İyileştirme kararı ------------------------------------------------------------------------------------------

test('iyilestirmeKarari: ilk takılma yumuşak; 10 dk içinde yenisi yok; yumuşaktan sonra 30 dk içinde yinelenirse sert', () => {
  const ayar = BEKCI_AYAR_VARSAYILAN;
  const t0 = 100 * SAAT;
  const k1 = iyilestirmeKarari({ kayit: { zamanlar: [] }, neden: 'baslatma_takildi', simdiMs: t0, yumusakOlabilir: true, ayar });
  assert.equal(k1.izin, true);
  assert.equal(k1.yontem, 'yumusak');
  assert.deepEqual(k1.kayit.zamanlar, [t0]);
  const k2 = iyilestirmeKarari({ kayit: k1.kayit, neden: 'baslatma_takildi', simdiMs: t0 + 5 * DK, yumusakOlabilir: true, ayar });
  assert.deepEqual(k2, { izin: false, neden: 'sogumada', selUyarisi: false });
  const k3 = iyilestirmeKarari({ kayit: k1.kayit, neden: 'baslatma_takildi', simdiMs: t0 + 11 * DK, yumusakOlabilir: true, ayar });
  assert.equal(k3.yontem, 'sert', 'yumuşak yol tutmadı → DO sıfırlanır');
  const k4 = iyilestirmeKarari({ kayit: k1.kayit, neden: 'baslatma_takildi', simdiMs: t0 + 40 * DK, yumusakOlabilir: true, ayar });
  assert.equal(k4.yontem, 'yumusak', '30 dk sonra yeni bir olay: yine önce yumuşak');
});

test('iyilestirmeKarari: kanal kilitlenmesi ve yumuşak yol yoksa doğrudan sert', () => {
  const ayar = BEKCI_AYAR_VARSAYILAN;
  assert.equal(iyilestirmeKarari({ kayit: { zamanlar: [] }, neden: 'kanal_takildi', simdiMs: 1, yumusakOlabilir: true, ayar }).yontem, 'sert');
  assert.equal(iyilestirmeKarari({ kayit: { zamanlar: [] }, neden: 'baslatma_takildi', simdiMs: 1, yumusakOlabilir: false, ayar }).yontem, 'sert');
});

test('iyilestirmeKarari: sel koruması — 6 saatte en çok 3; dolunca yalnız uyarı (saatte bir); pencere dışı sayılmaz', () => {
  const ayar = BEKCI_AYAR_VARSAYILAN;
  const t0 = 100 * SAAT;
  const kayit = { zamanlar: [t0, t0 + 20 * DK, t0 + 40 * DK], sonYontem: 'sert' };
  const s1 = iyilestirmeKarari({ kayit, neden: 'baslatma_takildi', simdiMs: t0 + 60 * DK, yumusakOlabilir: true, ayar });
  assert.equal(s1.izin, false);
  assert.equal(s1.neden, 'sel_siniri');
  assert.equal(s1.selUyarisi, true);
  assert.equal(s1.kayit.selUyariMs, t0 + 60 * DK);
  const s2 = iyilestirmeKarari({ kayit: s1.kayit, neden: 'baslatma_takildi', simdiMs: t0 + 90 * DK, yumusakOlabilir: true, ayar });
  assert.deepEqual(s2, { izin: false, neden: 'sel_siniri', selUyarisi: false }, 'uyarı soğuması');
  const s3 = iyilestirmeKarari({ kayit: s1.kayit, neden: 'baslatma_takildi', simdiMs: t0 + 121 * DK, yumusakOlabilir: true, ayar });
  assert.equal(s3.selUyarisi, true, 'bir saat sonra yeniden uyarı');
  // 6 saat sonra ilk kayıt pencereden düşer: yeniden izin
  const s4 = iyilestirmeKarari({ kayit: s1.kayit, neden: 'baslatma_takildi', simdiMs: t0 + 6 * SAAT + DK, yumusakOlabilir: true, ayar });
  assert.equal(s4.izin, true);
  assert.equal(s4.kayit.zamanlar.length, 3);
});

test('iyilestirmeKaydiCoz: bozuk kayıt boş sayılır, geçersiz alanlar atılır', () => {
  assert.deepEqual(iyilestirmeKaydiCoz(undefined), { zamanlar: [] });
  assert.deepEqual(iyilestirmeKaydiCoz('x'), { zamanlar: [] });
  assert.deepEqual(iyilestirmeKaydiCoz({ zamanlar: [1, 'a', -3, 2], sonYontem: 'baska', selUyariMs: 9 }), { zamanlar: [1, 2], selUyariMs: 9 });
  assert.deepEqual(iyilestirmeKaydiCoz({ zamanlar: [5], sonYontem: 'sert' }), { zamanlar: [5], sonYontem: 'sert' });
});

// --- Bekçi: sınırlı bekleme ---------------------------------------------------------------------------------------

test('takılı başlatma sözü: hazirla sınırlı sürede zaman_asimi döner, başlatma TEK söz (birleştirilir)', async () => {
  const w = dunya();
  const { sonuc, ms } = await sureliOlc(() => Promise.all([w.bekci.hazirla(40), w.bekci.hazirla(40), w.bekci.hazirla(40)]));
  assert.deepEqual(sonuc, ['zaman_asimi', 'zaman_asimi', 'zaman_asimi']);
  assert.ok(ms < 1_000, `istekler sınırlı beklemeli (${ms} ms)`);
  assert.equal(w.baslatma, 1, 'kütüphaneye tek giriş');
  assert.equal(w.sinyalMs, BEKCI_AYAR_VARSAYILAN.baslatmaSinirMs, 'kütüphaneye 170 sn duvar saati sinyali');
  // Sonraki istek de süren söze katılır, yeni başlatma açmaz
  assert.equal(await w.bekci.hazirla(20), 'zaman_asimi');
  assert.equal(w.baslatma, 1);
  assert.ok(w.bekci.baslatmaSuresi() !== null);
});

test('başarılı başlatma: hazir; container zaten healthy ise kütüphane hiç çağrılmaz', async () => {
  const w = dunya({ baslatinca: 'basarili' });
  assert.equal(await w.bekci.hazirla(1_000), 'hazir');
  assert.equal(w.baslatma, 1);
  assert.equal(await w.bekci.hazirla(1_000), 'hazir');
  assert.equal(w.baslatma, 1);
  assert.equal(w.bekci.baslatmaSuresi(), null, 'söz bitince temizlenir');
});

test('başlatma hatası: basarisiz; sonraki çağrı YENİ başlatma dener (söz takılı kalmaz)', async () => {
  const w = dunya({ baslatinca: 'hata' });
  assert.equal(await w.bekci.hazirla(1_000), 'basarisiz');
  assert.equal(await w.bekci.hazirla(1_000), 'basarisiz');
  assert.equal(w.baslatma, 2);
  assert.ok(w.hatalar.some((h) => /container başlatılamadı/.test(h)));
});

test('fetch yolu: takılı başlatma sözü varken API isteği SINIRLI sürede 503 alır (webhook olmayan, gezinme olmayan)', async () => {
  const w = dunya();
  const arkaPlan = [];
  const { sonuc, ms } = await sureliOlc(() =>
    istekIcinHazirla({ hazirla: (b) => w.bekci.hazirla(b) }, { navigation: false, beklemeMs: 50, arkaPlan: (p) => arkaPlan.push(p) }),
  );
  assert.equal(sonuc.devam, false);
  assert.equal(sonuc.yanit.status, 503);
  assert.equal(sonuc.yanit.headers.get('retry-after'), '10');
  assert.match(await sonuc.yanit.text(), /başlatılıyor/);
  assert.ok(ms < 1_000, `istek sınırlı sürede dönmeli (${ms} ms)`);
  assert.equal(arkaPlan.length, 0);
});

test('fetch yolu: DO RPC\'sinin kendisi asılsa bile istek beklemeMs + pay içinde 503 alır', async () => {
  const { sonuc, ms } = await sureliOlc(() =>
    istekIcinHazirla({ hazirla: hicBitmeyen }, { navigation: false, beklemeMs: 30, arkaPlan: () => {}, rpcPayMs: 20 }),
  );
  assert.equal(sonuc.yanit.status, 503);
  assert.ok(ms < 1_000, `${ms} ms`);
});

test('fetch yolu: sayfa gezintisi beklemez — bekleme sayfası (503) + arka planda başlatma; hazırsa devam', async () => {
  const w = dunya();
  const arkaPlan = [];
  const r = await istekIcinHazirla({ hazirla: (b) => w.bekci.hazirla(b) }, { navigation: true, beklemeMs: 50, arkaPlan: (p) => arkaPlan.push(p), arkaPlanBeklemeMs: 20 });
  assert.equal(r.yanit.status, 503);
  assert.equal(await r.yanit.text(), STARTING_PAGE);
  assert.equal(arkaPlan.length, 1);
  assert.equal(w.baslatma, 1);
  const h = dunya({ baslatinca: 'basarili' });
  assert.deepEqual(await istekIcinHazirla({ hazirla: (b) => h.bekci.hazirla(b) }, { navigation: false, beklemeMs: 1_000, arkaPlan: () => {} }), {
    devam: true,
  });
  const hata = await istekIcinHazirla({ hazirla: async () => 'basarisiz' }, { navigation: false, beklemeMs: 10, arkaPlan: () => {} });
  assert.match(await hata.yanit.text(), /başlatılamadı/);
  const rpcHata = await istekIcinHazirla({ hazirla: async () => Promise.reject(new Error('rpc')) }, { navigation: false, beklemeMs: 10, arkaPlan: () => {} });
  assert.equal(rpcHata.yanit.status, 503);
});

test('kapanış: sürüm eşitleme SIGTERM gönderdiyse istek beklemez (kapaniyor), başlatma açılmaz; çıkınca başlatılır', async () => {
  const w = dunya({ baslatinca: 'basarili', calisiyor: true, durum: 'healthy' });
  assert.equal(await w.bekci.hazirMi(), true);
  w.bekci.kapanisBasladi();
  assert.equal(await w.bekci.hazirMi(), false, 'kapanan container\'a istek aktarılmaz');
  assert.equal(await w.bekci.hazirla(1_000), 'kapaniyor');
  assert.equal(w.baslatma, 0);
  // Container çıktı → işaret düşer, başlatma açılır
  w.c = { calisiyor: false, durum: 'stopped_with_code' };
  assert.equal(await w.bekci.hazirla(1_000), 'hazir');
  assert.equal(w.baslatma, 1);
  assert.equal(w.bekci.kapaniyor(), false);
});

test('kapanış penceresi sınırlı: sinyal ulaşmadıysa (container sağlıklı kaldı) en çok 5 dk sonra istekler yine geçer', async () => {
  const w = dunya({ calisiyor: true, durum: 'healthy' });
  w.bekci.kapanisBasladi();
  assert.equal(await w.bekci.hazirla(100), 'kapaniyor');
  w.t += BEKCI_AYAR_VARSAYILAN.kapanisPenceresiMs + 1;
  assert.equal(await w.bekci.hazirla(100), 'hazir');
  w.bekci.kapanisBasladi();
  w.bekci.kapanisBitti();
  assert.equal(await w.bekci.hazirMi(), true, 'SIGTERM gönderilemediyse işaret kalkar');
});

// --- Bekçi: kendini iyileştirme ---------------------------------------------------------------------------------

test('kendini iyileştirme: takılı söz + container çalışıyor + portlar doğrudan yanıt veriyor → yumuşak iyileştirme + uyarı', async () => {
  const w = dunya();
  assert.equal(await w.bekci.hazirla(20), 'zaman_asimi');
  // Eşik dolmadan: dokunulmaz
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'yok', neden: 'baslatma_suruyor' });
  w.t += BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs + 1_000;
  const k = await w.bekci.kontrol();
  assert.deepEqual(k, { eylem: 'iyilestirildi', neden: 'baslatma_takildi', yontem: 'yumusak' });
  assert.equal(w.yumusak, 1);
  assert.deepEqual(w.sert, []);
  assert.deepEqual(w.uyarilar.map((u) => [u.olay, u.ayrinti.neden, u.ayrinti.yontem]), [['container_kendini_iyilestirdi', 'baslatma_takildi', 'yumusak']]);
  assert.equal(w.depo.zamanlar.length, 1, 'kayıt depoda (DO sıfırlansa da sürer)');
  // Takılı söz bırakıldı: istekler artık geçer, kütüphaneye yeniden girilmez
  assert.equal(w.bekci.baslatmaSuresi(), null);
  assert.equal(await w.bekci.hazirla(20), 'hazir');
  assert.equal(w.baslatma, 1);
});

test('kendini iyileştirme: istek zaman aşımı arka planda kontrolü tetikler (cron beklenmez)', async () => {
  const w = dunya();
  await w.bekci.hazirla(10);
  w.t += BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs + 1_000;
  assert.equal(await w.bekci.hazirla(10), 'zaman_asimi');
  await bekle(20);
  assert.equal(w.yumusak, 1);
  assert.equal(w.uyarilar.length, 1);
});

test('kendini iyileştirme YOK: container çalışmıyor ya da portlar doğrudan yanıt vermiyor (uygulama açılmamış)', async () => {
  const p = dunya({ portlar: false });
  await p.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  p.t += BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs + 1_000;
  assert.deepEqual(await p.bekci.kontrol(), { eylem: 'yok', neden: 'portlar_yanit_vermiyor' });
  const c = dunya();
  await c.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  c.c.calisiyor = false;
  c.t += BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs + 1_000;
  assert.deepEqual(await c.bekci.kontrol(), { eylem: 'yok', neden: 'container_calismiyor' });
  for (const w of [p, c]) {
    assert.equal(w.yumusak + w.sert.length, 0);
    assert.deepEqual(w.uyarilar, []);
  }
});

test('kendini iyileştirme: yumuşak yol uygulanamıyorsa (kütüphane biçimi değişti) sert yol — DO sıfırlanır', async () => {
  const w = dunya({ yumusakOlur: false });
  await w.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  w.t += BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs + 1_000;
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'iyilestirildi', neden: 'baslatma_takildi', yontem: 'sert' });
  assert.equal(w.sert.length, 1);
  assert.match(w.sert[0], /baslatma_takildi/);
  assert.equal(w.depo.sonYontem, 'sert');
  assert.equal(w.uyarilar[0].ayrinti.yontem, 'sert', 'uyarı sıfırlamadan ÖNCE gönderilir');
});

/** DO sıfırlanmış gibi: aynı depoyla yeni bekçi; container hâlâ çalışıyor ve kütüphane sözü yine takılıyor. */
function yenidenYukle(w, ek = {}) {
  const yeni = dunya({ depo: w.depo, calisiyor: true, durum: 'running', ...ek });
  yeni.t = w.t;
  return yeni;
}

test('döngü ve sel koruması: 10 dk soğuma, yinelenen takılmada sert yol, 6 saatte 3\'ten sonra yalnız uyarı (saatte bir)', async () => {
  const esik = BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs + 1_000;
  // 1. takılma → yumuşak
  let w = dunya();
  await w.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  w.t += esik;
  assert.equal((await w.bekci.kontrol()).yontem, 'yumusak');
  // Hemen yine takıldı (aynı DO): soğumada — iyileştirme yok, sel uyarısı da yok
  w.c.durum = 'running';
  w.c.calisiyor = false;
  await w.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  w.t += esik;
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'engellendi', neden: 'sogumada' });
  // 11 dk sonra hâlâ takılı → yumuşak tutmadı → SERT
  w.t += 11 * DK - esik;
  assert.equal((await w.bekci.kontrol()).yontem, 'sert');
  assert.equal(w.sert.length, 1);
  // DO sıfırlandı (yeni bekçi, aynı depo); 15 dk sonra yine takıldı → 3. iyileştirme (yumuşak, 30 dk dolmadı → sert)
  w = yenidenYukle(w);
  w.t += 15 * DK;
  w.c.calisiyor = false;
  await w.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  w.t += esik;
  assert.equal((await w.bekci.kontrol()).eylem, 'iyilestirildi');
  assert.equal(w.depo.zamanlar.length, 3);
  // 4. takılma (20 dk sonra): sel sınırı → iyileştirme YOK, uyarı VAR
  w = yenidenYukle(w);
  w.t += 20 * DK;
  w.c.calisiyor = false;
  await w.bekci.hazirla(10);
  await bekle(); // arka plandaki (zaman aşımı) kontrolü bitsin
  w.t += esik;
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'engellendi', neden: 'sel_siniri' });
  assert.equal(w.yumusak + w.sert.length, 0);
  assert.deepEqual(w.uyarilar.map((u) => [u.olay, u.ayrinti.sinir]), [['container_kendini_iyilestiremedi', 'sel_siniri']]);
  // 10 dk sonra yine: uyarı tekrarlanmaz (saatte bir)
  w.t += 10 * DK;
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'engellendi', neden: 'sel_siniri' });
  assert.equal(w.uyarilar.length, 1);
});

test('kontrol sıklığı sınırlı: iki kontrol arası en az kontrolAraligiMs (doğrudan yoklama seli yok)', async () => {
  const w = dunya({ ayar: { kontrolAraligiMs: 30_000 } });
  await w.bekci.hazirla(10); // zaman aşımı → arka planda bir kontrol (eşik dolmadan: dokunmaz)
  await bekle(20);
  w.t += 10_000;
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'yok', neden: 'yakin_zamanda_bakildi' });
  w.t += BEKCI_AYAR_VARSAYILAN.takilmaEsigiMs;
  assert.equal((await w.bekci.kontrol()).eylem, 'iyilestirildi');
});

test('kanal kilitlenmesi: pencerede 3 vekil zaman aşımı + doğrudan yoklama yanıtsız → sert; yoklama yanıt veriyorsa dokunma', async () => {
  const saglam = dunya({ calisiyor: true, durum: 'healthy', portlar: true });
  for (let i = 0; i < 3; i++) saglam.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(saglam.sert.length, 0);
  assert.ok(saglam.loglar.some((l) => /kanal sağlam/.test(l)));

  const kilitli = dunya({ calisiyor: true, durum: 'healthy', portlar: false });
  kilitli.bekci.vekilZamanAsimi();
  kilitli.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(kilitli.sert.length, 0, 'eşik altı');
  kilitli.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(kilitli.sert.length, 1);
  assert.match(kilitli.sert[0], /kanal_takildi/);
  assert.equal(kilitli.yumusak, 0, 'kanal kilidinde yumuşak yol denenmez');
  assert.deepEqual(kilitli.uyarilar.map((u) => [u.ayrinti.neden, u.ayrinti.yontem]), [['kanal_takildi', 'sert']]);

  // Pencere dışına düşen zaman aşımları sayılmaz
  const eski = dunya({ calisiyor: true, durum: 'healthy', portlar: false });
  eski.bekci.vekilZamanAsimi();
  eski.bekci.vekilZamanAsimi();
  eski.t += BEKCI_AYAR_VARSAYILAN.kanalPencereMs + 1;
  eski.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(eski.sert.length, 0);
});

// --- Bekçi: denetim bulguları (2. tur) -------------------------------------------------------------------------

/** Kütüphanenin sinyalle düşen başlatmasının biçimi: asıl ping hatası `cause` (container.js doStartContainer/waitForPort). */
const kutuphaneHatasi = (son) =>
  new Error('Aborted waiting for container to start as we received a cancellation signal', { cause: new Error(son) });
const T0 = 1_000_000_000;

test('başlatma hatası türü: "Network connection lost" kanal, "not listening" uygulama, gerisi diğer; zincir cause\'u taşır', () => {
  assert.equal(baslatmaHatasiTuru(kutuphaneHatasi('Network connection lost.')), 'kanal');
  assert.equal(baslatmaHatasiTuru(new Error('Network Connection Lost')), 'kanal');
  assert.equal(
    baslatmaHatasiTuru(new Error('Container request aborted.', { cause: new Error('Error: the container is not listening on port 4000') })),
    'dinlemiyor',
  );
  assert.equal(baslatmaHatasiTuru(kutuphaneHatasi('The operation was aborted due to timeout')), 'diger');
  assert.equal(baslatmaHatasiTuru('düz metin'), 'diger');
  assert.match(hataZinciri(kutuphaneHatasi('son ping')), /^Aborted waiting for container.* <- son ping$/);
});

test('baslatma_basarisiz: container ÇALIŞIRKEN deneme "Network connection lost" ile düştü → hemen SERT (kütüphanenin kapanan ctx.abort çaresinin yerine)', async () => {
  // Önleme (170 sn sinyal + 10 dk deneme) kütüphanenin son deneme dalına hiç varmaz; o daldaki tek kendini kurtarma
  // (ctx.abort) da çalışmaz. Bekçi bunu kendisi yapmazsa kesinti elle müdahaleye kadar sürerdi (denetim bulgusu).
  const w = dunya({ baslatinca: 'calisirken_hata', baslatHatasi: kutuphaneHatasi('Network connection lost.'), portlar: false });
  assert.equal(await w.bekci.hazirla(1_000), 'basarisiz');
  await bekle(20);
  assert.equal(w.sert.length, 1);
  assert.match(w.sert[0], /baslatma_basarisiz/);
  assert.equal(w.yumusak, 0);
  assert.equal(w.uyarilar[0].ayrinti.kanalHatasi, true);
  assert.deepEqual(w.sira, ['kayit', 'sert'], 'döngü koruması kaydı sıfırlamadan ÖNCE yazılır');
});

test('baslatma_basarisiz: başka hatayla üst üste 3 deneme düşer + hiçbir port yanıt vermez → SERT; tüm portlar yanıt veriyorsa YUMUŞAK; bir kısmı → dokunma', async () => {
  const zamanAsimi = kutuphaneHatasi('The operation was aborted due to timeout');
  const kos = async (portlar) => {
    const w = dunya({ baslatinca: 'calisirken_hata', baslatHatasi: zamanAsimi, portlar });
    for (let i = 0; i < 2; i++) {
      assert.equal(await w.bekci.hazirla(1_000), 'basarisiz');
      await bekle(10);
      w.t += 3 * DK;
    }
    assert.equal(w.yumusak + w.sert.length, 0, 'eşik (3) dolmadan dokunulmaz');
    assert.equal(await w.bekci.hazirla(1_000), 'basarisiz');
    await bekle(20);
    return w;
  };
  const hicbiri = await kos(false);
  assert.equal(hicbiri.sert.length, 1);
  assert.equal(hicbiri.uyarilar[0].ayrinti.portlar, 'hicbiri');
  const hepsi = await kos(true);
  assert.equal(hepsi.yumusak, 1);
  assert.equal(hepsi.sert.length, 0);
  const kismi = await kos({ 3000: true, 4000: false });
  assert.equal(kismi.yumusak + kismi.sert.length, 0, 'tek uygulama sorunu: DO sıfırlamak çözmez');
  assert.ok(kismi.hatalar.some((h) => /yalnız bir kısmı/.test(h)));
});

test('baslatma_basarisiz: "not listening" (uygulama açılmamış) ve container çalışmazken düşen denemeler sayılmaz; başarılı başlatma sayacı sıfırlar', async () => {
  const dinlemiyor = new Error('Container request aborted.', { cause: new Error('the container is not listening on port 4000') });
  const w = dunya({ baslatinca: 'calisirken_hata', baslatHatasi: dinlemiyor, portlar: false });
  for (let i = 0; i < 5; i++) {
    await w.bekci.hazirla(1_000);
    await bekle(5);
  }
  assert.equal(w.yumusak + w.sert.length, 0);
  const c = dunya({ baslatinca: 'hata', portlar: false }); // container hiç açılmıyor
  for (let i = 0; i < 5; i++) await c.bekci.hazirla(1_000);
  await bekle(10);
  assert.equal(c.sert.length, 0);
});

test('kanal: tek port yanıtsızsa (uygulama asılı) kanal kilidi SAYILMAZ — DO sıfırlanmaz', async () => {
  const w = dunya({ calisiyor: true, durum: 'healthy', portlar: { 3000: true, 4000: false } });
  for (let i = 0; i < 3; i++) w.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(w.sert.length, 0);
  assert.ok(w.loglar.some((l) => /yalnız bir kısmı/.test(l)));
});

test('kanal: başlatma beklemesine denk gelen vekil zaman aşımları (containerFetch\'in kendi başlatması) sayılmaz', async () => {
  const s = dunya({ portlar: false }); // takılı başlatma sürüyor
  await s.bekci.hazirla(10);
  await bekle();
  for (let i = 0; i < 3; i++) s.bekci.vekilZamanAsimi(90_000);
  await bekle(20);
  assert.equal(s.sert.length, 0);
  // Başlatma az önce bitti: 90 sn'lik bekleme onunla çakışıyordu → sayılmaz; çakışmayan sonraki zaman aşımları sayılır
  const w = dunya({ baslatinca: 'basarili', portlar: false });
  assert.equal(await w.bekci.hazirla(1_000), 'hazir');
  for (let i = 0; i < 3; i++) w.bekci.vekilZamanAsimi(90_000);
  await bekle(20);
  assert.equal(w.sert.length, 0);
  w.t += 91_000;
  for (let i = 0; i < 3; i++) w.bekci.vekilZamanAsimi(90_000);
  await bekle(20);
  assert.equal(w.sert.length, 1);
  assert.match(w.sert[0], /kanal_takildi/);
});

test('kapanış koruması: SIGTERM sonrası belirtiler sayılmaz; depoda "durduruluyor" varken (DO sıfırlanmış olsa da) iyileştirme YOK', async () => {
  const w = dunya({ calisiyor: true, durum: 'healthy', portlar: false });
  w.bekci.vekilZamanAsimi();
  w.bekci.vekilZamanAsimi();
  await bekle(10);
  w.bekci.kapanisBasladi(); // SIGTERM'den önceki zaman aşımları da silinir
  for (let i = 0; i < 3; i++) w.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(w.sert.length, 0);
  // Bellekte işaret yok (DO sıfırlandı) ama sürüm eşitleme kaydı ESKİ container'ın kapandığını söylüyor
  const k = dunya({ calisiyor: true, durum: 'healthy', portlar: false, kapanisKaydi: T0 - 6 * DK });
  for (let i = 0; i < 3; i++) k.bekci.vekilZamanAsimi();
  await bekle(20);
  assert.equal(k.sert.length, 0);
  assert.deepEqual(k.uyarilar, []);
  assert.ok(k.hatalar.some((h) => /surum_kapanisi_suruyor/.test(h)));
  // Başarısız başlatma tetiği de aynı korumaya tabi
  const b = dunya({ baslatinca: 'calisirken_hata', baslatHatasi: kutuphaneHatasi('Network connection lost.'), kapanisKaydi: T0 - DK });
  await b.bekci.hazirla(1_000);
  await bekle(20);
  assert.equal(b.sert.length, 0);
});

test('kapanış işareti: DO sıfırlandıysa depodan geri yüklenir (pencere içinde); pencere dışındaki kayıt trafiği kapatmaz', async () => {
  const w = dunya({ calisiyor: true, durum: 'healthy', kapanisKaydi: T0 - DK });
  assert.equal(await w.bekci.hazirMi(), false);
  assert.equal(await w.bekci.hazirla(100), 'kapaniyor');
  assert.equal(w.baslatma, 0);
  const e = dunya({ calisiyor: true, durum: 'healthy', kapanisKaydi: T0 - 6 * DK });
  assert.equal(await e.bekci.hazirMi(), true);
});

test('kapanış işareti: SIGTERM\'den 150 sn sonra API hâlâ 200 veriyorsa (sinyal ulaşmadı / yeni container) erken düşer; 503 5 dk sürmez', async () => {
  const w = dunya({ calisiyor: true, durum: 'healthy', saglik: true });
  w.bekci.kapanisBasladi();
  assert.equal(await w.bekci.hazirla(100), 'kapaniyor');
  assert.equal(w.yoklama, 0, 'kanıt süresi dolmadan yoklanmaz (uygulamalar quiesce boyunca açık)');
  w.t += BEKCI_AYAR_VARSAYILAN.kapanisKanitMs + 1;
  w.saglik = false; // kapanıyor: API düştü
  assert.equal(await w.bekci.hazirMi(), false);
  w.saglik = true;
  assert.equal(await w.bekci.hazirMi(), true);
  assert.ok(w.hatalar.some((h) => /hâlâ 200/.test(h)));
  assert.equal(w.bekci.kapaniyor(), false);
});

test('sel koruması kontrolü de sınırlar: iyileştirme engellenmişken zaman aşımı yağmuru yoklama seli üretmez', async () => {
  const w = dunya({
    calisiyor: true,
    durum: 'healthy',
    portlar: false,
    ayar: { kontrolAraligiMs: 30_000, zorlaAraligiMs: 10_000 },
    depo: { zamanlar: [T0 - 60 * DK, T0 - 40 * DK, T0 - 20 * DK], sonYontem: 'sert', selUyariMs: T0 - 10 * DK },
  });
  w.yoklamaGecikmeMs = 5; // yoklama sürerken gelen belirtiler kontrole katılır
  for (let i = 0; i < 3; i++) w.bekci.vekilZamanAsimi();
  await bekle(10);
  w.t += 31_000;
  for (let i = 0; i < 20; i++) {
    w.bekci.vekilZamanAsimi();
    await bekle(3);
  }
  await bekle(20);
  assert.equal(w.sert.length, 0);
  assert.ok(w.yoklama <= 2, `yoklama sayısı sınırlı olmalı (${w.yoklama})`);
  assert.equal(w.hatalar.filter((h) => /ENGELLENDİ/.test(h)).length, 1);
});

test('surum_turu_takildi: takılı sürüm eşitleme turu yalnız DO sıfırlanınca düşer → SERT', async () => {
  const w = dunya({ calisiyor: true, durum: 'healthy' });
  assert.equal((await w.bekci.kontrol()).neden, 'saglikli');
  w.surumTakili = true;
  assert.deepEqual(await w.bekci.kontrol(), { eylem: 'iyilestirildi', neden: 'surum_turu_takildi', yontem: 'sert' });
  assert.equal(w.yumusak, 0);
});

test('webhook yanıt sınırı en kısa sağlayıcı zaman aşımının (Twilio 15 sn) altında: tampona yazma sağlayıcı kesmeden olur', () => {
  assert.ok(WEBHOOK_YANIT_SINIRI_MS < 15_000, `${WEBHOOK_YANIT_SINIRI_MS}`);
});

// --- Kütüphane sözleşmesi ---------------------------------------------------------------------------------------

test('kütüphane sözleşmesi (@cloudflare/containers 0.3.7): düzeltmenin dayandığı kaynak biçimi yerinde', () => {
  const kok = new URL('../node_modules/@cloudflare/containers/', import.meta.url);
  const paket = JSON.parse(readFileSync(new URL('package.json', kok), 'utf8'));
  const bagimli = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies['@cloudflare/containers'];
  assert.equal(paket.version, bagimli, 'kurulu sürüm package.json ile aynı (tam sürüm sabit)');
  assert.equal(bagimli, '0.3.7', 'kütüphane yükseltilirse src/baslatma-bekcisi.ts gerekçesini ve bu testi yeniden doğrulayın');
  const js = readFileSync(new URL('dist/lib/container.js', kok), 'utf8');
  // Yumuşak iyileştirmenin dokunduğu alanlar
  assert.match(js, /\n {4}startInFlight;\n/);
  assert.match(js, /async setHealthy\(\) \{/);
  assert.match(js, /\n {4}setupMonitorCallbacks\(\) \{/);
  // containerFetch kendi başlatmasını startAndWaitForPorts üzerinden yapar → geçersiz kılma onu da yakalar
  const cf = js.slice(js.indexOf('async containerFetch('), js.lastIndexOf('async fetch(request)'));
  assert.match(cf, /await this\.startAndWaitForPorts\(port, \{ abort: request\.signal \}\)/);
  // Önleme: doStartContainer'da sinyal denetimi son deneme dalından (handleError) ÖNCE gelir, deneme sayısı
  // instanceGetTimeoutMS / waitInterval'dır → büyük deneme süresi + kısa sinyal = son dala hiç varılmaz.
  const ds = js.slice(js.indexOf('async doStartContainer('), js.indexOf('setupMonitorCallbacks() {'));
  const sinyal = ds.indexOf('if (waitOptions.signal?.aborted)');
  const sonDeneme = ds.indexOf('if (totalTries === tries + 1)');
  assert.ok(sinyal > 0 && sonDeneme > sinyal, 'sinyal denetimi son deneme dalından önce');
  assert.match(js, /const containerGetRetries = Math\.ceil\(containerGetTimeout \/ pollInterval\);/);
  assert.match(js, /instanceGetTimeoutMS \?\? TIMEOUT_TO_GET_CONTAINER_MS/);
});
