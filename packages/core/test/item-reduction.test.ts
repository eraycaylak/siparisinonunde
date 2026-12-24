// Onaylanmış siparişten kalem çıkarma (04 §4.12): tutar yalnız sipariş anındaki fiyatlardan ve müşteri lehine hesaplanır.

import { describe, expect, it } from 'vitest';
import { itemsChangeOf, reduceOrderItems, removedItemsText, type ItemsReducedEventData } from '../src/orders/item-reduction';
import { panelEditOrderRequestSchema } from '../src/orders/contracts';

const pide = { id: 'p', quantity: 2, unitPriceKurus: 15_000, optionsUnitKurus: 2_500, lineTotalKurus: 35_000 };
const ayran = { id: 'a', quantity: 3, unitPriceKurus: 2_500, optionsUnitKurus: 0, lineTotalKurus: 7_500 };
const fees = { deliveryFeeKurus: 1_000, discountKurus: 0 };

describe('reduceOrderItems', () => {
  it('çıkarma ve azaltma: satır tutarı anlık fiyattan, teslimat ücreti aynı', () => {
    expect(reduceOrderItems([pide, ayran], [{ id: 'p', quantity: 1 }, { id: 'a', quantity: 0 }], fees)).toEqual({
      kind: 'ok',
      changed: [{ item: pide, after: 1, lineTotalKurus: 17_500 }, { item: ayran, after: 0, lineTotalKurus: 0 }],
      amounts: { subtotalKurus: 17_500, deliveryFeeKurus: 1_000, discountKurus: 0, totalKurus: 18_500 },
    });
  });

  it('ücretsiz teslimat ücretsiz kalır; indirim korunur ama ara toplamı aşmaz', () => {
    const r = (next: number, discountKurus: number) => reduceOrderItems([pide, ayran], [{ id: 'p', quantity: 0 }, { id: 'a', quantity: next }], { deliveryFeeKurus: 0, discountKurus });
    expect(r(2, 1_000)).toMatchObject({ amounts: { subtotalKurus: 5_000, deliveryFeeKurus: 0, discountKurus: 1_000, totalKurus: 4_000 } });
    expect(r(1, 4_000)).toMatchObject({ amounts: { subtotalKurus: 2_500, discountKurus: 2_500, totalKurus: 0 } });
  });

  it('tutar hiçbir azaltmada artmaz (bütün adet birleşimleri, eksi farklı seçenek dahil)', () => {
    const odd = { id: 'o', quantity: 2, unitPriceKurus: 1_000, optionsUnitKurus: -1_500, lineTotalKurus: 0 };
    for (const discountKurus of [0, 3_000, 40_000]) {
      const before = 42_500 + 1_000 - discountKurus;
      for (let p = 0; p <= 2; p++)
        for (let a = 0; a <= 3; a++)
          for (let o = 0; o <= 2; o++) {
            const r = reduceOrderItems([pide, ayran, odd], [{ id: 'p', quantity: p }, { id: 'a', quantity: a }, { id: 'o', quantity: o }], { deliveryFeeKurus: 1_000, discountKurus });
            if (r.kind !== 'ok') continue;
            expect(r.amounts.totalKurus).toBeLessThanOrEqual(before);
            expect(r.amounts.totalKurus).toBe(r.amounts.subtotalKurus + r.amounts.deliveryFeeKurus - r.amounts.discountKurus);
          }
    }
  });

  it('artırma, yabancı kalem ve son kalem reddedilir; aynı adet değişiklik değildir', () => {
    expect(reduceOrderItems([pide], [{ id: 'p', quantity: 3 }], fees)).toEqual({ kind: 'error', code: 'item_quantity_increase' });
    expect(reduceOrderItems([pide], [{ id: 'x', quantity: 0 }], fees)).toEqual({ kind: 'error', code: 'item_not_found' });
    expect(reduceOrderItems([pide], [{ id: 'p', quantity: 0 }], fees)).toEqual({ kind: 'error', code: 'last_item' });
    expect(reduceOrderItems([pide], [{ id: 'p', quantity: 2 }], fees)).toEqual({ kind: 'unchanged' });
  });
});

describe('istek ve özet', () => {
  const id = '0190a5a0-0000-7000-8000-000000000001';
  it('sebep ve müşteri onayı olmadan kabul edilmez; gönderilen fiyat okunmaz; yalnız sebep göndermek değişiklik değildir', () => {
    const parse = (b: object) => panelEditOrderRequestSchema.safeParse({ version: 1, ...b });
    const items = [{ id, quantity: 0, unitPriceKurus: 1, lineTotalKurus: 1 }];
    expect(parse({ items, itemsReason: 'item_unavailable' }).success).toBe(false);
    expect(parse({ items, itemsReason: 'item_unavailable', customerAgreed: false }).success).toBe(false);
    expect(parse({ items, customerAgreed: true }).success).toBe(false);
    expect(parse({ items: [...items, ...items], itemsReason: 'other', customerAgreed: true }).success).toBe(false);
    expect(parse({ itemsReason: 'other', customerAgreed: true }).success).toBe(false);
    const ok = parse({ items, totalKurus: 1, itemsReason: 'other', customerAgreed: true });
    expect(ok.data).toEqual({ version: 1, items: [{ id, quantity: 0 }], itemsReason: 'other', customerAgreed: true });
  });

  it('art arda iki düzeltme toplanır; önceki tutar müşterinin onayladığı ilk tutardır', () => {
    const e = (quantity: number, before: number, after: number, reason: 'other' | 'item_unavailable') =>
      ({ by: 'panel', reason, removed: [{ itemId: 'a', name: 'Ayran', options: ['Büyük'], quantity }], before: { totalKurus: before }, after: { totalKurus: after } }) as unknown as ItemsReducedEventData;
    const c = itemsChangeOf([{ at: '1', data: e(1, 100, 80, 'other') }, { at: '2', data: e(2, 80, 40, 'item_unavailable') }])!;
    expect(c).toEqual({ at: '2', reason: 'item_unavailable', removed: [{ name: 'Ayran', options: ['Büyük'], quantity: 3 }], previousTotalKurus: 100, totalKurus: 40 });
    expect(removedItemsText(c.removed)).toBe('3× Ayran (Büyük)');
    expect(itemsChangeOf([])).toBeNull();
  });
});
