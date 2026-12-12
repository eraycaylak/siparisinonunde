// 5651 erişim (trafik) kaydı — Worker'ın yer sağlayıcı kaydı (00 §9 "Platform künyesi…" madde 5; 08 §2.8 satır 10,
// §4.7; 15 §13). Saf fonksiyonlar: scripts/erisim-kaydi.test.mjs ile denenir (node --test; Node'un tür ayıklamasıyla
// çalışır, bu yüzden yalnız silinebilir TypeScript sözdizimi kullanılır). Durable Object sınıfı src/index.ts'tedir.
//
// NE YAZILIR (asgari alan; 5651 trafik bilgisi): UTC zaman, istemci IP'si (cf-connecting-ip), yöntem, host, YOL,
// durum kodu, kısaltılmış tarayıcı bilgisi (user-agent), Cloudflare Ray ID. Çerez, authorization, diğer başlıklar,
// gövde ve SORGU DİZESİ yazılmaz. Yoldaki gizli belirteçler `***` ile maskelenir (MASKELI_YOLLAR): maskelenmeyen
// belirteç, kayıt dosyasını takip/menü oturumu ya da webhook anahtarına çevirirdi.
//
// NASIL YAZILIR (maliyet ve limit dostu; gerekçe):
//   - İstek başına R2 yazımı YOK. R2 PUT bir Class A işlemidir (aylık 1 milyon ücretsiz, sonrası milyon başına
//     4,50 $); istek başına yazım hem maliyeti trafikle büyütür hem binlerce minik nesne üretir (adli talepte bir günü
//     okumak binlerce GET olur).
//   - Worker isolate belleğinde biriktirmek de YOK: isolate her an atılabilir (dağıtım, bellek, boşta kalma) ve
//     ctx.waitUntil yanıt sonrası en çok 30 sn yaşar — tampondaki kayıtlar sessizce kaybolurdu; 5651 kaydında kayıp
//     kabul edilmez.
//   - Seçilen yol: Worker her istekten SONRA (ctx.waitUntil; yanıtı bekletmez) kaydı tek bir Durable Object'e
//     (`ErisimKaydiTamponu`, ad "erisim") RPC ile verir; DO satırı kendi SQLite deposuna yazar (kalıcı, eviction'da
//     kaybolmaz) ve bir alarm kurar. Alarm DAKİKADA BİR tamponu saat gruplarına ayırıp gzip'li NDJSON nesneleri
//     olarak R2'ye yazar, yazılanı tampondan siler. Günde ≈ 1.440 Class A (ayda ≈ 43 bin, ücretsiz kotanın çok
//     altında); DO isteği ve SQLite satır yazımı istek başına birer tane (Workers Paid'de aylık 1 milyon DO isteği ve
//     50 milyon satır yazımı dahil).
//   - R2 yazılamazsa satırlar tamponda kalır, alarm 1 dk sonra yeniden dener (kayıp yok; yarıda kalan bir turda aynı
//     satırlar ikinci kez yazılabilir — yinelenen satır, kayıp satırdan iyidir).
//   - Tek DO saniyede ~1.000 isteğe kadar rahat taşır; pilot yükü bunun çok altında (15 §16). Aşılırsa ad
//     parçalanır (ör. "erisim-0..3"), anahtar yapısı değişmez.
//
// NEREYE: mevcut yedek kovası (BACKUPS), ayrı önek: `e<dönem>/erisim-kaydi/YYYY/MM/DD/<saat>-<ms>-<rastgele>.ndjson.gz`.
// SAKLAMA: 2 yıl (731 gün; aydınlatma metinleriyle aynı). 5 dakikalık cron günde bir (03:00 UTC turu) 731 günden eski
// gün öneklerini BÜTÜN veri dönemlerinde siler (DATA_EPOCH artırılsa da eski dönemin kaydı süresiz kalmaz).
// KİŞİSEL VERİ: IP tam saklanır (5651 gereği) ama günlüğe ve uyarılara ASLA basılmaz; okuma ucu YOKTUR, kayıt
// yalnız adli/idari talepte Cloudflare R2 konsolundan okunur. Gizli staging'de kayıt tutulmaz (src/mode.ts).

