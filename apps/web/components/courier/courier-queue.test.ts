import { describe, expect, it } from 'vitest';
import type { CourierOrder, CourierOrdersResponse } from '@siparis/core/orders/contracts';
import { ApiError } from '@/lib/api';
import {
  actionRejected,
  actionRequest,
  actionSent,
  applySent,
  EMPTY_QUEUE,
  enqueueAction,
  newlyAssigned,
  nextAction,
  nextDeadlineIn,
  orderWithQueue,
  parseQueue,
  queueKey,
  reducedOrders,
  removeAction,
  sendFailure,
  type CourierAction,
} from './courier-queue';

const act = (patch: Partial<CourierAction> = {}): CourierAction => ({
  id: 'a1',
  orderId: 'o1',
  number: 41,
  kind: 'delivered',
  body: {},
  deadline: 1000,
  occurredAt: '2026-10-05T10:00:00.000Z',
  ...patch,
});
const queue = (...actions: CourierAction[]) => actions.reduce(enqueueAction, EMPTY_QUEUE);

describe('kurye gönderim kuyruğu (KY-01)', () => {
  it('"Geri al" süresi dolmadan gönderilmez; dolunca sıradaki odur', () => {
    const q = queue(act({ deadline: 5000 }));
    expect(nextAction(q, 4999)).toBeNull();
    expect(nextDeadlineIn(q, 4000)).toBe(1000);
    expect(nextAction(q, 5000)?.id).toBe('a1');
    expect(nextDeadlineIn(q, 5000)).toBeNull();
  });

  it('aynı siparişin işlemleri sırayla gider: "Yola çıktım" gitmeden teslim gönderilmez, başka sipariş beklemez', () => {
    const q = queue(act({ id: 'yol', kind: 'on_the_way', deadline: 9000 }), act({ id: 'teslim', deadline: 0 }), act({ id: 'öteki', orderId: 'o2', deadline: 0 }));
    expect(nextAction(q, 1)?.id).toBe('öteki');
    expect(nextAction(q, 9000)?.id).toBe('yol');
    expect(nextAction(actionSent(q, q.actions[0]!), 9000)?.id).toBe('teslim');
  });

  it('çift dokunuş ikinci kayıt açmaz; "Geri al" kaydı siler', () => {
    const q = queue(act(), act({ id: 'a2' }));
    expect(q.actions.map((a) => a.id)).toEqual(['a1']);
    expect(removeAction(q, 'a1').actions).toEqual([]);
  });

  it('ağ hatası, 5xx, 429 ve kapanmış oturumda kayıt durur; kesin retler düşer', () => {
    for (const s of [0, 401, 403, 408, 429, 500, 502, 503]) expect(sendFailure(new ApiError(s, 'x', 'y')), String(s)).toBe('retry');
    for (const s of [400, 404, 409, 422]) expect(sendFailure(new ApiError(s, 'x', 'y')), String(s)).toBe('drop');
    expect(sendFailure(new Error('beklenmeyen'))).toBe('retry');
  });

  it('ret nedeni siparişte kalır, yeni deneme temizler', () => {
    const a = act();
    const q = actionRejected(queue(a), a, new ApiError(409, 'order_cancelled', 'Bu sipariş iptal edildi.'));
    expect(q).toEqual({ actions: [], rejected: [{ orderId: 'o1', number: 41, message: 'Bu sipariş iptal edildi.' }] });
    expect(actionRejected(queue(a), a, new ApiError(404, 'not_found', 'Sipariş bulunamadı.')).rejected[0]!.message).toContain('artık sizde değil');
    expect(enqueueAction(q, act({ id: 'a2' })).rejected).toEqual([]);
  });

  it('istek düğmeye basılan anı taşır; kayıtta ad, telefon ve adres yoktur', () => {
    const a = act({ body: { paidWith: 'card_on_delivery' } });
    expect(actionRequest(a)).toEqual({ path: '/courier/orders/o1/delivered', body: { paidWith: 'card_on_delivery', occurredAt: a.occurredAt } });
    expect(actionRequest(act({ kind: 'on_the_way' })).path).toBe('/courier/orders/o1/on-the-way');
    expect(Object.keys(a).sort()).toEqual(['body', 'deadline', 'id', 'kind', 'number', 'occurredAt', 'orderId']);
    expect(queueKey('t1', 'u1')).not.toBe(queueKey('t1', 'u2'));
  });

  it('depodaki kayıt geri okunur; bozuk metin ve bozuk satır ekranı düşürmez', () => {
    const q = queue(act());
    expect(parseQueue(JSON.stringify(q))).toEqual(q);
    for (const raw of [null, '', '{', 'null', '[]', '{"actions":5}']) expect(parseQueue(raw)).toEqual(EMPTY_QUEUE);
    expect(parseQueue(JSON.stringify({ actions: [{ id: 1 }, null, act({ kind: 'sil' as never }), act()] })).actions).toEqual([act()]);
  });
});

describe('kuyruğun ekrana etkisi', () => {
  const o = (id: string, status = 'ready') => ({ id, status, onTheWayAt: null }) as CourierOrder;
  const data = { items: [o('o1'), o('o2')], deliveredToday: 3 } as CourierOrdersResponse;

  it('bekleyen "Yola çıktım" uygulanmış görünür: kurye bağlantı beklemeden teslim edebilir', () => {
    expect(orderWithQueue(o('o1'), [act({ kind: 'on_the_way' })])).toMatchObject({ status: 'on_the_way', onTheWayAt: act().occurredAt });
    expect(orderWithQueue(o('o1'), [act()]).status).toBe('ready');
    expect(orderWithQueue(o('o2'), [act({ kind: 'on_the_way' })]).status).toBe('ready');
  });

  it('gönderilen teslim listeden düşer ve sayılır', () => {
    const next = applySent(data, act());
    expect(next.items.map((i) => i.id)).toEqual(['o2']);
    expect(next.deliveredToday).toBe(4);
    expect(applySent(next, act())).toBe(next);
    expect(applySent(data, act({ kind: 'on_the_way' })).items[0]!.status).toBe('on_the_way');
  });

  it('ilk yüklemede ses çalmaz, sonradan düşen sipariş yeni sayılır', () => {
    expect(newlyAssigned(null, data.items)).toEqual([]);
    expect(newlyAssigned(new Set(['o1']), data.items)).toEqual(['o2']);
  });

  it('tutarı düşen sipariş kuryeye bildirilir; yeni gelen ve aynı kalan bildirilmez', () => {
    const items = [{ id: 'a', totalKurus: 200 }, { id: 'b', totalKurus: 100 }, { id: 'c', totalKurus: 50 }];
    expect(reducedOrders(new Map([['a', 300], ['b', 100]]), items)).toEqual([items[0]]);
  });
});
