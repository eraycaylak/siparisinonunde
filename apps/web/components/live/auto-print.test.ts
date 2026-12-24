import { describe, expect, it } from 'vitest';
import { resolveAutoPrint } from './auto-print';

describe('onayda fiş tercihi', () => {
  it('cihaz seçimi her zaman geçerlidir; seçim yoksa telefonda kapalı, tablet ve bilgisayarda şube ayarı', () => {
    expect(resolveAutoPrint('1', false, true)).toBe(true);
    expect(resolveAutoPrint('0', true, false)).toBe(false);
    expect(resolveAutoPrint(null, true, true)).toBe(false);
    expect(resolveAutoPrint(null, true, false)).toBe(true);
    expect(resolveAutoPrint(null, false, false)).toBe(false);
    expect(resolveAutoPrint(null, undefined, false)).toBe(true);
  });
});
