import { describe, expect, it } from 'vitest';
import { editFormOf, editRequest, editScope, itemsLockedText, paymentOptions, previewItems } from './edit-order-form';
import { eventLabel } from './labels';

const PIDE = { id: 'p', productId: null, name: 'Kıymalı Pide', quantity: 1, unitPriceKurus: 20_000, optionsUnitKurus: 2_500, lineTotalKurus: 22_500, note: null, options: [] };
const AYRAN = { id: 'a', productId: null, name: 'Ayran', quantity: 2, unitPriceKurus: 2_500, optionsUnitKurus: 0, lineTotalKurus: 5_000, note: null, options: [] };
const order = {
  addressLine: 'Lise Cad. No 4 D 3',
  directions: null,
  customerPhone: '+905321234567',
  internalNote: null,
  paymentMethod: 'cash_on_delivery' as const,
  mealCardBrand: null,
  changeForKurus: 50_000,
  totalKurus: 28_500,
  subtotalKurus: 27_500,
  deliveryFeeKurus: 1_000,
  fulfillmentType: 'delivery' as const,
  items: [PIDE, AYRAN],
};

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
    // Tutar alanına yazılan telefon numarası sunucuya gitmez
    expect(editRequest(order, { ...form, changeFor: '05321112233' }, 'payment')).toMatchObject({ kind: 'invalid', errors: { changeForKurus: expect.stringContaining('çok yüksek') } });
  });

  it('ürün çıkarma: yalnız azalan satır ve yeni adedi gider, tutar gitmez; sebep ve müşteri onayı zorunlu', () => {
    const form = { ...editFormOf(order), quantities: { a: 1 } };
    expect(previewItems(order, { a: 1 })).toMatchObject({ kind: 'ok', amounts: { totalKurus: 26_000, deliveryFeeKurus: 1_000 } });
    expect(editRequest(order, form, 'all')).toEqual({ kind: 'invalid', errors: { itemsReason: 'Sebebi seçin.', customerAgreed: 'Önce müşteriyi arayıp onayını alın.' } });
    expect(editRequest(order, { ...form, itemsReason: 'item_unavailable', customerAgreed: true }, 'all')).toEqual({
      kind: 'ok',
      body: { items: [{ id: 'a', quantity: 1 }], itemsReason: 'item_unavailable', customerAgreed: true },
    });
    // Geri alınan azaltma değişiklik değildir; ödeme ekranında ürün gönderilmez
    expect(editRequest(order, { ...form, quantities: {}, customerAgreed: true }, 'all')).toEqual({ kind: 'unchanged' });
    expect(editRequest(order, form, 'payment')).toEqual({ kind: 'unchanged' });
  });

  it('ürün çıkarma: son ürün çıkmaz, para üstü yeni tutara göre sınanır, onaysız ve yoldaki siparişte kapalıdır', () => {
    const form = { ...editFormOf(order), itemsReason: 'other' as const, customerAgreed: true };
    expect(editRequest(order, { ...form, quantities: { a: 0, p: 0 } }, 'all')).toMatchObject({ kind: 'invalid', errors: { items: expect.stringContaining('en az bir ürün') } });
    expect(editRequest(order, { ...form, quantities: { a: 0 }, changeFor: '240' }, 'all')).toMatchObject({ kind: 'ok', body: { changeForKurus: 24_000 } });
    expect(editRequest(order, { ...form, changeFor: '240' }, 'all')).toMatchObject({ kind: 'invalid' });
    expect(itemsLockedText('accepted')).toBeNull();
    expect(itemsLockedText('ready')).toBeNull();
    expect(itemsLockedText('new')).toContain('önce siparişi onaylayın');
    expect(itemsLockedText('on_the_way')).toContain('yola çıktı');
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
    expect(eventLabel({ type: 'order_items_reduced', reason: 'item_unavailable' })).toBe('Ürün çıkarıldı · Ürün kalmadı');
  });
});
