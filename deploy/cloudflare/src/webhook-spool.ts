// Gelen webhook tamponu ve geri verme (drain) — denetim 2026-10-04 madde 1.7 / B8; docs/06 §2 ilke 2 "sipariş kaçmaz".
// Saf fonksiyonlar + R2 erişimi: scripts/webhook-spool.test.mjs ile denenir (node --test; Node'un tür ayıklamasıyla
// çalışır, bu yüzden yalnız silinebilir TypeScript sözdizimi kullanılır).
//
// SORUN: container kapanıp yenisi R2'den geri yükleme + migration ile açılırken (dağıtım, OOM, çökme; ~20–60 sn)
// Worker isteği 150 sn bekletiyordu; Twilio 15 sn'de keser ve gelen mesaj webhook'unu BİR DAHA teslim etmez. O anki
// Akış B onay kodu ya da sipariş mesajı kalıcı olarak yok oluyordu ve kaybın hiçbir kaydı kalmıyordu.
//
// ÇÖZÜM: container alamadığında Worker ham isteği R2'ye yazar ve sağlayıcıya 200 döner (sağlayıcı yeniden denemesin,
// mesaj da kaybolmasın). Container ayağa kalkınca kayıtlar SIRAYLA container'a geri verilir; kabul edileni silinir,
// geçici hata alanı yerinde kalır (tur durur), KALICI reddedileni ve okunamayanı karantinaya taşınır. İmza başlıkları (X-Twilio-Signature, X-Hub-Signature-256) aynen saklanır: container
// kaydı kendi doğrulamasından geçirir, yani tampon doğrulamayı atlatan bir arka kapı değildir.
//
// ANAHTAR DÜZENİ: `e<dönem>/webhook-tampon/<alınma ms, 14 hane>-<gövde özeti, 16 hane>.json`
//   - sıralı: R2 listesi anahtar sırasına göre döner, yani kayıtlar GELİŞ SIRASINDA boşaltılır (WhatsApp sohbet
//     durumu sıraya duyarlıdır);
//   - tekil: aynı anda gelen iki farklı mesaj aynı anahtara düşmez;
//   - idempotent: aynı istek iki kez yazılmaya çalışılırsa (sağlayıcı tekrarı) `e<dönem>/webhook-tampon-imza/<özet>`
//     mührü görülür ve ikinci kopya yazılmaz. Mühür, kayıt başarıyla boşaltılınca silinir (sonsuz birikmez).
//   - dönem öneki (DATA_EPOCH) ŞART: gizli staging ile canlı ortam AYNI R2 kovasını paylaşır, staging canlının
//     webhook'larını boşaltmamalı.
//
// KARANTİNA (denetim 24.12.2026, G2-03): container'ın kalıcı reddettiği (401, 404…) ve okunamayan kayıtlar
// `e<dönem>/webhook-tampon-red/` altına taşınır. Eskiden yerinde kalıyorlardı: 25 bozuk istek kuyruğun başını tutunca
// arkadaki gerçek siparişler HİÇ teslim edilmiyordu. Kayıt silinmez, 30 gün durur ve uyarı verilir; ret bir yapılandırma
// hatasındansa nesneyi `webhook-tampon/` altına geri kopyalamak yeterlidir (docs/17 §2.4).

// Çalışma zamanında başka bir modüle BAĞIMLI DEĞİL (yalnız tür importu): Node'un tür ayıklamasıyla doğrudan
// yüklenebilsin diye. Uyarı gönderimi (src/alert.ts) ve yol kuralı (src/access.ts isWebhookPath) dışarıdan verilir.
import type { UyariAyrinti, UyariOlayi } from './alert';

/** Tamponu container'a geri verme ucu (yalnız paylaşılan sırla; Worker'ın kendi cron'u da bunu çağırır). */
export const DRAIN_PATH = '/__yg/webhook-drain';

/** Paylaşılan sır başlığı: ucu çağırmak için zorunlu, geri verilen istekte container'a da gönderilir (WEBHOOK_DRAIN_SECRET). */
export const DRAIN_HEADER = 'x-yg-drain-key';

/** Geri verilen (tampondan gelen) isteğin işareti: değer kaydın alınma zamanıdır (container bunu loglayabilir). */
export const REPLAY_HEADER = 'x-yg-webhook-replay';

