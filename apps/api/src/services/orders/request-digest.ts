// Aynı idempotency anahtarı + DEĞİŞMİŞ içerik (03 K13): yanıtı kaybolan müşteri notu/adresi değiştirip yeniden onaylarsa
// sunucu eski siparişi "tamam" diye döndürmemeli. Sipariş, istek gövdesinin özetini `source_meta.requestDigest`te taşır.
//
// Düz sha256 DEĞİL HMAC: KVKK silmesi `source_meta`yı temizlemez; anahtarsız özetten telefon/adres denenerek bulunabilirdi.

import { normalizeTrMobile, type CreateOrderRequest } from '@siparis/core';
import { hmacSha256Hex } from '../../lib/tokens';
import type { OrderRow } from './summary';

const text = (v: string | null | undefined) => (v ?? '').trim();

/** Siparişin içeriğini belirleyen alanlar. Çerez seçimi (`rememberDevice`) ve onay işareti içerik değildir. */
export function orderRequestDigest(secret: string, body: CreateOrderRequest & { expectedTotalKurus?: number }): string {
  const content = [
    body.items.map((i) => [i.productId, i.quantity, [...i.optionIds].sort(), text(i.note)]),
    body.fulfillmentType,
    text(body.neighborhood),
    body.zoneId ?? '',
    text(body.addressLine),
    text(body.directions),
    text(body.customerName),
    normalizeTrMobile(body.customerPhone) ?? text(body.customerPhone),
    body.paymentMethod,
    body.mealCardBrand ?? '',
    body.changeForKurus ?? null,
    body.wantsCutlery,
    text(body.note),
    body.expectedTotalKurus ?? null,
  ];
  return hmacSha256Hex(secret, `order_request:${JSON.stringify(content)}`);
}

/** Tekrar isteği aynı içeriği mi taşıyor. Özeti olmayan eski kayıtta karşılaştırma yapılamaz → aynı sayılır. */
export function sameOrderRequest(order: OrderRow, digest: string): boolean {
  const saved = (order.sourceMeta as { requestDigest?: unknown } | null)?.requestDigest;
  return typeof saved !== 'string' || saved === digest;
}
