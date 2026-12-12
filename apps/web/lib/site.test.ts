import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENT_VERSION } from '@siparis/core/enums';
import {
  DEMO_NOTICE,
  LEGAL_ENTITY_HEADING,
  LEGAL_ENTITY_NOT_APPLICABLE,
  LEGAL_NAV,
  LEGAL_TEXT_VERSION,
  SITE_NAME,
  SUPPORT_EMAIL,
  demoStoreSlug,
  isDemoBannerEnabled,
  isLeadFormEnabled,
  legalEntityContactRows,
  legalEntityRows,
  resolveLegalEntity,
} from './site';

const FULL_ENTITY = {
  title: 'Örnek Gıda - Ad Soyad',
  type: 'Şahıs şirketi',
  address: 'Örnek Mahallesi 1. Sokak No 1, Merkez / Yozgat',
  email: 'kunye@ornek.example',
  phone: '+903540000000',
  kep: 'ornek@hs01.kep.tr',
  taxOffice: 'Yozgat',
  taxNo: '1234567890',
};

describe('site sabitleri', () => {
  it('marka ve iletişim (00 §12a madde 9)', () => {
    expect(SITE_NAME).toBe('Yemek Gelsin');
    expect(SUPPORT_EMAIL).toBe('destek@yemekgelsin.net');
  });

  it('demo uyarısı yalnız kendi derleme bayrağıyla (NEXT_PUBLIC_DEMO_BANNER=1) görünür; varsayılan kapalı (00 §12a madde 10)', () => {
    expect(isDemoBannerEnabled('1')).toBe(true);
    expect(isDemoBannerEnabled('true')).toBe(true);
    expect(isDemoBannerEnabled(undefined)).toBe(false);
    expect(isDemoBannerEnabled('')).toBe(false);
    expect(isDemoBannerEnabled('0')).toBe(false);
    // Eski dağıtım değişkeni (NEXT_PUBLIC_DEPLOY_ENV=dev) uyarıyı artık açmaz
    expect(isDemoBannerEnabled('dev')).toBe(false);
    // Test ortamında derleme değişkeni tanımsız: uyarı çizilmez
    expect(isDemoBannerEnabled()).toBe(false);
    expect(DEMO_NOTICE.body).toMatch(/Gerçek adres ve telefon girmeyin/);
  });

  it('demo vitrin bağlantısı: tanımsızsa yerel demo işletmesi, boşsa (canlı ortam) yok', () => {
    expect(demoStoreSlug(undefined)).toBe('bozok-pide');
    expect(demoStoreSlug('')).toBeNull();
    expect(demoStoreSlug('  ')).toBeNull();
    expect(demoStoreSlug('camlik-doner')).toBe('camlik-doner');
    expect(demoStoreSlug('../admin')).toBeNull();
  });

  it('lead formu varsayılan açık (canlı ortam); operatör 0 ile derlerse (NEXT_PUBLIC_LEAD_FORM=0) kapalı', () => {
    expect(isLeadFormEnabled(undefined)).toBe(true);
    expect(isLeadFormEnabled('')).toBe(true);
    expect(isLeadFormEnabled('1')).toBe(true);
    expect(isLeadFormEnabled('0')).toBe(false);
    expect(isLeadFormEnabled('false')).toBe(false);
    expect(isLeadFormEnabled(' FALSE ')).toBe(false);
    // Test ortamında derleme değişkeni tanımsız: form açık
    expect(isLeadFormEnabled()).toBe(true);
  });
});

