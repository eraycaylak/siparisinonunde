'use client';

/** Canlı vitrin verisi: sunucudan gelen ilk yanıtla başlar, açık kaldıkça tazelenir (menü ve ödeme sayfası aynı önbelleği kullanır). */
import { useQuery } from '@tanstack/react-query';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import { apiFetch, type ApiError } from '@/lib/api';
import { orderingStatus } from './format';

export function useStore(slug: string, initial: StorefrontView | null) {
  return useQuery<StorefrontView, ApiError>({
    queryKey: ['store', slug],
    queryFn: ({ signal }) => apiFetch<StorefrontView>(`/store/${encodeURIComponent(slug)}`, { signal, timeoutMs: 10_000 }),
    initialData: initial ?? undefined,
    staleTime: 15_000,
    // Tükendi/açık-kapalı değişimleri açık sayfaya da yansısın; kapalıyken açılış daha sık yoklanır
    refetchInterval: (q) => (q.state.data && !orderingStatus(q.state.data).acceptsOrders ? 20_000 : 60_000),
  });
}
