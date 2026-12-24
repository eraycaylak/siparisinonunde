// "Geri al" süresindeki durum geçişleri (04 §4.8). Kuyruk bileşende değil modülde yaşar: kasiyer 5 saniye dolmadan
// başka ekrana geçse, sayfayı yenilese ya da sekmeyi kapatsa da işlem kaybolmaz.
//  - Süre dolunca gönderilir; sayfa gizlenir ya da kapanırken bekleyenler `keepalive` ile hemen gönderilir.
//  - Bağlantı yoksa kayıt durur, bağlantı gelince yeniden denenir. Sunucu kesin olarak reddederse düşer ve nedeni gösterilir.
// Kayıtta kişisel veri yoktur; sessionStorage anahtarı işletme + kullanıcı başınadır.

import { isApiError } from '@/lib/api';

export type AdvanceTarget = 'preparing' | 'ready' | 'on_the_way' | 'delivered';
const TARGETS: readonly string[] = ['preparing', 'ready', 'on_the_way', 'delivered'];

export const ADVANCE_UNDO_MS = 5_000;
/** Bundan eski kayıt gönderilmez: sipariş çoktan başka yoldan ilerlemiştir. */
export const ADVANCE_MAX_AGE_MS = 12 * 3600_000;
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];

export interface AdvanceEntry {
  orderId: string;
  number: number;
  to: AdvanceTarget;
  /** Bu ana kadar gönderilmez ("Geri al" süresi) */
  deadline: number;
  createdAt: number;
  /** Yanıtı alınamamış gönderim sayısı */
  attempts: number;
}

export interface AdvanceHandlers {
  send: (entry: AdvanceEntry, opts: { keepalive: boolean }) => Promise<void>;
  /** Sunucu işlemi kabul etmedi. `silent`: işlem büyük olasılıkla önceki gönderimde zaten uygulandı. */
  rejected: (entry: AdvanceEntry, err: unknown, silent: boolean) => void;
}

export const advanceQueueKey = (tenantId: string, userId: string) => `siparisinonunde:ilerletme:${tenantId}:${userId}`;

export function parseAdvances(raw: string | null, now: number): AdvanceEntry[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (a: Partial<AdvanceEntry> | null): a is AdvanceEntry =>
        !!a &&
        typeof a.orderId === 'string' &&
        typeof a.number === 'number' &&
        TARGETS.includes(a.to as string) &&
        typeof a.deadline === 'number' &&
        typeof a.createdAt === 'number' &&
        typeof a.attempts === 'number' &&
        now - a.createdAt < ADVANCE_MAX_AGE_MS,
    );
  } catch {
    return [];
  }
}

const dropped = (err: unknown) => isApiError(err) && [400, 403, 404, 409, 422].includes(err.status);

export class AdvanceQueue {
  private key: string | null = null;
  private handlers: AdvanceHandlers | null = null;
  private entries: readonly AdvanceEntry[] = [];
  private retryAt = new Map<string, number>();
  private sending = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = (): readonly AdvanceEntry[] => this.entries;
  isSending = (orderId: string): boolean => this.sending.has(orderId);

  /** Oturumun kuyruğunu açar; önceki sayfadan kalan kayıtlar gönderilir. Aynı anahtarla yeniden çağrı yalnız işleyicileri günceller. */
  open(key: string, handlers: AdvanceHandlers): void {
    this.handlers = handlers;
    if (this.key === key) return;
    this.key = key;
    this.retryAt.clear();
    let raw: string | null = null;
    try {
      raw = this.storage()?.getItem(key) ?? null;
    } catch {
      /* depo kapalı: kuyruk yalnız bellekte */
    }
    this.set(parseAdvances(raw, Date.now()));
    this.kick();
  }

  add(order: { id: string; number: number }, to: AdvanceTarget): void {
    const now = Date.now();
    const entry: AdvanceEntry = { orderId: order.id, number: order.number, to, deadline: now + ADVANCE_UNDO_MS, createdAt: now, attempts: 0 };
    this.retryAt.delete(order.id);
    this.set([...this.entries.filter((e) => e.orderId !== order.id), entry]);
    this.schedule();
  }

