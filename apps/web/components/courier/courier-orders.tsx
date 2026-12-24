'use client';

// Kurye görünümü (K-02/K-03, 04 §9.2): atanmış siparişler, adres + tarif, harita bağlantıları, müşteriyi ara,
// ödeme tipi + tahsilat + para üstü, "Yola çıktım" / "Teslim ettim" / "Teslim edilemedi". SSE yok: 30 sn yoklama.
// Teslim 5 sn "Geri al" penceresinden sonra gönderilir (yanlışlıkla basılan teslim geri alınabilsin). Üç işlem de önce
// telefona yazılır (courier-queue.ts): bağlantı koparsa ya da sayfa kapanırsa kaybolmaz.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bike, ChevronDown, ChevronUp, MapPin, Package, PackageX, Phone, RefreshCw } from 'lucide-react';
import type { CourierOrder, CourierOrdersResponse } from '@siparis/core/orders/contracts';
import type { OrderStatus } from '@siparis/core/enums';
import { Alert, Badge, Button, ConfirmUndoBar, EmptyState, IconButton, Spinner, StatusBadge, UndoBarRegion } from '@/components/ui';
import { errorMessage, useApiQuery } from '@/lib/api';
import { ME_QUERY_KEY, useMe } from '@/lib/auth';
import { formatMoney, formatRelative, formatTime } from '@/lib/format';
import { alarmSound } from '@/components/live/alarm-sound';
import { mapAddress, mapLinks, paymentCourierLabel, telHref } from '@/components/orders/labels';
import { ItemsChangeNote } from '@/components/orders/items-change-note';
import { OrderItems } from '@/components/orders/order-items';
import { DeliverSheet, UndeliverableSheet } from './courier-deliver';
import { canReportUndeliverable, deliverBody, deliveryFailureText, DELIVER_UNDO_MS } from './courier-logic';
import { CourierPush } from './courier-push';
import { applySent, newlyAssigned, orderWithQueue, queueKey, reducedOrders, type CourierActionKind, type CourierRejection } from './courier-queue';
import { useCourierQueue } from './use-courier-queue';

const KEY = ['courier', 'orders'] as const;

const SENT_TEXT: Record<CourierActionKind, (n: number) => string> = {
  on_the_way: (n) => `#${n} yolda.`,
  delivered: (n) => `#${n} teslim edildi.`,
  undeliverable: (n) => `#${n} için işletmeye bildirildi.`,
};

