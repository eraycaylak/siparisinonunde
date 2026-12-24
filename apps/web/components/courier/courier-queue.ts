// Kurye gönderim kuyruğu (04 §9.2; denetim KY-01): "Yola çıktım", "Teslim ettim" ve "Teslim edilemedi" önce bu telefona
// yazılır, sonra gönderilir. Bağlantı yokken ya da "Geri al" süresinde sayfa kapanırsa kayıp olmaz: ekran yeniden açılınca,
// bağlantı gelince ve her yoklamada sırayla gönderilir. Yalnız 2xx yanıtında silinir.
// Kayıtta müşteri adı, telefonu ve adresi yoktur (telefon paylaşılabilir); anahtar işletme + kurye başınadır.
// Saf kurallar burada ve testlidir; React bağı use-courier-queue.ts içindedir.

import type { CourierOrder, CourierOrdersResponse } from '@siparis/core/orders/contracts';
import { errorMessage, isApiError } from '@/lib/api';

export type CourierActionKind = 'on_the_way' | 'delivered' | 'undeliverable';

export interface CourierAction {
  id: string;
  orderId: string;
  number: number;
  kind: CourierActionKind;
  body: Record<string, string>;
  /** Bu ana kadar gönderilmez ("Geri al" süresi) */
  deadline: number;
  /** Düğmeye basıldığı an (ISO); sunucu saatleri buna göre yazar */
  occurredAt: string;
}

/** Sunucunun kabul etmediği işlem: kurye kapatana ya da aynı sipariş başarıyla gönderilene kadar ekranda kalır. */
export interface CourierRejection {
  orderId: string;
  number: number;
  message: string;
}

export interface CourierQueue {
  actions: CourierAction[];
  rejected: CourierRejection[];
}

export const EMPTY_QUEUE: CourierQueue = { actions: [], rejected: [] };

export const queueKey = (tenantId: string, userId: string) => `kurye-kuyruk:${tenantId}:${userId}`;

const KINDS: readonly string[] = ['on_the_way', 'delivered', 'undeliverable'];

function isAction(v: unknown): v is CourierAction {
  const a = v as CourierAction | null;
  return (
    !!a &&
    typeof a === 'object' &&
    typeof a.id === 'string' &&
    typeof a.orderId === 'string' &&
    typeof a.number === 'number' &&
    KINDS.includes(a.kind) &&
    !!a.body &&
    typeof a.body === 'object' &&
    typeof a.deadline === 'number' &&
    !Number.isNaN(Date.parse(a.occurredAt))
  );
}

/** Depodaki metin; bozuk kayıt ekranı düşürmez, tek bozuk satır ötekileri götürmez. */
export function parseQueue(raw: string | null): CourierQueue {
  if (!raw) return EMPTY_QUEUE;
  try {
    const v = JSON.parse(raw) as Partial<CourierQueue> | null;
    return {
      actions: Array.isArray(v?.actions) ? v.actions.filter(isAction) : [],
      rejected: Array.isArray(v?.rejected) ? v.rejected.filter((r) => typeof r?.orderId === 'string' && typeof r.message === 'string') : [],
    };
  } catch {
    return EMPTY_QUEUE;
  }
}

/** Kuyruğun sonuna ekler. Aynı siparişte aynı işlem bekliyorsa ilki geçerlidir (çift dokunuş). */
export function enqueueAction(q: CourierQueue, action: CourierAction): CourierQueue {
  if (q.actions.some((a) => a.orderId === action.orderId && a.kind === action.kind)) return q;
  return { actions: [...q.actions, action], rejected: q.rejected.filter((r) => r.orderId !== action.orderId) };
}

export function removeAction(q: CourierQueue, id: string): CourierQueue {
  return { ...q, actions: q.actions.filter((a) => a.id !== id) };
}

/** Sıradaki işlem: süresi dolmuş ve aynı siparişte önünde bekleyen başka işlem olmayan ilk kayıt. */
export function nextAction(q: CourierQueue, now: number): CourierAction | null {
  const seen = new Set<string>();
  for (const a of q.actions) {
    if (seen.has(a.orderId)) continue;
    seen.add(a.orderId);
    if (a.deadline <= now) return a;
  }
  return null;
}