/** Tampona yazılan en büyük gövde (WhatsApp webhook'ları onlarca KB'dır; daha büyüğü tampona alınmaz). */
export const MAX_SPOOL_BYTES = 1_048_576;

/** Bir listelemede en çok kaç kayıt (tur, süresi dolana kadar parti parti sürer). */
export const DRAIN_BATCH = 25;

/** Bir boşaltma turunun süresi: dolunca yeni kayda başlanmaz, kalanı sonraki tur alır. */
export const DRAIN_SURE_MS = 60_000;

/** Karantinadaki kaydın saklama süresi (gün; ham gövde kişisel veri taşır, 08 §2.8). */
export const KARANTINA_SAKLAMA_GUN = 30;

/**
 * Tamponda saklanan başlıklar. Beyaz liste: imza ve içerik türü doğrulama için ZORUNLU, istemci IP'si hız sınırı ve
 * denetim kaydı için gerekli. Çerez/authorization gibi başlıklar ve `content-length`, `host` gibi aktarım başlıkları
 * BİLEREK saklanmaz (gövde yeniden kurulurken Worker kendisi yazar).
 */
export const STORED_HEADERS: readonly string[] = [
  'content-type',
  'x-twilio-signature',
  'x-hub-signature-256',
  'x-hub-signature',
  'user-agent',
  'cf-connecting-ip',
];

/**
 * Uyarı kancası: Worker bunu src/alert.ts uyariGonder'a bağlar. Söz dönerse beklenir (Durable Object içinde isteğin
 * bitmesini beklemeden gönderim kesilmesin); istek yolunda ctx.waitUntil ile bağlanıp undefined döndürülür.
 */
export type UyariKancasi = (olay: UyariOlayi, ayrinti: UyariAyrinti) => void | Promise<unknown>;

const SPOOL_DIR = 'webhook-tampon';
const MARK_DIR = 'webhook-tampon-imza';
const RED_DIR = 'webhook-tampon-red';
const EPOCH_RE = /^[0-9]{1,6}$/;

/**
 * Log ve uyarılarda kullanılacak maskeli yol: webhook belirteci (ortak numarada PLATFORM_WA_WEBHOOK_TOKEN) ve sorgu
 * dizesi gizlenir (apps/api/src/lib/log.ts ile aynı kural).
 */
