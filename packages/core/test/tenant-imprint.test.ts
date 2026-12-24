// İşletme künyesi kuralları (00 §9 "İşletme künyesi"; 08 §4.3, §4.7): Zod 4 biçim doğrulamaları, künye tamlığı
// (Kapı 1 ölçütü) ve ETBİS doğrulama kimliğinin enjeksiyona kapalı olması.

import { describe, expect, it } from 'vitest';
import {
  codeOfConductUrlSchema,
  etbisVerificationSchema,
  foodRegistrationNoSchema,
  kepAddressSchema,
  mersisNoSchema,
  taxNoSchema,
  tenantPatchSchema,
} from '../src/settings/contracts';
import {
  etbisVerificationUrl,
  findEtbisLink,
  isSafeHttpsUrl,
  parseEtbisVerification,
  tenantImprintMissing,
  tenantImprintWarnings,
  type TenantImprintFields,
} from '../src/settings/imprint';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } }, v: unknown) => schema.safeParse(v);

describe('Zod doğrulamaları', () => {
  it('MERSİS: tam 16 hane, boşluklar atılır', () => {
    expect(ok(mersisNoSchema, '0123 4567 8901 2345').data).toBe('0123456789012345');
    for (const bad of ['', '123456789012345', '12345678901234567', '012345678901234A', '0123-4567-8901-2345']) {
      expect(ok(mersisNoSchema, bad).success, bad).toBe(false);
    }
  });

  it('VKN 10 hane, TCKN 11 hane (sıfırla başlamaz)', () => {
    expect(ok(taxNoSchema, '1234567890').success).toBe(true);
    expect(ok(taxNoSchema, '123 456 789 01').data).toBe('12345678901');
    for (const bad of ['123456789', '123456789012', '01234567890', 'abcdefghij']) expect(ok(taxNoSchema, bad).success, bad).toBe(false);
  });

  it('KEP: …kep.tr alan adı, küçük harfe çevrilir', () => {
    expect(ok(kepAddressSchema, ' Ad.Soyad@HS01.KEP.TR ').data).toBe('ad.soyad@hs01.kep.tr');
    expect(ok(kepAddressSchema, 'firma@kep.tr').success).toBe(true);
    for (const bad of ['ad@gmail.com', 'ad@kep.tr.evil.com', 'ad@evilkep.tr', '<x>@hs01.kep.tr', 'ad soyad@hs01.kep.tr', '@hs01.kep.tr', 'ad@hs01.kep.tr"']) {
      expect(ok(kepAddressSchema, bad).success, bad).toBe(false);
    }
  });

  it('davranış kuralları bağlantısı yalnız https', () => {
    expect(ok(codeOfConductUrlSchema, 'https://www.tobb.org.tr/kurallar').success).toBe(true);
    for (const bad of ['http://x.com', 'javascript:alert(1)', 'data:text/html,x', 'https://x.com/"><script>', 'https://u:p@x.com', '//x.com']) {
      expect(ok(codeOfConductUrlSchema, bad).success, bad).toBe(false);
    }
    expect(isSafeHttpsUrl('https://x.com/a b')).toBe(false);
  });

  it('gıda kayıt no: harf, rakam, tire, nokta, eğik çizgi', () => {
    expect(ok(foodRegistrationNoSchema, 'TR-66-K-000123').success).toBe(true);
    expect(ok(foodRegistrationNoSchema, '<b>').success).toBe(false);
  });

  it('PATCH şeması: işletme türü yalnız merchant/tradesman; bilinmeyen alan reddedilir', () => {
    expect(tenantPatchSchema.safeParse({ legalEntityKind: 'merchant' }).success).toBe(true);
    expect(tenantPatchSchema.safeParse({ legalEntityKind: 'ltd' }).success).toBe(false);
    expect(tenantPatchSchema.safeParse({ etbisHtml: '<script>' }).success).toBe(false);
    expect(tenantPatchSchema.safeParse({ email: 'gecersiz' }).success).toBe(false);
  });
});

