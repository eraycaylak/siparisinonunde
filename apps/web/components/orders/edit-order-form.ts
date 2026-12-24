// "Düzelt" sayfasının saf mantığı (04 §4.12): form değerleri ve yalnız DEĞİŞEN alanlardan oluşan istek.

import type { OrderDetailExt, PanelEditOrderRequest } from '@siparis/core/orders/contracts';
import { ITEM_REDUCTION_STATUSES, type FulfillmentType, type ItemReductionReason, type MealCardBrand, type OrderStatus, type PaymentMethod } from '@siparis/core/enums';
import { businessDateString } from '@siparis/core/hours';
import { ITEM_REDUCTION_ERROR_TEXT, reduceOrderItems } from '@siparis/core/orders/item-reduction';
import { isValidTrPhone, normalizeTrPhone } from '@siparis/core/phone';
import { MAX_KURUS, formatKurus } from '@siparis/core/money';
import { formatPhone, parseTlToKurus } from '@/lib/format';

export interface EditForm {
  addressLine: string;
  directions: string;
  customerPhone: string;
  internalNote: string;
  paymentMethod: PaymentMethod;
  mealCardBrand: string;
  changeFor: string;
  /** Yalnız AZALTILAN satırların yeni adedi (0 = çıkar) */
  quantities: Record<string, number>;
  itemsReason: ItemReductionReason | null;
  customerAgreed: boolean;
}

type EditableOrder = Pick<
  OrderDetailExt,
  'addressLine' | 'directions' | 'customerPhone' | 'internalNote' | 'paymentMethod' | 'mealCardBrand' | 'changeForKurus' | 'totalKurus' | 'fulfillmentType' | 'items' | 'deliveryFeeKurus' | 'subtotalKurus'
>;

const OPEN_STATUSES: readonly OrderStatus[] = ['new', 'accepted', 'preparing', 'ready', 'on_the_way'];

/** Açık siparişte her alan, bugün teslim edilende yalnız ödeme düzeltilir (sunucu kuralıyla aynı: services/orders/edit). */
export function editScope(o: { status: OrderStatus; deliveredAt?: string | null; paymentMethod: PaymentMethod }, cutoff: string | undefined, now: Date): 'all' | 'payment' | null {
  if (OPEN_STATUSES.includes(o.status)) return 'all';
  if (o.status !== 'delivered' || !o.deliveredAt || o.paymentMethod === 'online_card') return null;
  return businessDateString(new Date(o.deliveredAt), cutoff) === businessDateString(now, cutoff) ? 'payment' : null;
}

/** Kalem çıkarma bu durumda açık mı; değilse kasiyere gösterilecek neden. */
export function itemsLockedText(status: OrderStatus): string | null {
  if ((ITEM_REDUCTION_STATUSES as readonly OrderStatus[]).includes(status)) return null;
  return status === 'new' ? 'Ürün çıkarmak için önce siparişi onaylayın.' : 'Sipariş yola çıktı, artık ürün çıkarılamaz.';
}

/**
 * Azaltmanın önizlemesi: sunucuyla AYNI saf kural. Yalnız gösterim içindir, isteğe tutar yazılmaz. İndirim, detaydaki
 * tutarlardan bulunur (ara toplam + teslimat − toplam).
 */
export function previewItems(o: Pick<EditableOrder, 'items' | 'deliveryFeeKurus' | 'subtotalKurus' | 'totalKurus'>, quantities: Record<string, number>) {
  const items = o.items.map((i) => ({ ...i, unitPriceKurus: i.unitPriceKurus ?? 0, optionsUnitKurus: i.optionsUnitKurus ?? 0, lineTotalKurus: i.lineTotalKurus ?? 0 }));
  const deliveryFeeKurus = o.deliveryFeeKurus ?? 0;
  const discountKurus = Math.max(0, (o.subtotalKurus ?? 0) + deliveryFeeKurus - (o.totalKurus ?? 0));
  return reduceOrderItems(items, Object.entries(quantities).map(([id, quantity]) => ({ id, quantity })), { deliveryFeeKurus, discountKurus });
}

/** Bu siparişte panelden seçilebilen ödeme yöntemleri: şubede açık olanlar (online kart hariç) + gel-al'da kasada ödeme. */
export function paymentOptions(methods: readonly string[], fulfillment: FulfillmentType): PaymentMethod[] {
  return [
    ...(fulfillment === 'pickup' ? (['pay_at_counter'] as PaymentMethod[]) : []),
    ...(methods as readonly PaymentMethod[]).filter((p) => p !== 'online_card' && p !== 'pay_at_counter'),
  ];
}

