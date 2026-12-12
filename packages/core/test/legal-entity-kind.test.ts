// Platform künyesinin türü (6563 m.3; 08 §4.7): tacirde unvan + MERSİS, esnaf/şahısta ad-soyad + VKN zorunludur.
// Web künyesi ve API'nin sipariş kapısı aynı fonksiyonu kullanır; burada tek tek sınanır.

import { describe, expect, it } from 'vitest';
import { LEGAL_ENTITY_KINDS, legalEntityKindOf } from '../src/enums';

describe('legalEntityKindOf', () => {
  it('ticaret siciline kayıtlı türler tacirdir', () => {
    for (const type of [
      'Şahıs şirketi (tacir)',
      'Gerçek kişi tacir',
      'Ticaret siciline kayıtlı şahıs işletmesi',
      'Limited şirket',
      'Ltd. Şti.',
      'ÖRNEK YAZILIM LTD ŞTİ',
      'Anonim şirket',
      'ÖRNEK A.Ş.',
      'Örnek A.Ş',
      'XYZ Gıda AŞ',
      'Örnek Yazılım AŞ',
      'ÖRNEK A. Ş.',
      'Örnek A Ş',
      'Örnek AŞ, İstanbul',
      'Kollektif şirket',
      'Kooperatif',
    ]) {
      expect(legalEntityKindOf(type), type).toBe('merchant');
    }
  });

  it('esnaf, şahıs ve tanınmayan türler esnaf/şahıs sayılır', () => {
    for (const type of [
      'Şahıs şirketi',
      'Esnaf ve sanatkâr',
      'Esnaf (tacir değil)',
      'Şahıs işletmesi (tacir değil)',
      'Tacir olmayan şahıs',
      'Aşçı ustası (şahıs)',
      'Taş fırın işletmesi',
      'Serbest meslek',
      '',
      '   ',
    ]) {
      expect(legalEntityKindOf(type), type).toBe('tradesman');
    }
    expect(legalEntityKindOf(undefined)).toBe('tradesman');
    expect(legalEntityKindOf(null)).toBe('tradesman');
  });

  it('büyük harf ve Türkçe karakterler doğru okunur', () => {
    expect(legalEntityKindOf('ŞAHIS ŞİRKETİ (TACİR)')).toBe('merchant');
    expect(legalEntityKindOf('ESNAF VE SANATKÂR')).toBe('tradesman');
  });

  it('iki tür tanımlıdır', () => {
    expect([...LEGAL_ENTITY_KINDS]).toEqual(['merchant', 'tradesman']);
  });
});