/** Erişim kaydının R2'deki klasörü (dönem önekinin altında). */
export const ERISIM_KAYDI_DIZINI = 'erisim-kaydi';
/** Saklama süresi, gün: 2 yıl, artık yılı da kapsar (aydınlatma metinleri "2 yıl"; 08 §2.8 satır 10). */
export const SAKLAMA_GUN = 731;
/** Tamponun R2'ye boşaltılma aralığı. */
export const BOSALTMA_ARALIGI_MS = 60_000;
/** Tampon bu kadar satıra ulaşırsa dakikayı beklemeden boşaltılır (nesne boyu ve DO belleği sınırlı kalsın). */
export const ERKEN_BOSALTMA_SATIR = 5_000;
/** Bir okumada tampondan alınan en çok satır (birikmiş tampon birkaç okumada boşalır). */
export const OKUMA_BASINA_SATIR = 5_000;
/** Bir alarm turunda en çok bu kadar okuma yapılır (tur süresi sınırlı kalsın; kalan sonraki tura). */
export const TUR_BASINA_OKUMA = 10;
/** Maskeli belirtecin yerine yazılan değer. */
export const MASKE = '***';
/** Yolun ve tarayıcı bilgisinin kayıttaki en çok uzunluğu. */
export const YOL_UZUNLUK = 1024;
export const UA_UZUNLUK = 256;
/** Tamponun Durable Object adı (tek örnek). */
export const TAMPON_ADI = 'erisim';

/**
 * `ekle` sonrası erken boşaltma kararı: alarm ŞİMDİYE çekilsin mi (dönen değer alarm zamanı) yoksa kurulu alarm
 * beklensin mi (null). Son başarısız boşaltmadan sonra BOSALTMA_ARALIGI_MS dolmadan alarm öne çekilmez: R2 kesintisinde
 * her istek alarmı yeniden "şimdi"ye çekip boşaltmayı arka arkaya döndürmesin (geri çekilme; "1 dk sonra yeniden dener").
 */
export function erkenBosaltmaAlarmi(durum: { bekleyen: number; sonHataMs: number | null; simdi: number }): number | null {
  if (durum.bekleyen < ERKEN_BOSALTMA_SATIR) return null;
  if (durum.sonHataMs !== null && durum.simdi - durum.sonHataMs < BOSALTMA_ARALIGI_MS) return null;
  return durum.simdi;
}

/**
 * Boşaltma turundan sonra bekleyen satır sayısı (sayaç; her turda `COUNT(*)` taraması yapılmaz). Tur sırasında gelen
 * satırlar `ekle` ile sayaca zaten eklenmiştir; başarılı turda yazılıp silinen satırlar düşülür, başarısız turda
 * (satırlar tamponda kaldı) sayaç değişmez. Sıfırın altına inmez.
 */
export function bekleyenSonrasi(bekleyen: number, yazilanSatir: number): number {
  return Math.max(0, bekleyen - yazilanSatir);
}

const GUN_MS = 86_400_000;

/** Bir erişim kaydı (NDJSON'da bir satır). Alan adları kısa ve sabittir; R2'deki dosyalar bu biçimle okunur. */
export interface ErisimKaydi {
  /** İsteğin tamamlandığı an, ISO 8601 UTC */
  zaman: string;
  /** İstemci IP'si (cf-connecting-ip); TAM saklanır, günlüğe basılmaz */
  ip: string | null;
  yontem: string;
  host: string;
  /** Maskeli, sorgu dizesiz, yüzde kodlaması çözülmüş yol */
  yol: string;
  durum: number;
  /** Kısaltılmış user-agent */
  ua: string | null;
  /** Cloudflare Ray ID (cf-ray) */
  ray: string | null;
}

