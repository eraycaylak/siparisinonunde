'use client';

// Canlı sipariş ekranı (P-04, 04 §4): geniş ekranda kanban, telefon ve tablette durum sekmeli; yanıp sönen kart; 45 sn
// emniyet sorgusu; ekranda görünen yeni sipariş ack'lenir. Döngüsel alarm, kırmızı bant, sekme başlığı sayacı,
// SSE aboneliği ve vardiya ekranı panel kabuğundadır (new-order-alarm.tsx): başka ekrandayken de çalışır.

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, ChevronDown, ChevronUp, ClipboardList, Hourglass, PhoneCall, Plus, Printer } from 'lucide-react';
import { SAFETY_POLL_INTERVAL_MS } from '@siparis/core/contracts/events';
import type { ActiveOrdersResponse, OrderCard } from '@siparis/core/orders/contracts';
import { Banner, Button, EmptyState, Spinner, StatusBadge, Switch, buttonVariants } from '@/components/ui';
import { usePanelStream } from '@/components/panel/stream-provider';
import { useApiQuery } from '@/lib/api';
import { currentRole, useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatMoney, formatTime } from '@/lib/format';
import { ORDERS_ACTIVE_KEY } from '@/components/orders/api';
import { OrderSheetsProvider, useOrderSheets } from '@/components/orders/order-sheets';
import { KitchenBoard } from './kitchen-board';
import { useNewOrderAlarm } from './new-order-alarm';
import { CardBlinkStyle, OrderCardView } from './order-card';
import { useAutoPrint } from './auto-print';
import { StaleOrders, splitStale } from './stale-orders';
import { useNow } from './use-now';

export function LiveScreen() {
  const me = useMe();
  const role = currentRole(me.data);
  if (!me.data || !role) return <Spinner label="Yükleniyor" />;
  return (
    <OrderSheetsProvider role={role}>
      <LiveInner kitchen={role === 'kitchen'} />
    </OrderSheetsProvider>
  );
}

const COLUMN_KEYS = ['new', 'accepted', 'preparing', 'ready', 'on_the_way'] as const;
type ColumnKey = (typeof COLUMN_KEYS)[number];

/** Sütunun DOM kimliği: telefon süzgeci `aria-controls` ile bu bölüme işaret eder. */
export function columnDomId(key: ColumnKey): string {
  return `sutun-${key}`;
}