describe('ETBİS doğrulama kimliği (XSS kapalı)', () => {
  it('çıplak kimlik ve izinli sunuculardaki doğrulama bağlantısı kabul edilir', () => {
    expect(parseEtbisVerification('ABC123DEF456')).toBe('ABC123DEF456');
    expect(parseEtbisVerification('https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456')).toBe('ABC123DEF456');
    expect(parseEtbisVerification('https://www.etbis.gov.tr/sitedogrulama/ABC123DEF456/')).toBe('ABC123DEF456');
    expect(ok(etbisVerificationSchema, ' https://etbis.eticaret.gov.tr/sitedogrulama/XYZ98765 ').data).toBe('XYZ98765');
  });

  it('script, HTML, javascript:, data:, http, benzer alan adı, sorgu/parça/port/kullanıcı adı reddedilir', () => {
    const bad = [
      '<script>alert(1)</script>',
      '<a href="https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456">x</a>',
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)//ABC123',
      'data:text/html;base64,PHNjcmlwdD4=',
      'http://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr.evil.com/sitedogrulama/ABC123DEF456',
      'https://evil-etbis.gov.tr/sitedogrulama/ABC123DEF456',
      'https://sub.etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456?q=1',
      'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456#x',
      'https://a:b@etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr:444/sitedogrulama/ABC123DEF456',
      'https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456/../../x',
      'https://etbis.eticaret.gov.tr/sitedogrulama/ABC%3Cscript%3E',
      'ABC12"><svg onload=alert(1)>',
      'ABC1',
      'A'.repeat(41),
      '',
    ];
    for (const v of bad) {
      expect(parseEtbisVerification(v), v).toBeNull();
      expect(ok(etbisVerificationSchema, v).success, v).toBe(false);
    }
  });

  it('vitrin bağlantısı kimlikten bizim sunucu adımızla üretilir; geçersiz kimlikte null', () => {
    expect(etbisVerificationUrl('ABC123DEF456')).toBe('https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456');
    expect(etbisVerificationUrl('"><script>')).toBeNull();
    expect(etbisVerificationUrl(null)).toBeNull();
  });

  it('yapıştırılan HTML parçasında yalnız doğrulama bağlantısı bulunur', () => {
    const html =
      '<div id="ETBIS"><div id="123"><a href="https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456" target="_blank"><img src="data:image/png;base64,x" onerror="alert(1)"></a></div></div>';
    expect(findEtbisLink(html)).toBe('https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456');
    expect(findEtbisLink('<a href="https://evil.com/sitedogrulama/ABC123DEF456">')).toBeNull();
    expect(findEtbisLink('<a href="javascript:alert(1)">')).toBeNull();
  });
});

describe('künye tamlığı (Kapı 1 ölçütü)', () => {
  const full: TenantImprintFields = {
    legalEntityKind: 'merchant',
    legalName: 'A Gıda Ltd. Şti.',
    taxNo: '1234567890',
    phone: '+903542120000',
    email: 'a@b.test',
    address: 'Lise Cd. 1',
    mersisNo: '0123456789012345',
    professionalChamber: 'Yozgat TSO',
  };

  it('tam künye boş liste döner', () => {
    expect(tenantImprintMissing(full)).toEqual([]);
  });

  it('tacirde MERSİS zorunlu, esnafta değil', () => {
    expect(tenantImprintMissing({ ...full, mersisNo: null })).toEqual(['MERSİS no']);
    expect(tenantImprintMissing({ ...full, legalEntityKind: 'tradesman', mersisNo: null })).toEqual([]);
  });

  it('tür seçilmemişse ve zorunlu alanlar boşsa hepsi listelenir', () => {
    const empty: TenantImprintFields = {
      legalEntityKind: null,
      legalName: null,
      taxNo: null,
      phone: null,
      email: null,
      address: null,
      mersisNo: null,
      professionalChamber: null,
    };
    expect(tenantImprintMissing(empty)).toEqual([
      'İşletme türü (tacir ya da esnaf)',
      'Unvan ya da ad-soyad',
      'VKN/TCKN',
      'Telefon',
      'E-posta',
      'Meslek odası',
      'Adres',
    ]);
  });

  it('KEP eksiği yayını durdurmaz, ayrı uyarıdır', () => {
    expect(tenantImprintWarnings({ kepAddress: ' ' })).toEqual([expect.stringMatching(/KEP.*yasal olarak zorunludur.*yayını durdurmaz/)]);
    expect(tenantImprintWarnings({ kepAddress: 'a@hs01.kep.tr' })).toEqual([]);
  });

  it('künye adresi yoksa şube adresi yeter; boşluk dolu sayılmaz', () => {
    expect(tenantImprintMissing({ ...full, address: null }, 'Şube Cd. 2')).toEqual([]);
    expect(tenantImprintMissing({ ...full, address: '  ', email: ' ' })).toEqual(['E-posta', 'Adres']);
    expect(tenantImprintMissing({ ...full, legalEntityKind: 'tradesman', legalName: null })).toEqual(['Ad-soyad']);
  });
});
