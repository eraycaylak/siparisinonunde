// İşletme bilgileri formu: künye alanlarının PATCH gövdesi (00 §9 "İşletme künyesi").

import { describe, expect, it } from 'vitest';
import type { TenantSettings } from '@siparis/core/settings/contracts';
import { businessFormFromTenant, businessFormPatch, imprintFieldLabels } from './business-form-model';

const t = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Bozok Pide',
  slug: 'bozok-pide',
  legalName: null,
  taxNo: null,
  taxOffice: null,
  phone: null,
  email: null,
  address: null,
  legalEntityKind: null,
  mersisNo: null,
  kepAddress: null,
  professionalChamber: null,
  codeOfConductUrl: null,
  etbisVerificationId: 'ABC123DEF456',
  foodRegistrationNo: null,
  brandColor: null,
  logoUrl: null,
  coverUrl: null,
  marketplaceCommissionBp: 2500,
  imprintMissing: ['KEP adresi'],
} as unknown as TenantSettings;

describe('businessFormPatch', () => {
  it('değişmeyen form boş gövde üretir', () => {
    expect(businessFormPatch(businessFormFromTenant(t), t)).toEqual({});
  });

  it('künye alanları: numaralarda boşluk atılır, KEP küçük harf, boş alan null; ETBİS formdan gönderilmez', () => {
    const f = {
      ...businessFormFromTenant(t),
      legalEntityKind: 'merchant' as const,
      mersisNo: '0123 4567 8901 2345',
      taxNo: '123 456 7890',
      kepAddress: ' Bozok@HS01.KEP.TR ',
      professionalChamber: ' Yozgat TSO ',
      codeOfConductUrl: '',
      foodRegistrationNo: 'TR-66-K-1',
    };
    expect(businessFormPatch(f, t)).toEqual({
      legalEntityKind: 'merchant',
      mersisNo: '0123456789012345',
      taxNo: '1234567890',
      kepAddress: 'bozok@hs01.kep.tr',
      professionalChamber: 'Yozgat TSO',
      foodRegistrationNo: 'TR-66-K-1',
    });
  });
});

describe('imprintFieldLabels', () => {
  it('tacirde Unvan + MERSİS zorunlu, esnafta Ad-soyad', () => {
    expect(imprintFieldLabels('merchant')).toEqual({ name: 'Unvan', mersisRequired: true });
    expect(imprintFieldLabels('tradesman')).toEqual({ name: 'Ad-soyad', mersisRequired: false });
    expect(imprintFieldLabels(null).name).toBe('Unvan ya da ad-soyad');
  });
});