export function CourierOrders() {
  const qc = useQueryClient();
  const me = useMe();
  // networkMode: telefon "çevrimdışı" derken sorgu askıda kalmasın; hata görünür ve eldeki liste ekranda kalır (KY-02)
  const q = useApiQuery<CourierOrdersResponse>(KEY, '/courier/orders', {
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
    staleTime: 5_000,
    timeoutMs: 20_000,
    networkMode: 'always',
  });
  const [open, setOpen] = useState<string | null>(null);
  const [deliver, setDeliver] = useState<CourierOrder | null>(null);
  const [failed, setFailed] = useState<CourierOrder | null>(null);

  const { queue, add, undo, dismiss, flush } = useCourierQueue(queueKey(me.data?.tenant?.id ?? '', me.data?.user.id ?? ''), {
    settled: (action, sent) => {
      if (sent) {
        void qc.cancelQueries({ queryKey: KEY });
        qc.setQueryData<CourierOrdersResponse>(KEY, (data) => data && applySent(data, action));
        toast.success(SENT_TEXT[action.kind](action.number));
      }
      void qc.invalidateQueries({ queryKey: KEY });
    },
    unauthorized: () => void qc.invalidateQueries({ queryKey: ME_QUERY_KEY }),
  });
  // Her yoklamada (başarılı ya da değil) bekleyenler yeniden denenir
  useEffect(() => void flush(), [flush, q.dataUpdatedAt, q.errorUpdatedAt]);

  useNewOrderCue(q.data?.items);

  const now = Date.now();
  const undoable = queue.actions.filter((a) => a.kind === 'delivered' && a.deadline > now);
  const waiting = queue.actions.filter((a) => a.deadline <= now);
  const undoBars = (
    <UndoBarRegion>
      {undoable.map((a) => (
        <ConfirmUndoBar
          key={a.id}
          tone="neutral"
          message={`#${a.number} teslim edildi olarak işaretlendi`}
          deadline={a.deadline}
          seconds={DELIVER_UNDO_MS / 1000}
          onUndo={() => undo(a.id)}
        />
      ))}
    </UndoBarRegion>
  );
  const waitingBadge = waiting.length ? (
    <Badge variant="warning" className="self-start">
      Gönderilmeyi bekliyor ({waiting.length})
    </Badge>
  ) : null;

  if (q.data === undefined) {
    return (
      <div className="flex flex-col gap-3">
        {waitingBadge}
        {q.isError ? (
          <Alert variant="danger" title="Siparişler yüklenemedi" action={<Button onClick={() => void q.refetch()}>Tekrar dene</Button>}>
            {errorMessage(q.error)}
          </Alert>
        ) : (
          <Spinner label="Siparişler yükleniyor" />
        )}
        {undoBars}
      </div>
    );
  }
  const items = q.data.items;
  const rejection = (r: CourierRejection) => (
    <Alert
      key={`rejected-${r.orderId}`}
      variant="danger"
      title={`#${r.number} gönderilemedi`}
      action={
        <Button variant="secondary" onClick={() => dismiss(r.orderId)}>
          Tamam
        </Button>
      }
    >
      {r.message}
    </Alert>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h1 className="text-lg font-bold">Bugün {q.data.deliveredToday} teslimat</h1>
        <IconButton className="ms-auto" label="Yenile" icon={<RefreshCw />} onClick={() => void q.refetch()} />
      </div>
      {q.isError ? (
        <Alert variant="warning" title={`Bağlantı yok · son güncelleme ${formatTime(q.dataUpdatedAt)}`} action={<Button onClick={() => void q.refetch()}>Yenile</Button>}>
          Çalışmaya devam edebilirsiniz. İşlemleriniz bu telefonda saklanır, bağlantı gelince gönderilir.
        </Alert>
      ) : null}
      {waitingBadge}
      <CourierPush />
      {/* Listeden düşmüş siparişin reddi üstte, ötekiler kendi kartında */}
      {queue.rejected.filter((r) => !items.some((o) => o.id === r.orderId)).map(rejection)}
      {items.length === 0 ? (
        <EmptyState icon={Package} title="Size atanmış sipariş yok" description="İşletme sipariş atadığında burada görünür. Liste 30 saniyede bir yenilenir." />
      ) : null}
      {items.map((raw) => {
        const o = orderWithQueue(raw, queue.actions);
        const own = queue.actions.filter((a) => a.orderId === o.id);
        const rejected = queue.rejected.find((r) => r.orderId === o.id);
        return (
          <CourierCard
            key={o.id}
            order={o}
            open={open === o.id}
            onToggle={() => setOpen(open === o.id ? null : o.id)}
            onGoOut={() => add(o, 'on_the_way')}
            onDeliver={() => setDeliver(o)}
            onFailed={() => setFailed(o)}
            delivering={own.some((a) => a.kind === 'delivered')}
            reporting={own.some((a) => a.kind === 'undeliverable')}
            waiting={own.some((a) => a.deadline <= now)}
            rejection={rejected ? rejection(rejected) : null}
          />
        );
      })}
      <DeliverSheet
        order={deliver}
        onClose={() => setDeliver(null)}
        onConfirm={(order, mode, brand) => {
          add(order, 'delivered', deliverBody(mode, brand), DELIVER_UNDO_MS);
          setDeliver(null);
        }}
      />
      <UndeliverableSheet order={failed} onClose={() => setFailed(null)} onSubmit={(order, body) => add(order, 'undeliverable', body)} />
      {undoBars}
    </div>
  );
}

/** Ekran açıkken yeni sipariş düşünce ya da siparişten ürün çıkarılınca kısa ses ve titreşim (KY-04). Tarayıcı sesi ancak ilk dokunuştan sonra çalar. */
function useNewOrderCue(items: CourierOrder[] | undefined) {
  const known = useRef<Set<string> | null>(null);
  const totals = useRef<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    const unlock = () => void alarmSound.unlock({ silent: true });
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);
  useEffect(() => {
    if (!items) return;
    const fresh = newlyAssigned(known.current, items);
    const cheaper = reducedOrders(totals.current, items);
    known.current = new Set(items.map((o) => o.id));
    totals.current = new Map(items.map((o) => [o.id, o.totalKurus]));
    if (!fresh.length && !cheaper.length) return;
    alarmSound.ding(0.8);
    navigator.vibrate?.([300, 120, 300]);
    for (const o of cheaper) toast.warning(`#${o.number}: ürün çıkarıldı. Yeni tutar ${formatMoney(o.totalKurus)}.`, { duration: 15_000 });
    if (fresh.length) toast.success(fresh.length === 1 ? 'Size yeni sipariş atandı.' : `Size ${fresh.length} yeni sipariş atandı.`);
  }, [items]);
}

