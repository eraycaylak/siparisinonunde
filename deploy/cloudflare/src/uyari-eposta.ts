// Kritik uyarının e-posta yolu (ISL-04): ALERT_WEBHOOK_URL boşken ya da kanal yanıt vermezken kritik uyarı platform
// sahibine e-postayla gider. Gönderim, işletme e-postalarıyla aynı `send_email` bağlamasını kullanır; yeni bir dış
// servis yoktur. Container ÖLÜYKEN de çalışsın diye karar ve gönderim Worker/Durable Object tarafındadır.
//
// - Alıcı: platform yöneticisinin adresi. Container'ın worker süreci veritabanından okuyup bildirir
//   (apps/api/src/services/admin/ops-alert.ts); Durable Object deposunda durur. Koda, depoya, vars'a, günlüğe YAZILMAZ.
// - Sel koruması: aynı uyarı 6 saatte bir; günde en çok 5 container + 5 Worker uyarısı (çok konuşan bir container,
//   "container başlatılamadı" haberinin yerini tüketemesin).
// - Kendi hatası uyarı üretmez (döngü olmaz), yalnız günlüğe düşer. Gönderilemeyen uyarı sınırı harcamaz.
//
// Saf modül (Node'da denenir): yalnız silinebilir TypeScript sözdizimi, göreli içe aktarma yok.

export const UYARI_YOLU = '/v1/uyari';
export const UYARI_ALICISI_YOLU = '/v1/uyari-alicisi';
export const UYARI_EPOSTA_SOGUMA_MS = 6 * 60 * 60_000;
export const UYARI_EPOSTA_GUNLUK = 5;
/** Durable Object deposundaki anahtarlar */
export const UYARI_ALICI_ANAHTARI = 'uyariEpostaAlicisi';
export const UYARI_KAYIT_ANAHTARI = 'uyariEpostaKaydi';
const GUN_MS = 24 * 60 * 60_000;

export type UyariKaynagi = 'worker' | 'container';

export interface UyariEpostasi {
  kaynak: UyariKaynagi;
  olay: string;
  mesaj: string;
  ayrinti: Record<string, string | number | boolean>;
}

export type UyariEpostaSonucu = 'gonderildi' | 'soguma' | 'gunluk_sinir' | 'alici_yok' | 'kanal_yok' | 'gonderilemedi';

/** Gönderilmiş uyarılar: `<kaynak>:<olay>` → an (ms). Bir günden eskisi atılır. */
export type UyariEpostaKaydi = Record<string, number>;

/** Depodan okunan ham değer → kayıt; bozuk ve bir günden eski ya da ileri tarihli satır atılır. */
export function uyariKaydiCoz(ham: unknown, simdiMs: number): UyariEpostaKaydi {
  const out: UyariEpostaKaydi = {};
  if (ham === null || typeof ham !== 'object') return out;
  for (const [k, v] of Object.entries(ham)) {
    if (typeof v === 'number' && v <= simdiMs && simdiMs - v < GUN_MS) out[k] = v;
  }
  return out;
}

export function uyariEpostaKarari(kayit: UyariEpostaKaydi, u: Pick<UyariEpostasi, 'kaynak' | 'olay'>, simdiMs: number): 'gonder' | 'soguma' | 'gunluk_sinir' {
  const son = kayit[`${u.kaynak}:${u.olay}`];
  if (son !== undefined && simdiMs - son < UYARI_EPOSTA_SOGUMA_MS) return 'soguma';
  const bugun = Object.keys(kayit).filter((k) => k.startsWith(`${u.kaynak}:`)).length;
  return bugun >= UYARI_EPOSTA_GUNLUK ? 'gunluk_sinir' : 'gonder';
}

const ADRES_BICIMI = /^[^\s<>@,;"]{1,64}@[^\s<>@,;"]+\.[^\s<>@,;".]{2,}$/;

export function uyariAdresiGecerli(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 254 && ADRES_BICIMI.test(v);
}

/** Uzun rakam dizisi (telefon) ve e-posta adresi maskelenir; satır sonu ve uzunluk da kısıtlanır. */
function temiz(v: string, enCok: number): string {
  return v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '***')
    .replace(/(?<![0-9A-Za-z-])\+?\d[\d\s-]{6,}\d(?![0-9A-Za-z-])/g, '***')
    .trim()
    .slice(0, enCok);
}

/**
 * Container'ın uyarı gövdesi (apps/api/src/lib/alert.ts ve entrypoint.sh `send_alert` ile AYNI biçim:
 * kind/severity/message/data). Yalnız `critical` kabul edilir; geçersizse null.
 */