export function maskWebhookPath(path: string): string {
  const yol = path.split('?')[0] ?? '';
  return yol.replace(/(\/webhooks\/wa\/(?:shared\/)?)[^/?#]+/, '$1••••');
}

/** R2 anahtar öneki: dönem geçerliyse "e3/", değilse "" (geçersiz dönemle container hiç açılmaz). */
export function spoolPrefix(epoch: string | undefined): string {
  const e = (epoch ?? '').trim();
  return EPOCH_RE.test(e) ? `e${e}/` : '';
}

/** Tampon klasörü (listeleme öneki). */
export function spoolDir(epoch: string | undefined): string {
  return `${spoolPrefix(epoch)}${SPOOL_DIR}/`;
}

/** Kayıt anahtarı: zaman + özet (sıralı ve tekil). */
export function recordKey(epoch: string | undefined, alindiMs: number, ozet: string): string {
  return `${spoolDir(epoch)}${String(alindiMs).padStart(14, '0')}-${ozet.slice(0, 16)}.json`;
}

/** Mühür anahtarı: aynı gövdenin ikinci kez yazılmasını engeller. */
export function markerKey(epoch: string | undefined, ozet: string): string {
  return `${spoolPrefix(epoch)}${MARK_DIR}/${ozet}`;
}

/** Kalıcı reddedilen kaydın karantina anahtarı (dosya adı aynı kalır). */
export function karantinaAnahtari(epoch: string | undefined, anahtar: string): string {
  return `${spoolPrefix(epoch)}${RED_DIR}/${anahtar.slice(anahtar.lastIndexOf('/') + 1)}`;
}

/**
 * Webhook tampona alınabilir mi. `/webhooks/` altında uydurulmuş her adres tampona yazılsaydı internetteki herkes kesinti
 * sırasında R2'yi çöple doldurabilirdi. Yalnız gerçek iki uç (apps/api routes/webhooks/wa.ts) kabul edilir:
 *   - `/api/v1/webhooks/wa/shared/<belirteç>`: ortak numara; belirteç Worker'da da bilinir, yanlışsa `yanlis_belirtec`.
 *   - `/api/v1/webhooks/wa/<belirteç>`: işletmenin kendi numarası; belirteci yalnız veritabanı bilir, biçimine bakılır.
 * Karar yalnız container ALAMADIĞINDA kullanılır: container ayaktayken yanıtı her zaman o verir.
 */
export function tamponKarari(
  pathname: string,
  ortakBelirtec: string | undefined,
  esit: (a: string, b: string) => boolean,
): 'yaz' | 'yanlis_belirtec' | 'bilinmeyen_yol' {
  const m = /^\/api\/v1\/webhooks\/wa\/(shared\/)?([^/]+)\/?$/.exec(pathname);
  if (!m) return 'bilinmeyen_yol';
  let belirtec: string;
  try {
    belirtec = decodeURIComponent(m[2] ?? '');
  } catch {
    return 'bilinmeyen_yol';
  }
  if (m[1]) {
    const beklenen = (ortakBelirtec ?? '').trim();
    // Worker'da secret yoksa doğrulanamaz: sipariş kaçmasın diye yazılır, kararı container verir
    return !beklenen || esit(belirtec, beklenen) ? 'yaz' : 'yanlis_belirtec';
  }
  return /^[A-Za-z0-9_-]{8,200}$/.test(belirtec) ? 'yaz' : 'bilinmeyen_yol';
}

/**
 * Webhook gövdesini en çok `sinir` bayt okur; aşarsa null (413). `content-length` büyükse gövde hiç okunmaz, başlık yoksa
 * (parçalı gönderim) okuma sınırda kesilir: Worker belleği tek istekle doldurulamaz.
 */
export async function sinirliGovde(request: Request, sinir: number = MAX_SPOOL_BYTES): Promise<ArrayBuffer | null> {
  if (Number(request.headers.get('content-length') ?? 0) > sinir) return null;
  if (!request.body) return new ArrayBuffer(0);
  const okuyucu = request.body.getReader();
  const parcalar: Uint8Array[] = [];
  let toplam = 0;
  for (;;) {
    const { done, value } = await okuyucu.read();
    if (done) break;
    toplam += value.byteLength;
    if (toplam > sinir) {
      await okuyucu.cancel().catch(() => undefined);
      return null;
    }
    parcalar.push(value);
  }
  const out = new Uint8Array(toplam);
  let i = 0;
  for (const p of parcalar) {
    out.set(p, i);
    i += p.byteLength;
  }
  return out.buffer;
}

/** SHA-256, onaltılık. */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  // Parça parça: tek seferde yayılan büyük dizi çağrı yığınını taşırır
  for (let i = 0; i < arr.length; i += 0x8000) out += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(out);
}

export function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Tampondaki bir kayıt (R2'de JSON olarak durur). */
export interface SpoolRecord {
  /** Kayıt biçimi sürümü (ileride alan eklenirse eski kayıtlar okunabilsin) */
  surum: 1;
  /** Alınma zamanı (ISO 8601, UTC) */
  alindi: string;
  yontem: string;
  /** Çağrılan yol + sorgu, AYNEN (Twilio imzası adres üzerinden hesaplanır; değişirse doğrulama bozulur) */
  yol: string;
  basliklar: Record<string, string>;
  /** Ham gövde, base64 (JSON ya da form-encoded olabilir; bayt bayt korunur) */
  govdeB64: string;
  /** Ham gövdenin SHA-256'sı (idempotency mührü ve teşhis) */
  ozet: string;
}

/** Saklanacak başlıklar (beyaz liste; yoksa atlanır). */
export function storedHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of STORED_HEADERS) {
    const value = headers.get(name);
    if (value !== null && value !== '') out[name] = value;
  }
  return out;
}

export function encodeRecord(kayit: SpoolRecord): string {
  return JSON.stringify(kayit);
}

