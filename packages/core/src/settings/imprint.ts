// İşletme (satıcı) künyesi ve ETBİS doğrulaması (6563 m.3, Yönetmelik m.5; 08 §4.3, §4.7; 00 §9 "İşletme künyesi").
// Saf kurallar: API (PATCH /panel/tenant, Kapı 1, admin), panel formu ve vitrin künyesi aynı fonksiyonları kullanır;
// "künye tam mı" kararı iki yerde ayrışmaz.
//
// Zorunlu alanlar (tür seçilmeden künye tam sayılmaz):
//   her türde: işletme türü, unvan ya da ad-soyad, vergi/T.C. kimlik no, adres, telefon, e-posta, KEP, meslek odası
//   tacirde ek olarak: MERSİS no
// İsteğe bağlı: davranış kuralları bağlantısı, ETBİS doğrulama kimliği, gıda işletmesi kayıt/onay no, vergi dairesi.

import type { LegalEntityKind } from '../enums';

// ---------------------------------------------------------------------------
// Biçimler

/** MERSİS numarası: 16 hane. */
export const MERSIS_PATTERN = /^\d{16}$/;
/** Vergi kimlik no (10 hane) ya da T.C. kimlik no (11 hane, sıfırla başlamaz). */
export const TAX_NO_PATTERN = /^(\d{10}|[1-9]\d{10})$/;
/**
 * KEP adresi: e-posta biçiminde, alan adı `kep.tr` ile biter (ör. `ad.soyad@hs01.kep.tr`). Küçük harfle saklanır.
 * Yerel kısım harf, rakam ve `. _ % + -` dışında karakter içeremez.
 */
export const KEP_PATTERN = /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*kep\.tr$/;
/** Gıda işletmesi kayıt/onay numarası (ör. `TR-66-K-000123`): harf, rakam, tire, nokta, eğik çizgi ve boşluk. */
export const FOOD_REGISTRATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9./ -]{2,39}$/;
/** Davranış kuralları bağlantısı: yalnız https. */
export const HTTPS_URL_MAX = 300;

