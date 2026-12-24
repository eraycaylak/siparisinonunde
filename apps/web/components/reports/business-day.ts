'use client';

// Panelin "bugün"ü İŞ GÜNÜDÜR (04 §11.1): gece 01.30'da hâlâ akşamın kasası. Sınır saati şubeye aittir ve sunucudan
// gelir; yanıt gelene kadar varsayılan sınırla (05.00) hesaplanır.

import { businessDateString } from '@siparis/core';
import type { BusinessDay } from '@siparis/core/settings/contracts';
import { useApiQuery } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { addDays } from './data-export';

export function useBusinessDay(): { today: string; ready: boolean } {
  const q = useApiQuery<BusinessDay>(['panel', 'reports', 'today'], '/panel/reports/today', { staleTime: 60_000, refetchInterval: 5 * 60_000 });
  return { today: q.data?.today ?? businessDateString(new Date()), ready: !q.isPending };
}

const label = (date: string) => formatDate(`${date}T12:00:00+03:00`);

/** "20 Eyl 05.00 – 21 Eyl 05.00": gün sonu raporunun kapsadığı aralık. */
export function businessDayRangeLabel(date: string, cutoff: string): string {
  const at = cutoff.replace(':', '.');
  return `${label(date)} ${at} – ${label(addDays(date, 1))} ${at} arası`;
}
