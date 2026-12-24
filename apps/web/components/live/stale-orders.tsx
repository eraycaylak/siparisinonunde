'use client';

// Açık kalan siparişler (04 §4.8): tahmini saatinden 3 saat sonra hâlâ kapatılmamış siparişler. İşletme "Teslim edildi"ye
// basmayı unutunca ciroya girmez ve sütunları doldurur. Kendiliğinden kapatılmaz; tek tek ya da toplu, işletme kapatır.

import { useState } from 'react';
import { CheckCheck, XCircle } from 'lucide-react';
import { isStaleOpenOrder } from '@siparis/core/order-fsm';
import type { OrderCard } from '@siparis/core/orders/contracts';
import { Button, ConfirmDialog, StatusBadge } from '@/components/ui';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useOrderSheets } from '@/components/orders/order-sheets';

export function splitStale(cards: readonly OrderCard[], now: number): { stale: OrderCard[]; live: OrderCard[] } {
  const stale = cards.filter((c) => isStaleOpenOrder(c, now));
  return { stale, live: stale.length ? cards.filter((c) => !stale.includes(c)) : [...cards] };
}

export function StaleOrders({ cards, truncated = false }: { cards: OrderCard[]; truncated?: boolean }) {
  const { actions, openDetail } = useOrderSheets();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState<'delivered' | 'cancelled' | null>(null);
  const close = async (key: string, ids: string[], to: 'delivered' | 'cancelled') => {
    setBusy(key);
    await actions.closeStale(ids, to);
    setBusy(null);
  };
  /** Sunucu tek istekte en çok 100 sipariş kapatır; kalanlar aynı düğmeyle devam eder. */
  const all = cards.slice(0, 100).map((c) => c.id);
  const batch = all.length;
  return (
    <section aria-label="Açık kalan siparişler" className="flex flex-col gap-2 rounded-lg border-2 border-warning bg-surface-raised p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold">Açık kalan siparişler ({cards.length})</h2>
        {cards.length > 1 ? (
          <span className="ms-auto flex flex-wrap gap-2">
            <Button size="sm" variant="success" disabled={Boolean(busy)} onClick={() => setConfirmAll('delivered')}>
              <CheckCheck aria-hidden /> Hepsi teslim edildi
            </Button>
            <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => setConfirmAll('cancelled')}>
              Hepsini iptal et
            </Button>
          </span>
        ) : null}
      </div>
      <p className="text-sm text-fg-muted">Tahmini saatinin üzerinden 3 saatten çok geçti. &quot;Teslim edildi&quot; derseniz ödemesi alınmış sayılır ve ciroya yazılır. Müşteriye mesaj gitmez.</p>
      {truncated ? <p className="text-sm font-semibold">Açık sipariş çok fazla, en eskileri burada görünmüyor. Bunları kapattıkça kalanlar listelenir.</p> : null}
      <ul className="flex flex-col divide-y divide-border">
        {cards.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-2 py-1">
            <button type="button" onClick={() => openDetail(c.id)} className="min-h-hit font-bold tabular-nums underline-offset-4 hover:underline">
              #{c.number}
            </button>
            <StatusBadge status={c.status} size="sm" />
            <span className="text-sm text-fg-muted">
              {formatDateTime(c.placedAt)}
              {c.totalKurus != null ? ` · ${formatMoney(c.totalKurus)}` : ''}
            </span>
            <span className="ms-auto flex flex-wrap gap-2">
              <Button size="sm" variant="success" disabled={Boolean(busy)} loading={busy === `${c.id}:ok`} onClick={() => void close(`${c.id}:ok`, [c.id], 'delivered')}>
                Teslim edildi
              </Button>
              <Button size="sm" variant="ghost" disabled={Boolean(busy)} loading={busy === `${c.id}:no`} onClick={() => void close(`${c.id}:no`, [c.id], 'cancelled')}>
                <XCircle aria-hidden /> İptal
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={confirmAll !== null}
        onOpenChange={(v) => {
          if (!v) setConfirmAll(null);
        }}
        title={confirmAll === 'cancelled' ? `${batch} sipariş iptal edilsin mi?` : `${batch} sipariş teslim edildi mi?`}
        description={
          confirmAll === 'cancelled'
            ? 'Bu işlem geri alınamaz. İptal edilen sipariş ciroya girmez. Müşterilere mesaj gitmez.'
            : 'Bu işlem geri alınamaz. Ödemeleri alınmış sayılır ve ciroya yazılır. Teslim edilmeyen sipariş varsa önce onu iptal edin. Müşterilere mesaj gitmez.'
        }
        confirmLabel={confirmAll === 'cancelled' ? 'Evet, iptal et' : 'Evet, teslim edildi'}
        onConfirm={async () => {
          const to = confirmAll!;
          await close('all', all, to);
          setConfirmAll(null);
        }}
        loading={busy === 'all'}
      />
    </section>
  );
}
