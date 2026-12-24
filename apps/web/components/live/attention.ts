// Yeni sipariş dışındaki "hemen bakın" uyarıları (04 §4.9, §9.2, §13 SES-06/07): müşteri iptal istedi, sipariş iptal oldu,
// kurye teslim edemedi. SSE olayından değil VERİDEN türetilir: sayfa yenilense, bağlantı kopup gelse de uyarı kaybolmaz.

import { DELIVERY_FAILURE_REASON_LABELS } from '@siparis/core/orders/delivery';
import type { OrderCard } from '@siparis/core/orders/contracts';

export type NoticeKind = 'cancel_request' | 'delivery_failed' | 'cancelled';

export interface OrderNotice {
  /** Aynı olay için tek anahtar; yeni bir deneme/iptal yeni anahtar üretir. */
  key: string;
  kind: NoticeKind;
  orderId: string;
  number: number;
  /** Kısa cümle, sipariş numarası olmadan. */
  text: string;
}

/** İptal uyarısı en çok bu kadar geriye bakar: sabah açılan panel dünkü iptalleri göstermesin. */
export const CANCEL_NOTICE_MS = 60 * 60_000;
/** Mutfak uyarısı: sunucu da mutfağa yalnız bu kadar yeni iptalleri gönderir. */
export const KITCHEN_CANCEL_NOTICE_MS = 15 * 60_000;

const cancelledAtMs = (c: OrderCard) => Date.parse(c.cancelledAt ?? c.updatedAt);

/** Uyarılar, önem sırasıyla: karar bekleyen iptal talebi, teslim edilemeyen sipariş, iptal olan sipariş. */
export function orderNotices(input: {
  items: readonly OrderCard[];
  completed: readonly OrderCard[];
  now: number;
  /** Bu cihazdan iptal edilenler (kasiyer kendi yaptığını uyarı olarak görmez). */
  own?: ReadonlySet<string>;
  kitchen?: boolean;
}): OrderNotice[] {
  const { items, completed, now, own, kitchen } = input;
  if (kitchen) {
    return completed
      .filter((c) => c.status === 'cancelled' && c.acceptedAt && !c.onTheWayAt && c.testKind !== 'canary' && now - cancelledAtMs(c) < KITCHEN_CANCEL_NOTICE_MS)
      .map((c) => ({ key: `cancelled:${c.id}`, kind: 'cancelled', orderId: c.id, number: c.number, text: 'iptal edildi, yapmayın' }));
  }
  const requests: OrderNotice[] = [];
  const failures: OrderNotice[] = [];
  for (const c of items) {
    if (c.testKind === 'canary') continue;
    if (c.cancelRequested) {
      requests.push({ key: `cancel_request:${c.id}`, kind: 'cancel_request', orderId: c.id, number: c.number, text: 'müşteri iptal istiyor' });
    }
    if (c.status === 'on_the_way' && c.lastDeliveryFailure) {
      failures.push({
        key: `delivery_failed:${c.id}:${c.deliveryAttempts ?? 1}`,
        kind: 'delivery_failed',
        orderId: c.id,
        number: c.number,
        text: `teslim edilemedi · ${DELIVERY_FAILURE_REASON_LABELS[c.lastDeliveryFailure.reason]}`,
      });
    }
  }
  const cancelled = completed
    .filter(
      (c) =>
        c.status === 'cancelled' &&
        c.testKind !== 'canary' &&
        (c.cancelledBy === 'customer' || c.cancelledBy === 'system') &&
        // Hiç doğrulanmamış sipariş işletmenin önüne düşmemişti; iptali de haber değildir
        Boolean(c.verifiedAt) &&
        !own?.has(c.id) &&
        now - cancelledAtMs(c) < CANCEL_NOTICE_MS,
    )
    .map<OrderNotice>((c) => ({
      key: `cancelled:${c.id}`,
      kind: 'cancelled',
      orderId: c.id,
      number: c.number,
      text: c.cancelledBy === 'customer' ? 'müşteri iptal etti' : c.cancelReason === 'tenant_no_response' ? 'onaylanmadığı için iptal oldu' : 'iptal oldu',
    }));
  return [...requests, ...failures, ...cancelled];
}

/** Görülmemiş uyarılar. */
export function unseenNotices(notices: readonly OrderNotice[], seen: ReadonlySet<string>): OrderNotice[] {
  return notices.filter((n) => !seen.has(n.key));
}

/** Artık geçerli olmayan anahtarlar atılır: reddedilen talepten sonra gelen ikinci iptal talebi yeniden uyarır. */
export function pruneSeen(seen: ReadonlySet<string>, notices: readonly OrderNotice[]): ReadonlySet<string> {
  const alive = new Set(notices.map((n) => n.key));
  const next = [...seen].filter((k) => alive.has(k));
  return next.length === seen.size ? seen : new Set(next);
}

/** Bu cihazda iptal edilen siparişler (sayfa ömrü boyunca). */
const ownCancelled = new Set<string>();
/** İstek sürerken işaretli durur (SSE olayı yanıttan önce gelebilir); başarısızsa işaret kalkar. */
export async function asOwnCancel<T>(orderId: string, run: () => Promise<T>): Promise<T> {
  ownCancelled.add(orderId);
  try {
    return await run();
  } catch (err) {
    ownCancelled.delete(orderId);
    throw err;
  }
}
export const ownCancels = (): ReadonlySet<string> => ownCancelled;
