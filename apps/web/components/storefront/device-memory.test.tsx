/** @vitest-environment jsdom */

// "Bu cihazı unut" menüde (03 §4.4): bilgi cihazda kayıtlı olduğu sürece görünür, son sipariş kartını beklemez.

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import { renderForAudit } from '@/test/a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));

import { StorefrontMenu } from './storefront-menu';

const P = '00000000-0000-4000-8000-000000000001';
const store = {
  tenant: { name: 'Bozok Pide', slug: 'x', brandColor: null, logoUrl: null, coverUrl: null, phone: null },
  branch: { id: P, name: 'Merkez', address: null, orderingState: 'open', nextOpenAt: null, phone: null, acceptsDelivery: true, acceptsPickup: true, paymentMethods: ['cash_on_delivery'], mealCardBrands: [], prepMinutes: 20, busyExtraMinutes: 0 },
  orderingEnabled: true,
  live: true,
  zones: [],
  categories: [{ id: P, name: 'Menü', products: [{ id: P, name: 'Pide', description: null, priceKurus: 21000, imageUrl: null, soldOut: false, optionGroups: [] }] }],
} as unknown as StorefrontView;
const prefill = { source: 'device', name: 'Ayşe', phone: '+905321112233', phoneMasked: '0*** *** 22 33', phoneKnown: true, address: null };
const lastOrder = { items: [{ productId: P, name: 'Pide', quantity: 1, optionIds: [] }], totalKurus: 21000, createdAt: '2026-12-01T10:00:00Z' };

let session: object;
let deletes: number;
beforeEach(() => {
  deletes = 0;
  window.localStorage.clear();
  Element.prototype.scrollTo = () => {}; // jsdom'da yok (kategori şeridi)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') deletes++;
      const body = url.endsWith('/session') ? (init?.method === 'DELETE' ? { ok: true } : session) : store;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const forgetButtons = () => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent?.includes('Bu cihazı unut'));
async function open() {
  const screen = renderForAudit(<StorefrontMenu slug="x" initialStore={store} />);
  await settle();
  return screen;
}

describe('menüde "Bu cihazı unut"', () => {
  it('teslim edilmiş sipariş yokken de görünür; basınca çerez silinir ve satır kalkar', async () => {
    session = { customer: null, lastOrder: null, linkStatus: 'none', lastOrderSource: null, prefill };
    const screen = await open();
    expect(screen.container.textContent).toContain('Bilgileriniz bu cihazda kayıtlı');
    expect(forgetButtons()).toHaveLength(1);
    act(() => forgetButtons()[0]!.click());
    await settle();
    expect(deletes).toBe(1);
    expect(forgetButtons()).toHaveLength(0);
    screen.unmount();
  });

  it('son sipariş kartı varken düğme yinelenmez; kayıt yoksa ya da bağlantıyla gelindiyse hiç yok', async () => {
    session = { customer: null, lastOrder, linkStatus: 'none', lastOrderSource: 'device', prefill };
    let screen = await open();
    expect(screen.container.textContent).toContain('Son siparişin');
    expect(forgetButtons()).toHaveLength(1);
    screen.unmount();
    session = { customer: null, lastOrder: null, linkStatus: 'none', lastOrderSource: null, prefill: null };
    screen = await open();
    expect(forgetButtons()).toHaveLength(0);
    screen.unmount();
    session = { customer: { name: 'Ayşe', phoneMasked: null }, lastOrder: null, linkStatus: 'active', lastOrderSource: null, prefill: { ...prefill, source: 'link', phone: null } };
    screen = await open();
    expect(forgetButtons()).toHaveLength(0);
    screen.unmount();
  });
});
