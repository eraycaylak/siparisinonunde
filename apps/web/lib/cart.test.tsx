/** @vitest-environment jsdom */

// Sepet adet sınırı sunucuyla aynı (50): aşan satır /quote'ta 400 üretir ve müşteri siparişi tamamlayamazdı.

import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { renderForAudit } from '@/test/a11y';
import { QUANTITY_LIMIT_TEXT, useCart, type UseCart } from './cart';

let cart: UseCart;
function Probe({ slug }: { slug: string }) {
  cart = useCart(slug);
  return null;
}
const line = (quantity: number) => ({ productId: 'p1', quantity, optionIds: [], name: 'Lahmacun', unitPriceKurus: 9000, optionLabels: [] });

beforeEach(() => window.localStorage.clear());
afterEach(() => document.body.replaceChildren());

it('30 + 30 → 50 ve sınır bildirimi; tek seferde ve elle girişte de 50', () => {
  const s = renderForAudit(<Probe slug="a" />);
  let capped = false;
  act(() => void (capped = cart.add(line(30))));
  expect(capped).toBe(false);
  act(() => void (capped = cart.add(line(30))));
  expect(capped).toBe(true);
  expect(cart.lines.map((l) => l.quantity)).toEqual([50]);
  act(() => cart.setQuantity(cart.lines[0]!.key, 80));
  expect(cart.lines[0]!.quantity).toBe(50);
  act(() => void (capped = cart.add({ ...line(60), productId: 'p2' })));
  expect(capped).toBe(true);
  expect(cart.lines.map((l) => l.quantity)).toEqual([50, 50]);
  expect(QUANTITY_LIMIT_TEXT).toBe('Bir üründen en çok 50 adet eklenebilir. Daha fazlası için işletmeyi arayın.');
  s.unmount();
});

it("eski sepetteki 60'lık satır okunurken sınıra iner; bozuk adet atılır", () => {
  window.localStorage.setItem('siparisinonunde:cart:b', JSON.stringify({ lines: [{ key: 'p1||', ...line(60) }, { key: 'x||', ...line(0), quantity: 'abc' }], updatedAt: 1 }));
  const s = renderForAudit(<Probe slug="b" />);
  expect(cart.lines.map((l) => l.quantity)).toEqual([50]);
  s.unmount();
});
