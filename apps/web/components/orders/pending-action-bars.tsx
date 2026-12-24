'use client';

// "Geri al" şeritleri (04 §4.7, §4.8): panel kabuğunda durur, hangi ekrana geçilirse geçilsin görünür ve sayar.
// Ret 30 sn (sunucudaki rejection_scheduled_at'ten), durum geçişi 5 sn (advance-queue).

import { useEffect, useSyncExternalStore } from 'react';
import { WifiOff } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ActiveOrdersResponse } from '@siparis/core/orders/contracts';
import { Button, ConfirmUndoBar, UndoBarRegion } from '@/components/ui';
import { errorMessage, useApiQuery } from '@/lib/api';
import { currentRole, type Me } from '@/lib/auth';
import { advanceQueue, advanceQueueKey, type AdvanceEntry, type AdvanceTarget } from './advance-queue';
import { ORDERS_ACTIVE_KEY, ORDERS_LIST_KEY, orderActions, orderDetailKey, upsertCard } from './api';
import { rejectLabel } from './labels';
import { useOrderActions } from './use-order-actions';

const ADVANCE_LABELS: Record<AdvanceTarget, string> = {
  preparing: 'Hazırlanıyor olarak işaretlendi',
  ready: 'Hazır olarak işaretlendi',
  on_the_way: 'Yola çıktı olarak işaretlendi',
  delivered: 'Teslim edildi olarak işaretlendi',
};

const NONE: readonly AdvanceEntry[] = [];

export function useAdvances(): readonly AdvanceEntry[] {
  return useSyncExternalStore(advanceQueue.subscribe, advanceQueue.snapshot, () => NONE);
}

/** Zayıf bağlantıda asılı kalan istek kuyruğu kilitlemesin. */
const SEND_TIMEOUT_MS = 15_000;

export function PendingActionBars({ me }: { me: Me }) {
  const qc = useQueryClient();
  const actions = useOrderActions();
  const advances = useAdvances();
  const active = useApiQuery<ActiveOrdersResponse>(ORDERS_ACTIVE_KEY, null);
  const kitchen = currentRole(me) === 'kitchen';
  const key = me.tenant ? advanceQueueKey(me.tenant.id, me.user.id) : null;

  useEffect(() => {
    if (!key) return;
    advanceQueue.open(key, {
      send: async (e, { keepalive }) => {
        const res = await orderActions.advance(e.orderId, e.to, undefined, { keepalive, timeoutMs: SEND_TIMEOUT_MS });
        upsertCard(qc, res.order);
        void qc.invalidateQueries({ queryKey: orderDetailKey(e.orderId) });
        void qc.invalidateQueries({ queryKey: ORDERS_LIST_KEY });
      },
      rejected: (e, err, silent) => {
        if (!silent) toast.error(`#${e.number}: ${errorMessage(err, 'İşlem yapılamadı. Tekrar deneyin.')}`);
        void qc.invalidateQueries({ queryKey: ORDERS_ACTIVE_KEY });
        void qc.invalidateQueries({ queryKey: orderDetailKey(e.orderId) });
      },
    });
  }, [key, qc]);

  useEffect(() => {
    const leave = () => void advanceQueue.flush({ keepalive: true });
    const visibility = () => (document.visibilityState === 'hidden' ? leave() : advanceQueue.kick());
    window.addEventListener('pagehide', leave);
    window.addEventListener('online', advanceQueue.kick);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('online', advanceQueue.kick);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  const pendingRejects = (active.data?.items ?? []).filter((c) => c.status === 'new' && c.rejectionScheduledAt);
  return (
    <UndoBarRegion>
      {pendingRejects.map((c) => (
        <ConfirmUndoBar
          key={`rej-${c.id}-${c.rejectionScheduledAt}`}
          message={`#${c.number} reddediliyor · ${rejectLabel(c.rejectionReason)}`}
          deadline={new Date(c.rejectionScheduledAt!).getTime() + 30_000}
          onUndo={() => void actions.undoReject(c.id).catch(() => undefined)}
          disabled={kitchen}
        />
      ))}
      {advances.map((a) =>
        a.attempts > 0 ? (
          advanceQueue.isSending(a.orderId) && a.attempts === 1 ? null : (
            <div key={`adv-${a.orderId}`} className="pointer-events-auto flex w-full items-center gap-3 rounded-lg bg-ink px-4 py-2 text-white shadow-lg" data-print-hide>
              <WifiOff aria-hidden className="size-5 shrink-0" />
              <span className="min-w-0 flex-1 text-base font-semibold">
                #{a.number} · {ADVANCE_LABELS[a.to]}. Henüz gönderilemedi, bağlantı gelince gönderilecek.
              </span>
              <Button variant="brand" size="md" onClick={() => advanceQueue.undo(a.orderId)}>
                Vazgeç
              </Button>
            </div>
          )
        ) : (
          <ConfirmUndoBar
            key={`adv-${a.orderId}-${a.deadline}`}
            tone="neutral"
            message={`#${a.number} · ${ADVANCE_LABELS[a.to]}`}
            deadline={a.deadline}
            onUndo={() => advanceQueue.undo(a.orderId)}
          />
        ),
      )}
    </UndoBarRegion>
  );
}