/** Bozuk/eski kayıtta null döner (çağıran kaydı karantinaya taşır ve uyarır). */
export function parseRecord(text: string): SpoolRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const k = raw as Partial<SpoolRecord>;
  if (k.surum !== 1 || typeof k.yol !== 'string' || typeof k.yontem !== 'string' || typeof k.govdeB64 !== 'string') return null;
  if (!k.yol.startsWith('/') || typeof k.alindi !== 'string') return null;
  return {
    surum: 1,
    alindi: k.alindi,
    yontem: k.yontem,
    yol: k.yol,
    basliklar: k.basliklar && typeof k.basliklar === 'object' ? (k.basliklar as Record<string, string>) : {},
    govdeB64: k.govdeB64,
    ozet: typeof k.ozet === 'string' ? k.ozet : '',
  };
}

/** Kaydın ham gövdesi. */
export function recordBody(kayit: SpoolRecord): Uint8Array {
  return fromBase64(kayit.govdeB64);
}

/**
 * Yanıt tampona düşmeli mi: yalnız sunucu hatası (5xx) ve ağ hatası (status 0). 401 (imza geçersiz) ve 404
 * (bilinmeyen belirteç) GEÇERLİ retlerdir — onları tamponlamak çöp biriktirir, olduğu gibi sağlayıcıya döner.
 */
export function shouldSpool(status: number): boolean {
  return status === 0 || status >= 500;
}

export interface SpoolInput {
  yontem: string;
  /** Yol + sorgu (ör. /api/v1/webhooks/wa/shared/abc?x=1) */
  yol: string;
  basliklar: Headers;
  govde: ArrayBuffer;
}

export interface SpoolResult {
  anahtar: string;
  ozet: string;
  /** false: aynı gövde zaten tamponda (sağlayıcı tekrarı), ikinci kopya yazılmadı */
  yeni: boolean;
}

/**
 * İsteği tampona yazar. Hata atarsa çağıran sağlayıcıya 200 DÖNMEMELİ (kaydı olmayan kayıp olur).
 * Kişisel veri: ham gövde müşterinin telefonunu ve mesaj metnini taşır — veritabanı yedeğiyle aynı kovada,
 * aynı KVKK saklama kurallarına tabidir (08 §2.8; boşaltılan kayıt hemen silinir).
 */
export async function spoolWebhook(
  deps: { bucket: R2Bucket; epoch: string | undefined; now?: number },
  istek: SpoolInput,
): Promise<SpoolResult> {
  if (istek.govde.byteLength > MAX_SPOOL_BYTES) {
    throw new Error(`webhook gövdesi tampon sınırını aşıyor (${istek.govde.byteLength} > ${MAX_SPOOL_BYTES})`);
  }
  const alindiMs = deps.now ?? Date.now();
  const ozet = await sha256Hex(istek.govde);
  const muhur = markerKey(deps.epoch, ozet);
  const varMi = await deps.bucket.head(muhur);
  const anahtar = recordKey(deps.epoch, alindiMs, ozet);
  if (varMi) return { anahtar, ozet, yeni: false };

  const kayit: SpoolRecord = {
    surum: 1,
    alindi: new Date(alindiMs).toISOString(),
    yontem: istek.yontem,
    yol: istek.yol,
    basliklar: storedHeaders(istek.basliklar),
    govdeB64: toBase64(istek.govde),
    ozet,
  };
  await deps.bucket.put(anahtar, encodeRecord(kayit), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    customMetadata: { ozet, alindi: kayit.alindi },
  });
  // Mühür kayıttan SONRA yazılır: arada kesilirse kayıt elde kalır (iki kopya, kayıp değil)
  await deps.bucket.put(muhur, anahtar, { customMetadata: { anahtar } });
  return { anahtar, ozet, yeni: true };
}

export interface DeliveryResult {
  ok: boolean;
  /** HTTP durumu; ağ hatasında 0 */
  status: number;
}

export interface DrainOzeti {
  /** Bu turda bakılan kayıt */
  bulundu: number;
  /** Container kabul etti (2xx) → kayıt ve mührü silindi */
  gonderildi: number;
  /** Container kalıcı reddetti (4xx) → karantinaya taşındı, uyarı verildi (elle bakılmalı) */
  reddedildi: number;
  /** Okunamayan/ayrıştırılamayan kayıt → karantinaya taşındı */
  bozuk: number;
  /** Geçici hata (5xx/408/429/ağ) → bırakıldı ve tur durduruldu */
  basarisiz: number;
  /** Sıra bozulmasın diye tur erken bitti mi */
  durdu: boolean;
  /** Son bakılan partiden tamponda kalan kayıt sayısı (`dahaVar` ise ardında daha fazlası vardır) */
  kalan: number;
  /** Tamponda, bu turun bakmadığı kayıt var mı */
  dahaVar: boolean;
}

