import { expect, it } from 'vitest';
import type { OrderCard } from '@siparis/core/orders/contracts';
import { splitStale } from './stale-orders';

it('tahmini saati 3 saatten çok geçmiş açık siparişler ayrılır; yeni ve taze siparişler sütunda kalır', () => {
  const now = Date.parse('2026-09-20T12:00:00Z');
  const card = (id: string, status: string, estimatedReadyAt: string | null) => ({ id, status, estimatedReadyAt, placedAt: '2026-09-20T06:00:00Z' }) as unknown as OrderCard;
  const { stale, live } = splitStale(
    [card('eski', 'accepted', '2026-09-20T08:00:00Z'), card('taze', 'on_the_way', '2026-09-20T11:00:00Z'), card('yeni', 'new', null)],
    now,
  );
  expect(stale.map((c) => c.id)).toEqual(['eski']);
  expect(live.map((c) => c.id)).toEqual(['taze', 'yeni']);
});
