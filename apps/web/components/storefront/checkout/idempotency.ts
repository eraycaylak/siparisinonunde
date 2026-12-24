// Sipariş gönderim anahtarı (03 K13/K23; CLAUDE.md kural 6). Bağlantı kopup sayfa yenilenirse aynı sepet AYNI anahtarla
// gider ve ikinci sipariş oluşmaz. sessionStorage'da durur (sekmeyle biter, kişisel veri içermez); kullanılamıyorsa
// bellekte. Ömrü kısadır: saatler sonra bilerek verilen aynı sipariş eskisine bağlanmasın.

import { newIdempotencyKey } from '@/lib/api';

export const IDEM_TTL_MS = 30 * 60_000;

const memory = new Map<string, { key: string; at: number }>();
const storageKey = (slug: string) => `checkout:${slug}:idem`;

function read(slug: string): { key: string; at: number } | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey(slug));
    if (raw) {
      const v = JSON.parse(raw) as { key?: unknown; at?: unknown };
      if (typeof v?.key === 'string' && v.key && typeof v.at === 'number') return { key: v.key, at: v.at };
    }
  } catch {
    /* gizli sekme vb. — bellekte devam */
  }
  return memory.get(slug) ?? null;
}

/** Gönderimden hemen önce çağrılır: süren denemenin anahtarı ya da yeni (ve o an saklanan) anahtar. */
export function checkoutIdempotencyKey(slug: string, now = Date.now()): string {
  const cur = read(slug);
  if (cur && now - cur.at >= 0 && now - cur.at < IDEM_TTL_MS) return cur.key;
  const next = { key: newIdempotencyKey(), at: now };
  memory.set(slug, next);
  try {
    window.sessionStorage.setItem(storageKey(slug), JSON.stringify(next));
  } catch {
    /* bellekte durur */
  }
  return next.key;
}

export function clearCheckoutIdempotencyKey(slug: string): void {
  memory.delete(slug);
  try {
    window.sessionStorage.removeItem(storageKey(slug));
  } catch {
    /* yok */
  }
}

/**
 * Bu yanıt siparişin OLUŞMADIĞINI kesin söylüyor mu (yeni anahtar gerekir)? `order_already_created` önceki siparişi
 * gösterir; 408/429'da ise kaybolan ilk deneme başarılı olmuş olabilir: ikisinde de anahtar korunur.
 */
export function rejectsAttempt(status: number, code: string): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429 && code !== 'order_already_created';
}
