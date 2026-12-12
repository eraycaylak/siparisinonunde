// Alkol/tütün engelinin kilidi (00 §9 "Kırmızı çizgi korumaları" madde 4; 04 §6.8; 08 §4.6).
// Bu dosya kuralın GEVŞETİLMEDİĞİNİ denetler: anahtar kelimeler listeden çıkarılırsa, bayraklı ürün fiyatlanırsa ya da
// sunucu kararı istemcinin `false`'una boyun eğerse testler kırılır.

import { describe, expect, it } from 'vitest';
import { quoteCart, type PricingProduct } from '../src/pricing';
import { RESTRICTION_REASON_MIN, resolveRestriction, suggestRestricted, suggestRestrictedCategory, type RestrictionInput } from '../src/menu/contracts';

/** Listeden çıkarılamayacak alkol ve tütün kelimeleri (aksanlı/büyük harfli yazımlarıyla). */
const LOCKED_WORDS = [
  'Bira',
  'BİRA',
  'Rakı',
  'Şarap',
  'Viski',
  'Votka',
  'Likör',
  'Cin',
  'Tekila',
  'Alkol',
  'Alkollü',
  'Sigara',
  'Nargile',
  'Tütün',
  'Puro',
];

describe('anahtar kelime listesi gevşetilmedi', () => {
  it.each(LOCKED_WORDS)('%s yakalanır', (word) => {
    expect(suggestRestricted(word)).toBe(true);
    expect(suggestRestricted(`Soğuk ${word} 50 cl`)).toBe(true);
  });

  it('kategori adı da sayılır', () => {
    expect(suggestRestricted('Efes 50 cl', null, 'Alkollü İçecekler')).toBe(true);
    expect(suggestRestricted('Elma', null, 'Nargile')).toBe(true);
    expect(suggestRestricted('Ayran', null, 'İçecekler')).toBe(false);
  });
});

describe('yanlış pozitifler (00 §9 "Kırmızı çizgi korumaları" madde 4)', () => {
  it('yemek adı olan kalıplar sayılmaz', () => {
    expect(suggestRestricted('Sigara Böreği')).toBe(false);
    expect(suggestRestricted('Peynirli sigara börekleri')).toBe(false);
    expect(suggestRestricted('Çin Usulü Tavuk')).toBe(false);
    expect(suggestRestricted('Çin eriştesi')).toBe(false);
  });

  it('kalıp dışındaki kullanım yine yakalanır', () => {
    expect(suggestRestricted('Sigara')).toBe(true);
    expect(suggestRestricted('Sigara böreği ve sigara')).toBe(true);
    expect(suggestRestricted('Cin tonik')).toBe(true);
    expect(suggestRestricted('Çin Böreği')).toBe(true);
  });

  it('kategori adında "Çin" sayılmaz; öteki kelimeler sayılır', () => {
    expect(suggestRestrictedCategory('Çin Mutfağı')).toBe(false);
    expect(suggestRestrictedCategory('Çin')).toBe(false);
    expect(suggestRestrictedCategory('Sigara Börekleri')).toBe(false);
    expect(suggestRestrictedCategory('Biralar')).toBe(true);
    expect(suggestRestrictedCategory('Alkollü İçecekler')).toBe(true);
    expect(suggestRestrictedCategory(null)).toBe(false);
    expect(resolveRestriction({ ...BASE_FOR_CATEGORY, name: 'Tavuklu Noodle', categoryName: 'Çin Mutfağı' })).toMatchObject({ restricted: false });
    expect(resolveRestriction({ ...BASE_FOR_CATEGORY, name: 'Cin', categoryName: 'Çin Mutfağı' })).toMatchObject({ restricted: true, autoFlagged: true });
  });
});

const BASE_FOR_CATEGORY: RestrictionInput = {
  requested: undefined,
  previous: undefined,
  name: 'Ayran',
  description: null,
  categoryName: null,
  textChanged: true,
  reason: null,
};

const base: RestrictionInput = {
  requested: undefined,
  previous: undefined,
  name: 'Ayran',
  description: null,
  categoryName: 'İçecekler',
  textChanged: true,
  reason: null,
};

