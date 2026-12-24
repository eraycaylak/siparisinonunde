// Verilmiş siparişi düzeltme (04 §4.12): adres satırı, tarif, teslimat telefonu, iç not, ödeme yöntemi ve kalem ÇIKARMA
// (items-change.ts). Mahalle, bölge ve teslimat ücreti BU YOLDAN DEĞİŞMEZ, toplam yalnız azalabilir; müşteri kaydı da
// değişmez (yalnız bu siparişin bilgisi).
// Olay günlüğü ve denetim kaydına telefon maskeli yazılır, adres/tarif/not içeriği hiç yazılmaz.

import {
  businessDateString,
  maskPhone,
  normalizeTrMobile,
  normalizeTrPhone,
  type MealCardBrand,
  type OrderStatus,
} from '@siparis/core';
import type { PanelEditOrderRequest } from '@siparis/core/orders/contracts';
import { orderEvents, orders, type Database } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { AppError, conflict } from '../../lib/errors';
import { loadOrderBranch, recordPaymentMethodChange } from './courier';
import { applyItemReduction, recordItemsReduced } from './items-change';
import { loadItems } from './panel-dto';
import { fieldError, validatePayment } from './payment';
import { emitOrderUpdated, type OrderRow } from './summary';

/** Adres, telefon ve iç not bu durumlarda düzeltilir. Doğrulama bekleyen siparişte numara doğrulanan numaradır, değişmez. */
export const EDITABLE_STATUSES: readonly OrderStatus[] = ['new', 'accepted', 'preparing', 'ready', 'on_the_way'];

/** Olay günlüğünde ve denetim kaydında geçen alan adları. */
export type EditedField = 'address' | 'directions' | 'phone' | 'internal_note' | 'change_for';

export interface EditResult {
  order: OrderRow;
  changed: boolean;
  /** Denetim kaydı (kişisel veri maskeli). */
  audit: Record<string, unknown>;
}

/** Teslim edilen siparişte ödeme yöntemi yalnız aynı iş gününde düzeltilir: önceki günlerin kasası kapanmıştır. */
export function paymentEditable(order: Pick<OrderRow, 'status' | 'deliveredAt'>, cutoff: string, now: Date): boolean {
  if (EDITABLE_STATUSES.includes(order.status)) return true;
  if (order.status !== 'delivered' || !order.deliveredAt) return false;
  return businessDateString(order.deliveredAt, cutoff) === businessDateString(now, cutoff);
}

