// Container başlatma bekçisi — 13.12.2026 kesintisinin kalıcı düzeltmesi (15 §13 "Başlatma bekçisi"; 17 §2.9).
//
// KESİNTİ (13.12.2026, 20:03–20:26 UTC, ~22 dk): a325e38 dağıtımında sürüm eşitleme container'ı yeniden başlattı;
// container 20:01:24'te SAĞLIKLI açıldı ama Worker'a gelen her `/api` isteği zaman aşımına düştü. Rollback da düzeltmedi;
// ancak yeni bir dağıtım Durable Object'i (DO) sıfırlayınca istekler hemen geçti — container 20:01'den beri ayaktaydı.
// Kök neden (kaynaktan çıkarım; @cloudflare/containers 0.3.7 dist/lib/container.js):
//   - `doStartContainer` son denemede (`totalTries === tries + 1`) container'ın çalışıp çalışmadığına bakmadan
//     `handleError`'ı çağırır; o da `await this.monitor` ile container'ın ÇIKMASINI süresiz bekler. Port yoklaması
//     "not listening" DIŞINDA bir hatayla (yer sağlanıyor, 5 sn zaman aşımı, bağlantı reddi) 27 kez düşer ve container
//     o sırada çalışıyorsa başlatma sözü hiç bitmez; `startInFlight` temizlenmez.
//   - `startContainerIfNotRunning` `startInFlight`'ı çalışma kontrolünden ÖNCE denetler: container ayakta olsa bile
//     sonraki her başlatma (containerFetch'in kendi başlatması dahil) aynı takılı söze katılır. Durum `running`'de
//     kalır, `setHealthy` hiç çalışmaz, yani Worker'ın her isteği başlatma yoluna girip asılır.
//   - Abort sinyali tek başına kurtarmaz: kütüphane sinyali son denemeden SONRA değil, her başarısız denemeden sonra
//     bekleme sırasında denetler; son denemedeki `handleError` beklemesi sinyali hiç görmez.
//
// DÜZELTME — üç kat (her biri tek başına da kesintiyi sınırlar):
//   1. ÖNLEME: Kütüphanenin TEK başlatma kapısı (`startAndWaitForPorts`, containerFetch de onu çağırır) bu bekçiden
//      geçer ve her zaman şu seçeneklerle çağrılır: `abort: AbortSignal.timeout(baslatmaSinirMs)` (170 sn) +
//      `instanceGetTimeoutMS`/`portReadyTimeoutMS` = 10 dk. Deneme sayısı (10 dk / 300 ms = 2000) duvar saati
//      sınırından çok büyük olduğu için son deneme (ve onun süresiz `handleError` beklemesi) 170 sn içinde HİÇ gelmez:
//      sinyal önce düşer, kütüphane "Aborted waiting…" atar, `startInFlight` temizlenir. Port bekleme de aynı
//      sinyalle 170 sn'de biter (aday 3: 5 sn'lik ping zaman aşımları 500 denemede ~44 dk sürebiliyordu).
//   2. SINIRLI BEKLEME: İstek yolu ve cron turları başlatmayı en çok kendi süreleri kadar bekler (`hazirla`); başlatma
//      DO'da TEK bir söz olarak sürer (birleştirilir), bekleyen taraf zaman aşımında 503 alır, söz sürmeye devam eder.
//   3. KENDİNİ İYİLEŞTİRME (tetikler, `#kontrolEt`):
//      a. `baslatma_basarisiz` — ASIL TETİK. Önleme kütüphanenin son deneme dalına hiç varmadığı için oradaki tek
//         kendini kurtarma yolu da (container.js "Network connection lost" → `this.ctx.abort()`) artık çalışmaz; yerini
//         bu tutar. Container ÇALIŞIRKEN biten bir başlatma denemesinin son ping hatası "Network connection lost" ise
//         (kütüphanenin ölçütü) hemen, başka bir hatayla (zaman aşımı vb.; "not listening" = uygulama açılmamış SAYILMAZ)
//         üst üste `basarisizEsik` (3, ~9 dk) kez düştüyse ve HİÇBİR port doğrudan yanıt vermiyorsa SERT yol; bütün
//         portlar doğrudan yanıt veriyorsa (kütüphane durumu tutarsız) önce YUMUŞAK yol.
//      b. `baslatma_takildi` — yedek tetik: tek bir başlatma sözü `takilmaEsigiMs`'ten (200 sn) uzun sürüyor (sinyalin
//         kapsamadığı bir adımda asıldı: depo, `blockConcurrencyWhile`, çıkış işleme), container ÇALIŞIYOR ve iki port
//         da DOĞRUDAN (`getTcpPort`) yanıt veriyor. Olağan yolda sinyal sözü ~175 sn'de bitirdiği için bu tetik
//         ancak sinyalin dışında bir asılmada devreye girer.
//      c. `kanal_takildi` — container'a aktarılan istekler (başlatma beklemesi dışında) başlık bile almadan zaman aşımına
//         düşüyor ve HİÇBİR port doğrudan yanıt vermiyor (veritabanına dokunmayan yoklama; tek port yanıtsızsa uygulama
//         sorunudur, DO sıfırlamak çözmez → yalnız günlük).
//      d. `surum_turu_takildi` — sürüm eşitleme turu 10 dk'yı aştı (bellekteki tur kilidi ancak DO sıfırlanınca düşer).
//      YUMUŞAK yol: kütüphane durumu tutarlı hâle getirilir (`startInFlight` silinir, durum `healthy`; container'a
//      dokunulmaz). Yumuşaktan sonra 30 dk içinde yinelenirse ya da uygulanamıyorsa SERT yol: `ctx.abort()` DO'yu
//      sıfırlar (13.12'de kesintiyi bitiren olayın aynısı). Döngü/sel koruması: iki iyileştirme arası en az 10 dk,
//      6 saatte en çok 3; sınır dolunca yalnız uyarı (saatte bir). Her iyileştirme uyarı üretir.
//      KAPANIŞ KORUMASI: sürüm eşitleme ESKİ container'a SIGTERM göndermişse (bellekteki işaret ya da depodaki
//      `durduruluyor` kaydı; SIGTERM'den sonra yeni container başlatılmamışsa) hiçbir iyileştirme yapılmaz — kapanış
//      yedeği sürerken DO sıfırlanmaz. SIGTERM anında zaman aşımı ve başarısızlık sayaçları da sıfırlanır.
//
// VERİ GÜVENLİĞİ: bekçi container'a ASLA sinyal göndermez, onu durdurmaz ya da yeniden başlatmaz (`destroy`/`signal`
// yok). Yumuşak yol yalnız DO belleğindeki kütüphane alanlarını düzeltir. Sert yol DO'yu sıfırlar; container'ın
// DO'dan bağımsız yaşadığı VARSAYIMDIR (belge açıkça yazmıyor): 13.12 20:25'te DO (kod güncellemesiyle) sıfırlandı ve
// 20:01'de açılan container çalışmayı sürdürdü (`uptimeSec` 1490); kütüphane de aynı çareyi çalışan container varken
// kendisi kullanır (container.js `this.ctx.abort()`, "Network connection lost" dalı). İlk sert iyileştirmeden sonra
// `uptimeSec`'in sıfırlanmadığı doğrulanmalıdır (17 §2.9).
//
// Saf karar fonksiyonları + bağımlılıkları dışarıdan verilen `BaslatmaBekcisi`: scripts/baslatma-bekcisi.test.mjs ile
// Worker çalışma zamanı olmadan denenir (node --test; yalnız silinebilir TypeScript sözdizimi, çalışma zamanı importu yok).