function LiveInner({ kitchen }: { kitchen: boolean }) {
  const stream = usePanelStream();
  const alarm = useNewOrderAlarm();
  const now = useNow(1000);
  const [showDone, setShowDone] = useState(false);
  const [tab, setTab] = useState<ColumnKey>('new');

  const q = useApiQuery<ActiveOrdersResponse>(ORDERS_ACTIVE_KEY, '/panel/orders/active', {
    refetchInterval: SAFETY_POLL_INTERVAL_MS,
    refetchIntervalInBackground: true,
    staleTime: 2_000,
  });

  const data = q.data;
  const [autoPrint, toggleAutoPrint] = useAutoPrint(data?.branch.receipt?.autoPrint);
  const printPlan = data?.branch.receipt;
  const usePreparingStep = Boolean(data?.branch.usePreparingStep) || Boolean(data?.items.some((c) => c.status === 'preparing'));
  const allItems = useMemo(() => (data?.items ?? []).filter((c) => c.testKind !== 'canary'), [data]);
  // Kapatılması unutulmuş eski siparişler sütunları doldurmasın: ayrı bantta toplu kapatılır (dakikada bir ayrılır)
  const minute = Math.floor(now / 60_000);
  const { stale, live: items } = useMemo(() => splitStale(allItems, minute * 60_000), [allItems, minute]);
  const awaiting = items.filter((c) => c.status === 'awaiting_customer');
  const byStatus = (s: OrderCard['status']) => items.filter((c) => c.status === s);
  const newOrders = useMemo(() => items.filter((c) => c.status === 'new'), [items]);
  const { ack, shiftOpen } = alarm;

  // Ekranda görünen yeni siparişi ack'le (cihaz başına bir kez); vardiya ekranı kartları örterken gönderilmez
  useEffect(() => {
    if (kitchen || shiftOpen || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    ack(newOrders);
  }, [newOrders, kitchen, shiftOpen, ack]);

  useFocusedOrder({ ready: Boolean(data), kitchen, items, usePreparingStep, setTab });

  // Yeni sipariş gelince dar ekranda "Yeni" sekmesi açılır (titreşim panel kabuğunda)
  const newCount = newOrders.length;
  const prevNew = useRef(newCount);
  useEffect(() => {
    if (newCount > prevNew.current) setTab('new');
    prevNew.current = newCount;
  }, [newCount]);

  const offline = stream?.status === 'offline';
  if (kitchen) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-bold">Mutfak</h1>
        <KitchenBoard data={data ? { ...data, items } : undefined} loading={q.isPending} now={now} usePreparingStep={usePreparingStep} />
      </div>
    );
  }

  const columns: { key: ColumnKey; title: string; cards: OrderCard[] }[] = [
    { key: 'new', title: 'Yeni', cards: newOrders },
    { key: 'accepted', title: 'Onaylandı', cards: byStatus('accepted') },
    ...(usePreparingStep ? [{ key: 'preparing' as const, title: 'Hazırlanıyor', cards: byStatus('preparing') }] : []),
    { key: 'ready', title: 'Hazır', cards: byStatus('ready') },
    { key: 'on_the_way', title: 'Yolda', cards: byStatus('on_the_way') },
  ];
  // Kırmızı "YENİ SİPARİŞ" bandı ve "Ses kapalı" bandı panel kabuğunun üst alanındadır (her ekranda aynı)
  return (
    <div className="flex flex-col gap-3">
      <CardBlinkStyle />

      <div className="flex flex-wrap items-center gap-2">
        <h1 className="me-auto text-xl font-bold">Canlı siparişler</h1>
        <Switch checked={autoPrint} onCheckedChange={toggleAutoPrint} label="Onayda fiş yazdır" />
        <Link href="/panel/telefon-siparisi" className={buttonVariants({ variant: 'primary', size: 'md' })}>
          <Plus aria-hidden /> Telefon siparişi
        </Link>
        <Link href="/panel/siparisler" className={buttonVariants({ variant: 'secondary', size: 'md' })}>
          <ClipboardList aria-hidden /> Siparişler
        </Link>
      </div>

      {stale.length ? <StaleOrders cards={stale} truncated={data?.truncated} /> : null}
      {awaiting.length ? <AwaitingStrip cards={awaiting} now={now} /> : null}

      {q.isPending ? <Spinner label="Siparişler yükleniyor" /> : null}
      {q.isError && !data ? <Banner tone="warn">Siparişler yüklenemedi. Bağlantı gelince yeniden denenecek.</Banner> : null}

      {/*
        Telefon ve tablet: durum süzgeci. Beş sütun ancak geniş ekranda (xl) yan yana sığar; dar ekranda sütunlar alta
        kayınca "Hazır" ve "Yolda" gözden kaçıyordu. Bilinçli olarak role="tablist"/role="tab" DEĞİL: aynı <section>
        masaüstünde (süzgeç hiç görünmezken) kanban sütunudur, dar ekranda süzgecin seçtiği görünümdür. Görünür
        sekme listesi olmadan `role="tabpanel"` geçersiz olur; `role="tab"` de ok tuşlarıyla dolaşım ve roving
        tabindex ister. Basılı durum düğmeleri (`aria-pressed`) iki düzende de geçerlidir ve hepsi Tab sırasında
        kalır — kasiyer klavyeyle her süzgece ulaşır (WCAG 2.1.1).
        components/ui/tabs.tsx'teki Tabs bileşeni doğru ARIA sekmesidir ama burada kullanılamaz: sütunların
        masaüstünde AYNI ANDA görünmesi gerekir, TabsContent ise yalnız seçili paneli basar. 04 §4.20.
      */}
      <div role="group" aria-label="Sipariş durumu süzgeci" className="flex gap-1 overflow-x-auto xl:hidden">
        {columns.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={tab === c.key}
            aria-controls={columnDomId(c.key)}
            aria-label={`${c.title}: ${c.cards.length} sipariş`}
            onClick={() => setTab(c.key)}
            className={cn(
              'min-h-hit shrink-0 rounded-md px-3 text-sm font-semibold',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              tab === c.key ? 'bg-primary text-primary-fg' : 'bg-surface-raised text-fg',
              c.key === 'new' && c.cards.length ? 'ring-2 ring-status-new-fg' : '',
            )}
          >
            {c.title} ({c.cards.length})
          </button>
        ))}
      </div>

      <div className={cn('grid gap-3', usePreparingStep ? 'xl:grid-cols-5' : 'xl:grid-cols-4')}>
        {columns.map((col) => (
          <section
            key={col.key}
            id={columnDomId(col.key)}
            aria-label={`${col.title}: ${col.cards.length} sipariş`}
            className={cn('min-w-0 grid content-start gap-3 md:grid-cols-2 xl:grid-cols-1', tab !== col.key && 'max-xl:hidden')}
          >
            <h2 className="hidden items-center gap-2 text-sm font-bold uppercase tracking-wide text-fg-muted xl:flex">
              {col.title}
              <span className={cn('rounded-full px-2 py-0.5 text-xs', col.key === 'new' && col.cards.length ? 'bg-status-new-bg text-status-new-fg' : 'bg-surface')}>
                {col.cards.length}
              </span>
            </h2>
            {col.cards.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-sm text-fg-muted md:col-span-2 xl:col-span-1">
                {col.key === 'new' ? 'Yeni sipariş yok.' : 'Boş'}
              </p>
            ) : null}
            {sortColumn(col.key, col.cards).map((c) => (
              <div key={c.id} id={`siparis-${c.id}`} className="scroll-mt-[calc(var(--panel-top,4rem)+0.75rem)]">
                <OrderCardView
                  card={c}
                  now={now}
                  usePreparingStep={usePreparingStep}
                  alarming={alarm.alarmingIds.has(c.id)}
                  onSeen={alarm.markSeen}
                  autoPrint={autoPrint}
                  printPlan={printPlan}
                  offline={offline}
                />
              </div>
            ))}
          </section>
        ))}
      </div>

      {allItems.length === 0 && !q.isPending ? (
        <EmptyState icon={CheckCheck} title="Şu an açık sipariş yok" description="Yeni sipariş gelince burada sesli uyarıyla görünür." />
      ) : null}

      <CompletedList cards={data?.completed ?? []} open={showDone} onToggle={() => setShowDone((v) => !v)} />
    </div>
  );
}