export function editFormOf(o: EditableOrder): EditForm {
  return {
    addressLine: o.addressLine ?? '',
    directions: o.directions ?? '',
    customerPhone: o.customerPhone ? formatPhone(o.customerPhone) : '',
    internalNote: o.internalNote ?? '',
    paymentMethod: o.paymentMethod,
    mealCardBrand: o.mealCardBrand ?? '',
    changeFor: o.changeForKurus ? formatKurus(o.changeForKurus) : '',
    quantities: {},
    itemsReason: null,
    customerAgreed: false,
  };
}

export type EditRequestResult =
  | { kind: 'unchanged' }
  | { kind: 'invalid'; errors: Record<string, string> }
  | { kind: 'ok'; body: Omit<PanelEditOrderRequest, 'version'> };

export function editRequest(o: EditableOrder, form: EditForm, scope: 'all' | 'payment'): EditRequestResult {
  const errors: Record<string, string> = {};
  const body: Omit<PanelEditOrderRequest, 'version'> = {};
  if (scope === 'all') {
    if (o.fulfillmentType === 'delivery') {
      const address = form.addressLine.trim();
      if (address !== (o.addressLine ?? '')) {
        if (address.length < 3) errors.addressLine = 'Teslimat adresini yazın.';
        body.addressLine = address;
      }
      if (form.directions.trim() !== (o.directions ?? '')) body.directions = form.directions.trim() || null;
    }
    if (!isValidTrPhone(form.customerPhone)) {
      // Numarası hiç olmayan ya da yabancı numaralı siparişte dokunulmamış alan başka düzeltmeyi engellemez
      if (form.customerPhone !== editFormOf(o).customerPhone) errors.customerPhone = 'Türkiye telefon numarası yazın (cep ya da sabit hat, 10 hane).';
    } else if (normalizeTrPhone(form.customerPhone) !== o.customerPhone) {
      body.customerPhone = form.customerPhone;
    }
    if (form.internalNote.trim() !== (o.internalNote ?? '')) body.internalNote = form.internalNote.trim() || null;
  }

  let totalKurus = o.totalKurus;
  const reduction = scope === 'all' ? previewItems(o, form.quantities) : { kind: 'unchanged' as const };
  if (reduction.kind === 'error') errors.items = ITEM_REDUCTION_ERROR_TEXT[reduction.code];
  if (reduction.kind === 'ok') {
    totalKurus = reduction.amounts.totalKurus;
    if (!form.itemsReason) errors.itemsReason = 'Sebebi seçin.';
    if (!form.customerAgreed) errors.customerAgreed = 'Önce müşteriyi arayıp onayını alın.';
    body.items = reduction.changed.map((c) => ({ id: c.item.id, quantity: c.after }));
    if (form.itemsReason) body.itemsReason = form.itemsReason;
    body.customerAgreed = form.customerAgreed;
  }

  const brand = form.paymentMethod === 'meal_card_on_delivery' ? form.mealCardBrand : '';
  if (form.paymentMethod === 'meal_card_on_delivery' && !brand) errors.mealCardBrand = 'Markayı seçin.';
  const changeFor = form.paymentMethod === 'cash_on_delivery' && form.changeFor.trim() ? parseTlToKurus(form.changeFor) : 0;
  if (changeFor === null) errors.changeForKurus = 'Tutarı rakamla yazın (ör. 1.000 ya da 250,50).';
  else if (changeFor > MAX_KURUS) errors.changeForKurus = 'Tutar çok yüksek. Rakamı kontrol edin.';
  else if (changeFor > 0 && totalKurus != null && changeFor < totalKurus) errors.changeForKurus = 'Para üstü tutarı sipariş toplamından az olamaz.';
  if (form.paymentMethod !== o.paymentMethod || brand !== (o.mealCardBrand ?? '')) {
    body.paymentMethod = form.paymentMethod;
    if (brand) body.mealCardBrand = brand as MealCardBrand;
  }
  if (form.paymentMethod === 'cash_on_delivery' && changeFor !== (o.changeForKurus ?? 0)) body.changeForKurus = changeFor || null;

  if (Object.keys(errors).length) return { kind: 'invalid', errors };
  return Object.keys(body).length ? { kind: 'ok', body } : { kind: 'unchanged' };
}
