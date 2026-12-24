// Satıcı / veri sorumlusu künyesi ve belge yapı taşları (08 §4.7). İşletmeye özel yasal metinlerin ortak tarafı:
// künyeyi yer tutucularla tamamlama, künye tabloları ve şikâyet/başvuru cümleleri. Belge metinleri store-legal.ts'te.

import type { LegalEntityKind } from '../enums';
import type { StorefrontView } from '../menu/contracts';
import { formatPhoneGrouped as formatPhone } from '../phone';
import { LEGAL_ENTITY_KIND_LABELS, etbisVerificationUrl, isSafeHttpsUrl, tenantImprintMissing } from '../settings/imprint';
import { PLATFORM_NAME as SITE_NAME } from './platform';

/** Belgelerin ihtiyaç duyduğu vitrin verisi (menü yok): sipariş ucu sözleşme örneğini menüyü yüklemeden üretir. */
export type LegalStore = Pick<StorefrontView, 'tenant' | 'branch' | 'zones' | 'legal'>;

/** Zorunlu künye alanı boşsa gösterilen yer tutucular (08 §4.7 zorunlu alanlar; 00 §9 "İşletme künyesi"). */
export const IMPRINT_PLACEHOLDERS = {
  legalName: '[İşletme unvanı]',
  tradesmanName: '[İşletme sahibinin adı-soyadı]',
  address: '[İşletme adresi]',
  phone: '[İşletme telefonu]',
  taxNo: '[Vergi kimlik no]',
  email: '[İşletme e-posta adresi]',
  mersisNo: '[MERSİS no]',
  professionalChamber: '[Meslek odası]',
} as const;

/** Künye girdisi: storefront ya da takip yanıtının `legal` bloğu (yeni alanlar eski yanıtlarda olmayabilir). */
export interface ImprintLegalInput {
  legalName?: string | null;
  taxNo?: string | null;
  taxOffice?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  legalEntityKind?: LegalEntityKind | null;
  mersisNo?: string | null;
  kepAddress?: string | null;
  professionalChamber?: string | null;
  codeOfConductUrl?: string | null;
  etbisVerificationId?: string | null;
  foodRegistrationNo?: string | null;
}

export interface ImprintInput {
  /** Ticari ad (vitrinde görünen işletme adı). */
  name: string;
  legal: ImprintLegalInput;
  /** Künye adresi yoksa şube adresi (panel künye kontrolüyle aynı kural). */
  branchAddress?: string | null;
  /** Künye telefonu yoksa şube/işletme telefonu. */
  phone?: string | null;
}

export interface SellerImprint {
  /** Tacir ya da esnaf; seçilmediyse null (künye eksik sayılır). */
  kind: LegalEntityKind | null;
  tradeName: string;
  legalName: string;
  address: string;
  /** Biçimli telefon ya da yer tutucu. */
  phone: string;
  email: string;
  /** Girilmediyse null: satır ve cümle hiç basılmaz (panelde uyarı durur, `tenantImprintWarnings`). */
  kepAddress: string | null;
  professionalChamber: string;
  taxOffice: string | null;
  taxNo: string;
  /** Tacirde zorunlu (yer tutucuyla); esnafta yalnız girildiyse. */
  mersisNo: string | null;
  /** Yalnız https ve biçimi doğru ise. */
  codeOfConductUrl: string | null;
  foodRegistrationNo: string | null;
  /** ETBİS doğrulama bağlantısı: kimlikten BİZ üretiriz (işletmenin HTML'i basılmaz, 08 §4.3). */
  etbisUrl: string | null;
  /** Eksik zorunlu alanların adları (boşsa künye tam; `tenantImprintMissing` ile aynı kural). */
  missing: string[];
}

