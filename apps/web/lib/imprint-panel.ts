// Panelde işletme künyesi uyarısı ve ETBİS kayıt rehberinin verisi (00 §9 "İşletme künyesi"; 08 §4.3, §4.7).
// Saf mantık: bileşenler ve testler aynı fonksiyonları kullanır.

import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@siparis/core/enums';
import { LEGAL_ENTITY_KIND_LABELS, etbisVerificationUrl, findEtbisLink, parseEtbisVerification, tenantImprintWarnings } from '@siparis/core/settings/imprint';
import type { BranchSettings, TenantSettings } from '@siparis/core/settings/contracts';
import { HOSTING_LOCATION_TEXT, HOSTING_PROVIDER_NAME } from '@/components/storefront/legal/store-legal';
import { formatPhone } from '@/lib/format';
import { SITE_DOMAIN, SITE_NAME } from '@/lib/site';

export interface ImprintAlertModel {
  /** Vitrin açıkken eksik künye kırmızıdır (sipariş kesilmez); açılmamışken sarı (Kapı 1 açılmaz). */
  variant: 'danger' | 'warning';
  title: string;
  message: string;
}

/**
 * Künye uyarısı (00 §9 "İşletme künyesi" madde 2). Künye tamsa null. Vitrini zaten açık işletmede sipariş almayı
 * kesmeyiz: kırmızı uyarıyla tamamlamasını isteriz. Açılmamış vitrinde eksik künye yayına geçişi (Kapı 1) durdurur.
 * Yalnız KEP eksikse sarı uyarıdır: yasal olarak zorunludur, yayını durdurmaz.
 */
export function imprintAlertModel(t: Pick<TenantSettings, 'imprintMissing' | 'webLiveAt' | 'kepAddress'> | null | undefined): ImprintAlertModel | null {
  if (!t) return null;
  const warnings = tenantImprintWarnings(t);
  if (t.imprintMissing.length === 0) return warnings.length ? { variant: 'warning', title: 'KEP adresi eksik', message: warnings.join(' ') } : null;
  const list = t.imprintMissing.join(', ');
  if (t.webLiveAt) {
    return {
      variant: 'danger',
      title: 'Künyeniz eksik',
      message: `Vitrininiz açık ama satıcı künyenizde yasal olarak zorunlu alanlar eksik: ${list}. Siparişleriniz alınmaya devam ediyor; mevzuata uymak için bu alanları en kısa sürede doldurun.`,
    };
  }
  return {
    variant: 'warning',
    title: 'Künye eksik',
    message: `Künye tamamlanmadan mağazanız yayına alınmaz. Eksik: ${list}.`,
  };
}

export interface CopyableFact {
  /** Kopyalama alanının adı (ETBİS formundaki karşılığı). */
  label: string;
  /** Kopyalanacak değer; boşsa null (panelde "önce doldurun" bağlantısı gösterilir). */
  value: string | null;
  /** Değerin nereden geldiği ya da nasıl girileceği. */
  hint?: string;
}

/** Faz 1'de vitrinin kabul ettiği ödeme yöntemleri: online kart yok, ödeme teslimatta işletmeye yapılır. */
export function etbisPaymentMethodsText(methods: readonly PaymentMethod[]): string | null {
  const labels = methods.filter((m) => m !== 'online_card').map((m) => PAYMENT_METHOD_LABELS[m]);
  return labels.length ? labels.join(', ') : null;
}

/** Künyede adres boşken kullanılan şube adresi; vitrin künyesindeki yazımla aynı (api storefront/load.ts `branchAddress`). */
export function branchImprintAddress(b: Pick<BranchSettings, 'addressLine' | 'neighborhood' | 'district' | 'city'> | null | undefined): string | null {
  if (!b?.addressLine?.trim()) return null;
  return [b.addressLine.trim(), b.neighborhood ? `${b.neighborhood.trim()} Mah.` : null, [b.district, b.city].filter(Boolean).join(' / ')].filter(Boolean).join(', ');
}

/**
 * ETBİS kayıt formuna girilecek bilgiler (08 §4.3). Altyapı sağlayıcı adı ve sunucu yeri aydınlatma metniyle aynı
 * kaynaktan (HOSTING_* sabitleri) gelir. Değer uydurulmaz: işletmenin girmediği alan null döner.
 */
export function etbisRegistrationFacts(input: {
  tenant: Pick<TenantSettings, 'legalName' | 'taxNo' | 'mersisNo' | 'kepAddress' | 'email' | 'phone' | 'address' | 'legalEntityKind'>;
  storefrontUrl: string;
  paymentMethods: readonly PaymentMethod[] | null;
  /** İşletme adresi boşsa kullanılır (künye kuralı: `tenantImprintMissing`). */
  branchAddress?: string | null;
}): CopyableFact[] {
  const t = input.tenant;
  return [
    { label: 'Alan adı / internet adresi', value: input.storefrontUrl, hint: 'Vitrininizin (web sipariş sayfanızın) adresi.' },
    {
      label: 'E-ticaret altyapı sağlayıcısı',
      value: SITE_NAME,
      hint: `Altyapı sağlayıcı sorulduğunda ${SITE_NAME}'i belirtin; listede yoksa adını ve ${SITE_DOMAIN} adresini yazın.`,
    },
    {
      label: 'Veri tabanı / sunucu ülkesi',
      value: `Yurt dışı: ${HOSTING_LOCATION_TEXT} (${HOSTING_PROVIDER_NAME})`,
      hint: 'Müşterilerinize gösterilen aydınlatma metnindeki bilgiyle aynıdır.',
    },
    {
      label: 'Ödeme yöntemleri',
      value: input.paymentMethods ? etbisPaymentMethodsText(input.paymentMethods) : null,
      hint: 'Online ödeme alınmaz; müşteri teslimatta ya da kasada doğrudan size öder.',
    },
    { label: 'İşletme türü', value: t.legalEntityKind ? LEGAL_ENTITY_KIND_LABELS[t.legalEntityKind] : null },
    { label: t.legalEntityKind === 'tradesman' ? 'Ad-soyad' : 'Unvan', value: t.legalName },
    { label: 'Vergi / T.C. kimlik no', value: t.taxNo },
    ...(t.legalEntityKind === 'merchant' || t.mersisNo ? [{ label: 'MERSİS no', value: t.mersisNo }] : []),
    { label: 'KEP adresi', value: t.kepAddress },
    { label: 'E-posta', value: t.email },
    { label: 'Telefon', value: t.phone ? formatPhone(t.phone) : null },
    { label: 'Adres', value: t.address?.trim() || input.branchAddress || null },
  ];
}