describe('künye yapılandırması (6563 m.3; 08 §4.7)', () => {
  it('bütün zorunlu alanlar doluysa künye yayına hazırdır', () => {
    const entity = resolveLegalEntity(FULL_ENTITY);
    expect(entity.missing).toEqual([]);
    expect(entity.isConfigured).toBe(true);
    expect(entity.title).toBe(FULL_ENTITY.title);
    expect(entity.taxNo).toBe(FULL_ENTITY.taxNo);
  });

  it('eksik zorunlu alan için yer tutucu metin değil, eksik ortam değişkeninin adı gösterilir', () => {
    const entity = resolveLegalEntity({ ...FULL_ENTITY, title: undefined, address: '   ' });
    expect(entity.isConfigured).toBe(false);
    expect(entity.missing).toEqual(['LEGAL_ENTITY_NAME', 'LEGAL_ENTITY_ADDRESS']);
    expect(entity.title).toBe('Eksik yapılandırma: LEGAL_ENTITY_NAME');
    // Köşeli parantezli yer tutucu bir daha kodda yok (denetim B1): canlıda "[Açık adres]" basılamaz
    expect(entity.address).not.toMatch(/[[\]]/);
  });

  it('KEP her türde zorunludur (08 §4.7; 00 §12a madde 11 hukuki araştırması)', () => {
    const entity = resolveLegalEntity({ ...FULL_ENTITY, kep: undefined });
    expect(entity.isConfigured).toBe(false);
    expect(entity.missing).toEqual(['LEGAL_ENTITY_KEP']);
    expect(entity.kep).toBe('Eksik yapılandırma: LEGAL_ENTITY_KEP');
    expect(resolveLegalEntity({ ...FULL_ENTITY, type: 'Anonim şirket', mersis: '0123456789012345', kep: '' }).missing).toEqual([
      'LEGAL_ENTITY_KEP',
    ]);
  });

  it('tacirde MERSİS zorunludur, esnaf/şahısta isteğe bağlıdır', () => {
    const merchant = resolveLegalEntity({ ...FULL_ENTITY, type: 'Limited şirket' });
    expect(merchant.kind).toBe('merchant');
    expect(merchant.missing).toEqual(['LEGAL_ENTITY_MERSIS']);
    expect(resolveLegalEntity({ ...FULL_ENTITY, type: 'Limited şirket', mersis: '0123456789012345' }).isConfigured).toBe(true);
    const tradesman = resolveLegalEntity(FULL_ENTITY);
    expect(tradesman.kind).toBe('tradesman');
    expect(tradesman.isConfigured).toBe(true);
    expect(tradesman.mersis).toBe(LEGAL_ENTITY_NOT_APPLICABLE);
  });

  it('e-posta boşsa marka adresine düşer, isteğe bağlı alanlar "Yok" olur', () => {
    const entity = resolveLegalEntity({ ...FULL_ENTITY, email: undefined });
    expect(entity.email).toBe(SUPPORT_EMAIL);
    expect(entity.missing).toEqual([]);
    expect(entity.mersis).toBe(LEGAL_ENTITY_NOT_APPLICABLE);
    expect(entity.chamber).toBe(LEGAL_ENTITY_NOT_APPLICABLE);
  });

  it('isteğe bağlı alan doluysa olduğu gibi yazılır', () => {
    const entity = resolveLegalEntity({ ...FULL_ENTITY, mersis: '0123456789012345', chamber: 'Yozgat Esnaf Odası' });
    expect(entity.mersis).toBe('0123456789012345');
    expect(entity.chamber).toBe('Yozgat Esnaf Odası');
  });

  it('künye satırları 6563 m.3 alanlarının hepsini "İletişim" sırasıyla taşır: esnaf/şahıs', () => {
    expect(LEGAL_ENTITY_HEADING).toBe('İletişim');
    const rows = legalEntityRows(resolveLegalEntity(FULL_ENTITY));
    expect(rows.map((r) => r.label)).toEqual([
      'E-posta',
      'Telefon',
      'KEP adresi',
      'Ad-soyad',
      'Vergi / T.C. kimlik no',
      'Vergi dairesi',
      'MERSİS no',
      'Adres',
      'İşletme türü',
      'Meslek odası',
    ]);
    expect(rows.every((r) => r.value.length > 0)).toBe(true);
  });

  it('künye satırları: tacirde unvan ve MERSİS önce gelir', () => {
    const rows = legalEntityRows(resolveLegalEntity({ ...FULL_ENTITY, type: 'Limited şirket', mersis: '0123456789012345' }));
    expect(rows.map((r) => r.label)).toEqual([
      'E-posta',
      'Telefon',
      'KEP adresi',
      'Unvan',
      'MERSİS no',
      'Vergi / T.C. kimlik no',
      'Vergi dairesi',
      'Adres',
      'İşletme türü',
      'Meslek odası',
    ]);
  });

  it('"İletişim" özeti: e-posta, telefon, KEP, unvan/ad-soyad, MERSİS/VKN, adres', () => {
    expect(legalEntityContactRows(resolveLegalEntity(FULL_ENTITY)).map((r) => r.label)).toEqual([
      'E-posta',
      'Telefon',
      'KEP adresi',
      'Ad-soyad',
      'Vergi / T.C. kimlik no',
      'Adres',
    ]);
    const merchant = legalEntityContactRows(resolveLegalEntity({ ...FULL_ENTITY, type: 'A.Ş.', mersis: '0123456789012345' }));
    expect(merchant.map((r) => r.label)).toEqual(['E-posta', 'Telefon', 'KEP adresi', 'Unvan', 'MERSİS no', 'Adres']);
    expect(merchant.find((r) => r.label === 'MERSİS no')?.value).toBe('0123456789012345');
  });
});

