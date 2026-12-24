import { describe, expect, it } from 'vitest';
import type { OrderCard } from '@siparis/core/orders/contracts';
import { asOwnCancel, orderNotices, ownCancels, pruneSeen, unseenNotices } from './attention';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const card = (o: Partial<OrderCard>): OrderCard =>
  ({ id: 'a', number: 7, status: 'accepted', testKind: null, verifiedAt: ago(20), acceptedAt: ago(15), updatedAt: ago(1), ...o }) as OrderCard;
const of = (items: OrderCard[], completed: OrderCard[] = [], extra: { own?: Set<string>; kitchen?: boolean } = {}) => orderNotices({ items, completed, now: NOW, ...extra });

describe('uyarı bandı kuralları', () => {
  it('iptal talebi: özet olayı (kimliksiz) ve tam kart aynı anahtarı üretir', () => {
    const fromEvent = of([card({ cancelRequested: true, cancelRequestId: null })]);
    const fromList = of([card({ cancelRequested: true, cancelRequestId: 'r1' })]);
    expect(fromEvent).toMatchObject([{ kind: 'cancel_request', number: 7, text: 'müşteri iptal istiyor' }]);
    expect(fromEvent[0]!.key).toBe(fromList[0]!.key);
  });

  it('teslim edilemedi: sebep yazılır, ikinci deneme yeni uyarıdır, teslim edilince kalkar', () => {
    const f = { status: 'on_the_way' as const, lastDeliveryFailure: { reason: 'customer_absent' as const, at: ago(1) } };
    const one = of([card({ ...f, deliveryAttempts: 1 })]);
    const two = of([card({ ...f, deliveryAttempts: 2 })]);
    expect(one[0]!.text).toBe('teslim edilemedi · Müşteri kapıyı açmadı');
    expect(unseenNotices(two, new Set([one[0]!.key]))).toHaveLength(1);
    expect(of([], [card({ ...f, status: 'delivered' })])).toEqual([]);
  });

  it('iptal: müşteri ve sistem iptali uyarır; işletmenin, bu cihazın, doğrulanmamış ve eski iptal uyarmaz', () => {
    const c = (o: Partial<OrderCard>) => card({ status: 'cancelled', cancelledAt: ago(2), cancelledBy: 'customer', cancelReason: 'customer_request', ...o });
    expect(of([], [c({})])).toMatchObject([{ text: 'müşteri iptal etti' }]);
    expect(of([], [c({ cancelledBy: 'system', cancelReason: 'tenant_no_response' })])).toMatchObject([{ text: 'onaylanmadığı için iptal oldu' }]);
    expect(of([], [c({ cancelledBy: 'tenant', cancelReason: 'other' })])).toEqual([]);
    expect(of([], [c({})], { own: new Set(['a']) })).toEqual([]);
    expect(of([], [c({ cancelledBy: 'system', cancelReason: 'customer_timeout', verifiedAt: null })])).toEqual([]);
    expect(of([], [c({ cancelledAt: ago(61) })])).toEqual([]);
    // SSE özeti cancelledAt taşımaz: updatedAt kullanılır
    expect(of([], [c({ cancelledAt: null })])).toHaveLength(1);
  });

  it('mutfak: onaylanmış siparişin her iptali (işletme dahil) uyarır; hiç onaylanmamış ya da yola çıkmış uyarmaz', () => {
    const c = (o: Partial<OrderCard>) => card({ status: 'cancelled', cancelledAt: ago(2), cancelledBy: 'tenant', cancelReason: 'other', ...o });
    expect(of([], [c({})], { kitchen: true })).toMatchObject([{ text: 'iptal edildi, yapmayın' }]);
    expect(of([], [c({ acceptedAt: null })], { kitchen: true })).toEqual([]);
    expect(of([], [c({ onTheWayAt: ago(3) })], { kitchen: true })).toEqual([]);
    expect(of([], [c({ cancelledAt: ago(16) })], { kitchen: true })).toEqual([]);
  });

  it('bu cihazın iptali işaretlenir; istek başarısızsa işaret kalkar', async () => {
    await asOwnCancel('x', async () => expect(ownCancels().has('x')).toBe(true));
    expect(ownCancels().has('x')).toBe(true);
    await expect(asOwnCancel('y', () => Promise.reject(new Error('ağ')))).rejects.toThrow('ağ');
    expect(ownCancels().has('y')).toBe(false);
  });

  it('görülen uyarı kalkar; reddedilen talepten sonraki yeni talep yeniden uyarır', () => {
    const notices = of([card({ cancelRequested: true, cancelRequestId: 'r1' })]);
    const seen = new Set([notices[0]!.key]);
    expect(unseenNotices(notices, seen)).toEqual([]);
    expect(pruneSeen(seen, notices)).toBe(seen);
    // Talep reddedildi: özet olayı kartta eski talep kimliğini bırakır, uyarı yine de kalkar
    const pruned = pruneSeen(seen, of([card({ cancelRequested: false, cancelRequestId: 'r1' })]));
    expect(unseenNotices(of([card({ cancelRequested: true, cancelRequestId: 'r2' })]), pruned)).toHaveLength(1);
  });
});