export function bosOzet(): DrainOzeti {
  return { bulundu: 0, gonderildi: 0, reddedildi: 0, bozuk: 0, basarisiz: 0, durdu: false, kalan: 0, dahaVar: false };
}

/** Geri verilen kayda gelen yanıt geçici mi: 5xx/ağ hatası + 408 ve 429 (hızlı boşaltma hız sınırına takılabilir). */
export function geciciHata(status: number): boolean {
  return shouldSpool(status) || status === 408 || status === 429;
}

/**
 * Tamponu geliş sırasında, süresi (`sureMs`) dolana ya da tampon boşalana kadar parti parti boşaltır.
 * - 2xx → kayıt ve mührü silinir.
 * - Geçici hata → kayıt bırakılır ve TUR DURDURULUR: container hâlâ hasta, ayrıca sonraki kaydı önce göndermek
 *   mesaj sırasını bozardı (sohbet durumu sıraya duyarlı).
 * - Kalıcı ret ve bozuk kayıt → KARANTİNAYA taşınır, uyarı verilir, sıradakine geçilir. "Sipariş kaçmaz" ilkesi gereği
 *   sessizce silinmez; ama kuyrukta da kalmaz, yoksa arkasındaki gerçek mesajları bekletirdi.
 */
export async function drainSpool(deps: {
  bucket: R2Bucket;
  epoch: string | undefined;
  teslim: (kayit: SpoolRecord, anahtar: string) => Promise<DeliveryResult>;
  limit?: number;
  /** 0: yalnız bir parti */
  sureMs?: number;
  simdi?: () => number;
  /** Kalıcı ret ya da bozuk kayıt karantinaya taşınınca çağrılır (uyarı/log; akışı durdurmaz) */
  bildir?: (olay: 'reddedildi' | 'bozuk', karantina: string, status: number) => void;
}): Promise<DrainOzeti> {
  const limit = deps.limit ?? DRAIN_BATCH;
  const simdi = deps.simdi ?? Date.now;
  const bitis = simdi() + (deps.sureMs ?? DRAIN_SURE_MS);
  const ozet = bosOzet();

  const sil = async (anahtar: string, muhur: string) => {
    await deps.bucket.delete(anahtar);
    if (muhur) await deps.bucket.delete(markerKey(deps.epoch, muhur));
  };
  const karantinayaAl = async (olay: 'reddedildi' | 'bozuk', anahtar: string, metin: string, muhur: string, status: number) => {
    const hedef = karantinaAnahtari(deps.epoch, anahtar);
    // Önce kopya, sonra silme: arada kesilirse kayıt kaybolmaz, sonraki turda yeniden taşınır
    await deps.bucket.put(hedef, metin, { customMetadata: { olay, durum: String(status) } });
    await sil(anahtar, muhur);
    ozet[olay]++;
    deps.bildir?.(olay, hedef, status);
  };

  for (;;) {
    const liste = await deps.bucket.list({ prefix: spoolDir(deps.epoch), limit });
    const anahtarlar = liste.objects.map((o) => o.key).sort();
    let bakilan = 0;
    let ilerledi = false;
    for (const anahtar of anahtarlar) {
      if (bakilan > 0 && deps.sureMs !== 0 && simdi() >= bitis) break;
      bakilan++;
      ozet.bulundu++;
      const nesne = await deps.bucket.get(anahtar);
      if (!nesne) continue; // başka bir tur almış
      const metin = await nesne.text();
      const kayit = parseRecord(metin);
      if (!kayit) {
        await karantinayaAl('bozuk', anahtar, metin, '', 0);
        ilerledi = true;
        continue;
      }
      const sonuc = await deps.teslim(kayit, anahtar);
      if (sonuc.ok) {
        await sil(anahtar, kayit.ozet);
        ozet.gonderildi++;
      } else if (geciciHata(sonuc.status)) {
        ozet.basarisiz++;
        ozet.durdu = true;
        ozet.kalan = anahtarlar.length - bakilan + 1;
        ozet.dahaVar = Boolean(liste.truncated);
        return ozet;
      } else {
        await karantinayaAl('reddedildi', anahtar, metin, kayit.ozet, sonuc.status);
      }
      ilerledi = true;
    }
    ozet.kalan = anahtarlar.length - bakilan;
    ozet.dahaVar = Boolean(liste.truncated) || ozet.kalan > 0;
    // İlerlemeyen parti (listede görünüp okunamayan nesneler) sonsuz döngü olmasın
    if (!ozet.dahaVar || !ilerledi || simdi() >= bitis) return ozet;
  }
}