describe('yasal metin sürümü (08 §7.5)', () => {
  it('ekranda gösterilen sürüm, kabul kaydına yazılan sürümle aynıdır (denetim H19)', () => {
    expect(LEGAL_TEXT_VERSION.version).toBe(LEGAL_DOCUMENT_VERSION);
  });

  it('taslak bayrağı sürümden türetilir', () => {
    expect(LEGAL_TEXT_VERSION.isDraft).toBe(/taslak|draft/i.test(LEGAL_DOCUMENT_VERSION));
  });

  it('DPA, alt işleyen listesi ve işlem rehberi yasal menüde yayımlanır (08 §2.2 madde 5, §4.7)', () => {
    const paths = LEGAL_NAV.map((item) => item.href);
    expect(paths).toContain('/yasal/dpa');
    expect(paths).toContain('/yasal/alt-isleyenler');
    expect(paths).toContain('/yasal/islem-rehberi');
    expect(LEGAL_NAV.find((item) => item.href === '/kunye')?.label).toBe('İletişim ve künye');
  });

  // Kabul kayıtları (`legal_acceptances.version`) eski sürüm anahtarlarına bağlıdır: o sürümün metninin neyi
  // söylediği ancak özetiyle kanıtlanır. Sürüm yükseltirken eski özet silinmez, yenisi iki yere birlikte eklenir.
  it('içerik özetleri: eski anahtarlar silinmez, check-legal.ts ve legal-gate.ts aynı tabloyu taşır', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const pinned = (path: string, name: string): Record<string, string> => {
      const src = readFileSync(join(root, path), 'utf8');
      const block = new RegExp(`const ${name}: (?:Readonly<)?Record<string, string>>? = \\{([\\s\\S]*?)\\};`).exec(src);
      expect(block, `${path} içinde ${name} bulunamadı`).toBeTruthy();
      return Object.fromEntries([...block![1]!.matchAll(/'([^']+)':\s*'([0-9a-f]{64})'/g)].map((m) => [m[1], m[2]]));
    };
    const script = pinned('scripts/check-legal.ts', 'PINNED_TEXT_DIGEST');
    const gate = pinned('apps/api/src/services/orders/legal-gate.ts', 'LEGAL_TEXT_DIGESTS');
    expect(gate).toEqual(script);
    expect(Object.keys(script)).toContain('2026-09-28-taslak');
    expect(Object.keys(script)).toContain(LEGAL_DOCUMENT_VERSION);
  });

  // Altbilgideki her yasal bağlantının sayfası gerçekten olmalı: olmayan sayfaya giden bağlantı, yayımlanmamış
  // bir yasal metni yayımlanmış gibi göstermektir (scripts/check-legal.ts aynı kapıyı dağıtımda kurar).
  it('her yasal bağlantının karşılığı bir sayfa dosyasıdır', () => {
    const marketing = fileURLToPath(new URL('../app/(marketing)/', import.meta.url));
    const missing = LEGAL_NAV.filter((item) => !existsSync(join(marketing, `${item.href}/page.tsx`))).map((item) => item.href);
    expect(missing).toEqual([]);
  });
});
