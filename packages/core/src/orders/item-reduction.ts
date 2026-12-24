// Onaylanmış siparişten kalem çıkarma ve adet azaltma (04 §4.12). Saf kurallar: sunucu yeni toplamı buradan hesaplar,
// panel aynı işlevle önizleme gösterir. Ekleme, adet artırma ve fiyat değişikliği yoktur: tutar hiçbir durumda artmaz.

import { z } from 'zod';
import { itemReductionReasonSchema, type ItemReductionReason } from '../enums';

export interface ReducibleItem {
  id: string;
  quantity: number;
  /** Sipariş anındaki fiyatlar (snapshot); güncel menü fiyatı kullanılmaz. */
  unitPriceKurus: number;
  optionsUnitKurus: number;
  lineTotalKurus: number;
}

export interface OrderAmounts {
  subtotalKurus: number;
  deliveryFeeKurus: number;
  discountKurus: number;
  totalKurus: number;
}

export type ItemReductionError = 'item_not_found' | 'item_quantity_increase' | 'last_item';
export const ITEM_REDUCTION_ERROR_TEXT: Record<ItemReductionError, string> = {
  item_not_found: 'Bu ürün siparişte yok. Ekranı yenileyin.',
  item_quantity_increase: 'Adet artırılamaz. Yalnız ürün çıkarabilir ya da adet azaltabilirsiniz.',
  last_item: 'Siparişte en az bir ürün kalmalı. Hepsi çıkacaksa siparişi iptal edin.',
};

export type ItemReductionResult<T extends ReducibleItem> =
  | { kind: 'unchanged' }
  | { kind: 'error'; code: ItemReductionError }
  | {
      kind: 'ok';
      /** Değişen satırlar; `after` 0 ise satır siparişten çıkar. */
      changed: { item: T; after: number; lineTotalKurus: number }[];
      amounts: OrderAmounts;
    };

/**
 * Müşteri lehine tutar kuralı: teslimat ücreti sipariş anındaki tutarda KALIR (yeniden hesaplanmaz, artmaz), indirim
 * tutarı korunur (en çok kalan ara toplam kadar), minimum sepet yeniden aranmaz.
 */
export function reduceOrderItems<T extends ReducibleItem>(
  items: readonly T[],
  next: readonly { id: string; quantity: number }[],
  amounts: Pick<OrderAmounts, 'deliveryFeeKurus' | 'discountKurus'>,
): ItemReductionResult<T> {
  const wanted = new Map(next.map((n) => [n.id, n.quantity]));
  if ([...wanted.keys()].some((id) => !items.some((i) => i.id === id))) return { kind: 'error', code: 'item_not_found' };
  const changed: { item: T; after: number; lineTotalKurus: number }[] = [];
  let subtotalKurus = 0;
  let left = 0;
  for (const item of items) {
    const after = wanted.get(item.id) ?? item.quantity;
    if (after > item.quantity) return { kind: 'error', code: 'item_quantity_increase' };
    let lineTotalKurus = item.lineTotalKurus;
    if (after < item.quantity) {
      lineTotalKurus = Math.min(item.lineTotalKurus, Math.max(0, (item.unitPriceKurus + item.optionsUnitKurus) * after));
      changed.push({ item, after, lineTotalKurus });
    }
    subtotalKurus += lineTotalKurus;
    left += after;
  }
  if (!changed.length) return { kind: 'unchanged' };
  if (left < 1) return { kind: 'error', code: 'last_item' };
  const discountKurus = Math.min(amounts.discountKurus, subtotalKurus);
  const { deliveryFeeKurus } = amounts;
  return { kind: 'ok', changed, amounts: { subtotalKurus, deliveryFeeKurus, discountKurus, totalKurus: subtotalKurus + deliveryFeeKurus - discountKurus } };
}

/** Siparişte bugüne kadar çıkarılanların özeti: panel kartı, kurye, takip sayfası ve sözleşme sayfası aynı veriyi okur. */
export const itemsChangeSchema = z.object({
  /** Son değişiklik anı ve sebebi. */
  at: z.string(),
  reason: itemReductionReasonSchema,
  /** Birden çok düzeltmede aynı satır toplanır. */
  removed: z.array(z.object({ name: z.string(), options: z.array(z.string()), quantity: z.number().int() })),
  /** Müşterinin onayladığı ilk toplam ve bugünkü toplam (mutfakta yok). */
  previousTotalKurus: z.number().int().optional(),
  totalKurus: z.number().int().optional(),
});
export type ItemsChange = z.infer<typeof itemsChangeSchema>;

/** `order_events.data` (type `order_items_reduced`): eski ve yeni hâl. Ürün notu yazılmaz (kişisel bilgi içerebilir). */
export interface ItemsReducedEventData {
  by: 'panel';
  reason: ItemReductionReason;
  removed: { itemId: string; name: string; options: string[]; quantity: number }[];
  before: OrderAmounts & { items: { itemId: string; name: string; options: string[]; quantity: number; lineTotalKurus: number }[] };
  after: OrderAmounts & { items: { itemId: string; name: string; options: string[]; quantity: number; lineTotalKurus: number }[] };
}

/** "2× Ayran, 1× Lahmacun (Acısız)" */
export function removedItemsText(removed: readonly { name: string; options: readonly string[]; quantity: number }[]): string {
  return removed.map((r) => `${r.quantity}× ${r.name}${r.options.length ? ` (${r.options.join(', ')})` : ''}`).join(', ');
}

/** Olayları (eskiden yeniye) tek özete indirir. */
export function itemsChangeOf(events: readonly { at: string; data: ItemsReducedEventData }[]): ItemsChange | null {
  const last = events.at(-1);
  if (!last) return null;
  const removed = new Map<string, ItemsChange['removed'][number]>();
  for (const e of events) {
    for (const r of e.data.removed) {
      const seen = removed.get(r.itemId);
      if (seen) seen.quantity += r.quantity;
      else removed.set(r.itemId, { name: r.name, options: r.options, quantity: r.quantity });
    }
  }
  return {
    at: last.at,
    reason: last.data.reason,
    removed: [...removed.values()],
    previousTotalKurus: events[0]!.data.before.totalKurus,
    totalKurus: last.data.after.totalKurus,
  };
}
