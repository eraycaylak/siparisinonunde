'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Circle, CircleDashed, Pause } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import { OrderingStateBadge } from '@/components/ui/status-badge';
import { usePanelStream } from '@/components/panel/stream-provider';
import { cn } from '@/lib/cn';
import { currentBranchId, currentRole, useMe } from '@/lib/auth';
import { ORDERING_STATE_UI_LABELS } from '@/lib/labels';
import { OrderingStateControls, orderingDetail, useLiveBranchState, type LiveBranchState } from './ordering-state';

const DOT: Record<LiveBranchState['orderingState'], string> = {
  open: 'fill-status-ready-fg text-status-ready-fg',
  busy: 'fill-warning text-warning',
  paused: 'text-fg-muted',
  closed: 'fill-fg-muted text-fg-muted',
};

/**
 * Panel üst çubuğu sipariş alma durumu (04 §2.2, §4.10). Sahip/yönetici/kasiyer dokununca hızlı aksiyonlar açılır:
 * "Sipariş almayı durdur (15/30/60 dk / kapanışa kadar)" ve "Yoğunum (+10/+20 dk)". Mutfak yalnız durumu görür.
 */
export function OrderingQuickActions() {
  const me = useMe();
  const role = currentRole(me.data);
  const canControl = role === 'owner' || role === 'manager' || role === 'cashier';
  const branchId = currentBranchId(me.data);
  const live = useLiveBranchState(canControl ? branchId : null);
  const stream = usePanelStream();
  const [open, setOpen] = useState(false);
  const s: LiveBranchState | null = canControl ? live.state : (stream?.branchState ?? null);
  if (!s) return null;
  // Yayına çıkmamış sayfa sipariş almaz: şube "açık" olsa da "Sipariş alıyor" denmez. Durdurma ve kapanış olduğu gibi görünür.
  if (me.data?.tenant && !me.data.tenant.webLiveAt && (s.orderingState === 'open' || s.orderingState === 'busy')) {
    const canSetup = role === 'owner' || role === 'manager';
    const badge = (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-fg-muted">
        <CircleDashed aria-hidden className="size-4" />
        <span className="hidden sm:inline">Yayında değil</span>
      </span>
    );
    return canSetup ? (
      <Link
        href="/panel/kurulum"
        aria-label="Sipariş alma durumu: Yayında değil. Kuruluma git"
        className="inline-flex min-h-hit min-w-hit items-center justify-center rounded-md px-2 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {badge}
      </Link>
    ) : (
      <span className="inline-flex min-h-hit items-center px-2" aria-label="Sipariş alma durumu: Yayında değil" role="img">
        {badge}
      </span>
    );
  }
  const detail = orderingDetail(s);
  const label = `Sipariş alma durumu: ${ORDERING_STATE_UI_LABELS[s.orderingState]}${detail ? ` (${detail})` : ''}`;

  if (!canControl) {
    return (
      <span className="hidden min-h-hit items-center px-2 sm:inline-flex" aria-label={label}>
        <OrderingStateBadge state={s.orderingState} detail={detail} />
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={label}
        className="inline-flex min-h-hit min-w-hit items-center justify-center rounded-md px-2 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span className="sm:hidden" aria-hidden>
          {s.orderingState === 'paused' ? <Pause className="size-5 text-fg-muted" /> : <Circle className={cn('size-4', DOT[s.orderingState])} />}
        </span>
        <OrderingStateBadge state={s.orderingState} detail={detail} className="hidden sm:inline-flex" />
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Sipariş alma durumu" description="Yoğun ya da ara verdiğiniz zamanlarda buradan değiştirin.">
        <OrderingStateControls branchId={branchId} onDone={() => setOpen(false)} />
        {role !== 'cashier' ? (
          <Link href="/panel/ayarlar/sube" className="mt-4 inline-flex min-h-hit items-center text-sm font-semibold text-fg underline underline-offset-4" onClick={() => setOpen(false)}>
            Şube ayarları
          </Link>
        ) : null}
      </Sheet>
    </>
  );
}
