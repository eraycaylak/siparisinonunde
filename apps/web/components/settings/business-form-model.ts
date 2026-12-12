// İşletme bilgileri formunun durumu ve PATCH gövdesi (04 §7.2, P-26; künye 00 §9 "İşletme künyesi").
// Saf mantık: bileşen ve birim testi aynı fonksiyonları kullanır. Biçim doğrulaması sunucuda (Zod 4,
// `tenantPatchSchema`); burada yalnız değişen alanlar gönderilir ve boş alan null olur.

import type { LegalEntityKind } from '@siparis/core/enums';
import type { TenantPatch, TenantSettings } from '@siparis/core/settings/contracts';
import { commissionRateInput, parseCommissionRate } from './commission-rate';

export interface BusinessFormState {
  name: string;
  phone: string;
  email: string;
  legalEntityKind: LegalEntityKind | null;
  legalName: string;
  taxNo: string;
  taxOffice: string;
  mersisNo: string;
  address: string;
  kepAddress: string;
  professionalChamber: string;
  codeOfConductUrl: string;
  foodRegistrationNo: string;
  brandColor: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  slug: string;
  commissionPct: string;
}

export function businessFormFromTenant(t: TenantSettings): BusinessFormState {
  return {
    name: t.name,
    phone: t.phone ? t.phone.replace(/^\+90/, '0') : '',
    email: t.email ?? '',
    legalEntityKind: t.legalEntityKind ?? null,
    legalName: t.legalName ?? '',
    taxNo: t.taxNo ?? '',
    taxOffice: t.taxOffice ?? '',
    mersisNo: t.mersisNo ?? '',
    address: t.address ?? '',
    kepAddress: t.kepAddress ?? '',
    professionalChamber: t.professionalChamber ?? '',
    codeOfConductUrl: t.codeOfConductUrl ?? '',
    foodRegistrationNo: t.foodRegistrationNo ?? '',
    brandColor: t.brandColor,
    logoUrl: t.logoUrl,
    coverUrl: t.coverUrl,
    slug: t.slug,
    commissionPct: commissionRateInput(t.marketplaceCommissionBp),
  };
}

const nullIfEmpty = (s: string) => (s.trim() === '' ? null : s.trim());
const digits = (s: string) => s.replace(/\s/g, '');

type TextKey = 'legalName' | 'taxOffice' | 'address' | 'professionalChamber' | 'codeOfConductUrl' | 'foodRegistrationNo';

/** Yalnız değişen alanlar. Numaralarda boşluk atılır; KEP küçük harfe çevrilir (sunucu da aynısını yapar). */
export function businessFormPatch(f: BusinessFormState, t: TenantSettings): TenantPatch {
  const patch: TenantPatch = {};
  const str = (k: TextKey) => {
    const n = nullIfEmpty(f[k]);
    if (n !== (t[k] ?? null)) patch[k] = n;
  };
  if (f.name.trim() !== t.name) patch.name = f.name.trim();
  const phone = nullIfEmpty(f.phone);
  if (phone !== (t.phone ? t.phone.replace(/^\+90/, '0') : null)) patch.phone = phone;
  const email = nullIfEmpty(f.email);
  if (email !== (t.email ?? null)) patch.email = email;
  if ((f.legalEntityKind ?? null) !== (t.legalEntityKind ?? null)) patch.legalEntityKind = f.legalEntityKind;
  (['legalName', 'taxOffice', 'address', 'professionalChamber', 'codeOfConductUrl', 'foodRegistrationNo'] as const).forEach(str);
  const taxNo = nullIfEmpty(digits(f.taxNo));
  if (taxNo !== (t.taxNo ?? null)) patch.taxNo = taxNo;
  const mersisNo = nullIfEmpty(digits(f.mersisNo));
  if (mersisNo !== (t.mersisNo ?? null)) patch.mersisNo = mersisNo;
  const kep = nullIfEmpty(f.kepAddress)?.toLocaleLowerCase('en-US') ?? null;
  if (kep !== (t.kepAddress ?? null)) patch.kepAddress = kep;
  if ((f.brandColor ?? null) !== (t.brandColor ?? null)) patch.brandColor = f.brandColor;
  if (f.logoUrl !== t.logoUrl) patch.logoUrl = f.logoUrl;
  if (f.coverUrl !== t.coverUrl) patch.coverUrl = f.coverUrl;
  if (f.slug.trim().toLowerCase() !== t.slug) patch.slug = f.slug.trim().toLowerCase();
  const rate = parseCommissionRate(f.commissionPct);
  if (rate.kind !== 'invalid' && rate.bp !== t.marketplaceCommissionBp) patch.marketplaceCommissionBp = rate.bp;
  return patch;
}

/** Künye alanlarının türe göre etiketleri (tacir: unvan + MERSİS zorunlu; esnaf: ad-soyad, MERSİS isteğe bağlı). */
export function imprintFieldLabels(kind: LegalEntityKind | null): { name: string; mersisRequired: boolean } {
  if (kind === 'merchant') return { name: 'Unvan', mersisRequired: true };
  if (kind === 'tradesman') return { name: 'Ad-soyad', mersisRequired: false };
  return { name: 'Unvan ya da ad-soyad', mersisRequired: false };
}
