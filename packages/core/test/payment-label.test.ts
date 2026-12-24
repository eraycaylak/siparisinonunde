import { describe, expect, it } from 'vitest';
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, paymentMethodLabel } from '../src/enums';
import { paymentText } from '../src/messages/tr';

describe('ödeme yönteminin teslim türüne göre adı (03 §6)', () => {
  it('gel-al siparişinde hiçbir yöntem "kapıda" demez', () => {
    for (const m of PAYMENT_METHODS) expect(paymentMethodLabel(m, 'pickup')).not.toMatch(/kapıda/i);
    expect(paymentText('cash_on_delivery', null, 'pickup')).toBe('Nakit (teslim alırken)');
    expect(paymentText('meal_card_on_delivery', 'multinet', 'pickup')).toBe('Yemek kartı (teslim alırken) · Multinet');
    expect(paymentText('pay_at_counter', null, 'pickup')).toBe('Kasada öde');
  });
  it('pakette ve tür verilmeyince ad değişmez', () => {
    for (const m of PAYMENT_METHODS) {
      expect(paymentMethodLabel(m, 'delivery')).toBe(PAYMENT_METHOD_LABELS[m]);
      expect(paymentText(m)).toBe(PAYMENT_METHOD_LABELS[m]);
    }
  });
});
