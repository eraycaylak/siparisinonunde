// "Düzelt" sayfasının saf mantığı (04 §4.12): form değerleri ve yalnız DEĞİŞEN alanlardan oluşan istek.

import type { OrderDetailExt, PanelEditOrderRequest } from '@siparis/core/orders/contracts';
import type { FulfillmentType, MealCardBrand, OrderStatus, PaymentMethod } from '@siparis/core/enums';
import { businessDateString } from '@siparis/core/hours';
import { isValidTrPhone, normalizeTrPhone } from '@siparis/core/phone';
import { formatKurus } from '@siparis/core/money';
import { formatPhone, parseTlToKurus } from '@/lib/format';

export interface EditForm {
  addressLine: string;
  directions: string;
  customerPhone: string;
  internalNote: string;
  paymentMethod: PaymentMethod;
  mealCardBrand: string;
  changeFor: string;
}

type EditableOrder = Pick<
  OrderDetailExt,
  'addressLine' | 'directions' | 'customerPhone' | 'internalNote' | 'paymentMethod' | 'mealCardBrand' | 'changeForKurus' | 'totalKurus' | 'fulfillmentType'
>;

const OPEN_STATUSES: readonly OrderStatus[] = ['new', 'accepted', 'preparing', 'ready', 'on_the_way'];

/** Açık siparişte her alan, bugün teslim edilende yalnız ödeme düzeltilir (sunucu kuralıyla aynı: services/orders/edit). */
export function editScope(o: { status: OrderStatus; deliveredAt?: string | null; paymentMethod: PaymentMethod }, cutoff: string | undefined, now: Date): 'all' | 'payment' | null {
  if (OPEN_STATUSES.includes(o.status)) return 'all';
  if (o.status !== 'delivered' || !o.deliveredAt || o.paymentMethod === 'online_card') return null;
  return businessDateString(new Date(o.deliveredAt), cutoff) === businessDateString(now, cutoff) ? 'payment' : null;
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

  const brand = form.paymentMethod === 'meal_card_on_delivery' ? form.mealCardBrand : '';
  if (form.paymentMethod === 'meal_card_on_delivery' && !brand) errors.mealCardBrand = 'Markayı seçin.';
  const changeFor = form.paymentMethod === 'cash_on_delivery' && form.changeFor.trim() ? parseTlToKurus(form.changeFor) : 0;
  if (changeFor === null) errors.changeForKurus = 'Tutarı rakamla yazın (ör. 1.000 ya da 250,50).';
  else if (changeFor > 0 && o.totalKurus != null && changeFor < o.totalKurus) errors.changeForKurus = 'Para üstü tutarı sipariş toplamından az olamaz.';
  if (form.paymentMethod !== o.paymentMethod || brand !== (o.mealCardBrand ?? '')) {
    body.paymentMethod = form.paymentMethod;
    if (brand) body.mealCardBrand = brand as MealCardBrand;
  }
  if (form.paymentMethod === 'cash_on_delivery' && changeFor !== (o.changeForKurus ?? 0)) body.changeForKurus = changeFor || null;

  if (Object.keys(errors).length) return { kind: 'invalid', errors };
  return Object.keys(body).length ? { kind: 'ok', body } : { kind: 'unchanged' };
}