/** Banttan ya da `/panel#siparis-<id>` bağlantısından gelen siparişi göster: sekmesini aç, karta kaydır; sütunda yoksa ayrıntısını aç. */
function useFocusedOrder({
  ready,
  kitchen,
  items,
  usePreparingStep,
  setTab,
}: {
  ready: boolean;
  kitchen: boolean;
  items: readonly OrderCard[];
  usePreparingStep: boolean;
  setTab: (key: ColumnKey) => void;
}) {
  const { focusRequest, focusOrder, clearFocus } = useNewOrderAlarm();
  const { openDetail } = useOrderSheets();
  useEffect(() => {
    const readHash = () => {
      const id = /^#siparis-([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1];
      if (!id) return;
      // Adres temizlenir: sayfa yenilenince aynı sipariş yeniden açılmasın
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      focusOrder(id);
    };
    readHash();
    // Panel zaten açıkken gelen bağlantı (bildirime dokunma) yalnız adresin sonunu değiştirir
    window.addEventListener('hashchange', readHash);
    return () => window.removeEventListener('hashchange', readHash);
  }, [focusOrder]);
  useEffect(() => {
    if (!focusRequest || !ready) return;
    clearFocus();
    // Mutfak panosunda bütün kartlar zaten görünür
    if (kitchen) return;
    const { orderId } = focusRequest;
    const status = items.find((c) => c.id === orderId)?.status;
    const column = COLUMN_KEYS.find((k) => k === status && (k !== 'preparing' || usePreparingStep));
    if (!column) {
      openDetail(orderId);
      return;
    }
    setTab(column);
    // Sekme değişince kart bir sonraki çizimde görünür olur
    requestAnimationFrame(() => document.getElementById(`siparis-${orderId}`)?.scrollIntoView({ block: 'start' }));
  }, [focusRequest, ready, kitchen, items, usePreparingStep, setTab, openDetail, clearFocus]);
}