/**
 * Gizli belirteç taşıyan yollar: önek bölümleri (küçük harf, çözülmüş) ve hemen ardındaki bölüm maskelenir.
 * Sıra önemlidir: `webhooks/wa/shared/<belirteç>` genel `webhooks/wa/<belirteç>` kuralından önce gelir.
 *   - /m/<token>                      WhatsApp'taki kısa menü bağlantısı (apps/web/app/m/[token])
 *   - /t/<token>                      sipariş takip sayfası (apps/web/app/t/[token])
 *   - /api/v1/store/track/<token>     takip sayfasının API'si (aynı belirteç)
 *   - /api/v1/public/menu-link/<token> menü bağlantısının API'si (aynı belirteç)
 *   - /api/v1/webhooks/wa/shared/<b>  ortak numara webhook'u (PLATFORM_WA_WEBHOOK_TOKEN)
 *   - /api/v1/webhooks/wa/<b>         işletmenin kendi numarasının webhook'u (apps/api routes/webhooks/wa.ts)
 * Sorgu dizesindeki belirteçler (kurye girişi `?t=`, vitrin `?l=`) sorgu dizesi hiç yazılmadığı için kayda girmez.
 */
export const MASKELI_YOLLAR: readonly (readonly string[])[] = [
  ['m'],
  ['t'],
  ['api', 'v1', 'store', 'track'],
  ['api', 'v1', 'public', 'menu-link'],
  ['api', 'v1', 'webhooks', 'wa', 'shared'],
  ['api', 'v1', 'webhooks', 'wa'],
];

/** Yüzde kodlamasını (iç içe kodlama dahil, en çok 3 kat) çözer; bozuk dizide yalnız geçerli %xx'leri açar. */
function yuzdeCoz(metin: string): string {
  let p = metin;
  for (let i = 0; i < 3; i++) {
    let cozulmus: string;
    try {
      cozulmus = decodeURIComponent(p);
    } catch {
      cozulmus = p.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    }
    if (cozulmus === p) break;
    p = cozulmus;
  }
  return p;
}

/**
 * Kayda yazılacak yol: sorgu dizesi ve parça (#) ATILIR, yüzde kodlaması çözülür (kodlanmış `%2F` ya da `%74` ile
 * maskeden kaçılamasın), ters eğik çizgi ve ardışık eğik çizgiler teke iner, gizli belirteç bölümleri `***` olur,
 * sonra YOL_UZUNLUK'a kısaltılır (maskeden SONRA: kısaltma belirtecin bir parçasını açıkta bırakamaz).
 */
