import { describe, expect, it } from 'vitest';
import { editFormOf, editRequest, editScope, paymentOptions } from './edit-order-form';
import { eventLabel } from './labels';

const order = {
  addressLine: 'Lise Cad. No 4 D 3',
  directions: null,
  customerPhone: '+905321234567',
  internalNote: null,
  paymentMethod: 'cash_on_delivery',
  mealCardBrand: null,
  changeForKurus: 50_000,
  totalKurus: 28_500,
  fulfillmentType: 'delivery',
} as const;

describe('sipariş düzeltme isteği', () => {
  it('yalnız değişen alan gönderilir', () => {
    const form = editFormOf(order);
    expect(editRequest(order, form, 'all')).toEqual({ kind: 'unchanged' });
    expect(editRequest(order, { ...form, addressLine: 'Lise Cad. No 4 D 5 ' }, 'all')).toEqual({ kind: 'ok', body: { addressLine: 'Lise Cad. No 4 D 5' } });
    expect(editRequest(order, { ...form, customerPhone: '0354 212 34 56', internalNote: 'Zile basma' }, 'all')).toEqual({
      kind: 'ok',
      body: { customerPhone: '0354 212 34 56', internalNote: 'Zile basma' },
    });
  });

  it('farklı yöntem: yalnız yöntem gider, para üstü gönderilmez; yemek kartında marka zorunlu', () => {
    const form = { ...editFormOf(order), addressLine: 'değişse bile gitmez' };
    expect(editRequest(order, { ...form, paymentMethod: 'card_on_delivery' }, 'payment')).toEqual({ kind: 'ok', body: { paymentMethod: 'card_on_delivery' } });
    expect(editRequest(order, { ...form, paymentMethod: 'meal_card_on_delivery' }, 'payment')).toMatchObject({ kind: 'invalid', errors: { mealCardBrand: 'Markayı seçin.' } });
    expect(editRequest(order, { ...form, changeFor: '' }, 'payment')).toEqual({ kind: 'ok', body: { changeForKurus: null } });
    expect(editRequest(order, { ...form, changeFor: '200' }, 'payment')).toMatchObject({ kind: 'invalid' });
  });

  it('açık siparişte her alan, aynı iş günü teslim edilende yalnız ödeme düzeltilir', () => {
    const now = new Date('2026-12-24T20:00:00Z');
    const o = { status: 'on_the_way', paymentMethod: 'cash_on_delivery' } as const;
    expect(editScope(o, '04:00', now)).toBe('all');
    expect(editScope({ ...o, status: 'delivered', deliveredAt: '2026-12-24T15:00:00Z' }, '04:00', now)).toBe('payment');
    expect(editScope({ ...o, status: 'delivered', deliveredAt: '2026-12-23T15:00:00Z' }, '04:00', now)).toBeNull();
    expect(editScope({ ...o, status: 'delivered', deliveredAt: '2026-12-24T15:00:00Z', paymentMethod: 'online_card' }, '04:00', now)).toBeNull();
    expect(editScope({ ...o, status: 'cancelled' }, '04:00', now)).toBeNull();
    expect(paymentOptions(['cash_on_delivery', 'online_card'], 'pickup')).toEqual(['pay_at_counter', 'cash_on_delivery']);
  });

  it('zaman çizelgesinde hangi alanın düzeltildiği yazar', () => {
    expect(eventLabel({ type: 'order_edited', reason: 'address,phone' })).toBe('Düzeltildi · adres, telefon');
  });
});
