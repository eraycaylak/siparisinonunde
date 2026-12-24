// Panel künye uyarısı ve ETBİS rehberi verisi (00 §9 "İşletme künyesi" madde 2–3; 08 §4.3).

import { describe, expect, it } from 'vitest';
import type { TenantSettings } from '@siparis/core/settings/contracts';
import { HOSTING_LOCATION_TEXT, HOSTING_PROVIDER_NAME, buildStoreLegalDocument } from '@/components/storefront/legal/store-legal';
import {
  branchImprintAddress,
  ETBIS_INTRO,
  ETBIS_NOT_ON_YOUR_BEHALF,
  etbisPaymentMethodsText,
  etbisRegistrationFacts,
  imprintAdminBadge,
  imprintAlertModel,
  parseEtbisInput,
} from './imprint-panel';

const tenant = (over: Partial<TenantSettings> = {}) =>
  ({
    legalEntityKind: 'merchant',
    legalName: 'Bozok Gıda Ltd. Şti.',
    taxNo: '1234567890',
    mersisNo: '0123456789012345',
    kepAddress: 'bozok@hs01.kep.tr',
    email: 'iletisim@bozok.test',
    phone: '+903542120000',
    address: 'Lise Cd. 12, Yozgat',
    ...over,
  }) as TenantSettings;

const KEP = 'a@hs01.kep.tr';

describe('imprintAlertModel', () => {
  it('künye tamsa uyarı yok', () => {
    expect(imprintAlertModel({ imprintMissing: [], kepAddress: KEP, webLiveAt: '2026-12-01T10:00:00.000Z' })).toBeNull();
  });
  it('yalnız KEP eksikse sarı uyarı; yayını durdurduğu söylenmez', () => {
    const m = imprintAlertModel({ imprintMissing: [], kepAddress: null, webLiveAt: null })!;
    expect(m).toMatchObject({ variant: 'warning', title: 'KEP adresi eksik' });
    expect(m.message).toContain('yasal olarak zorunludur');
    expect(m.message).not.toContain('yayına alınmaz');
  });
  it('vitrin açıkken kırmızı; sipariş kesilmediğini söyler', () => {
    const m = imprintAlertModel({ imprintMissing: ['E-posta', 'Meslek odası'], kepAddress: null, webLiveAt: '2026-12-01T10:00:00.000Z' })!;
    expect(m.variant).toBe('danger');
    expect(m.message).toContain('E-posta, Meslek odası');
    expect(m.message).toContain('alınmaya devam ediyor');
  });
  it('vitrin açılmamışken sarı; yayına alınmaz', () => {
    const m = imprintAlertModel({ imprintMissing: ['Meslek odası'], kepAddress: KEP, webLiveAt: null })!;
    expect(m.variant).toBe('warning');
    expect(m.message).toContain('yayına alınmaz');
  });
});

describe('ETBİS rehberi', () => {
  it('kaydı işletme adına yapmadığımız açıkça yazılı; web siparişinde zorunlu olduğu anlatılır', () => {
    expect(ETBIS_NOT_ON_YOUR_BEHALF).toContain('sizin adınıza Yemek Gelsin yapmaz');
    expect(ETBIS_INTRO.join(' ')).toContain('zorunlu');
    expect(ETBIS_INTRO.join(' ')).toContain('Web sipariş sayfanızdan');
  });

  it('kopyalanacak bilgiler: altyapı sağlayıcı "Yemek Gelsin", sunucu ülkesi aydınlatma metniyle aynı, ödeme yöntemleri', () => {
    const facts = etbisRegistrationFacts({
      tenant: tenant(),
      storefrontUrl: 'https://bozok.yemekgelsin.net',
      paymentMethods: ['cash_on_delivery', 'card_on_delivery', 'online_card'],
    });
    const by = (label: string) => facts.find((f) => f.label === label)!.value;
    expect(by('Alan adı / internet adresi')).toBe('https://bozok.yemekgelsin.net');
    expect(by('E-ticaret altyapı sağlayıcısı')).toBe('Yemek Gelsin');
    expect(by('Veri tabanı / sunucu ülkesi')).toContain(HOSTING_LOCATION_TEXT);
    expect(by('Veri tabanı / sunucu ülkesi')).toContain(HOSTING_PROVIDER_NAME);
    expect(by('Ödeme yöntemleri')).toBe('Kapıda nakit, Kapıda kredi/banka kartı');
    expect(by('MERSİS no')).toBe('0123456789012345');
    expect(by('KEP adresi')).toBe('bozok@hs01.kep.tr');
    expect(by('Telefon')).toBe('0 (354) 212 00 00');
    // Aydınlatma metni de aynı barındırma ifadesini kullanır (tek kaynak)
    const store = {
      tenant: { name: 'B', slug: 'b', brandColor: null, logoUrl: null, coverUrl: null, phone: null },
      branch: { id: 'x', name: 'M', address: null, orderingState: 'open', nextOpenAt: null, acceptsDelivery: false, acceptsPickup: true, paymentMethods: [], mealCardBrands: [], prepMinutes: 20, busyExtraMinutes: 0, phone: null },
      orderingEnabled: true,
      live: true,
      zones: [],
      categories: [],
      legal: { legalName: null, taxNo: null, taxOffice: null, address: null, phone: null, email: null },
    } as never;
    expect(JSON.stringify(buildStoreLegalDocument('aydinlatma', store))).toContain(HOSTING_LOCATION_TEXT);
  });

  it('değer uydurulmaz: boş alan null; esnafta MERSİS satırı yok, ad-soyad etiketi', () => {
    const facts = etbisRegistrationFacts({
      tenant: tenant({ legalEntityKind: 'tradesman', mersisNo: null, kepAddress: null }),
      storefrontUrl: 'https://x',
      paymentMethods: null,
    });
    expect(facts.find((f) => f.label === 'KEP adresi')!.value).toBeNull();
    expect(facts.find((f) => f.label === 'Ödeme yöntemleri')!.value).toBeNull();
    expect(facts.some((f) => f.label === 'MERSİS no')).toBe(false);
    expect(facts.some((f) => f.label === 'Ad-soyad')).toBe(true);
  });

  it('online kart ödeme yöntemi listelenmez', () => {
    expect(etbisPaymentMethodsText(['online_card'])).toBeNull();
  });
});

