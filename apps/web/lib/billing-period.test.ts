import { describe, expect, it } from 'vitest';
import { addMonthsToKey, suggestedPeriod } from './billing-period';

const NOW = new Date('2026-12-24T09:00:00.000Z');

describe('ödeme dönemi önerisi', () => {
  it('ay sonu taşmaz', () => {
    expect(addMonthsToKey('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsToKey('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsToKey('2026-12-24', 12)).toBe('2027-12-24');
  });

  it('süren dönemin ya da denemenin ertesi günü başlar; ikisi de bittiyse bugün', () => {
    expect(suggestedPeriod({ currentPeriodEnd: '2027-01-10T20:59:00.000Z', trialEndsAt: '2026-12-01T20:59:00.000Z' }, 'monthly', NOW)).toEqual({ start: '2027-01-11', end: '2027-02-10' });
    expect(suggestedPeriod({ currentPeriodEnd: null, trialEndsAt: '2026-12-30T20:59:00.000Z' }, 'yearly', NOW)).toEqual({ start: '2026-12-31', end: '2027-12-30' });
    expect(suggestedPeriod({ currentPeriodEnd: '2026-12-10T20:59:00.000Z', trialEndsAt: null }, 'monthly', NOW)).toEqual({ start: '2026-12-24', end: '2027-01-24' });
  });
});