/** Karantina temizliğinin gereksindiği R2 yüzeyi. */
export interface KarantinaKovasi {
  list(options: { prefix?: string; delimiter?: string; limit?: number; cursor?: string }): Promise<{
    objects: { key: string; uploaded: Date }[];
    delimitedPrefixes?: string[];
    truncated: boolean;
    cursor?: string;
  }>;
  delete(anahtarlar: string[]): Promise<unknown>;
}

/**
 * 30 günden eski karantina kayıtlarını siler (bütün veri dönemleri; 03:00 UTC turu). Yalnız `e<n>/webhook-tampon-red/`
 * altına dokunur: bekleyen kayıtlar (`webhook-tampon/`), yedekler ve 5651 kaydı aynı kovadadır.
 */
export async function karantinayiTemizle(kova: KarantinaKovasi, simdiMs: number, enCokSayfa = 50): Promise<number> {
  const kesim = simdiMs - KARANTINA_SAKLAMA_GUN * 86_400_000;
  const kok = await kova.list({ prefix: '', delimiter: '/', limit: 1000 });
  const donemler = (kok.delimitedPrefixes ?? []).filter((p) => /^e[0-9]{1,6}\/$/.test(p));
  let silinen = 0;
  let sayfa = 0;
  for (const donem of donemler) {
    let cursor: string | undefined;
    do {
      if (sayfa++ >= enCokSayfa) return silinen;
      const r = await kova.list({ prefix: `${donem}${RED_DIR}/`, limit: 1000, ...(cursor ? { cursor } : {}) });
      const eski = r.objects.filter((o) => o.uploaded.getTime() < kesim).map((o) => o.key);
      if (eski.length) await kova.delete(eski);
      silinen += eski.length;
      cursor = r.truncated ? r.cursor : undefined;
    } while (cursor);
  }
  return silinen;
}

// --- Worker ile tampon arasındaki bağ ----------------------------------------------------------------
// Aşağısı Worker'ın iki hareketi: (1) alınan webhook'u tampona yazıp sağlayıcıya 200 dönmek, (2) container ayaktayken
// tamponu sırayla geri vermek. Bağımlılıklar (R2, container'a gönderim, bekletme) parametre olarak verilir, böylece
// scripts/webhook-spool.test.mjs gerçek Cloudflare ortamı olmadan deneyebilir.

export interface TamponOrtami {
  bucket: R2Bucket;
  /** DATA_EPOCH (doğrulanmış) */
  epoch: string | undefined;
  /** Uyarı gönderimi (src/alert.ts); verilmezse yalnız günlük satırı kalır */
  uyar?: UyariKancasi;
  now?: number;
}

/**
 * Gelen webhook'u tampona yazar ve sağlayıcıya 200 döner (Twilio gelen mesaj webhook'unu bir daha teslim etmez).
 * Yazamazsa 503 döner: kaydı olmayan bir kayba 200 demek sorunu görünmez kılar.
 */
