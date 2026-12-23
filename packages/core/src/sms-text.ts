// SMS metni: karakter kümesi, SMS sayısı ve sığdırma. Kurallar Netgsm SMS API v3 belgesinden (POST /send `encoding`,
// POST /length, POST /send/otp karakter tablosu); docs/18 §2. Saf fonksiyonlar (metin testleri ve sağlayıcı ortak kullanır).
//
//   DEFAULT : standart GSM alfabesi; Türkçe harfler operatöre Latin karşılığıyla gider (ç→c). 1 SMS = 160 karakter.
//   TURKISH : Türkçe harfler korunur; "çğışĞİŞ" iki karakter sayılır. 1 SMS = 155 karakter.
//   Alfanümerik gönderici başlığı (ör. YEMEKGELSIN) her iki sınırdan 5 karakter yer.
//   Doğrulama kodu: kanalı ne olursa olsun ASCII ve tek SMS (alfanümerik başlıkta en çok 155 karakter).

export type SmsEncoding = 'DEFAULT' | 'TURKISH';

/** Alfanümerik başlığın yediği karakter (operatör kodu). */
export const SMS_ALPHANUMERIC_SENDER_COST = 5;
/** Doğrulama kodu metninin üst sınırı (alfanümerik başlık). */
export const SMS_OTP_MAX_LENGTH = 155;

const TURKISH_TO_LATIN: Record<string, string> = {
  ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'C', Ğ: 'G', İ: 'I', Ö: 'O', Ş: 'S', Ü: 'U',
};
/** Tipografik karakterlerin sade karşılığı (GSM alfabesinde yoklar). */
const TYPOGRAPHIC: Record<string, string> = {
  '“': '"', '”': '"', '„': '"', '«': '"', '»': '"', '`': "'", '‘': "'", '’': "'", '‚': "'", '–': '-', '—': '-', '−': '-', '…': '...', '•': '-', '·': '-', '₺': 'TL',
};
/** GSM 03.38 temel tablosunun yazdırılabilir, dilden bağımsız kısmı (Türkçe harfler ayrıca ele alınır). */
const GSM_SAFE = /^[A-Za-z0-9 @£$¥_!"#%&'()*+,\-./:;<=>?¡¿§]$/;
/** Uzantı tablosu: iki karakter sayılır. */
const GSM_EXTENDED = /^[{}[\]~\\|^€]$/;
const TURKISH_LETTER = /^[çğıöşüÇĞİÖŞÜ]$/;
const TURKISH_DOUBLE = /^[çğışĞİŞ]$/;

/**
 * Metni GSM'de gösterilebilir hâle getirir: satır sonu ve sekme boşluk olur, tipografik işaretler sadeleşir, aksanlı
 * harfin aksanı düşer, emoji ve desteklenmeyen karakter atılır. Türkçe harfler KORUNUR.
 */
export function smsSafeText(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC').replace(/\s+/g, ' ')) {
    if (TURKISH_LETTER.test(ch) || GSM_SAFE.test(ch) || GSM_EXTENDED.test(ch)) out += ch;
    else if (TYPOGRAPHIC[ch] !== undefined) out += TYPOGRAPHIC[ch];
    else for (const base of ch.normalize('NFKD')) if (GSM_SAFE.test(base)) out += base;
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

/** Türkçe harfleri Latin karşılığına çevirir (DEFAULT kodlamanın ve OTP hizmetinin yaptığı çeviri). */
export function smsLatin(text: string): string {
  return text.replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => TURKISH_TO_LATIN[c]!);
}

/**
 * Doğrulama kodunun metni (normal SMS ve OTP hizmeti ortak): yalnız ASCII, TEK SATIR. OTP hizmeti satır sonunu iki karaktere
 * ("\n") çevirip alıcıya öyle gösterir; WebOTP'nin "@alan #kod" son satırı bu yüzden kullanılmaz (cihazlar kodu metinden önerir).
 */
export function smsOtpText(text: string): string {
  return smsLatin(smsSafeText(text)).replace(/[{[]/g, '(').replace(/[}\]]/g, ')').replace(/[~^\\]/g, '').replace(/\|/g, ' ').replace(/€/g, 'EUR').replace(/[^\x20-\x7e]/g, '').replace(/ {2,}/g, ' ').trim();
}

/** Metnin SMS uzunluğu (Netgsm'in saydığı gibi; alfanümerik başlık payı dahil). */
export function smsLength(text: string, encoding: SmsEncoding, alphanumericSender = true): number {
  let n = alphanumericSender ? SMS_ALPHANUMERIC_SENDER_COST : 0;
  for (const ch of text) n += GSM_EXTENDED.test(ch) || (encoding === 'TURKISH' && TURKISH_DOUBLE.test(ch)) ? 2 : 1;
  return n;
}

/** Kaç SMS tutar (kontör / kota). Çok parçada her parça birleştirme başlığı yüzünden kısalır. */
export function smsParts(text: string, encoding: SmsEncoding, alphanumericSender = true): number {
  if (!text) return 0;
  const len = smsLength(text, encoding, alphanumericSender);
  const [single, multi] = encoding === 'TURKISH' ? [155, 149] : [160, 153];
  return len <= single ? 1 : Math.ceil(len / multi);
}

/** Türkçe harfler EK SMS harcatmıyorsa korunur; harcatıyorsa Latin karşılıklarıyla gider (maliyet). */
export function chooseSmsEncoding(text: string, alphanumericSender = true): SmsEncoding {
  return smsParts(text, 'TURKISH', alphanumericSender) <= smsParts(text, 'DEFAULT', alphanumericSender) ? 'TURKISH' : 'DEFAULT';
}

/** Metni kelime sınırında kısaltır (tek uzun kelime ortadan kesilir). */
export function shortenWords(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space >= Math.ceil(max / 2) ? cut.slice(0, space) : t.slice(0, max)).replace(/[\s,.;:&-]+$/, '');
}

/**
 * Metni tek SMS'e (DEFAULT kodlama) sığdırır: önce işletme adı, yetmezse serbest metin (ör. ret sebebi) kısalır. Sipariş
 * numarası, saat, bağlantı ve telefon hiçbir zaman kesilmez; onlarla yine sığmıyorsa metin uzun kalır.
 */
export function fitSingleSms(
  build: (name: string, free: string) => string,
  name: string,
  free = '',
  limits: { minName?: number; minFree?: number; maxName?: number } = {},
): string {
  const { minName = 12, minFree = 24, maxName = 40 } = limits;
  const cleanName = smsSafeText(name) || 'İşletme';
  const cleanFree = smsSafeText(free);
  const fits = (n: string, f: string) => smsParts(build(n, f), 'DEFAULT') <= 1;
  let n = shortenWords(cleanName, maxName);
  let f = cleanFree;
  for (let max = Math.min(maxName, n.length); max >= minName && !fits(n, f); max--) n = shortenWords(cleanName, max);
  for (let max = f.length; max >= minFree && !fits(n, f); max--) f = shortenWords(cleanFree, max);
  return smsSafeText(build(n, f));
}
