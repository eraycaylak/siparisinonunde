import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { groupBlockedByRestriction } from '@/components/menu/option-group-editor';
import { AllergenInfo } from './product-sheet';

const text = (allergens: any) => renderToStaticMarkup(<AllergenInfo allergens={allergens} businessPhone="+903542123456" />);

describe('ürün alerjen bilgisi (08 §4.6)', () => {
  it('bildirilmemiş ürün ASLA "alerjen yok/içermez" diye gösterilmez; işletmenin telefonu verilir', () => {
    for (const v of [null, undefined]) {
      expect(text(v)).toContain('Alerjen bilgisi girilmemiş; alerjiniz varsa işletmeyi arayın');
      expect(text(v)).toContain('href="tel:+903542123456"');
      expect(text(v)).not.toMatch(/içermez|yok/);
    }
  });
  it('liste ve "içermez" beyanı ayrı yazılır', () => {
    expect(text(['gluten', 'milk']).replace(/<[^>]+>/g, '')).toBe('Alerjenler: Gluten (buğday, arpa, çavdar, yulaf), Süt ve süt ürünleri');
    expect(text([])).toContain('İşletmenin beyanı: alerjen içermez.');
  });
});

it('zorunlu grupta satılabilir seçenek kalmadıysa sahibi uyarılır', () => {
  const o = (waRestricted: boolean, isActive = true) => ({ isActive, waRestricted }) as any;
  expect(groupBlockedByRestriction({ minSelect: 1, options: [o(true), o(true), o(false, false)] })).toBe(true);
  expect(groupBlockedByRestriction({ minSelect: 1, options: [o(true), o(false)] })).toBe(false);
  expect(groupBlockedByRestriction({ minSelect: 0, options: [o(true)] })).toBe(false);
});
