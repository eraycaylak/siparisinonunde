// Onaydan sonra çıkarılan ürünler (04 §4.12): panel kartı, detay çekmecesi, mutfak ve kurye aynı satırı gösterir.
// Mutfakta tutar gelmez, yalnız ürün yazar.

import { PackageMinus } from 'lucide-react';
import type { OrderDetailExt } from '@siparis/core/orders/contracts';
import { removedItemsText, type ItemsChange } from '@siparis/core/orders/item-reduction';
import { cn } from '@/lib/cn';
import { formatMoney } from '@/lib/format';

/** Fiş ürün çıkarılmadan önce basıldı ve sonra yenilenmedi: elde kalan fiş eskidir. */
export function reprintNeeded(d: Pick<OrderDetailExt, 'events' | 'card'>): boolean {
  const at = d.card.itemsChange ? Date.parse(d.card.itemsChange.at) : null;
  const printed = d.events.filter((e) => e.type === 'printed').map((e) => Date.parse(e.createdAt));
  return at != null && printed.length > 0 && printed.every((t) => t <= at);
}

export function ItemsChangeNote({ change, reprint = false, large = false }: { change: ItemsChange; reprint?: boolean; large?: boolean }) {
  return (
    <p className={cn('flex items-start gap-2 rounded-md border border-warning/40 bg-warning-bg px-3 py-2 font-semibold text-fg', large ? 'text-lg' : 'text-sm')}>
      <PackageMinus aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
      <span className="min-w-0 break-words">
        Çıkarıldı: {removedItemsText(change.removed)}
        {change.totalKurus != null ? <span className="block">Yeni tutar {formatMoney(change.totalKurus)}</span> : null}
        {reprint ? <span className="block">Fişi yeniden yazdırın.</span> : null}
      </span>
    </p>
  );
}