export function maskeliYol(hamYol: string): string {
  const sorgusuz = hamYol.split(/[?#]/, 1)[0] ?? '';
  const yol = yuzdeCoz(sorgusuz).replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  const bolumler = yol.split('/');
  const dolu: number[] = [];
  for (let i = 0; i < bolumler.length; i++) if (bolumler[i] !== '') dolu.push(i);
  const kucuk = dolu.map((i) => (bolumler[i] ?? '').toLowerCase());
  for (const onek of MASKELI_YOLLAR) {
    if (kucuk.length <= onek.length) continue;
    if (!onek.every((parca, k) => kucuk[k] === parca)) continue;
    const hedef = dolu[onek.length];
    if (hedef !== undefined) bolumler[hedef] = MASKE;
    break;
  }
  const sonuc = bolumler.join('/') || '/';
  return sonuc.length > YOL_UZUNLUK ? sonuc.slice(0, YOL_UZUNLUK) : sonuc;
}

function kisalt(deger: string | null, uzunluk: number): string | null {
  if (deger === null) return null;
  const d = deger.trim();
  if (d === '') return null;
  return d.length > uzunluk ? d.slice(0, uzunluk) : d;
}

/** İstek + durum kodu → kayıt. Yalnız URL'nin host ve yolu, yöntem ve dört başlık okunur; gövdeye dokunulmaz. */
export function erisimKaydiOlustur(
  istek: { url: string; method: string; headers: { get(ad: string): string | null } },
  durum: number,
  simdiMs: number,
): ErisimKaydi {
  const url = new URL(istek.url);
  return {
    zaman: new Date(simdiMs).toISOString(),
    ip: kisalt(istek.headers.get('cf-connecting-ip'), 64),
    yontem: (istek.method || 'GET').toUpperCase().slice(0, 16),
    host: url.host.slice(0, 255),
    yol: maskeliYol(url.pathname),
    durum,
    ua: kisalt(istek.headers.get('user-agent'), UA_UZUNLUK),
    ray: kisalt(istek.headers.get('cf-ray'), 64),
  };
}

/** Kayıt zamanından saat grubu: "2026/12/12/03" (UTC). Okunamayan zaman yedek ana düşer. */
export function saatGrubu(zamanIso: string | undefined, yedekMs: number): string {
  const ms = zamanIso ? Date.parse(zamanIso) : NaN;
  const d = new Date(Number.isFinite(ms) ? ms : yedekMs);
  const iki = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${iki(d.getUTCMonth() + 1)}/${iki(d.getUTCDate())}/${iki(d.getUTCHours())}`;
}

/** Dönemin erişim kaydı öneki: "3" → "e3/erisim-kaydi/", boş/geçersiz → "erisim-kaydi/". */
export function erisimKaydiOneki(epoch: string | undefined): string {
  const e = (epoch ?? '').trim();
  return `${/^[0-9]{1,6}$/.test(e) ? `e${e}/` : ''}${ERISIM_KAYDI_DIZINI}/`;
}

/** Nesne anahtarı: e3/erisim-kaydi/2026/12/12/03-<ms>-<rastgele>.ndjson.gz (saat içinde zaman sırasında). */
export function nesneAnahtari(epoch: string | undefined, grup: string, yazimMs: number, rastgele: string): string {
  const [yil, ay, gun, saat] = grup.split('/');
  return `${erisimKaydiOneki(epoch)}${yil}/${ay}/${gun}/${saat}-${String(yazimMs).padStart(14, '0')}-${rastgele}.ndjson.gz`;
}

/** 8 onaltılık karakter (aynı milisaniyedeki iki yazım çakışmasın). */
export function rastgeleEk(): string {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** gzip (Workers ve Node'da CompressionStream). */
export async function gzip(metin: string): Promise<Uint8Array> {
  const akis = new Blob([metin]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(akis).arrayBuffer());
}

// --- Tampon boşaltma ------------------------------------------------------------------------------------

/** Durable Object'in SQLite tamponunun soyutlaması (testte bellek içi). Satırlar id sırasında döner. */
export interface TamponDeposu {
  oku(limit: number): { id: number; satir: string }[];
  /** id'si `sonId`'ye eşit ya da küçük satırları siler */
  sil(sonId: number): void;
}

/** R2'den gereken alt küme (put/list/delete). */
export interface KayitKovasi {
  put(anahtar: string, deger: Uint8Array, secenek?: unknown): Promise<unknown>;
  list(secenek: { prefix?: string; delimiter?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string }[];
    delimitedPrefixes?: string[];
    truncated: boolean;
    cursor?: string;
  }>;
  delete(anahtarlar: string | string[]): Promise<unknown>;
}

export interface BosaltmaOzeti {
  satir: number;
  nesne: number;
  anahtarlar: string[];
}

/**
 * Tamponu R2'ye boşaltır: satırları okur, saat gruplarına ayırır (dakika sınırındaki bir tur iki saate/güne düşebilir),
 * her grubu tek gzip'li NDJSON nesnesi olarak yazar, HEPSİ yazıldıktan sonra okunan satırları siler. Bir put patlarsa
 * hata yükselir ve hiçbir satır silinmez (sonraki tur yeniden dener). Tur başına en çok TUR_BASINA_OKUMA okuma.
 */
export async function tamponuBosalt(
  depo: TamponDeposu,
  ortam: { kova: KayitKovasi; epoch: string | undefined; simdi: () => number; rastgele?: () => string },
): Promise<BosaltmaOzeti> {
  const ozet: BosaltmaOzeti = { satir: 0, nesne: 0, anahtarlar: [] };
  const rastgele = ortam.rastgele ?? rastgeleEk;
  for (let tur = 0; tur < TUR_BASINA_OKUMA; tur++) {
    const satirlar = depo.oku(OKUMA_BASINA_SATIR);
    if (satirlar.length === 0) break;
    const yazimMs = ortam.simdi();
    const gruplar = new Map<string, string[]>();
    for (const { satir } of satirlar) {
      let zaman: string | undefined;
      try {
        const z = (JSON.parse(satir) as { zaman?: unknown }).zaman;
        zaman = typeof z === 'string' ? z : undefined;
      } catch {
        zaman = undefined;
      }
      const grup = saatGrubu(zaman, yazimMs);
      const liste = gruplar.get(grup) ?? [];
      liste.push(satir);
      gruplar.set(grup, liste);
    }
    for (const [grup, liste] of gruplar) {
      const anahtar = nesneAnahtari(ortam.epoch, grup, yazimMs, rastgele());
      await ortam.kova.put(anahtar, await gzip(`${liste.join('\n')}\n`), {
        httpMetadata: { contentType: 'application/gzip' },
        customMetadata: { satir: String(liste.length), bicim: 'ndjson' },
      });
      ozet.nesne++;
      ozet.anahtarlar.push(anahtar);
    }
    const son = satirlar[satirlar.length - 1];
    if (son) depo.sil(son.id);
    ozet.satir += satirlar.length;
    if (satirlar.length < OKUMA_BASINA_SATIR) break;
  }
  return ozet;
}

// --- Saklama (2 yıl) ------------------------------------------------------------------------------------

/** Silme kesimi: bugünün UTC başlangıcından SAKLAMA_GUN gün önce. Bu günden ÖNCEKİ günler silinir. */
export function saklamaKesimiMs(simdiMs: number, saklamaGun: number = SAKLAMA_GUN): number {
  return Math.floor(simdiMs / GUN_MS) * GUN_MS - saklamaGun * GUN_MS;
}

/**
 * Gün (UTC) silinir mi: günün TAMAMI kesimden önceyse (gün başı < kesim, yani günün son kaydı bile en az SAKLAMA_GUN
 * gün eskidir). Geçersiz tarih (ör. 2026/02/31, elle konmuş klasör) silinmez.
 */
export function gunSilinirMi(yil: number, ay: number, gun: number, simdiMs: number, saklamaGun: number = SAKLAMA_GUN): boolean {
  const ms = Date.UTC(yil, ay - 1, gun);
  const d = new Date(ms);
  if (!Number.isFinite(ms) || d.getUTCFullYear() !== yil || d.getUTCMonth() !== ay - 1 || d.getUTCDate() !== gun) return false;
  return ms < saklamaKesimiMs(simdiMs, saklamaGun);
}

/** Günlük temizlik turu mu: 5 dakikalık cron'un 03:00 UTC turu (günde bir; trafik en düşükken). */
export function temizlikZamaniMi(planlananMs: number): boolean {
  const d = new Date(planlananMs);
  return d.getUTCHours() === 3 && d.getUTCMinutes() < 5;
}

async function altOnekler(kova: KayitKovasi, onek: string): Promise<string[]> {
  const sonuc: string[] = [];
  let cursor: string | undefined;
  do {
    const r = await kova.list({ prefix: onek, delimiter: '/', cursor, limit: 1000 });
    sonuc.push(...(r.delimitedPrefixes ?? []));
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return sonuc;
}

/** Kovadaki bütün erişim kaydı kökleri: her veri döneminin `e<n>/erisim-kaydi/`'si ve öneksiz `erisim-kaydi/`. */
export async function erisimKaydiKokleri(kova: KayitKovasi): Promise<string[]> {
  const kokler: string[] = [];
  for (const p of await altOnekler(kova, '')) {
    if (p === `${ERISIM_KAYDI_DIZINI}/`) kokler.push(p);
    else if (/^e[0-9]{1,6}\/$/.test(p)) kokler.push(`${p}${ERISIM_KAYDI_DIZINI}/`);
  }
  return kokler;
}

/**
 * Silinecek gün önekleri (ör. "e3/erisim-kaydi/2024/12/10/"): kök → yıl → ay → gün listelenir; kesimden yeni yıl ve
 * aylara inilmez (liste işlemi az kalsın). Yalnız YYYY/MM/DD biçimindeki klasörler dikkate alınır.
 */
export async function silinecekGunler(kova: KayitKovasi, simdiMs: number, saklamaGun: number = SAKLAMA_GUN): Promise<string[]> {
  const kesim = new Date(saklamaKesimiMs(simdiMs, saklamaGun));
  const kesimYil = kesim.getUTCFullYear();
  const kesimAy = kesim.getUTCMonth() + 1;
  const sonuc: string[] = [];
  for (const kok of await erisimKaydiKokleri(kova)) {
    for (const yilOnek of await altOnekler(kova, kok)) {
      const yil = Number(/^(\d{4})\/$/.exec(yilOnek.slice(kok.length))?.[1]);
      if (!Number.isInteger(yil) || yil > kesimYil) continue;
      for (const ayOnek of await altOnekler(kova, yilOnek)) {
        const ay = Number(/^(\d{2})\/$/.exec(ayOnek.slice(yilOnek.length))?.[1]);
        if (!Number.isInteger(ay) || (yil === kesimYil && ay > kesimAy)) continue;
        for (const gunOnek of await altOnekler(kova, ayOnek)) {
          const gun = Number(/^(\d{2})\/$/.exec(gunOnek.slice(ayOnek.length))?.[1]);
          if (Number.isInteger(gun) && gunSilinirMi(yil, ay, gun, simdiMs, saklamaGun)) sonuc.push(gunOnek);
        }
      }
    }
  }
  return sonuc;
}

export interface TemizlikOzeti {
  gun: number;
  nesne: number;
  /** Tur sınırına takıldı mı (kalan sonraki gün silinir) */
  yarim: boolean;
}

/**
 * 2 yıldan eski erişim kaydı günlerini siler (bütün veri dönemlerinde). Tur başına en çok `enCokNesne` nesne
 * (Worker alt istek sınırı); kalan, ertesi günün turunda silinir. Silme 1.000'lik paketlerle yapılır (R2 sınırı).
 */
export async function erisimKaydiniTemizle(
  kova: KayitKovasi,
  simdiMs: number,
  enCokNesne = 20_000,
  saklamaGun: number = SAKLAMA_GUN,
): Promise<TemizlikOzeti> {
  const ozet: TemizlikOzeti = { gun: 0, nesne: 0, yarim: false };
  for (const gunOnek of await silinecekGunler(kova, simdiMs, saklamaGun)) {
    // İmleç kullanılmaz: silinen sayfadan sonra liste baştan istenir (silme ile sayfalama birbirini bozmasın)
    for (;;) {
      if (ozet.nesne >= enCokNesne) {
        ozet.yarim = true;
        return ozet;
      }
      const r = await kova.list({ prefix: gunOnek, limit: 1000 });
      const anahtarlar = r.objects.map((o) => o.key);
      if (anahtarlar.length === 0) break;
      await kova.delete(anahtarlar);
      ozet.nesne += anahtarlar.length;
    }
    ozet.gun++;
  }
  return ozet;
}
