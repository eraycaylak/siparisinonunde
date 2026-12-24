'use client';

// Biten siparişten sonra yol (MK-10, 03 §7.2): [Aynısını sipariş ver] güncel menüyle sepeti kurar ve ödeme sayfasını
// açar; menüden kalkan ürün ve seçenek önce söylenir. Ürün notu taşınmaz (takip bağlantısı iletilebilir). Fiyatı yine
// sunucu hesaplar. [Menüye dön] her durumda çalışır.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RotateCcw, UtensilsCrossed } from 'lucide-react';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import type { TrackResponseExt } from '@siparis/core/orders/contracts';
import { Alert, Button, Dialog } from '@/components/ui';
import { planReorder, type ReorderPlan } from '@/components/storefront/menu-logic';
import { apiFetch, errorMessage } from '@/lib/api';
import { lineKey, useCart } from '@/lib/cart';
import { storefrontHref } from '@/lib/storefront-url';

export function ReorderBox({ slug, items }: { slug: string; items: TrackResponseExt['order']['items'] }) {
  const router = useRouter();
  const cart = useCart(slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<ReorderPlan | null>(null);

  const fill = (p: ReorderPlan) => {
    for (const line of p.lines) {
      // İkinci basışta adet katlanmaz: yalnız eksik kalan eklenir
      const have = cart.lines.find((l) => l.key === lineKey(line))?.quantity ?? 0;
      if (have < line.quantity) cart.add({ ...line, quantity: line.quantity - have });
    }
    router.push(storefrontHref(slug, '/siparis'));
  };

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const store = await apiFetch<StorefrontView>(`/store/${encodeURIComponent(slug)}`, { timeoutMs: 10_000 });
      const p = planReorder(
        items.map((i) => ({ productId: i.productId ?? null, name: i.name, quantity: i.quantity, optionIds: i.optionIds ?? [], optionsRemoved: i.optionsRemoved })),
        store,
      );
      if (p.notices.length || !p.lines.length) setPlan(p);
      else fill(p);
    } catch (e) {
      setError(errorMessage(e, 'Menü açılamadı. Tekrar deneyin.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {items.some((i) => i.productId) ? (
          <Button size="lg" className="flex-1" onClick={() => void start()} loading={busy}>
            <RotateCcw aria-hidden /> Aynısını sipariş ver
          </Button>
        ) : null}
        <Link
          href={storefrontHref(slug)}
          className="inline-flex min-h-hit-primary flex-1 items-center justify-center gap-2 rounded-md border border-border-strong px-4 text-lg font-semibold"
        >
          <UtensilsCrossed aria-hidden className="size-5" /> Menüye dön
        </Link>
      </div>
      {error ? <Alert variant="danger">{error}</Alert> : null}
      <Dialog
        open={plan !== null}
        onOpenChange={(open) => {
          if (!open) setPlan(null);
        }}
        title={plan?.lines.length ? 'Sepetiniz güncellendi' : 'Bu siparişteki ürünler şu an satışta değil'}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPlan(null)}>
              Vazgeç
            </Button>
            {plan?.lines.length ? <Button onClick={() => fill(plan)}>Devam et</Button> : null}
          </>
        }
      >
        <ul className="flex list-disc flex-col gap-1 ps-5 text-base">
          {(plan?.notices ?? []).map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
