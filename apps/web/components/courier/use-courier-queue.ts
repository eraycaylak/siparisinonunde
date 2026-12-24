'use client';

// Kurye gönderim kuyruğunun tarayıcı bağı: localStorage (yoksa bellek), tek gönderici, yeniden deneme anları.

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, isApiError } from '@/lib/api';
import {
  actionRejected,
  actionRequest,
  actionSent,
  EMPTY_QUEUE,
  enqueueAction,
  nextAction,
  nextDeadlineIn,
  parseQueue,
  removeAction,
  sendFailure,
  type CourierAction,
  type CourierActionKind,
  type CourierQueue,
} from './courier-queue';

/** Zayıf bağlantıda asılı kalan istek kuyruğu kilitlemesin. */
const SEND_TIMEOUT_MS = 15_000;

/** Depo kapalıysa (gizli sekme, dolu disk) kuyruk en azından sayfa açıkken çalışır. */
const memory = new Map<string, string>();

function read(key: string): CourierQueue {
  try {
    return parseQueue(window.localStorage.getItem(key) ?? memory.get(key) ?? null);
  } catch {
    return parseQueue(memory.get(key) ?? null);
  }
}

function write(key: string, q: CourierQueue): void {
  const empty = !q.actions.length && !q.rejected.length;
  const raw = JSON.stringify(q);
  try {
    if (empty) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, raw);
    memory.delete(key);
  } catch {
    if (empty) memory.delete(key);
    else memory.set(key, raw);
  }
}

export interface CourierQueueApi {
  queue: CourierQueue;
  /** İşlemi telefona yazar; `undoMs` dolunca (ya da hemen) gönderilir. */
  add: (order: { id: string; number: number }, kind: CourierActionKind, body?: Record<string, string>, undoMs?: number) => void;
  undo: (id: string) => void;
  dismiss: (orderId: string) => void;
  /** Süresi dolmuş işlemleri sırayla gönderir (tek gönderici; tekrar çağrı güvenli). */
  flush: () => Promise<void>;
}

export function useCourierQueue(key: string, on: { settled: (a: CourierAction, sent: boolean) => void; unauthorized: () => void }): CourierQueueApi {
  const [queue, setQueue] = useState<CourierQueue>(EMPTY_QUEUE);
  const sending = useRef(false);
  const onRef = useRef(on);
  useEffect(() => {
    onRef.current = on;
  });

  /** Her değişiklik depodaki son halin üstüne yazılır: iki sekme birbirinin kaydını ezmez. */
  const update = useCallback(
    (fn: (q: CourierQueue) => CourierQueue) => {
      const next = fn(read(key));
      write(key, next);
      setQueue(next);
    },
    [key],
  );

  const flush = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      for (let a = nextAction(read(key), Date.now()); a; a = nextAction(read(key), Date.now())) {
        const action = a;
        const req = actionRequest(action);
        try {
          await apiFetch(req.path, { method: 'POST', body: req.body, timeoutMs: SEND_TIMEOUT_MS });
          onRef.current.settled(action, true);
          update((q) => actionSent(q, action));
        } catch (err) {
          if (sendFailure(err) === 'retry') {
            if (isApiError(err) && err.status === 401) onRef.current.unauthorized();
            return;
          }
          update((q) => actionRejected(q, action, err));
          onRef.current.settled(action, false);
        }
      }
    } finally {
      sending.current = false;
    }
  }, [key, update]);

  // Açılışta, bağlantı gelince, ekrana dönünce; başka sekmenin yazdığını da gör
  useEffect(() => {
    setQueue(read(key));
    const kick = () => void flush();
    const visible = () => {
      if (document.visibilityState === 'visible') kick();
    };
    const stored = (e: StorageEvent) => {
      if (e.key === key) setQueue(read(key));
    };
    kick();
    window.addEventListener('online', kick);
    window.addEventListener('storage', stored);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', kick);
      window.removeEventListener('storage', stored);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [key, flush]);

  // "Geri al" süresi dolan ilk işlem
  useEffect(() => {
    const wait = nextDeadlineIn(queue, Date.now());
    if (wait == null) return;
    const t = setTimeout(() => {
      // Süresi biten şerit kalksın (gönderim gecikse de)
      setQueue(read(key));
      void flush();
    }, wait + 20);
    return () => clearTimeout(t);
  }, [queue, key, flush]);

  const add = useCallback<CourierQueueApi['add']>(
    (order, kind, body = {}, undoMs = 0) => {
      const now = Date.now();
      update((q) =>
        enqueueAction(q, {
          id: `${order.id}:${kind}:${now}`,
          orderId: order.id,
          number: order.number,
          kind,
          body,
          deadline: now + undoMs,
          occurredAt: new Date(now).toISOString(),
        }),
      );
      if (!undoMs) void flush();
    },
    [update, flush],
  );
  const undo = useCallback((id: string) => update((q) => removeAction(q, id)), [update]);
  const dismiss = useCallback((orderId: string) => update((q) => ({ ...q, rejected: q.rejected.filter((r) => r.orderId !== orderId) })), [update]);

  return { queue, add, undo, dismiss, flush };
}