import type { UyariAyrinti, UyariOlayi } from './alert';

/** DO deposundaki iyileştirme kaydının anahtarı (döngü/sel koruması DO sıfırlansa da sürsün diye depoda). */
export const IYILESTIRME_KAYIT_ANAHTARI = 'kendiniIyilestirme';

export interface BekciAyari {
  /** Kütüphane başlatmasına verilen duvar saati sınırı (AbortSignal). İlk açılış (R2'den geri yükleme + migration) ~1 dk. */
  baslatmaSinirMs: number;
  /** Kütüphaneye verilen deneme süreleri: duvar saati sınırından ÇOK büyük olmalı (son deneme hiç gelmesin). */
  kutuphaneDenemeMs: number;
  /** Başlatma sözü bundan uzun sürüyorsa takılı sayılır (sınır + kütüphanenin son ping'i + pay). */
  takilmaEsigiMs: number;
  /** Aynı DO'da iki kontrol arası en az (doğrudan yoklama isteklerini sınırlar). */
  kontrolAraligiMs: number;
  /**
   * Bir belirti geldiğinde ZORLA yapılan tekrar kontrolünün en kısa aralığı (eşzamanlı zaman aşımları kaybolmasın ama
   * yoklama seli de olmasın). Son kontrol iyileştirmeyi ENGELLEDİYSE (soğuma/sel) zorla tekrar da `kontrolAraligiMs`
   * bekler.
   */
  zorlaAraligiMs: number;
  /** Doğrudan port yoklamasının zaman aşımı (iyileştirme kararı). */
  yoklamaMs: number;
  /** Container çalışırken üst üste bu kadar başlatma denemesi (kanal hatası dışı) düşerse `baslatma_basarisiz`. */
  basarisizEsik: number;
  /** Başarısız başlatma denemeleri bu pencere içinde sayılır. */
  basarisizPencereMs: number;
  /** İki iyileştirme arası en az (döngü koruması). */
  iyilestirmeAraligiMs: number;
  /** Sel penceresi ve içindeki en çok iyileştirme sayısı. */
  pencereMs: number;
  pencereEnCok: number;
  /** Yumuşak iyileştirmeden sonra bu süre içinde yinelenirse sert yola geçilir. */
  sertGecisMs: number;
  /** "Sınır doldu" uyarısının soğuması. */
  selUyariSogumaMs: number;
  /** Kanal kilitlenmesi: bu pencerede en az `kanalEsik` vekil zaman aşımı + doğrudan yoklama yanıtsız → sert yol. */
  kanalPencereMs: number;
  kanalEsik: number;
  /**
   * Sürüm eşitlemenin SIGTERM'inden sonra istekler en çok bu kadar süre kapanan container'a aktarılmaz (503 / bekleme
   * sayfası / tampon). entrypoint.sh uygulamaları ~2 dk içinde kapatır. Container çıkınca işaret hemen düşer.
   */
  kapanisPenceresiMs: number;
  /**
   * SIGTERM'den bu kadar sonra API `/api/v1/health` hâlâ 200 veriyorsa uygulamalar kapanmamıştır (sinyal ulaşmadı ya da
   * yeni bir container açıldı): işaret erken düşer, istekler yeniden aktarılır. entrypoint.sh uygulamaları en geç
   * yedek döngüsü quiesce penceresinden (120 sn) sonra öldürür.
   */
  kapanisKanitMs: number;
  /** Kapanış yoklamasının zaman aşımı (istek yolunda koşar: kısa). */
  kapanisYoklamaMs: number;
}

export const BEKCI_AYAR_VARSAYILAN: BekciAyari = {
  baslatmaSinirMs: 170_000,
  kutuphaneDenemeMs: 600_000,
  takilmaEsigiMs: 200_000,
  kontrolAraligiMs: 30_000,
  zorlaAraligiMs: 10_000,
  yoklamaMs: 10_000,
  basarisizEsik: 3,
  basarisizPencereMs: 30 * 60_000,
  iyilestirmeAraligiMs: 10 * 60_000,
  pencereMs: 6 * 3_600_000,
  pencereEnCok: 3,
  sertGecisMs: 30 * 60_000,
  selUyariSogumaMs: 3_600_000,
  kanalPencereMs: 10 * 60_000,
  kanalEsik: 3,
  kapanisPenceresiMs: 5 * 60_000,
  kapanisKanitMs: 150_000,
  kapanisYoklamaMs: 5_000,
};