export async function tamponaAlVeOnayla(
  ortam: TamponOrtami,
  istek: { yontem: string; yol: string; basliklar: Headers; govde: ArrayBuffer },
  neden: string,
): Promise<Response> {
  const yol = maskWebhookPath(istek.yol);
  try {
    const sonuc = await spoolWebhook({ bucket: ortam.bucket, epoch: ortam.epoch, now: ortam.now }, istek);
    console.warn(`webhook tamponlandı (${neden}): ${yol} → ${sonuc.anahtar}${sonuc.yeni ? '' : ' (aynısı zaten tamponda)'}`);
    await ortam.uyar?.('webhook_tamponlandi', {
      neden,
      yol,
      anahtar: sonuc.anahtar,
      bayt: istek.govde.byteLength,
      yeni: sonuc.yeni,
    });
    return new Response(JSON.stringify({ ok: true, tamponlandi: true }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch (err) {
    console.error(`webhook TAMPONLANAMADI (${neden}): ${yol}`, err);
    await ortam.uyar?.('webhook_tampon_yazilamadi', { neden, yol, hata: String(err).slice(0, 200) });
    return new Response('Şu an alınamıyor.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '10', 'cache-control': 'no-store' },
    });
  }
}

export interface DrainOrtami extends TamponOrtami {
  /** Kaydı container'a gönderir (Worker'da: containerFetch, API portu) */
  gonder: (istek: Request) => Promise<Response>;
  /** WEBHOOK_DRAIN_SECRET: geri verilen isteğe eklenir, container "bu Worker'dan geldi" diyebilir */
  drainSecret?: string;
  /** APP_BASE_URL (x-forwarded-host için) */
  baseUrl?: string;
  limit?: number;
  sureMs?: number;
}

/** Tampondaki kaydı birebir container isteğine çevirir (imza başlıkları ve yol aynen korunur). */
export function replayRequest(kayit: SpoolRecord, ortam: Pick<DrainOrtami, 'drainSecret' | 'baseUrl'>): Request {
  const headers = new Headers(kayit.basliklar);
  const ip = headers.get('cf-connecting-ip');
  if (ip) headers.set('x-forwarded-for', ip);
  headers.set('x-forwarded-proto', 'https');
  try {
    if (ortam.baseUrl) headers.set('x-forwarded-host', new URL(ortam.baseUrl).host);
  } catch {
    // APP_BASE_URL bozuksa başlık yazılmaz; container kendi APP_BASE_URL'sini bilir
  }
  // Container bu isteğin tampondan geldiğini görür (değer: kaydın alınma zamanı)
  headers.set(REPLAY_HEADER, kayit.alindi);
  const sir = (ortam.drainSecret ?? '').trim();
  if (sir) headers.set(DRAIN_HEADER, sir);
  return new Request(`http://container${kayit.yol}`, { method: kayit.yontem, headers, body: recordBody(kayit) });
}

/** Bir boşaltma turu: kayıtları sırayla geri verir, sonucu günlüğe yazar ve gerekirse uyarır. */
export async function runDrain(ortam: DrainOrtami): Promise<DrainOzeti> {
  let ozet = bosOzet();
  let ilkRed: { anahtar: string; durum: number } | null = null;
  try {
    ozet = await drainSpool({
      bucket: ortam.bucket,
      epoch: ortam.epoch,
      limit: ortam.limit,
      sureMs: ortam.sureMs,
      teslim: async (kayit) => {
        try {
          const res = await ortam.gonder(replayRequest(kayit, ortam));
          return { ok: res.ok, status: res.status };
        } catch (err) {
          console.error('webhook drain: container isteği başarısız', err);
          return { ok: false, status: 0 };
        }
      },
      bildir: (olay, anahtar, status) => {
        console.error(`webhook drain: kayıt ${olay} (durum ${status}), karantinaya taşındı: ${anahtar}`);
        ilkRed ??= { anahtar, durum: status };
      },
    });
  } catch (err) {
    console.error('webhook drain: tur başarısız', err);
    await ortam.uyar?.('webhook_drain_hatasi', { hata: String(err).slice(0, 200) });
    return ozet;
  }
  if (ozet.reddedildi + ozet.bozuk > 0) {
    // Tur başına TEK uyarı: yüzlerce çöp istek uyarı kanalını doldurmasın
    const ilk = ilkRed as { anahtar: string; durum: number } | null;
    await ortam.uyar?.('webhook_drain_reddedildi', {
      reddedildi: ozet.reddedildi,
      bozuk: ozet.bozuk,
      ...(ilk ? { ilkAnahtar: ilk.anahtar, ilkDurum: ilk.durum } : {}),
    });
  }
  if (ozet.gonderildi > 0) console.log(`webhook drain: ${ozet.gonderildi} kayıt container'a verildi, ${ozet.kalan} kaldı`);
  if (ozet.basarisiz > 0) {
    await ortam.uyar?.('webhook_drain_hatasi', {
      gonderildi: ozet.gonderildi,
      basarisiz: ozet.basarisiz,
      kalan: ozet.kalan,
    });
  }
  return ozet;
}
