// Yedek dosyalarının R2'ye yazılması (container → http://yedek.internal; yol ve anahtarlar src/access.ts, bağ src/index.ts
// handleBackup). Saf modül: scripts/yedek.test.mjs ile Node'da denenir (yalnız silinebilir TypeScript, içe aktarma yok).
//
// Gövde BELLEĞE ALINMAZ (denetim 24.12.2026, G2-10/ISL-01): Worker'ın belleği 128 MB'tır. Eskiden `arrayBuffer()`
// kullanılıyordu; görsel arşivi ya da döküm büyüyünce yedek zinciri sessizce kopacaktı. Gövde artık R2'ye akıtılır, günün
// kopyası da istekten değil R2'deki nesneden çıkarılır. R2 akışta uzunluğu önceden ister: `sabitAkis` (FixedLengthStream)
// hem bunu verir hem de yarım gelen gövdeyi hataya çevirir; yarım gövde var olan iyi kopyanın yerine GEÇMEZ.

/** curl gövde uzunluğunu `content-length` ile bildirir; vekil onu düşürürse entrypoint.sh'un aynı değeri yazdığı başlık. */
export const BACKUP_BOYUT_HEADER = 'x-yg-yedek-boyut';
/** Günün kopyası (gun-<0-6>) en çok bu sıklıkla yenilenir; kapanış yedeği her zaman yeniler. */
export const GUN_KOPYASI_ARALIK_MS = 60 * 60_000;
/** Açılış kopyalarından en yeni kaçı kalır ve en çok kaç gün saklanır (kişisel veri taşır; 08 §2.8). */
export const ACILIS_KOPYASI_ADET = 5;
export const ACILIS_KOPYASI_GUN = 30;

export interface YedekNesnesi {
  key: string;
  size: number;
  uploaded: Date;
}

/** R2 kovasının kullanılan yüzü (R2Bucket'ın alt kümesi). */
export interface YedekKovasi {
  head(anahtar: string): Promise<YedekNesnesi | null>;
  get(anahtar: string): Promise<(YedekNesnesi & { body: ReadableStream }) | null>;
  put(anahtar: string, deger: ReadableStream | ArrayBuffer, secenek?: { customMetadata?: Record<string, string> }): Promise<{ size: number } | null>;
  list(secenek: { prefix?: string; delimiter?: string; limit?: number; cursor?: string }): Promise<{
    objects: { key: string; uploaded: Date }[];
    delimitedPrefixes?: string[];
    truncated: boolean;
    cursor?: string;
  }>;
  delete(anahtarlar: string[]): Promise<unknown>;
}

/** Bildirilen gövde boyutu; başlık yoksa ya da bozuksa null. */
export function yedekBoyutu(basliklar: Headers): number | null {
  for (const ad of ['content-length', BACKUP_BOYUT_HEADER]) {
    const v = (basliklar.get(ad) ?? '').trim();
    if (/^[0-9]{1,15}$/.test(v)) return Number(v);
  }
  return null;
}

/**
 * Yedeği `anahtar`a, sonra günün kopyasını `gunAnahtari`na yazar. Dönüş HTTP durumudur: 204 yazıldı, 400 boş gövde,
 * 502 yazılamadı (container yeniden dener; R2'deki son iyi kopya durur).
 */
export async function yedekYaz(
  request: Request,
  d: {
    kova: YedekKovasi;
    anahtar: string;
    gunAnahtari: string;
    secenek: { customMetadata?: Record<string, string> };
    /** Kapanış yedeği: günün kopyası beklemeden yenilenir */
    kapanis: boolean;
    sabitAkis: (bayt: number) => { readable: ReadableStream; writable: WritableStream };
    simdi: number;
  },
): Promise<204 | 400 | 502> {
  const boyut = yedekBoyutu(request.headers);
  if (boyut === 0) return 400;
  if (boyut !== null && request.body) {
    const akis = d.sabitAkis(boyut);
    // İkisi de beklenir: yarım gövdede kopyalama düşer, R2 yazması da onunla birlikte iptal olur
    const [yazma, kopya] = await Promise.allSettled([
      d.kova.put(d.anahtar, akis.readable, d.secenek),
      request.body.pipeTo(akis.writable),
    ]);
    if (yazma.status === 'rejected' || kopya.status === 'rejected') {
      const neden = yazma.status === 'rejected' ? yazma.reason : (kopya as PromiseRejectedResult).reason;
      console.error(`yedek yazılamadı (${d.anahtar}, ${boyut} bayt): ${String(neden).slice(0, 200)}`);
      return 502;
    }
  } else {
    // Uzunluk bildirilmedi (beklenmez): küçük dosyada eski yol
    const govde = await request.arrayBuffer();
    if (govde.byteLength === 0) return 400;
    await d.kova.put(d.anahtar, govde, d.secenek);
  }

  const gun = d.kapanis ? null : await d.kova.head(d.gunAnahtari);
  const yas = gun ? d.simdi - gun.uploaded.getTime() : Infinity;
  if (yas >= 0 && yas < GUN_KOPYASI_ARALIK_MS) return 204;
  const son = await d.kova.get(d.anahtar);
  if (son) await d.kova.put(d.gunAnahtari, son.body, d.secenek);
  return 204;
}

const acilisOneki = (onek: string) => `${onek}db/acilis-`;

/**
 * Yeni sürümün ilk açılışında, migration çalışmadan ÖNCEKİ son yedeğin sürüm adlı kopyası (ISL-08): bozuk bir yayından
 * dönmek için `son.dump` yetmez, yeni sürüm onu dakikalar içinde kendi verisiyle yeniler (docs/17 §4). Aynı sürümün
 * sonraki açılışları kopyaya dokunmaz. En yeni beş kopya kalır. Yeni kopya alındıysa anahtarı, gerek yoksa null döner.
 */
export async function acilisKopyasiAl(kova: YedekKovasi, onek: string, sonAnahtar: string, surum: string | undefined): Promise<string | null> {
  const ad = (surum ?? '').trim().slice(0, 12);
  if (!/^[A-Za-z0-9._-]+$/.test(ad)) return null;
  const hedef = `${acilisOneki(onek)}${ad}.dump`;
  if (await kova.head(hedef)) return null;
  const son = await kova.get(sonAnahtar);
  if (!son) return null;
  await kova.put(hedef, son.body, { customMetadata: { tur: 'acilis', surum: ad } });
  const liste = await kova.list({ prefix: acilisOneki(onek), limit: 1000 });
  const eski = liste.objects
    .filter((o) => o.key !== hedef)
    .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())
    .slice(ACILIS_KOPYASI_ADET - 1)
    .map((o) => o.key);
  if (eski.length) await kova.delete(eski);
  return hedef;
}

/** 30 günden eski açılış kopyalarını siler (bütün veri dönemleri; 03:00 UTC turu). Başka yedeğe dokunmaz. */
export async function acilisKopyalariniTemizle(kova: YedekKovasi, simdiMs: number): Promise<number> {
  const kesim = simdiMs - ACILIS_KOPYASI_GUN * 86_400_000;
  const kok = await kova.list({ prefix: '', delimiter: '/', limit: 1000 });
  let silinen = 0;
  for (const onek of ['', ...(kok.delimitedPrefixes ?? []).filter((p) => /^e[0-9]{1,6}\/$/.test(p))]) {
    const r = await kova.list({ prefix: acilisOneki(onek), limit: 1000 });
    const eski = r.objects.filter((o) => o.uploaded.getTime() < kesim).map((o) => o.key);
    if (eski.length) await kova.delete(eski);
    silinen += eski.length;
  }
  return silinen;
}