/**
 * Kütüphanenin `startAndWaitForPorts` seçenekleri (önleme; dosya başı madde 1): deneme süreleri duvar saati sınırından
 * çok büyük, sinyal sınırın kendisi. index.ts ve kütüphane davranış testi (scripts/kutuphane-davranisi.test.mjs) AYNI
 * seçenekleri kullanır.
 */
export function kutuphaneSecenekleri(
  ports: number[],
  sinyal: AbortSignal,
  ayar: Pick<BekciAyari, 'kutuphaneDenemeMs'> = BEKCI_AYAR_VARSAYILAN,
): { ports: number[]; cancellationOptions: { abort: AbortSignal; instanceGetTimeoutMS: number; portReadyTimeoutMS: number } } {
  return {
    ports,
    cancellationOptions: { abort: sinyal, instanceGetTimeoutMS: ayar.kutuphaneDenemeMs, portReadyTimeoutMS: ayar.kutuphaneDenemeMs },
  };
}

/** Fetch yolunda bir API isteğinin container'ın açılmasını en çok bekleyeceği süre; sonra 503. */
export const API_BEKLEME_MS = 20_000;
/** Container'a aktarılan isteğin yanıt BAŞLIKLARINI en çok bekleme süresi (gövde akışı — SSE dahil — sınırsız). */
export const VEKIL_YANIT_SINIRI_MS = 90_000;
/**
 * Webhook için aynısı: aşılırsa istek R2 tamponuna yazılır (yeniden teslimde wamid tekilliği çifti eler). En kısa
 * sağlayıcı zaman aşımının (Twilio 15 sn) ALTINDA olmalı: sağlayıcı bağlantıyı önce keserse Worker iptal edilebilir ve
 * tampona hiç yazılmaz. Webhook işleyici ham olayı kaydedip hemen 200 döner (CLAUDE.md kural 6), 10 sn bol paydır.
 */
export const WEBHOOK_YANIT_SINIRI_MS = 10_000;

// --- Başlatma hatasının türü ---------------------------------------------------------------------------------

/** Hata ve `cause` zinciri tek satırda (kütüphane asıl ping hatasını `cause` olarak taşır). */
export function hataZinciri(err: unknown): string {
  const parcalar: string[] = [];
  let e: unknown = err;
  for (let i = 0; i < 5 && e !== undefined && e !== null; i++) {
    parcalar.push(e instanceof Error ? e.message : String(e));
    e = e instanceof Error ? (e as { cause?: unknown }).cause : undefined;
  }
  return parcalar.join(' <- ');
}

/**
 * `kanal`: "Network connection lost" — kütüphanenin DO'yu sıfırladığı platform hatası (container.js son deneme dalı).
 * `dinlemiyor`: "the container is not listening" — uygulama henüz açılmamış/çökmüş; DO sıfırlamak çözmez.
 * `diger`: zaman aşımı, iptal, yer sağlanamadı vb.
 */
export type BaslatmaHatasiTuru = 'kanal' | 'dinlemiyor' | 'diger';

export function baslatmaHatasiTuru(err: unknown): BaslatmaHatasiTuru {
  const z = hataZinciri(err).toLowerCase();
  if (z.includes('network connection lost')) return 'kanal';
  if (z.includes('the container is not listening')) return 'dinlemiyor';
  return 'diger';
}

// --- Sınırlı bekleme ---------------------------------------------------------------------------------------

export type Sinirli<T> = { bitti: true; deger: T } | { bitti: false };

/**
 * Sözü en çok `ms` bekler. Süre dolarsa `{ bitti: false }` döner; söz İPTAL EDİLMEZ (sürmeye devam eder, sonucu
 * yok sayılır). Söz reddedilirse hata çağırana çıkar.
 */
export function sinirli<T>(soz: Promise<T>, ms: number): Promise<Sinirli<T>> {
  let zamanlayici: ReturnType<typeof setTimeout> | undefined;
  const zaman = new Promise<Sinirli<T>>((coz) => {
    zamanlayici = setTimeout(() => coz({ bitti: false }), Math.max(0, ms));
  });
  return Promise.race([soz.then((deger): Sinirli<T> => ({ bitti: true, deger })), zaman]).finally(() => {
    if (zamanlayici !== undefined) clearTimeout(zamanlayici);
  });
}

// --- İyileştirme kararı (saf) --------------------------------------------------------------------------------

export type IyilestirmeNedeni = 'baslatma_takildi' | 'baslatma_basarisiz' | 'kanal_takildi' | 'surum_turu_takildi';

/** Yalnız sert yolla iyileşen nedenler (yumuşak yolun düzelttiği bir kütüphane durumu yok). */
const YALNIZ_SERT: readonly IyilestirmeNedeni[] = ['kanal_takildi', 'surum_turu_takildi'];
export type IyilestirmeYontemi = 'yumusak' | 'sert';

/** DO deposundaki kayıt. Kişisel veri yok (yalnız zamanlar). */
export interface IyilestirmeKaydi {
  /** Pencere içindeki iyileştirme anları (ms). */
  zamanlar: number[];
  sonYontem?: IyilestirmeYontemi;
  /** Son "sınır doldu" uyarısının anı. */
  selUyariMs?: number;
}

