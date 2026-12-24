import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { ADVANCE_MAX_AGE_MS, ADVANCE_UNDO_MS, AdvanceQueue, advanceQueueKey, parseAdvances, type AdvanceEntry } from './advance-queue';

const KEY = advanceQueueKey('t1', 'u1');
const order = { id: 'o1', number: 12 };

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

function setup(store = memory()) {
  const send = vi.fn<(e: AdvanceEntry, o: { keepalive: boolean }) => Promise<void>>(async () => undefined);
  const rejected = vi.fn();
  const q = new AdvanceQueue(() => store);
  q.open(KEY, { send, rejected });
  return { q, send, rejected, store };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('durum geçişi kuyruğu (04 §4.8)', () => {
  it('5 sn sonra BİR kez gönderilir; ekrandan ayrılmak (dinleyicinin sökülmesi) işlemi düşürmez', async () => {
    const { q, send, store } = setup();
    const off = q.subscribe(() => undefined);
    q.add(order, 'ready');
    off();
    await vi.advanceTimersByTimeAsync(ADVANCE_UNDO_MS - 100);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ orderId: 'o1', to: 'ready' });
    expect(q.snapshot()).toEqual([]);
    expect(store.m.size).toBe(0);
  });

  it('geri alınınca hiç gönderilmez', async () => {
    const { q, send } = setup();
    q.add(order, 'delivered');
    expect(q.undo('o1')).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
  });

  it('sayfa kapanırken süre beklenmeden keepalive ile gönderilir, süre dolunca ikinci kez gönderilmez', async () => {
    const { q, send } = setup();
    q.add(order, 'ready');
    await q.flush({ keepalive: true });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ orderId: 'o1' }), { keepalive: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gönderim sürerken geri alınamaz ve ikinci gönderim başlamaz', async () => {
    const { q, send } = setup();
    let finish = () => undefined as void;
    send.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    q.add(order, 'ready');
    await vi.advanceTimersByTimeAsync(ADVANCE_UNDO_MS + 20);
    expect(q.undo('o1')).toBe(false);
    q.kick();
    void q.flush();
    expect(send).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(q.snapshot()).toEqual([]);
  });

  it('ağ hatasında kayıt durur, yeniden denenir; bağlantı gelince hemen gönderilir', async () => {
    const { q, send, rejected } = setup();
    send.mockRejectedValue(new ApiError(0, 'network_error', 'Bağlantı yok'));
    const seen = vi.fn();
    q.subscribe(seen);
    q.add(order, 'delivered');
    await vi.advanceTimersByTimeAsync(ADVANCE_UNDO_MS + 20);
    expect(q.snapshot()).toMatchObject([{ orderId: 'o1', attempts: 1 }]);
    expect(q.isSending('o1')).toBe(false);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValue(undefined);
    q.kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(3);
    expect(q.snapshot()).toEqual([]);
    expect(rejected).not.toHaveBeenCalled();
  });

  it('sunucu reddederse kayıt düşer; daha önce denenmiş kayıtta 409 sessizdir', async () => {
    const { q, send, rejected } = setup();
    send.mockRejectedValue(new ApiError(409, 'invalid_transition', 'Olmaz'));
    q.add(order, 'ready');
    await vi.advanceTimersByTimeAsync(ADVANCE_UNDO_MS + 20);
    expect(q.snapshot()).toEqual([]);
    expect(rejected).toHaveBeenLastCalledWith(expect.objectContaining({ orderId: 'o1' }), expect.anything(), false);

    send.mockRejectedValueOnce(new ApiError(0, 'network_error', 'x'));
    q.add(order, 'ready');
    await vi.advanceTimersByTimeAsync(ADVANCE_UNDO_MS + 3_000);
    expect(rejected).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), true);
  });

  it('yenilenen sayfada depodaki kayıt gönderilir; başka oturumun kuyruğuna karışmaz', async () => {
    const store = memory();
    const first = setup(store);
    first.q.add(order, 'delivered');
    const other = new AdvanceQueue(() => store);
    const otherSend = vi.fn(async () => undefined);
    other.open(advanceQueueKey('t2', 'u1'), { send: otherSend, rejected: vi.fn() });
    expect(other.snapshot()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);
    const again = setup(store);
    expect(again.q.snapshot()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ADVANCE_UNDO_MS);
    expect(again.send).toHaveBeenCalledTimes(1);
    expect(otherSend).not.toHaveBeenCalled();
  });

  it('bozuk ve 12 saatten eski kayıt yok sayılır', () => {
    const now = 1_000_000_000;
    const ok = { orderId: 'a', number: 1, to: 'ready', deadline: now, createdAt: now - 1000, attempts: 0 };
    expect(parseAdvances(JSON.stringify([ok, { ...ok, createdAt: now - ADVANCE_MAX_AGE_MS }, { ...ok, to: 'x' }, null]), now)).toEqual([ok]);
    expect(parseAdvances('{', now)).toEqual([]);
    expect(parseAdvances('{}', now)).toEqual([]);
  });
});