  /** Geri al / vazgeç. Gönderim başladıysa geri alınamaz (false). */
  undo(orderId: string): boolean {
    if (this.sending.has(orderId)) return false;
    this.retryAt.delete(orderId);
    this.set(this.entries.filter((e) => e.orderId !== orderId));
    this.schedule();
    return true;
  }

  /** Süresi dolanları gönderir (bağlantı gelince, sayfa görünür olunca). */
  kick = (): void => {
    this.retryAt.clear();
    this.run();
  };

  /** Bekleyen HER kaydı süresini beklemeden gönderir (sayfa kapanıyor, çıkış yapılıyor, işletme değişiyor). */
  flush(opts: { keepalive?: boolean } = {}): Promise<void> {
    return Promise.all(this.entries.map((e) => this.send(e, opts.keepalive ?? false))).then(() => undefined);
  }

  private set(next: readonly AdvanceEntry[]): void {
    this.entries = next;
    if (this.key) {
      try {
        if (next.length) this.storage()?.setItem(this.key, JSON.stringify(next));
        else this.storage()?.removeItem(this.key);
      } catch {
        /* depo kapalı ya da dolu */
      }
    }
    for (const l of this.listeners) l();
  }

  private dueAt(e: AdvanceEntry): number {
    return Math.max(e.deadline, this.retryAt.get(e.orderId) ?? 0);
  }

  private run(): void {
    const now = Date.now();
    for (const e of this.entries) if (this.dueAt(e) <= now) void this.send(e, false);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const waits = this.entries.filter((e) => !this.sending.has(e.orderId)).map((e) => this.dueAt(e));
    if (!waits.length) return;
    this.timer = setTimeout(() => this.run(), Math.max(0, Math.min(...waits) - Date.now()) + 10);
  }

  private send(entry: AdvanceEntry, keepalive: boolean): Promise<void> {
    const running = this.sending.get(entry.orderId);
    if (running) return running;
    const handlers = this.handlers;
    if (!handlers) return Promise.resolve();
    const key = this.key;
    const without = () => this.entries.filter((e) => e.orderId !== entry.orderId);
    // Yanıt gelmeden sayfa kapanırsa kayıt depoda "denendi" olarak kalsın: açılışta yeniden gönderim sessiz sonuçlanır
    this.set(this.entries.map((e) => (e.orderId === entry.orderId ? { ...e, attempts: e.attempts + 1 } : e)));
    const p = (async () => {
      try {
        await handlers.send(entry, { keepalive });
        if (this.key === key) this.set(without());
      } catch (err) {
        if (this.key !== key) return;
        if (dropped(err)) {
          this.set(without());
          handlers.rejected(entry, err, entry.attempts > 0 && isApiError(err) && err.status === 409);
        } else {
          this.retryAt.set(entry.orderId, Date.now() + RETRY_MS[Math.min(entry.attempts, RETRY_MS.length - 1)]!);
        }
      } finally {
        this.sending.delete(entry.orderId);
        // Yeni dizi: ekran "gönderiliyor" → "bekliyor" geçişini de çizsin
        this.entries = [...this.entries];
        for (const l of this.listeners) l();
        this.schedule();
      }
    })();
    this.sending.set(entry.orderId, p);
    this.schedule();
    return p;
  }
}

export const advanceQueue = new AdvanceQueue(() => (typeof window === 'undefined' ? null : window.sessionStorage));

/** Çıkış ya da işletme değiştirmeden önce bekleyenleri gönderir; bağlantı kötüyse en çok `maxMs` bekletir. */
export function settleAdvances(maxMs = 3_000): Promise<void> {
  if (!advanceQueue.snapshot().length) return Promise.resolve();
  return Promise.race([advanceQueue.flush(), new Promise<void>((r) => setTimeout(r, maxMs))]);
}