/** Rehberin kayıt adımları (sade Türkçe). Kaydı işletme kendisi yapar; biz yapmayız. */
export const ETBIS_STEPS: readonly string[] = [
  'etbis.eticaret.gov.tr adresine e-Devlet ile giriş yapın.',
  'İnternet sitesi (alan adı) kaydını başlatın.',
  'Aşağıdaki bilgileri kopyalayıp formdaki karşılık gelen alanlara yapıştırın.',
  'Kaydı tamamlayınca ETBİS size sitenize koymanız için bir doğrulama kodu verir. Bu sayfanın en altındaki alana o kodu ya da içindeki "sitedogrulama" bağlantısını yapıştırın; vitrininizde "ETBİS\'e kayıtlıdır" bağlantısı görünür. Kodu vitrine biz eklemeyiz: yalnız doğrulama kimliğini saklar, bağlantıyı kendimiz üretiriz.',
  'Bilgileriniz (adres, ödeme yöntemi, alan adı) değişirse ETBİS kaydınızı da güncelleyin.',
];

/** Rehberin girişi: yükümlülük ve kimin yapacağı (sade Türkçe; 00 §9 "İşletme künyesi" madde 3). */
export const ETBIS_INTRO: readonly string[] = [
  'ETBİS, Ticaret Bakanlığının Elektronik Ticaret Bilgi Sistemi\'dir. İnternetten satış yapan her işletme faaliyete başlamadan önce buraya kaydolmak zorundadır.',
  'Yalnız telefonla ya da WhatsApp\'tan sipariş alırken bu kayıt gerekmiyordu. Web sipariş sayfanızdan (vitrininizden) sipariş aldığınız anda internetten satış yapmış olursunuz ve kayıt zorunlu hâle gelir.',
  'Satıcı sizsiniz; kaydın sahibi de sizsiniz. Kayıt e-Devlet şifrenizle birkaç dakikada yapılır ve ücretsizdir.',
];

/** Kaydı işletme adına yapmadığımızın açık beyanı (kırmızı çizgi; 08 §4.2). */
export const ETBIS_NOT_ON_YOUR_BEHALF =
  `ETBİS kaydını sizin adınıza ${SITE_NAME} yapmaz ve yapamaz. Kaydı işletme sahibi ya da yetkilisi kendi e-Devlet hesabıyla yapar. Bu sayfa yalnız formda sorulan bilgileri hazır verir.`;

export type EtbisInputResult =
  | { kind: 'empty' }
  | { kind: 'ok'; id: string; url: string }
  | { kind: 'invalid'; message: string };

/**
 * Panelde yapıştırılan ETBİS değerini çözer (08 §4.3). İşletme ETBİS'in verdiği HTML parçasını olduğu gibi
 * yapıştırabilir: metin ÇİZİLMEZ ve SUNUCUYA GÖNDERİLMEZ; içinden yalnız `sitedogrulama` bağlantısı aranır, bulunan
 * bağlantı ya da çıplak kimlik `parseEtbisVerification` ile doğrulanır. Sunucu aynı kuralı yeniden uygular.
 */
export function parseEtbisInput(text: string): EtbisInputResult {
  const value = text.trim();
  if (!value) return { kind: 'empty' };
  const candidate = parseEtbisVerification(value) ? value : findEtbisLink(value);
  const id = candidate ? parseEtbisVerification(candidate) : null;
  const url = etbisVerificationUrl(id);
  if (!id || !url) {
    return {
      kind: 'invalid',
      message: 'ETBİS doğrulama bağlantısı bulunamadı. ETBİS\'in verdiği koddaki “https://etbis.eticaret.gov.tr/sitedogrulama/…” bağlantısını ya da yalnız kimliği yapıştırın.',
    };
  }
  return { kind: 'ok', id, url };
}

/** Admin işletme detayındaki künye rozeti (00 §9 "İşletme künyesi" madde 2); KEP eksiği ayrı söylenir. */
export function imprintAdminBadge(missing: readonly string[], webLive: boolean, kepAddress: string | null): { label: string; variant: 'success' | 'warning' | 'danger' } {
  if (!missing.length) return tenantImprintWarnings({ kepAddress }).length ? { label: 'KEP eksik', variant: 'warning' } : { label: 'Tam', variant: 'success' };
  return webLive ? { label: 'Eksik (vitrin açık)', variant: 'danger' } : { label: 'Eksik', variant: 'warning' };
}