export function uyariIstegiCoz(govde: string): UyariEpostasi | null {
  let ham: unknown;
  try {
    ham = JSON.parse(govde);
  } catch {
    return null;
  }
  if (ham === null || typeof ham !== 'object') return null;
  const { kind, severity, message, data } = ham as Record<string, unknown>;
  if (severity !== 'critical' || typeof kind !== 'string' || !/^[a-z0-9_.]{1,80}$/.test(kind)) return null;
  if (typeof message !== 'string' || !message.trim()) return null;
  const ayrinti: UyariEpostasi['ayrinti'] = {};
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data).slice(0, 20)) {
      if (typeof v === 'number' || typeof v === 'boolean') ayrinti[k] = v;
      else if (typeof v === 'string') ayrinti[k] = v;
    }
  }
  return { kaynak: 'container', olay: kind, mesaj: message, ayrinti };
}

/** Konu ve düz metin gövde (Türkçe, kişisel verisiz). */
export function uyariEpostaIletisi(u: UyariEpostasi, simdiMs: number): { subject: string; text: string } {
  const mesaj = temiz(u.mesaj, 500);
  const saat = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Istanbul' }).format(simdiMs);
  const satirlar = Object.entries(u.ayrinti).map(([k, v]) => `- ${temiz(k, 60)}: ${temiz(String(v), 200)}`);
  return {
    subject: `Kritik uyarı: ${mesaj}`.slice(0, 150),
    text: [
      mesaj,
      '',
      `Uyarı kodu: ${u.olay}`,
      `Zaman: ${saat} (İstanbul)`,
      ...(satirlar.length ? ['', 'Ayrıntı:', ...satirlar] : []),
      '',
      'Ne yapmalısınız: docs/17 (müdahale rehberi) içinde uyarı kodunu arayın.',
      'Aynı uyarı 6 saat içinde yeniden gönderilmez. Bu e-posta, anlık uyarı kanalı (docs/18 §5) kurulu olmadığı ya da yanıt vermediği için geldi.',
    ].join('\n'),
  };
}

export interface UyariBaglamasi {
  send(ileti: { from: { email: string; name: string }; to: string; subject: string; text: string; headers?: Record<string, string> }): Promise<unknown>;
}

/** Tek kritik uyarıyı gönderir; sınırları `depo`da tutar. Hata ATMAZ. */
export async function uyariEpostasiGonder(
  u: UyariEpostasi,
  d: {
    depo: { get(k: string): Promise<unknown>; put(k: string, v: unknown): Promise<void> };
    baglama: UyariBaglamasi | undefined;
    gonderen: { email: string; name: string };
    simdi: () => number;
    zamanAsimiMs?: number;
  },
): Promise<UyariEpostaSonucu> {
  try {
    if (!d.baglama || !d.gonderen.email) return 'kanal_yok';
    const alici = await d.depo.get(UYARI_ALICI_ANAHTARI);
    if (!uyariAdresiGecerli(alici)) {
      console.error(`uyarı e-postası gönderilemedi (${u.olay}): platform yöneticisinin adresi bilinmiyor (docs/18 §5)`);
      return 'alici_yok';
    }
    const simdi = d.simdi();
    const kayit = uyariKaydiCoz(await d.depo.get(UYARI_KAYIT_ANAHTARI), simdi);
    const karar = uyariEpostaKarari(kayit, u, simdi);
    if (karar !== 'gonder') return karar;
    const ad = `${u.kaynak}:${u.olay}`;
    // Önce işaret: gönderim sürerken gelen aynı uyarı ikinci e-posta olmasın
    await d.depo.put(UYARI_KAYIT_ANAHTARI, { ...kayit, [ad]: simdi });
    let zamanlayici: ReturnType<typeof setTimeout> | undefined;
    try {
      const { subject, text } = uyariEpostaIletisi(u, simdi);
      await Promise.race([
        d.baglama.send({ from: d.gonderen, to: alici, subject, text, headers: { 'Auto-Submitted': 'auto-generated' } }),
        new Promise((_, reddet) => {
          zamanlayici = setTimeout(() => reddet(Object.assign(new Error('zaman aşımı'), { code: 'zaman_asimi' })), d.zamanAsimiMs ?? 12_000);
        }),
      ]);
      console.log(`uyarı e-postası gönderildi: ${u.olay}`);
      return 'gonderildi';
    } catch (err) {
      const { [ad]: _geri, ...kalan } = uyariKaydiCoz(await d.depo.get(UYARI_KAYIT_ANAHTARI), simdi);
      await d.depo.put(UYARI_KAYIT_ANAHTARI, kalan);
      // Hatanın METNİ yazılmaz (alıcı adresini taşıyabilir), yalnız kodu
      const kod = (err as { code?: unknown } | null)?.code;
      console.error(`uyarı e-postası gönderilemedi (${u.olay}): ${typeof kod === 'string' && /^[A-Za-z_]{1,64}$/.test(kod) ? kod : 'bilinmeyen_hata'}`);
      return 'gonderilemedi';
    } finally {
      if (zamanlayici !== undefined) clearTimeout(zamanlayici);
    }
  } catch {
    console.error(`uyarı e-postası gönderilemedi (${u.olay}): depo hatası`);
    return 'gonderilemedi';
  }
}
