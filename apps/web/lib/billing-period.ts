// Yönetici "Ödeme kaydet" formunun önerdiği dönem (05 A-08). Tarihler İstanbul gün anahtarıdır (YYYY-AA-GG); öneri
// değiştirilebilir, bağlayıcı denetim sunucudadır (services/admin/billing.ts).

import type { BillingPeriod } from '@siparis/core/plans';
import { toIstanbulDateKey } from './format';

const DAY = 86_400_000;
const parse = (key: string) => new Date(`${key}T00:00:00Z`);
const key = (d: Date) => d.toISOString().slice(0, 10);

/** Ay sonu taşmaz: 31 Ocak + 1 ay = 28/29 Şubat. */
export function addMonthsToKey(dateKey: string, months: number): string {
  const d = parse(dateKey);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0));
  target.setUTCDate(Math.min(d.getUTCDate(), target.getUTCDate()));
  return key(target);
}

/**
 * Yeni dönem, süren dönemin (yoksa süren denemenin) bittiği günün ertesinde başlar: müşteri ödediği ya da deneme
 * hakkı olan günü kaybetmez. Süresi geçmişse bugün başlar.
 */
export function suggestedPeriod(
  t: { currentPeriodEnd: string | null; trialEndsAt: string | null },
  period: BillingPeriod,
  now: Date,
): { start: string; end: string } {
  const today = toIstanbulDateKey(now);
  const runsUntil = [t.currentPeriodEnd, t.trialEndsAt].find((v) => v && new Date(v) > now);
  const base = runsUntil ? toIstanbulDateKey(runsUntil) : today;
  return {
    start: runsUntil ? key(new Date(parse(base).getTime() + DAY)) : today,
    end: addMonthsToKey(base, period === 'yearly' ? 12 : 1),
  };
}

/** Gün anahtarı → an (İstanbul). Dönem bitişi günün sonudur: o gün boyunca hizmet sürer. */
export const dayStart = (dateKey: string): string => `${dateKey}T00:00:00+03:00`;
export const dayEnd = (dateKey: string): string => `${dateKey}T23:59:00+03:00`;