const clean = (v: string | null | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

/** Ad-soyad mı unvan mı: esnafta ad-soyad, tacirde ve tür seçilmemişken unvan. */
function nameLabel(kind: LegalEntityKind | null): string {
  return kind === 'tradesman' ? 'Ad-soyad' : 'Unvan';
}

/** Künyeyi yer tutucularla tamamlar. İsteğe bağlı alanlar boşsa null kalır, yer tutucu basılmaz. */
export function sellerImprint(input: ImprintInput): SellerImprint {
  const l = input.legal;
  const kind = l.legalEntityKind ?? null;
  const legalName = clean(l.legalName);
  const address = clean(l.address) ?? clean(input.branchAddress);
  const phoneRaw = clean(l.phone) ?? clean(input.phone);
  const taxNo = clean(l.taxNo);
  const mersis = clean(l.mersisNo);
  const missing = tenantImprintMissing(
    {
      legalEntityKind: kind,
      legalName,
      taxNo,
      phone: phoneRaw,
      email: clean(l.email),
      address,
      mersisNo: mersis,
      professionalChamber: clean(l.professionalChamber),
    },
    null,
  );
  const conduct = clean(l.codeOfConductUrl);
  return {
    kind,
    tradeName: input.name.trim(),
    legalName: legalName ?? (kind === 'tradesman' ? IMPRINT_PLACEHOLDERS.tradesmanName : IMPRINT_PLACEHOLDERS.legalName),
    address: address ?? IMPRINT_PLACEHOLDERS.address,
    phone: phoneRaw ? formatPhone(phoneRaw) : IMPRINT_PLACEHOLDERS.phone,
    email: clean(l.email) ?? IMPRINT_PLACEHOLDERS.email,
    kepAddress: clean(l.kepAddress),
    professionalChamber: clean(l.professionalChamber) ?? IMPRINT_PLACEHOLDERS.professionalChamber,
    taxOffice: clean(l.taxOffice),
    taxNo: taxNo ?? IMPRINT_PLACEHOLDERS.taxNo,
    mersisNo: mersis ?? (kind === 'merchant' ? IMPRINT_PLACEHOLDERS.mersisNo : null),
    codeOfConductUrl: isSafeHttpsUrl(conduct) ? conduct : null,
    foodRegistrationNo: clean(l.foodRegistrationNo),
    etbisUrl: etbisVerificationUrl(clean(l.etbisVerificationId)),
    missing,
  };
}

/** Storefront yanıtından künye. */
export function storeImprint(store: LegalStore): SellerImprint {
  return sellerImprint({
    name: store.tenant.name,
    legal: store.legal,
    branchAddress: store.branch.address,
    phone: store.branch.phone ?? store.tenant.phone,
  });
}

export interface ImprintRow {
  label: string;
  value: string;
  /** Bağlantı (yalnız doğrulanmış https adresi: davranış kuralları, ETBİS). */
  href?: string;
}

/** ETBİS satırının etiketi (belge künyesinde). */
export const ETBIS_ROW_LABEL = 'ETBİS kaydı';

/**
 * Künye tablosu satırları (belge başı): türe göre sıra (08 §4.7) — tacirde unvanın ardından MERSİS, esnafta
 * ad-soyadın ardından vergi kimlik no gelir. Ardından iletişim (adres, telefon, e-posta, KEP), meslek odası ve
 * isteğe bağlı alanlar.
 */
export function imprintRows(i: SellerImprint): ImprintRow[] {
  const rows: ImprintRow[] = [{ label: nameLabel(i.kind), value: i.legalName }];
  if (i.tradeName && i.tradeName !== i.legalName) rows.push({ label: 'İşletme adı', value: i.tradeName });
  if (i.kind) rows.push({ label: 'İşletme türü', value: LEGAL_ENTITY_KIND_LABELS[i.kind] });
  const tax: ImprintRow[] = [];
  if (i.taxOffice) tax.push({ label: 'Vergi dairesi', value: i.taxOffice });
  tax.push({ label: 'Vergi kimlik no', value: i.taxNo });
  const mersis: ImprintRow[] = i.mersisNo ? [{ label: 'MERSİS no', value: i.mersisNo }] : [];
  rows.push(...(i.kind === 'merchant' ? [...mersis, ...tax] : [...tax, ...mersis]));
  rows.push(
    { label: 'Adres', value: i.address },
    { label: 'Telefon', value: i.phone },
    { label: 'E-posta', value: i.email },
    ...(i.kepAddress ? [{ label: 'KEP adresi', value: i.kepAddress }] : []),
    { label: 'Meslek odası', value: i.professionalChamber },
  );
  if (i.codeOfConductUrl) rows.push({ label: 'Meslek ve davranış kuralları', value: i.codeOfConductUrl, href: i.codeOfConductUrl });
  if (i.foodRegistrationNo) rows.push({ label: 'Gıda işletmesi kayıt/onay no', value: i.foodRegistrationNo });
  if (i.etbisUrl) rows.push({ label: ETBIS_ROW_LABEL, value: i.etbisUrl, href: i.etbisUrl });
  return rows;
}

/**
 * Yalnız dolu künye alanları (yer tutucusuz): vitrin altbilgisindeki ve takip sayfasındaki "İletişim" bölümü.
 * Unvan/ad-soyad girilmemişse ticari ad "Unvan" ya da "Ad-soyad" etiketiyle BASILMAZ (tabela adı unvan değildir,
 * 6563 m.3); "İşletme adı" etiketiyle gösterilir. ETBİS satırı burada yoktur; rozeti `EtbisBadge` çizer.
 */
export function availableImprintRows(input: ImprintInput): ImprintRow[] {
  const l = input.legal;
  const kind = l.legalEntityKind ?? null;
  const phone = clean(l.phone) ?? clean(input.phone);
  const conduct = clean(l.codeOfConductUrl);
  const legalName = clean(l.legalName);
  const name: [string, string | null] = legalName ? [nameLabel(kind), legalName] : ['İşletme adı', clean(input.name)];
  const tax: [string, string | null][] = [
    ['Vergi dairesi', clean(l.taxOffice)],
    ['Vergi kimlik no', clean(l.taxNo)],
  ];
  const mersis: [string, string | null][] = [['MERSİS no', clean(l.mersisNo)]];
  const rows: [string, string | null, string?][] = [
    name,
    ['İşletme türü', kind ? LEGAL_ENTITY_KIND_LABELS[kind] : null],
    ...(kind === 'merchant' ? [...mersis, ...tax] : [...tax, ...mersis]),
    ['Adres', clean(l.address) ?? clean(input.branchAddress)],
    ['Telefon', phone ? formatPhone(phone) : null],
    ['E-posta', clean(l.email)],
    ['KEP adresi', clean(l.kepAddress)],
    ['Meslek odası', clean(l.professionalChamber)],
    ['Meslek ve davranış kuralları', isSafeHttpsUrl(conduct) ? conduct : null, isSafeHttpsUrl(conduct) ? conduct : undefined],
    ['Gıda işletmesi kayıt/onay no', clean(l.foodRegistrationNo)],
  ];
  return rows
    .filter((r): r is [string, string, string?] => Boolean(r[1]))
    .map(([label, value, href]) => (href ? { label, value, href } : { label, value }));
}

/** Vitrindeki ETBİS rozetinin bağlantısı (kimlikten üretilir; kimlik geçersizse null). */
export function imprintEtbisUrl(legal: ImprintLegalInput): string | null {
  return etbisVerificationUrl(clean(legal.etbisVerificationId));
}

/** Vitrin ve takip sayfasındaki şikâyet yolu (00 §9 "Kırmızı çizgi korumaları" madde 5). */
export interface ComplaintContact {
  text: string;
  phone: { label: string; href: string } | null;
  email: { label: string; href: string } | null;
}

const SIMPLE_EMAIL_RE = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/;

/**
 * Tüketici şikâyeti satıcıya (işletmeye) gider: satıcı işletmedir, Yemek Gelsin satıcı adına şikâyet yanıtlamaz.
 * Telefon ve e-posta yoksa null (yasal metinlerdeki şikâyet maddesi yine yer tutucuyla durur).
 */
export function complaintContact(input: ImprintInput): ComplaintContact | null {
  const l = input.legal;
  const phoneRaw = clean(l.phone) ?? clean(input.phone);
  const digits = phoneRaw?.replace(/[^\d+]/g, '') ?? '';
  const phone = phoneRaw && /^\+?\d{7,15}$/.test(digits) ? { label: formatPhone(phoneRaw), href: `tel:${digits}` } : null;
  const emailRaw = clean(l.email);
  const email = emailRaw && SIMPLE_EMAIL_RE.test(emailRaw) ? { label: emailRaw, href: `mailto:${emailRaw}` } : null;
  if (!phone && !email) return null;
  const seller = clean(l.legalName) ?? clean(input.name) ?? 'satıcı';
  return {
    text: `Siparişinizle ilgili soru, talep ve şikâyetlerinizi doğrudan satıcıya (${seller}) iletin. ${SITE_NAME} yalnız yazılım altyapısıdır; satıcı değildir ve satıcı adına şikâyet yanıtlamaz.`,
    phone,
    email,
  };
}

/** Şikâyet için iletişim: "{adres} adresine, {telefon} numaralı telefona ya da {e-posta} e-posta adresine". */
export function contactPhrase(i: SellerImprint): string {
  return `${i.address} adresine, ${i.phone} numaralı telefona ya da ${i.email} e-posta adresine`;
}

/** KVKK başvurusu yazılıdır (Başvuru Tebliği): adres, e-posta ya da KEP; telefon yalnız bilgi için. */
export function writtenContactPhrase(i: SellerImprint): string {
  return i.kepAddress
    ? `${i.address} adresine, ${i.email} e-posta adresine ya da ${i.kepAddress} KEP adresine`
    : `${i.address} adresine ya da ${i.email} e-posta adresine`;
}

// ---------------------------------------------------------------------------
// Belge yapı taşları

export type LegalBlock =
  | { kind: 'p'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'facts'; rows: ImprintRow[] };

export interface LegalSection {
  title: string;
  blocks: LegalBlock[];
}

export const p = (text: string): LegalBlock => ({ kind: 'p', text });
export const list = (items: string[]): LegalBlock => ({ kind: 'list', items });