function sayi(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** Depodan okunan ham değer → kayıt. Bozuksa boş kayıt (en kötü sonuç: bir iyileştirme hakkı fazladan). */
export function iyilestirmeKaydiCoz(ham: unknown): IyilestirmeKaydi {
  if (ham === null || typeof ham !== 'object') return { zamanlar: [] };
  const o = ham as Record<string, unknown>;
  const zamanlar = Array.isArray(o.zamanlar) ? o.zamanlar.map(sayi).filter((z): z is number => z !== undefined) : [];
  const kayit: IyilestirmeKaydi = { zamanlar };
  if (o.sonYontem === 'yumusak' || o.sonYontem === 'sert') kayit.sonYontem = o.sonYontem;
  const sel = sayi(o.selUyariMs);
  if (sel !== undefined) kayit.selUyariMs = sel;
  return kayit;
}

export type IyilestirmeKarari =
  | { izin: true; yontem: IyilestirmeYontemi; kayit: IyilestirmeKaydi }
  | { izin: false; neden: 'sogumada' | 'sel_siniri'; selUyarisi: boolean; kayit?: IyilestirmeKaydi };

/**
 * İyileştirmeye izin var mı, hangi yolla (saf). Döngü koruması: son iyileştirmeden `iyilestirmeAraligiMs` geçmeden
 * yenisi yok. Sel koruması: `pencereMs` içinde en çok `pencereEnCok`; dolunca yalnız uyarı (soğumalı). Yöntem:
 * kanal kilitlenmesi ya da yumuşak yol yoksa sert; yumuşak yoldan sonra `sertGecisMs` içinde yinelenirse sert.
 */
export function iyilestirmeKarari(g: {
  kayit: IyilestirmeKaydi;
  neden: IyilestirmeNedeni;
  simdiMs: number;
  yumusakOlabilir: boolean;
  ayar: BekciAyari;
}): IyilestirmeKarari {
  const { simdiMs, ayar } = g;
  const zamanlar = g.kayit.zamanlar.filter((z) => z <= simdiMs && simdiMs - z < ayar.pencereMs);
  const son = zamanlar.length ? Math.max(...zamanlar) : undefined;
  if (son !== undefined && simdiMs - son < ayar.iyilestirmeAraligiMs) return { izin: false, neden: 'sogumada', selUyarisi: false };
  if (zamanlar.length >= ayar.pencereEnCok) {
    const sel = g.kayit.selUyariMs;
    const uyar = sel === undefined || simdiMs - sel >= ayar.selUyariSogumaMs;
    return uyar
      ? { izin: false, neden: 'sel_siniri', selUyarisi: true, kayit: { ...g.kayit, zamanlar, selUyariMs: simdiMs } }
      : { izin: false, neden: 'sel_siniri', selUyarisi: false };
  }
  const yumusakYinelendi = g.kayit.sonYontem === 'yumusak' && son !== undefined && simdiMs - son < ayar.sertGecisMs;
  const yontem: IyilestirmeYontemi = YALNIZ_SERT.includes(g.neden) || !g.yumusakOlabilir || yumusakYinelendi ? 'sert' : 'yumusak';
  const kayit: IyilestirmeKaydi = { zamanlar: [...zamanlar, simdiMs], sonYontem: yontem };
  if (g.kayit.selUyariMs !== undefined) kayit.selUyariMs = g.kayit.selUyariMs;
  return { izin: true, yontem, kayit };
}

// --- Bekçi (yan etkiler dışarıdan verilir) -------------------------------------------------------------------

/**
 * `hazir`: container çalışıyor ve kütüphane durumu `healthy`. `zaman_asimi`: başlatma sürüyor, bekleme süresi doldu
 * (söz sürüyor). `kapaniyor`: sürüm eşitleme container'ı SIGTERM'le kapatıyor (çıkış bekleniyor). `basarisiz`:
 * başlatma hata verdi.
 */
export type HazirlikSonucu = 'hazir' | 'zaman_asimi' | 'kapaniyor' | 'basarisiz';

export interface KontrolSonucu {
  eylem: 'yok' | 'iyilestirildi' | 'engellendi';
  neden: string;
  yontem?: IyilestirmeYontemi;
}

export interface BekciBagimliliklari {
  /** Kütüphanenin durum kaydı (`getState().status`). */
  durum(): Promise<string>;
  /** `ctx.container.running === true`. */
  calisiyor(): boolean;
  /** Kütüphanenin başlatma + port bekleme yolu (`super.startAndWaitForPorts`); sinyal duvar saati sınırıdır. */
  baslat(sinyal: AbortSignal): Promise<void>;
  /**
   * Portun DOĞRUDAN (`ctx.container.getTcpPort`) yanıt verip vermediği; kütüphane durumundan bağımsız. Veritabanına
   * dokunmayan bir yola sorulur (yavaş bir sorgu kanal kilidi sanılmasın).
   */
  portYokla(port: number, ms: number): Promise<boolean>;
  portlar: readonly number[];
  /** API `/api/v1/health` doğrudan 200 veriyor mu (kapanış işaretinin erken düşmesi). Yoksa işaret yalnız süreyle düşer. */
  saglikYokla?(ms: number): Promise<boolean>;
  /**
   * Sürüm eşitleme ESKİ container'a SIGTERM gönderdiyse ve o container hâlâ kapanıyor olabilirse SIGTERM anı (depodaki
   * `durduruluyor` kaydı; SIGTERM'den sonra yeni container başlatıldıysa null). DO sıfırlansa da kapanış korunur.
   */
  kapanisKaydi?(): Promise<number | null>;
  /** Sürüm eşitleme turu takılı mı (bellekteki tur kilidi `SURUM_TURU_TAKILMA_MS`'i aştı). */
  surumTuruTakili?(): boolean;
  kayitOku(): Promise<unknown>;
  kayitYaz(kayit: IyilestirmeKaydi): Promise<void>;
  /** Kütüphane durumunu tutarlı yapar (container'a dokunmadan); uygulanamıyorsa false. */
  yumusakIyilestir(): Promise<boolean>;
  /** DO'yu sıfırlar (`ctx.abort`). Döndüğü varsayılmaz. */
  sertIyilestir(neden: string): void;
  uyar(olay: UyariOlayi, ayrinti: UyariAyrinti): Promise<unknown>;
  simdi(): number;
  /** Duvar saati sınırı sinyali (varsayılan AbortSignal.timeout). */
  zamanAsimiSinyali?(ms: number): AbortSignal;
  log?(satir: string): void;
  hata?(satir: string): void;
  ayar?: Partial<BekciAyari>;
}

export class BaslatmaBekcisi {
  readonly ayar: BekciAyari;
  #d: BekciBagimliliklari;
  /** Süren başlatma (DO'da TEK söz; herkes buna katılır). */
  #suren: { soz: Promise<boolean>; basMs: number } | null = null;
  /** Son başlatma sözünün bittiği an (vekil zaman aşımı başlatma beklemesine mi denk geldi). */
  #sonBaslatmaBitisMs: number | null = null;
  /** Container ÇALIŞIRKEN üst üste düşen başlatma denemeleri (başarılı başlatma sıfırlar). */
  #basarisizlar: { ms: number; kanal: boolean }[] = [];
  #sonKontrolMs: number | null = null;
  #kontrol: Promise<KontrolSonucu> | null = null;
  /** Son kontrol iyileştirmeyi engellediyse (soğuma/sel) zorla tekrar da tam aralığı bekler. */
  #sonEngellendi = false;
  /** Kontrol sürerken yeni bir belirti geldi: bitince (aralığa uyarak) bir kez daha bakılır. */
  #tekrarKontrol = false;
  #tekrarZamanlandi = false;
  #kanalZamanAsimlari: number[] = [];
  /** Sürüm eşitleme SIGTERM gönderdiyse: çıkış görülene kadar istekler bekletilmez, 503/tampon alır. */
  #kapanisMs: number | null = null;
  /** DO sıfırlandıysa kapanış işareti bir kez depodan geri yüklenir. */
  #kapanisYuklendi = false;
  #kapanisYoklamaMs: number | null = null;

  constructor(d: BekciBagimliliklari) {
    this.#d = d;
    this.ayar = { ...BEKCI_AYAR_VARSAYILAN, ...(d.ayar ?? {}) };
  }

  #log(s: string): void {
    (this.#d.log ?? ((x: string) => console.log(x)))(s);
  }

  #hata(s: string): void {
    (this.#d.hata ?? ((x: string) => console.error(x)))(s);
  }

  /** Sürüm eşitleme SIGTERM'den hemen önce çağırır. Kapanışın belirtileri iyileştirme tetiklemesin diye sayaçlar sıfırlanır. */
  kapanisBasladi(): void {
    this.#kapanisMs = this.#d.simdi();
    this.#kapanisYoklamaMs = null;
    this.#kanalZamanAsimlari = [];
    this.#basarisizlar = [];
  }

  /** SIGTERM gönderilemediyse işaret kaldırılır. */
  kapanisBitti(): void {
    this.#kapanisMs = null;
  }

  /** Kapanış işareti hâlâ geçerli mi (container çıktıysa ya da `kapanisPenceresiMs` dolduysa düşer). */
  kapaniyor(): boolean {
    if (this.#kapanisMs === null) return false;
    if (!this.#d.calisiyor() || this.#d.simdi() - this.#kapanisMs > this.ayar.kapanisPenceresiMs) {
      this.#kapanisMs = null;
      return false;
    }
    return true;
  }

  /**
   * İstek yolunun kapanış sorusu: DO sıfırlandıysa işareti depodan geri yükler; `kapanisKanitMs`'ten sonra API hâlâ
   * 200 veriyorsa (sinyal ulaşmadı ya da yeni container açıldı) işareti erken düşürür — sağlıklı container 5 dk boyunca
   * trafiğe kapatılmaz.
   */
  async #kapanisSuruyor(): Promise<boolean> {
    const d = this.#d;
    if (this.#kapanisMs === null && !this.#kapanisYuklendi && d.kapanisKaydi) {
      this.#kapanisYuklendi = true;
      try {
        const sigterm = await d.kapanisKaydi();
        if (sigterm !== null && this.#kapanisMs === null && d.simdi() - sigterm <= this.ayar.kapanisPenceresiMs) {
          this.#kapanisMs = sigterm;
          this.#hata(`başlatma bekçisi: kapanış işareti depodan geri yüklendi (SIGTERM ${Math.round((d.simdi() - sigterm) / 1000)} sn önce)`);
        }
      } catch (err) {
        this.#hata(`başlatma bekçisi: kapanış kaydı okunamadı (${String(err).slice(0, 200)})`);
      }
    }
    if (!this.kapaniyor()) return false;
    const bas = this.#kapanisMs as number;
    const simdi = d.simdi();
    if (!d.saglikYokla || simdi - bas < this.ayar.kapanisKanitMs) return true;
    if (this.#kapanisYoklamaMs !== null && simdi - this.#kapanisYoklamaMs < this.ayar.zorlaAraligiMs) return true;
    this.#kapanisYoklamaMs = simdi;
    let saglikli = false;
    try {
      saglikli = await d.saglikYokla(this.ayar.kapanisYoklamaMs);
    } catch {
      saglikli = false;
    }
    if (saglikli && this.#kapanisMs === bas) {
      this.#kapanisMs = null;
      this.#hata(
        `başlatma bekçisi: SIGTERM'den ${Math.round((d.simdi() - bas) / 1000)} sn sonra API hâlâ 200 (sinyal ulaşmadı ya da yeni container açıldı); istekler yeniden aktarılıyor`,
      );
      return false;
    }
    return this.#kapanisMs !== null;
  }

  /** Sürmekte olan başlatmanın yaşı (ms); yoksa null. */
  baslatmaSuresi(): number | null {
    return this.#suren ? this.#d.simdi() - this.#suren.basMs : null;
  }

  /** İstek aktarılabilir mi: container çalışıyor, durum `healthy`, kapanmıyor. */
  async hazirMi(): Promise<boolean> {
    if (await this.#kapanisSuruyor()) return false;
    return this.#d.calisiyor() && (await this.#d.durum()) === 'healthy';
  }

  /**
   * Başlatmayı (gerekiyorsa) açar ya da sürene katılır; EN ÇOK `beklemeMs` bekler. Süre dolarsa takılma kontrolü
   * arka planda koşar (gerekirse kendini iyileştirme).
   */
  async hazirla(beklemeMs: number): Promise<HazirlikSonucu> {
    if (await this.#kapanisSuruyor()) return 'kapaniyor';
    if (this.#d.calisiyor() && (await this.#d.durum()) === 'healthy') return 'hazir';
    const sonuc = await sinirli(this.baslatma(), beklemeMs);
    if (sonuc.bitti) return sonuc.deger ? 'hazir' : 'basarisiz';
    this.#arkaPlanKontrol();
    return 'zaman_asimi';
  }

  /**
   * DO'daki TEK başlatma sözü: varsa ona katılır, yoksa kütüphaneyi duvar saati sınırıyla çağırır. Hata atmaz
   * (false). Kütüphanenin `startAndWaitForPorts` geçersiz kılması ve `hazirla` bunu kullanır. Container ÇALIŞIRKEN
   * düşen deneme sayılır (`baslatma_basarisiz` tetiği); "not listening" (uygulama açılmamış) sayılmaz.
   */
  baslatma(): Promise<boolean> {
    const suren = this.#suren;
    if (suren) return suren.soz;
    const sinyal = (this.#d.zamanAsimiSinyali ?? ((ms: number) => AbortSignal.timeout(ms)))(this.ayar.baslatmaSinirMs);
    let sayildi = false;
    const soz = (async () => {
      try {
        await this.#d.baslat(sinyal);
        this.#basarisizlar = [];
        return true;
      } catch (err) {
        const tur = baslatmaHatasiTuru(err);
        const calisiyor = this.#d.calisiyor();
        this.#hata(`container başlatılamadı (${tur}${calisiyor ? '; container çalışıyor' : ''}: ${hataZinciri(err).slice(0, 300)})`);
        if (calisiyor && tur !== 'dinlemiyor' && !this.kapaniyor()) {
          this.#basarisizlar = [...this.#basarisizlar, { ms: this.#d.simdi(), kanal: tur === 'kanal' }];
          sayildi = true;
        }
        return false;
      }
    })();
    const kayit = { soz, basMs: this.#d.simdi() };
    this.#suren = kayit;
    void soz.then(() => {
      if (this.#suren === kayit) this.#suren = null;
      this.#sonBaslatmaBitisMs = this.#d.simdi();
      // Söz düştükten SONRA bakılır (kontrol süren sözü takılı sanmasın)
      if (sayildi) this.#arkaPlanKontrol();
    });
    return soz;
  }

  /**
   * Worker container'a aktardığı bir isteğin yanıtını `sureMs` içinde alamadı (aday 2 belirtisi). Kapanış sırasında
   * ya da bekleme bir başlatmaya denk geldiyse (containerFetch'in kendi başlatması) kanal belirtisi SAYILMAZ.
   */
  vekilZamanAsimi(sureMs = 0): void {
    const simdi = this.#d.simdi();
    if (this.kapaniyor()) return;
    const bitis = this.#sonBaslatmaBitisMs;
    if (this.#suren || (bitis !== null && simdi - bitis < sureMs)) {
      this.#log('başlatma bekçisi: vekil zaman aşımı bir başlatma beklemesine denk geldi; kanal belirtisi sayılmadı');
      return;
    }
    this.#kanalZamanAsimlari = [...this.#kanalZamanAsimlari.filter((z) => simdi - z < this.ayar.kanalPencereMs), simdi];
    this.#arkaPlanKontrol();
  }

  #arkaPlanKontrol(): void {
    void this.kontrol().catch((err) => this.#hata(`başlatma bekçisi: kontrol hatası (${String(err).slice(0, 200)})`));
  }

  /** Kontrol sürerken gelen belirti için tek bir gecikmeli tekrar (aralığa uyar; yoklama seli olmaz). */
  #tekrarZamanla(): void {
    if (this.#tekrarZamanlandi) return;
    this.#tekrarZamanlandi = true;
    const aralik = this.#sonEngellendi ? this.ayar.kontrolAraligiMs : this.ayar.zorlaAraligiMs;
    const gecen = this.#sonKontrolMs === null ? aralik : this.#d.simdi() - this.#sonKontrolMs;
    const z: unknown = setTimeout(
      () => {
        this.#tekrarZamanlandi = false;
        void this.kontrol(true).catch((err) => this.#hata(`başlatma bekçisi: kontrol hatası (${String(err).slice(0, 200)})`));
      },
      Math.max(0, aralik - gecen),
    );
    // Node (testler) süreci bu zamanlayıcı için açık tutmasın; Workers'ta sayıdır, `unref` yoktur.
    (z as { unref?: () => void } | null)?.unref?.();
  }

  /**
   * Takılma kontrolü (istek zaman aşımında ve başarısız başlatmada arka planda, cron turunda doğrudan). Aynı anda tek
   * kontrol; iki kontrol arası en az `kontrolAraligiMs` (`zorla`: `zorlaAraligiMs`; son kontrol iyileştirmeyi
   * engellediyse yine `kontrolAraligiMs`).
   */
  kontrol(zorla = false): Promise<KontrolSonucu> {
    if (this.#kontrol) {
      this.#tekrarKontrol = true;
      return this.#kontrol;
    }
    const simdi = this.#d.simdi();
    const aralik = zorla && !this.#sonEngellendi ? this.ayar.zorlaAraligiMs : this.ayar.kontrolAraligiMs;
    if (this.#sonKontrolMs !== null && simdi - this.#sonKontrolMs < aralik) {
      return Promise.resolve({ eylem: 'yok', neden: 'yakin_zamanda_bakildi' });
    }
    this.#sonKontrolMs = simdi;
    const k = this.#kontrolEt()
      .then((s) => {
        this.#sonEngellendi = s.eylem === 'engellendi';
        return s;
      })
      .finally(() => {
        this.#kontrol = null;
        if (this.#tekrarKontrol) {
          this.#tekrarKontrol = false;
          this.#tekrarZamanla();
        }
      });
    this.#kontrol = k;
    return k;
  }

  /** Doğrudan yoklama: kaç port yanıt verdi. */
  async #portYanitlari(): Promise<'hepsi' | 'hicbiri' | 'kismi'> {
    const sonuclar = await Promise.all(
      this.#d.portlar.map((p) => this.#d.portYokla(p, this.ayar.yoklamaMs).catch(() => false)),
    );
    const n = sonuclar.filter(Boolean).length;
    return n === sonuclar.length ? 'hepsi' : n === 0 ? 'hicbiri' : 'kismi';
  }

  async #kontrolEt(): Promise<KontrolSonucu> {
    const simdi = this.#d.simdi();
    const suren = this.#suren;
    // b. Yedek tetik: sinyalin kapsamadığı bir adımda asılmış tek başlatma sözü
    if (suren && simdi - suren.basMs > this.ayar.takilmaEsigiMs) {
      const sureSn = Math.round((simdi - suren.basMs) / 1000);
      if (!this.#d.calisiyor()) {
        this.#hata(`başlatma bekçisi: başlatma ${sureSn} sn'dir bitmedi ve container ÇALIŞMIYOR; iyileştirme yok (kütüphane çıkışı işleyince söz düşer)`);
        return { eylem: 'yok', neden: 'container_calismiyor' };
      }
      if ((await this.#portYanitlari()) !== 'hepsi') {
        this.#hata(`başlatma bekçisi: başlatma ${sureSn} sn'dir bitmedi, container çalışıyor ama portlar doğrudan yanıt vermiyor; iyileştirme yok (uygulama açılmamış)`);
        return { eylem: 'yok', neden: 'portlar_yanit_vermiyor' };
      }
      return this.#iyilestir('baslatma_takildi', { sureSn }, true);
    }
    // d. Sürüm eşitleme turu takılı: bellekteki tur kilidi yalnız DO sıfırlanınca düşer
    if (this.#d.surumTuruTakili?.()) return this.#iyilestir('surum_turu_takildi', {}, false);
    // a. Asıl tetik: container ÇALIŞIRKEN düşen başlatma denemeleri (önleme kütüphanenin kendi ctx.abort'unu kapattı)
    const basarisiz = this.#basarisizlar.filter((b) => simdi - b.ms < this.ayar.basarisizPencereMs);
    this.#basarisizlar = basarisiz;
    if (basarisiz.length > 0 && this.#d.calisiyor()) {
      const son = basarisiz[basarisiz.length - 1] as { ms: number; kanal: boolean };
      if (son.kanal) {
        // Kütüphanenin ölçütü ("Network connection lost"): eskiden 27 denemede ctx.abort; şimdi ilk düşen denemede
        return this.#iyilestir('baslatma_basarisiz', { basarisiz: basarisiz.length, kanalHatasi: true }, false);
      }
      if (basarisiz.length >= this.ayar.basarisizEsik) {
        const y = await this.#portYanitlari();
        if (y === 'hepsi') return this.#iyilestir('baslatma_basarisiz', { basarisiz: basarisiz.length, portlar: y }, true);
        if (y === 'hicbiri') return this.#iyilestir('baslatma_basarisiz', { basarisiz: basarisiz.length, portlar: y }, false);
        this.#hata(`başlatma bekçisi: ${basarisiz.length} başlatma denemesi düştü, portların yalnız bir kısmı yanıt veriyor (uygulama sorunu); iyileştirme yok`);
        return { eylem: 'yok', neden: 'portlarin_bir_kismi_yanit_veriyor' };
      }
    }
    // c. Kanal kilitlenmesi
    const pencere = this.#kanalZamanAsimlari.filter((z) => simdi - z < this.ayar.kanalPencereMs);
    this.#kanalZamanAsimlari = pencere;
    if (pencere.length >= this.ayar.kanalEsik && this.#d.calisiyor()) {
      const y = await this.#portYanitlari();
      // Kanal kilidi DO düzeyindedir, iki portu birden etkiler. Yanıt veren port varsa kanal sağlam: yavaş istek ya
      // da tek uygulamanın asılması — DO sıfırlamak çözmez.
      if (y !== 'hicbiri') {
        this.#kanalZamanAsimlari = [];
        this.#log(
          y === 'hepsi'
            ? `başlatma bekçisi: ${pencere.length} vekil zaman aşımı ama doğrudan yoklama yanıt veriyor; kanal sağlam (yavaş istek)`
            : `başlatma bekçisi: ${pencere.length} vekil zaman aşımı; portların yalnız bir kısmı yanıt veriyor (uygulama asılmış olabilir, kanal sağlam); iyileştirme yok`,
        );
        return { eylem: 'yok', neden: y === 'hepsi' ? 'kanal_saglam' : 'portlarin_bir_kismi_yanit_veriyor' };
      }
      return this.#iyilestir('kanal_takildi', { zamanAsimi: pencere.length }, false);
    }
    return { eylem: 'yok', neden: suren ? 'baslatma_suruyor' : 'saglikli' };
  }

  /**
   * Kapanış koruması: sürüm eşitleme ESKİ container'ı kapatıyorsa (kapanış yedeği sürüyor olabilir) iyileştirme yok.
   * Kayıt okunamazsa da yok (emin olunamayan durumda DO sıfırlanmaz).
   */
  async #iyilestirmeEngeli(): Promise<string | null> {
    if (this.kapaniyor()) return 'kapanis_suruyor';
    if (!this.#d.kapanisKaydi) return null;
    try {
      const sigterm = await this.#d.kapanisKaydi();
      return sigterm !== null && this.#d.calisiyor() ? 'surum_kapanisi_suruyor' : null;
    } catch {
      return 'kapanis_kaydi_okunamadi';
    }
  }

  async #iyilestir(neden: IyilestirmeNedeni, ek: UyariAyrinti, yumusakOlabilir: boolean): Promise<KontrolSonucu> {
    const d = this.#d;
    const engel = await this.#iyilestirmeEngeli();
    if (engel) {
      this.#hata(`başlatma bekçisi: ${neden} görüldü ama iyileştirme yapılmadı (${engel}: container kapanıyor; kapanış yedeği korunur)`);
      return { eylem: 'engellendi', neden: engel };
    }
    const simdi = d.simdi();
    const kayit = iyilestirmeKaydiCoz(await d.kayitOku());
    const karar = iyilestirmeKarari({ kayit, neden, simdiMs: simdi, yumusakOlabilir, ayar: this.ayar });
    if (!karar.izin) {
      this.#hata(`başlatma bekçisi: ${neden} görüldü ama iyileştirme ENGELLENDİ (${karar.neden}); docs/17 §2.9`);
      if (karar.selUyarisi && karar.kayit) {
        await d.kayitYaz(karar.kayit);
        await d.uyar('container_kendini_iyilestiremedi', { neden, sinir: karar.neden, sayi: kayit.zamanlar.length, ...ek });
      }
      return { eylem: 'engellendi', neden: karar.neden };
    }
    // Kayıt eylemden ÖNCE ve KALICI (kayitYaz depoya indirir): sert yol DO'yu sıfırlar, döngü koruması depoda sürmeli.
    let yontem = karar.yontem;
    await d.kayitYaz(karar.kayit);
    const sayi = karar.kayit.zamanlar.length;
    if (yontem === 'yumusak') {
      let oldu = false;
      try {
        oldu = await d.yumusakIyilestir();
      } catch (err) {
        this.#hata(`başlatma bekçisi: yumuşak iyileştirme hata verdi (${String(err).slice(0, 200)})`);
      }
      if (oldu) {
        this.#suren = null;
        this.#kanalZamanAsimlari = [];
        this.#basarisizlar = [];
        this.#hata(`başlatma bekçisi: ${neden} → kütüphane durumu düzeltildi (yumuşak; container'a dokunulmadı)`);
        await d.uyar('container_kendini_iyilestirdi', { neden, yontem, sayi, ...ek });
        return { eylem: 'iyilestirildi', neden, yontem };
      }
      yontem = 'sert';
      await d.kayitYaz({ ...karar.kayit, sonYontem: 'sert' });
    }
    this.#hata(`başlatma bekçisi: ${neden} → Durable Object sıfırlanıyor (sert; container'a sinyal gönderilmez)`);
    await d.uyar('container_kendini_iyilestirdi', { neden, yontem, sayi, ...ek });
    d.sertIyilestir(`yg-bekci: ${neden}`);
    return { eylem: 'iyilestirildi', neden, yontem };
  }
}

// --- Fetch yolu: container hazır değilken istemciye ne dönülür -----------------------------------------------

export const STARTING_PAGE = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5"><title>Başlatılıyor · Yemek Gelsin</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;background:#faf7f2;color:#1f2937;text-align:center}</style></head>
<body><main><h1 style="font-size:1.25rem">Sistem başlatılıyor</h1><p>Site bir süre kullanılmadığı için uykudaydı. Sayfa birkaç saniye içinde kendiliğinden yenilenecek.</p></main></body></html>`;

export function baslatiliyorSayfasi(): Response {
  return new Response(STARTING_PAGE, {
    status: 503,
    headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '5', 'cache-control': 'no-store' },
  });
}

/** Container'ın yalnız bu kadarını bilen (RPC) uç: test sahtesi de bunu uygular. */
export interface HazirlikUcu {
  hazirla(beklemeMs: number): Promise<HazirlikSonucu>;
}

export type HazirlikYaniti = { devam: true } | { devam: false; yanit: Response };

/**
 * Container hazır değilken istek yolu (webhook tamponu bundan ÖNCE çağıranda denenir). Sayfa gezintisi beklemez:
 * başlatma arka planda tetiklenir, bekleme sayfası döner. Diğer istekler EN ÇOK `beklemeMs` bekler; RPC'nin kendisi
 * asılsa bile (DO meşgul) `beklemeMs + 5 sn`'de 503 döner.
 */
export async function istekIcinHazirla(
  app: HazirlikUcu,
  g: {
    navigation: boolean;
    beklemeMs: number;
    arkaPlan: (soz: Promise<unknown>) => void;
    arkaPlanBeklemeMs?: number;
    /** RPC'nin kendisine tanınan pay (DO asılırsa); varsayılan 5 sn. */
    rpcPayMs?: number;
  },
): Promise<HazirlikYaniti> {
  if (g.navigation) {
    g.arkaPlan(
      app.hazirla(g.arkaPlanBeklemeMs ?? BEKCI_AYAR_VARSAYILAN.baslatmaSinirMs).catch((err) => {
        console.error('container arka planda uyandırılamadı', err);
      }),
    );
    return { devam: false, yanit: baslatiliyorSayfasi() };
  }
  let sonuc: HazirlikSonucu;
  try {
    const r = await sinirli(app.hazirla(g.beklemeMs), g.beklemeMs + (g.rpcPayMs ?? 5_000));
    sonuc = r.bitti ? r.deger : 'zaman_asimi';
  } catch (err) {
    console.error('container hazırlığı sorulamadı', err);
    sonuc = 'basarisiz';
  }
  if (sonuc === 'hazir') return { devam: true };
  // Uyarı burada gönderilmez: container düştüğünde her istek bir uyarı üretir ve kanalı boğar (uyanık tutma turu verir).
  console.error(`container hazır değil (istek 503: ${sonuc})`);
  const metin =
    sonuc === 'basarisiz' ? 'Sistem başlatılamadı, biraz sonra tekrar deneyin.' : 'Sistem başlatılıyor, birkaç saniye sonra tekrar deneyin.';
  return {
    devam: false,
    yanit: new Response(metin, {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '10', 'cache-control': 'no-store' },
    }),
  };
}