function CourierCard({
  order: o,
  open,
  onToggle,
  onGoOut,
  onDeliver,
  onFailed,
  delivering,
  reporting,
  waiting,
  rejection,
}: {
  order: CourierOrder;
  open: boolean;
  onToggle: () => void;
  onGoOut: () => void;
  onDeliver: () => void;
  onFailed: () => void;
  /** "Teslim ettim" basıldı (geri al süresi ya da gönderim bekliyor): butonlar kapalı. */
  delivering: boolean;
  /** "Teslim edilemedi" henüz sunucuya ulaşmadı */
  reporting: boolean;
  waiting: boolean;
  rejection: ReactNode;
}) {
  const address = [o.neighborhood ? `${o.neighborhood} Mah.` : null, o.addressLine].filter(Boolean).join(', ');
  const maps = mapLinks({
    lat: o.lat,
    lng: o.lng,
    address: mapAddress({ neighborhood: o.neighborhood, addressLine: o.addressLine, district: o.branchDistrict, city: o.branchCity }) ?? '',
  });
  const onTheWay = o.status === 'on_the_way';
  const preparing = o.status === 'preparing';
  const failureText = deliveryFailureText(o.lastDeliveryFailure, o.deliveryAttempts);

  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-3 text-start">
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xl font-extrabold tabular-nums">
            #{o.number} · {o.neighborhood ?? 'Adres'}
          </span>
          <span className="text-base font-bold">
            {paymentCourierLabel(o.paymentMethod, o.mealCardBrand)} {formatMoney(o.totalKurus)}
            {o.changeKurus ? ` · ${formatMoney(o.changeForKurus!)}'ye ${formatMoney(o.changeKurus)} üstü` : ''}
          </span>
          <span className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            <StatusBadge status={o.status as OrderStatus} size="sm" />
            {onTheWay && o.onTheWayAt ? `${formatRelative(o.onTheWayAt)} çıktınız` : o.status === 'ready' ? 'Hazır · Sizi bekliyor' : o.estimatedReadyAt ? `Hedef ${formatTime(o.estimatedReadyAt)}` : ''}
          </span>
          {waiting ? (
            <Badge variant="warning" size="sm" className="self-start">
              Gönderilmeyi bekliyor
            </Badge>
          ) : null}
          {failureText ? <span className="text-sm font-bold text-destructive">{failureText}</span> : null}
        </span>
        {open ? <ChevronUp aria-hidden className="size-6" /> : <ChevronDown aria-hidden className="size-6" />}
      </button>
      {o.itemsChange ? <ItemsChangeNote change={o.itemsChange} /> : null}

      {open ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <p className="text-base font-semibold">{o.customerName ?? 'Müşteri'}</p>
          <p className="text-base">{address || '—'}</p>
          {o.directions ? <p className="rounded-md bg-note px-3 py-2 text-base font-bold text-note-fg">Tarif: {o.directions}</p> : null}
          <a href={maps.google} target="_blank" rel="noreferrer" className="inline-flex min-h-hit items-center justify-center gap-2 rounded-md border border-border-strong text-base font-semibold">
            <MapPin aria-hidden className="size-5" /> Haritada aç
          </a>
          {o.customerPhone ? (
            <a href={telHref(o.customerPhone)} className="inline-flex min-h-hit-primary items-center justify-center gap-2 rounded-md border-2 border-primary text-lg font-bold">
              <Phone aria-hidden className="size-6" /> Müşteriyi ara
            </a>
          ) : null}
          <OrderItems items={o.items} />
          {o.note ? <p className="rounded-md bg-note px-3 py-2 text-base font-semibold text-note-fg">Not: {o.note}</p> : null}
          <p className="text-base">
            Tahsil: <strong>{formatMoney(o.totalKurus)}</strong> · {paymentCourierLabel(o.paymentMethod, o.mealCardBrand)}
            {o.changeKurus ? (
              <span className="block">
                Para üstü: {formatMoney(o.changeKurus)} ({formatMoney(o.changeForKurus!)}&apos;ye)
              </span>
            ) : null}
          </p>
        </div>
      ) : null}

      {rejection}
      {onTheWay ? (
        <>
          <Button size="xl" block variant="success" onClick={onDeliver} disabled={delivering}>
            Teslim ettim
          </Button>
          {canReportUndeliverable(o) ? (
            <Button size="lg" block variant="secondary" onClick={onFailed} disabled={delivering || reporting}>
              <PackageX aria-hidden /> Teslim edilemedi
            </Button>
          ) : null}
          {o.lastDeliveryFailure ? (
            <p className="text-center text-sm text-fg-muted">
              İşletmeye bildirildi. {o.customerPhone ? 'Tekrar denemek için müşteriyi arayabilirsiniz.' : 'İşletmenin kararını bekleyin.'}
            </p>
          ) : null}
        </>
      ) : (
        <>
          {/* preparing → on_the_way geçişi yok (00 durum makinesi): mutfak "Hazır" deyince açılır */}
          {preparing ? <p className="text-center text-sm font-semibold text-fg-muted">Mutfakta hazırlanıyor. Hazır olunca yola çıkabilirsiniz.</p> : null}
          <Button size="xl" block onClick={onGoOut} disabled={o.fulfillmentType !== 'delivery' || preparing || delivering}>
            <Bike aria-hidden /> Yola çıktım
          </Button>
        </>
      )}
    </article>
  );
}