function sortColumn(key: ColumnKey, cards: OrderCard[]): OrderCard[] {
  const ts = (s: string | null | undefined) => (s ? new Date(s).getTime() : 0);
  if (key === 'new') return [...cards].sort((a, b) => ts(a.verifiedAt ?? a.placedAt) - ts(b.verifiedAt ?? b.placedAt));
  if (key === 'ready') return [...cards].sort((a, b) => ts(a.readyAt) - ts(b.readyAt));
  return [...cards].sort((a, b) => ts(a.estimatedReadyAt ?? a.placedAt) - ts(b.estimatedReadyAt ?? b.placedAt));
}

/** Müşteri onayı bekleyen siparişler: soluk, sessiz satırlar + [Telefonla doğruladım] (04 §4.2). */
function AwaitingStrip({ cards, now }: { cards: OrderCard[]; now: number }) {
  const { actions, openDetail } = useOrderSheets();
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <section aria-label="Müşteri onayı bekleyenler" className="flex flex-col gap-1">
      {cards.map((c) => {
        const left = Math.max(0, Math.ceil((new Date(c.placedAt).getTime() + 30 * 60_000 - now) / 60_000));
        return (
          <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-border bg-surface px-3 py-1.5 text-sm text-fg-muted">
            <Hourglass aria-hidden className="size-4" />
            <button type="button" className="min-h-hit font-semibold text-fg underline-offset-4 hover:underline" onClick={() => openDetail(c.id)}>
              #{c.number}
            </button>
            <span>
              Web{c.totalKurus != null ? ` · ${formatMoney(c.totalKurus)}` : ''} · Müşteri onayı bekleniyor · {left} dk kaldı
            </span>
            <Button
              variant="secondary"
              size="sm"
              className="ms-auto"
              loading={busy === c.id}
              onClick={async () => {
                setBusy(c.id);
                await actions.verify(c.id).catch(() => undefined);
                setBusy(null);
              }}
            >
              <PhoneCall aria-hidden /> Telefonla doğruladım
            </Button>
          </div>
        );
      })}
    </section>
  );
}

function CompletedList({ cards, open, onToggle }: { cards: OrderCard[]; open: boolean; onToggle: () => void }) {
  const { openDetail } = useOrderSheets();
  return (
    <section aria-label="Bugün tamamlananlar" className="mt-2 rounded-lg border border-border bg-surface-raised">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-h-hit w-full items-center gap-2 px-4 text-base font-semibold">
        Tamamlanan ({cards.length})
        {open ? <ChevronUp aria-hidden className="ms-auto size-5" /> : <ChevronDown aria-hidden className="ms-auto size-5" />}
      </button>
      {open ? (
        <ul className="divide-y divide-border border-t border-border">
          {cards.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => openDetail(c.id)} className="flex min-h-hit w-full flex-wrap items-center gap-3 px-4 py-2 text-start">
                <span className="font-bold tabular-nums">#{c.number}</span>
                <StatusBadge status={c.status} size="sm" />
                <span className="text-sm text-fg-muted">
                  {c.customerName ?? ''} · {formatTime(c.deliveredAt ?? c.cancelledAt ?? c.rejectedAt ?? c.updatedAt)}
                </span>
                {c.totalKurus != null ? <span className="ms-auto tabular-nums">{formatMoney(c.totalKurus)}</span> : null}
                <Printer aria-hidden className="size-4 text-fg-muted" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