/** Bağlantı `https://` ile başlayan, boşluk ve tırnak içermeyen geçerli bir adres mi. */
export function isSafeHttpsUrl(value: string | null | undefined): value is string {
  if (typeof value !== 'string' || value.length > HTTPS_URL_MAX) return false;
  if (!value.startsWith('https://') || /[\s"'<>\\`]/.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && Boolean(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// ETBİS doğrulaması (08 §4.3)
//
// ETBİS kaydı tamamlanınca Bakanlık işletmeye sitesine koyacağı bir HTML parçası verir; parçanın içinde
// `https://etbis.eticaret.gov.tr/sitedogrulama/<kimlik>` bağlantısı bulunur. O HTML'i ASLA saklamayız ve basmayız
// (XSS): yalnız doğrulama kimliğini alırız; vitrindeki rozet ve bağlantıyı kendimiz üretiriz.

/** Doğrulama bağlantısının kabul edilen sunucuları (tam ad; alt alan adı joker değil). */
export const ETBIS_HOSTS = ['etbis.eticaret.gov.tr', 'etbis.gov.tr', 'www.etbis.gov.tr'] as const;
/** Vitrinde ürettiğimiz bağlantının sunucusu. */
export const ETBIS_CANONICAL_HOST = 'etbis.eticaret.gov.tr';
/** Doğrulama kimliği: yalnız harf ve rakam, 6–40 karakter (veritabanı kısıtıyla aynı). */
export const ETBIS_ID_PATTERN = /^[A-Za-z0-9]{6,40}$/;
const ETBIS_PATH = /^\/sitedogrulama\/([A-Za-z0-9]{6,40})\/?$/;
/** Yapıştırılan metinde doğrulama bağlantısını bulmak için (yalnız arama; metin hiçbir yerde basılmaz). */
const ETBIS_LINK_IN_TEXT = /https:\/\/(?:etbis\.eticaret\.gov\.tr|(?:www\.)?etbis\.gov\.tr)\/sitedogrulama\/[A-Za-z0-9]{6,40}(?![A-Za-z0-9])/;

/**
 * İşletmenin girdiği ETBİS doğrulama değerinden kimliği çıkarır: ya çıplak kimlik ya da `ETBIS_HOSTS`'taki bir
 * sunucuda `/sitedogrulama/<kimlik>` yolu olan https bağlantısı. Başka her şey (HTML, `javascript:`, `data:`, http,
 * başka alan adı, sorgu dizgisi, kullanıcı adı, port) null döner.
 */
export function parseEtbisVerification(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (!value || value.length > 300) return null;
  if (ETBIS_ID_PATTERN.test(value)) return value;
  if (!value.startsWith('https://') || /[\s"'<>\\`]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return null;
  if (!(ETBIS_HOSTS as readonly string[]).includes(url.hostname.toLowerCase())) return null;
  const m = ETBIS_PATH.exec(url.pathname);
  return m ? m[1]! : null;
}

/** Vitrindeki doğrulama bağlantısı: yalnız geçerli kimlikten, kendi sunucu adımızla üretilir. */
export function etbisVerificationUrl(id: string | null | undefined): string | null {
  if (typeof id !== 'string' || !ETBIS_ID_PATTERN.test(id)) return null;
  return `https://${ETBIS_CANONICAL_HOST}/sitedogrulama/${id}`;
}

/**
 * Panel kolaylığı: işletme ETBİS'in verdiği HTML parçasını olduğu gibi yapıştırırsa içinden yalnız doğrulama
 * bağlantısını bulur. Metin ayrıştırılmaz, çizilmez, sunucuya gönderilmez; bulunan bağlantı da sunucuda
 * `parseEtbisVerification` ile yeniden doğrulanır.
 */
export function findEtbisLink(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const m = ETBIS_LINK_IN_TEXT.exec(text);
  return m ? m[0] : null;
}

// ---------------------------------------------------------------------------
// Künye tamlığı (Kapı 1 ölçütü)

export interface TenantImprintFields {
  legalEntityKind: LegalEntityKind | null;
  legalName: string | null;
  taxNo: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  mersisNo: string | null;
  professionalChamber: string | null;
}

/** Eksik alan adları (panel ve onboarding listesinde gösterilir). */
export const IMPRINT_FIELD_LABELS = {
  legalEntityKind: 'İşletme türü (tacir ya da esnaf)',
  legalName: 'Unvan ya da ad-soyad',
  merchantName: 'Unvan',
  tradesmanName: 'Ad-soyad',
  taxNo: 'VKN/TCKN',
  mersisNo: 'MERSİS no',
  phone: 'Telefon',
  email: 'E-posta',
  professionalChamber: 'Meslek odası',
  address: 'Adres',
} as const;

/** İşletme türlerinin panel ve vitrin adı. */
export const LEGAL_ENTITY_KIND_LABELS: Record<LegalEntityKind, string> = {
  merchant: 'Tacir (ticaret siciline kayıtlı)',
  tradesman: 'Esnaf ve sanatkâr',
};

const filled = (v: string | null | undefined): boolean => typeof v === 'string' && v.trim().length > 0;

/**
 * Künyenin eksik ZORUNLU alanları (boşsa künye tam). Adres yoksa şube adresi yeter (vitrin künyesiyle aynı kural).
 * Eksik künyeyle vitrin yayına açılmaz (Kapı 1, `web_live_at`); zaten açık vitrinde panel ve admin uyarı gösterir.
 * KEP burada YOKTUR: yasal olarak zorunludur ama yayını durdurmaz (`tenantImprintWarnings`; 00 §9 "İşletme künyesi").
 */
export function tenantImprintMissing(t: TenantImprintFields, branchAddress?: string | null): string[] {
  const L = IMPRINT_FIELD_LABELS;
  const missing: string[] = [];
  const kind = t.legalEntityKind;
  if (!kind) missing.push(L.legalEntityKind);
  if (!filled(t.legalName)) missing.push(kind === 'merchant' ? L.merchantName : kind === 'tradesman' ? L.tradesmanName : L.legalName);
  if (!filled(t.taxNo)) missing.push(L.taxNo);
  if (kind === 'merchant' && !filled(t.mersisNo)) missing.push(L.mersisNo);
  if (!filled(t.phone)) missing.push(L.phone);
  if (!filled(t.email)) missing.push(L.email);
  if (!filled(t.professionalChamber)) missing.push(L.professionalChamber);
  if (!filled(t.address) && !filled(branchAddress)) missing.push(L.address);
  return missing;
}

/** Yayını DURDURMAYAN yasal eksikler: panel ve admin uyarı olarak gösterir, vitrin metinlerinde yer tutucu basılmaz. */
export function tenantImprintWarnings(t: { kepAddress?: string | null }): string[] {
  return filled(t.kepAddress) ? [] : ['KEP adresiniz eksik. KEP yasal olarak zorunludur ve bu yükümlülük size aittir; yayını durdurmaz ama en kısa sürede alıp girin.'];
}
