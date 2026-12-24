// Admin işletme yönetim formunun saf kuralları (05 A-04): indirim yüzdesi ve arka plan yenilemesiyle birleştirme.

import { describe, expect, it } from 'vitest';
import { mergeServerValues, parsePercentBp } from './tenant-manage';

describe('parsePercentBp', () => {
  it.each([
    ['%25', 2500],
    ['25 %', 2500],
    ['% 25', 2500],
    ['25', 2500],
    ['12,5', 1250],
    ['12.5', 1250],
    ['0', 0],
    ['100', 10_000],
    // Yalnız gerçekten boş alan "indirim yok" demektir
    ['', null],
    ['   ', null],
    ['%', 'invalid'],
    ['abc', 'invalid'],
    ['25a', 'invalid'],
    ['1,2,3', 'invalid'],
    ['1e1', 'invalid'],
    ['120', 'invalid'],
    ['-5', 'invalid'],
  ] as const)('%j → %s', (raw, want) => expect(parsePercentBp(raw)).toBe(want));
});

describe('mergeServerValues', () => {
  it('dokunulmayan alan yeni sunucu değerini alır, değiştirilen alan korunur', () => {
    const prev = { stage: 'trial', trialEnd: '2027-01-07', on: true };
    const next = { stage: 'active', trialEnd: '2027-01-09', on: true };
    expect(mergeServerValues({ ...prev, trialEnd: '2027-02-15' }, prev, next)).toEqual({ stage: 'active', trialEnd: '2027-02-15', on: true });
    expect(mergeServerValues(prev, prev, next)).toEqual(next);
  });
});