describe('resolveRestriction: sunucu kararı', () => {
  it('bayrak koymak her zaman serbest', () => {
    expect(resolveRestriction({ ...base, requested: true })).toMatchObject({ ok: true, restricted: true, autoFlagged: false });
    expect(resolveRestriction({ ...base, requested: true, previous: false, textChanged: false })).toMatchObject({ ok: true, restricted: true });
  });

  it('anahtar kelimesiz ürün istenen değerle kalır', () => {
    expect(resolveRestriction({ ...base })).toEqual({ ok: true, restricted: false, autoFlagged: false, overridden: false, reason: null });
    expect(resolveRestriction({ ...base, requested: false })).toMatchObject({ ok: true, restricted: false });
  });

  it('yeni ürün anahtar kelimeye uyuyorsa istemci false gönderse de otomatik bayraklanır', () => {
    for (const requested of [undefined, false] as const) {
      expect(resolveRestriction({ ...base, requested, name: 'Efes Bira' })).toEqual({
        ok: true,
        restricted: true,
        autoFlagged: true,
        overridden: false,
        reason: null,
      });
      expect(resolveRestriction({ ...base, requested, name: 'Efes 50 cl', categoryName: 'Biralar' })).toMatchObject({ restricted: true, autoFlagged: true });
    }
  });

  it('otomatik bayrağı yalnız yeterli sebep reddeder; kısa sebep hata', () => {
    expect(resolveRestriction({ ...base, requested: false, name: 'Çin Böreği', reason: 'Börek, alkol değil' })).toEqual({
      ok: true,
      restricted: false,
      autoFlagged: false,
      overridden: true,
      reason: 'Börek, alkol değil',
    });
    expect(resolveRestriction({ ...base, requested: false, name: 'Çin Böreği', reason: 'ab' })).toEqual({ ok: false, code: 'restriction_reason_required' });
    expect(RESTRICTION_REASON_MIN).toBeGreaterThanOrEqual(3);
  });

  it('bayrağı kaldırmak sebep ister (anahtar kelime olmasa da)', () => {
    const remove = { ...base, previous: true, requested: false, textChanged: false };
    expect(resolveRestriction(remove)).toEqual({ ok: false, code: 'restriction_reason_required' });
    expect(resolveRestriction({ ...remove, reason: '   ' })).toEqual({ ok: false, code: 'restriction_reason_required' });
    expect(resolveRestriction({ ...remove, reason: 'Alkolsüz' })).toMatchObject({ ok: true, restricted: false, overridden: true, reason: 'Alkolsüz' });
  });

  it('bayraklı ürünün başka alanı değişince bayrak kalır', () => {
    expect(resolveRestriction({ ...base, previous: true, textChanged: false })).toMatchObject({ ok: true, restricted: true });
  });

  it('mevcut bayraksız ürün: metin değişmediyse yeniden bayraklanmaz, değiştiyse bayraklanır', () => {
    const prev = { ...base, previous: false, name: 'Çin Böreği' };
    expect(resolveRestriction({ ...prev, textChanged: false })).toMatchObject({ ok: true, restricted: false, autoFlagged: false });
    expect(resolveRestriction({ ...prev, name: 'Rakı tabağı', textChanged: true })).toMatchObject({ ok: true, restricted: true, autoFlagged: true });
  });
});

describe('fiyatlama bayraklı ürünü satmaz', () => {
  it('restricted_item: sepet satırı fiyatlanmaz', () => {
    const products: PricingProduct[] = [{ id: 'p-raki', name: 'Rakı', priceKurus: 90000, waRestricted: true, optionGroups: [] }];
    const quote = quoteCart(
      { fulfillmentType: 'pickup', items: [{ productId: 'p-raki', quantity: 1, optionIds: [] }] },
      { products, now: new Date('2026-12-12T12:00:00Z') },
    );
    expect(quote.ok).toBe(false);
    expect(quote.problems.map((p) => p.code)).toContain('restricted_item');
  });
});
