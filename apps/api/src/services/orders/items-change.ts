// Onaylanmış siparişten kalem çıkarma ve adet azaltma (04 §4.12). Kurallar `@siparis/core/orders/item-reduction` içinde
// saftır; burada satırlar yazılır, `order_items_reduced` olayı eski/yeni hâli taşır. Onaylanan sözleşme örneği
// (`order_contract_snapshots`) bu yoldan DEĞİŞMEZ.

import { ITEM_REDUCTION_STATUSES, type OrderStatus } from '@siparis/core';
import type { PanelEditOrderRequest } from '@siparis/core/orders/contracts';
import {
  ITEM_REDUCTION_ERROR_TEXT,
  itemsChangeOf,
  reduceOrderItems,
  removedItemsText,
  type ItemsChange,
  type ItemsReducedEventData,
  type OrderAmounts,
} from '@siparis/core/orders/item-reduction';
import { orderEvents, orderItems, type Database } from '@siparis/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { AppError, conflict } from '../../lib/errors';
import type { ItemWithOptions } from './panel-dto';
import type { OrderRow } from './summary';

const reducible = (s: OrderStatus) => (ITEM_REDUCTION_STATUSES as readonly OrderStatus[]).includes(s);

/** `order` satırı KİLİTLİ olmalıdır. Kalemler yazılır; siparişin yeni tutarları ve olay verisi döner (değişiklik yoksa null). */
export async function applyItemReduction(
  tx: Database,
  order: OrderRow,
  items: readonly ItemWithOptions[],
  body: Pick<PanelEditOrderRequest, 'items' | 'itemsReason'>,
): Promise<{ amounts: OrderAmounts; data: ItemsReducedEventData } | null> {
  if (!body.items || !body.itemsReason) return null;
  if (!reducible(order.status)) {
    throw conflict(
      'order_not_editable',
      order.status === 'new'
        ? 'Ürün çıkarmak için önce siparişi onaylayın.'
        : order.status === 'on_the_way'
          ? 'Sipariş yola çıktı, artık ürün çıkarılamaz.'
          : 'Bu siparişten artık ürün çıkarılamaz.',
      { status: order.status },
    );
  }
  const r = reduceOrderItems(items, body.items, order);
  if (r.kind === 'unchanged') return null;
  if (r.kind === 'error') throw new AppError(422, r.code, ITEM_REDUCTION_ERROR_TEXT[r.code], { issues: [{ path: '/items', message: ITEM_REDUCTION_ERROR_TEXT[r.code] }] });

  const own = (id: string) => and(eq(orderItems.id, id), eq(orderItems.orderId, order.id), eq(orderItems.tenantId, order.tenantId));
  for (const c of r.changed) {
    if (c.after === 0) await tx.delete(orderItems).where(own(c.item.id));
    else await tx.update(orderItems).set({ quantity: c.after, lineTotalKurus: c.lineTotalKurus }).where(own(c.item.id));
  }

  const after = new Map(r.changed.map((c) => [c.item.id, c]));
  const line = (i: ItemWithOptions) => ({ itemId: i.id, name: i.name, options: i.options.map((o) => o.optionName), quantity: i.quantity, lineTotalKurus: i.lineTotalKurus });
  return {
    amounts: r.amounts,
    data: {
      by: 'panel',
      reason: body.itemsReason,
      removed: r.changed.map((c) => ({ itemId: c.item.id, name: c.item.name, options: c.item.options.map((o) => o.optionName), quantity: c.item.quantity - c.after })),
      before: {
        items: items.map(line),
        subtotalKurus: order.subtotalKurus,
        deliveryFeeKurus: order.deliveryFeeKurus,
        discountKurus: order.discountKurus,
        totalKurus: order.totalKurus,
      },
      after: {
        items: items.flatMap((i) => {
          const c = after.get(i.id);
          if (!c) return [line(i)];
          return c.after === 0 ? [] : [{ ...line(i), quantity: c.after, lineTotalKurus: c.lineTotalKurus }];
        }),
        ...r.amounts,
      },
    },
  };
}

export async function recordItemsReduced(
  tx: Database,
  input: { order: OrderRow; data: ItemsReducedEventData; actorUserId: string; now: Date },
): Promise<void> {
  await tx.insert(orderEvents).values({
    tenantId: input.order.tenantId,
    orderId: input.order.id,
    type: 'order_items_reduced',
    actorType: 'user',
    actorUserId: input.actorUserId,
    reason: input.data.reason,
    // Zaman çizelgesini mutfak da görür: tutar buraya yazılmaz, `data`dadır
    note: removedItemsText(input.data.removed),
    data: input.data as unknown as Record<string, unknown>,
    createdAt: input.now,
  });
}

/** Siparişlerden bugüne kadar çıkarılan kalemler. */
export async function loadItemsChanges(db: Database, tenantId: string, orderIds: string[]): Promise<Map<string, ItemsChange>> {
  const out = new Map<string, ItemsChange>();
  if (!orderIds.length) return out;
  const rows = await db
    .select({ orderId: orderEvents.orderId, data: orderEvents.data, createdAt: orderEvents.createdAt })
    .from(orderEvents)
    .where(and(eq(orderEvents.tenantId, tenantId), inArray(orderEvents.orderId, orderIds), eq(orderEvents.type, 'order_items_reduced')))
    .orderBy(asc(orderEvents.createdAt));
  const byOrder = new Map<string, { at: string; data: ItemsReducedEventData }[]>();
  for (const r of rows) {
    const list = byOrder.get(r.orderId) ?? [];
    list.push({ at: r.createdAt.toISOString(), data: r.data as unknown as ItemsReducedEventData });
    byOrder.set(r.orderId, list);
  }
  for (const [id, events] of byOrder) out.set(id, itemsChangeOf(events)!);
  return out;
}