/** `order` satırı çağıran tarafından KİLİTLENMİŞ ve sürümü doğrulanmış olmalıdır. */
export async function editOrder(
  tx: Database,
  input: { order: OrderRow; body: PanelEditOrderRequest; actorUserId: string; now?: Date },
): Promise<EditResult> {
  const { order: o, body } = input;
  const now = input.now ?? new Date();
  const patch: Partial<typeof orders.$inferInsert> = {};
  const fields: EditedField[] = [];
  const auditData: Record<string, unknown> = {};

  const wantsDetails = body.addressLine !== undefined || body.directions !== undefined || body.customerPhone !== undefined || body.internalNote !== undefined;
  if (wantsDetails && !EDITABLE_STATUSES.includes(o.status)) {
    throw conflict('order_not_editable', 'Bu siparişin adresi, telefonu ve notu artık değiştirilemez.', { status: o.status });
  }
  if ((body.addressLine !== undefined || body.directions !== undefined) && o.fulfillmentType !== 'delivery') {
    throw conflict('order_not_editable', 'Gel-al siparişinde teslimat adresi yok.', { status: o.status });
  }

  if (body.addressLine !== undefined && body.addressLine !== o.addressLine) {
    patch.addressLine = body.addressLine;
    fields.push('address');
  }
  if (body.directions !== undefined && (body.directions || null) !== o.directions) {
    patch.directions = body.directions || null;
    fields.push('directions');
  }
  if (body.customerPhone !== undefined) {
    const phone = normalizeTrPhone(body.customerPhone);
    if (!phone) throw fieldError('customerPhone', 'Türkiye telefon numarası yazın (cep ya da sabit hat, 10 hane).');
    if (phone !== o.customerPhone) {
      if (o.statusNotifyChannel === 'sms' && !normalizeTrMobile(phone)) {
        throw fieldError('customerPhone', 'Bu müşteriye bilgi SMS ile gidiyor. Cep numarası yazın.');
      }
      auditData.phone = { from: o.customerPhone ? maskPhone(o.customerPhone) : null, to: maskPhone(phone) };
      patch.customerPhone = phone;
      fields.push('phone');
    }
  }
  if (body.internalNote !== undefined && (body.internalNote || null) !== o.internalNote) {
    patch.internalNote = body.internalNote || null;
    fields.push('internal_note');
  }

  // --- Kalem çıkarma (ödeme kuralları yeni toplama göre sınansın diye önce) ---------------------
  const reduction = body.items ? await applyItemReduction(tx, o, (await loadItems(tx, [o.id])).get(o.id) ?? [], body) : null;
  if (reduction) {
    Object.assign(patch, reduction.amounts);
    auditData.items = reduction.data;
  }
  const totalKurus = reduction?.amounts.totalKurus ?? o.totalKurus;

  // --- Ödeme -------------------------------------------------------------------------------------
  let paymentPatch: { paymentMethod: OrderRow['paymentMethod']; mealCardBrand: MealCardBrand | null } | null = null;
  if (body.paymentMethod !== undefined || body.mealCardBrand !== undefined || body.changeForKurus !== undefined) {
    const branch = await loadOrderBranch(tx, o);
    const method = body.paymentMethod ?? o.paymentMethod;
    const brand =
      method === 'meal_card_on_delivery' ? (body.mealCardBrand !== undefined ? body.mealCardBrand : ((o.mealCardBrand as MealCardBrand | null) ?? null)) : null;
    const changeFor =
      method === 'cash_on_delivery' ? (body.changeForKurus !== undefined ? body.changeForKurus || null : o.paymentMethod === method ? o.changeForKurus : null) : null;
    const methodChanged = method !== o.paymentMethod || brand !== (o.mealCardBrand ?? null);
    const changeForChanged = changeFor !== (o.changeForKurus ?? null);
    if (methodChanged || changeForChanged) {
      if (!paymentEditable(o, branch.businessDayCutoff, now)) {
        throw conflict(
          'order_not_editable',
          o.status === 'delivered' ? 'Ödeme yöntemi yalnız siparişin teslim edildiği gün düzeltilebilir.' : 'Bu siparişin ödeme yöntemi değiştirilemez.',
          { status: o.status },
        );
      }
      if (o.paymentMethod === 'online_card' || method === 'online_card') {
        throw new AppError(422, 'payment_method_locked', 'Kartla önceden ödenen siparişte ödeme yöntemi değiştirilemez.');
      }
      validatePayment(branch, { fulfillmentType: o.fulfillmentType, paymentMethod: method, mealCardBrand: brand, changeForKurus: changeFor }, totalKurus);
      patch.paymentMethod = method;
      patch.mealCardBrand = brand;
      patch.changeForKurus = changeFor;
      if (methodChanged) {
        paymentPatch = { paymentMethod: method, mealCardBrand: brand };
        auditData.payment = { from: o.paymentMethod, to: method, fromMealCardBrand: o.mealCardBrand ?? null, toMealCardBrand: brand };
      } else {
        fields.push('change_for');
      }
      if (changeForChanged) auditData.changeForKurus = { from: o.changeForKurus ?? null, to: changeFor };
    }
  }

  if (!fields.length && !paymentPatch && !reduction) return { order: o, changed: false, audit: {} };

  const [updated] = await tx
    .update(orders)
    .set({ ...patch, version: o.version + 1, updatedAt: now })
    .where(and(eq(orders.id, o.id), eq(orders.tenantId, o.tenantId)))
    .returning();
  if (reduction) await recordItemsReduced(tx, { order: o, data: reduction.data, actorUserId: input.actorUserId, now });
  if (paymentPatch) await recordPaymentMethodChange(tx, { order: o, patch: paymentPatch, actorUserId: input.actorUserId, now, by: 'panel' });
  if (fields.length) {
    await tx.insert(orderEvents).values({
      tenantId: o.tenantId,
      orderId: o.id,
      type: 'order_edited',
      actorType: 'user',
      actorUserId: input.actorUserId,
      // Zaman çizelgesinde yalnız HANGİ alanın değiştiği görünür; içerik yazılmaz
      reason: fields.join(','),
      createdAt: now,
    });
    auditData.fields = fields;
  }
  await emitOrderUpdated(tx, { order: updated!, change: 'edited' });
  return { order: updated!, changed: true, audit: auditData };
}