/** Bir sonraki "Geri al" süresinin bitmesine kalan ms (bekleyen yoksa null). */
export function nextDeadlineIn(q: CourierQueue, now: number): number | null {
  const future = q.actions.map((a) => a.deadline - now).filter((d) => d > 0);
  return future.length ? Math.min(...future) : null;
}

/**
 * Gönderim hatası: `retry` → kayıt durur, sonra yeniden denenir (ağ, 5xx, 429, oturum kapanmış); `drop` → sunucu
 * işlemi kesin olarak kabul etmedi (iptal edilmiş, başka kuryeye verilmiş, geçersiz), kuryeye nedeni gösterilir.
 */
export function sendFailure(err: unknown): 'retry' | 'drop' {
  return isApiError(err) && [400, 404, 409, 422].includes(err.status) ? 'drop' : 'retry';
}

export function actionSent(q: CourierQueue, action: CourierAction): CourierQueue {
  return { actions: removeAction(q, action.id).actions, rejected: q.rejected.filter((r) => r.orderId !== action.orderId) };
}

export function actionRejected(q: CourierQueue, action: CourierAction, err: unknown): CourierQueue {
  const message = isApiError(err) && err.status === 404 ? 'Bu sipariş artık sizde değil. İşletmeye sorun.' : errorMessage(err);
  return {
    actions: removeAction(q, action.id).actions,
    rejected: [...q.rejected.filter((r) => r.orderId !== action.orderId), { orderId: action.orderId, number: action.number, message }],
  };
}

const PATHS: Record<CourierActionKind, string> = { on_the_way: 'on-the-way', delivered: 'delivered', undeliverable: 'undeliverable' };

export function actionRequest(a: CourierAction): { path: string; body: Record<string, string> } {
  return { path: `/courier/orders/${a.orderId}/${PATHS[a.kind]}`, body: { ...a.body, occurredAt: a.occurredAt } };
}

/** Gönderilen işlemi listeye işler: yeni liste gelene kadar kart eski düğmeleriyle görünmesin. */
export function applySent(data: CourierOrdersResponse, a: CourierAction): CourierOrdersResponse {
  if (a.kind === 'delivered') {
    if (!data.items.some((o) => o.id === a.orderId)) return data;
    return { ...data, items: data.items.filter((o) => o.id !== a.orderId), deliveredToday: data.deliveredToday + 1 };
  }
  if (a.kind === 'on_the_way') return { ...data, items: data.items.map((o) => (o.id === a.orderId ? { ...o, status: 'on_the_way', onTheWayAt: a.occurredAt } : o)) };
  return data;
}

/** Kartta gösterilen sipariş: bekleyen "Yola çıktım" uygulanmış sayılır, kurye bağlantı beklemeden teslim edebilir. */
export function orderWithQueue(o: CourierOrder, actions: readonly CourierAction[]): CourierOrder {
  const out = actions.find((a) => a.orderId === o.id && a.kind === 'on_the_way');
  return out && o.status !== 'on_the_way' ? { ...o, status: 'on_the_way', onTheWayAt: out.occurredAt } : o;
}

/** Listeye yeni düşen siparişler (ses/titreşim için); ilk yüklemede (`known` null) hiçbiri yeni sayılmaz. */
export function newlyAssigned(known: ReadonlySet<string> | null, items: readonly Pick<CourierOrder, 'id'>[]): string[] {
  return known ? items.filter((o) => !known.has(o.id)).map((o) => o.id) : [];
}

/** Tutarı son listeden beri düşen siparişler (işletme ürün çıkardı): kurye eski tutarı istemesin. */
export function reducedOrders<T extends Pick<CourierOrder, 'id' | 'totalKurus'>>(before: ReadonlyMap<string, number>, items: readonly T[]): T[] {
  return items.filter((o) => (before.get(o.id) ?? 0) > o.totalKurus);
}
