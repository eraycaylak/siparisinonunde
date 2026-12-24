// Ödeme formu taslağı (MK-04): müşteri menüye dönüp gelince yazdıkları durur. YALNIZ BELLEKTE tutulur (ad, telefon ve
// adres tarayıcı deposuna yazılmaz, CLAUDE.md kural 7); sekme kapanınca ya da sayfa yenilenince biter. Yasal onay kutusu
// bilerek taslağa girmez: her gönderimde yeniden işaretlenir.

import type { PaymentMethod } from '@siparis/core/enums';

export interface CheckoutDraft {
  fulfillment: 'delivery' | 'pickup';
  neighborhood: string;
  zoneId: string;
  addressLine: string;
  directions: string;
  name: string;
  phone: string;
  payment: PaymentMethod | null;
  mealBrand: string;
  changeFor: 'exact' | number | 'other' | null;
  changeOther: string;
  cutlery: boolean;
  note: string;
  remember: boolean;
}

const drafts = new Map<string, CheckoutDraft>();

export const checkoutDraft = (slug: string): CheckoutDraft | undefined => drafts.get(slug);

/** Yalnız tarayıcıda (efekt içinden) çağrılır: sunucuda modül belleği bütün müşterilerce paylaşılır. */
export function saveCheckoutDraft(slug: string, draft: CheckoutDraft): void {
  if (typeof window !== 'undefined') drafts.set(slug, draft);
}

/** Sipariş verilince ve "Ben değilim" / "Bu cihazı unut"ta silinir. */
export function clearCheckoutDraft(slug: string): void {
  drafts.delete(slug);
}