describe('parseEtbisInput (yapıştırılan HTML çizilmez, yalnız kimlik çıkar)', () => {
  it('ETBİS HTML parçasından kimlik', () => {
    const r = parseEtbisInput('<div><a href="https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456" target="_blank"><img src="x"></a></div>');
    expect(r).toEqual({ kind: 'ok', id: 'ABC123DEF456', url: 'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456' });
  });
  it('bağlantı ve çıplak kimlik', () => {
    expect(parseEtbisInput('https://etbis.gov.tr/sitedogrulama/XYZ987654')).toMatchObject({ kind: 'ok', id: 'XYZ987654' });
    expect(parseEtbisInput('  XYZ987654  ')).toMatchObject({ kind: 'ok', id: 'XYZ987654' });
  });
  it('boş ve kötü girdiler', () => {
    expect(parseEtbisInput('  ')).toEqual({ kind: 'empty' });
    for (const bad of ['<script>alert(1)</script>', 'javascript:alert(1)', '<a href="https://evil.com/sitedogrulama/ABC123DEF456">', 'http://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456']) {
      expect(parseEtbisInput(bad).kind, bad).toBe('invalid');
    }
  });
});

describe('imprintAdminBadge', () => {
  it('tam / eksik / eksik ve vitrin açık', () => {
    expect(imprintAdminBadge([], true, KEP)).toEqual({ label: 'Tam', variant: 'success' });
    expect(imprintAdminBadge([], true, null)).toEqual({ label: 'KEP eksik', variant: 'warning' });
    expect(imprintAdminBadge(['Meslek odası'], false, KEP).variant).toBe('warning');
    expect(imprintAdminBadge(['Meslek odası'], true, KEP)).toEqual({ label: 'Eksik (vitrin açık)', variant: 'danger' });
  });
});

describe('ETBİS rehberinde adres (künye kuralı: işletme adresi boşsa şube adresi)', () => {
  const branch = { addressLine: ' Çapanoğlu Cad. 12/A ', neighborhood: 'Aşağı Nohutlu', district: 'Merkez', city: 'Yozgat' };
  const row = (address: string | null, branchAddress: string | null) =>
    etbisRegistrationFacts({ tenant: tenant({ address }), storefrontUrl: 'https://x.test', paymentMethods: null, branchAddress }).find((f) => f.label === 'Adres')!.value;

  it('işletme adresi boşsa şube adresi yazılır; doluysa işletme adresi kalır', () => {
    const fromBranch = 'Çapanoğlu Cad. 12/A, Aşağı Nohutlu Mah., Merkez / Yozgat';
    expect(row(null, branchImprintAddress(branch))).toBe(fromBranch);
    expect(row('  ', branchImprintAddress(branch))).toBe(fromBranch);
    expect(row('Lise Cd. 12, Yozgat', branchImprintAddress(branch))).toBe('Lise Cd. 12, Yozgat');
  });

  it('şubenin açık adresi de yoksa ilçe/il adres gibi gösterilmez', () => {
    expect(branchImprintAddress({ ...branch, addressLine: null })).toBeNull();
    expect(row(null, null)).toBeNull();
  });
});
