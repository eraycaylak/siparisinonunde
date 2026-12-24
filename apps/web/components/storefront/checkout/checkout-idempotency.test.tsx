/** @vitest-environment jsdom */

// Yanıtı kaybolan sipariş (MK-01/MK-02): sayfa yenilense de aynı anahtarla gider, mutfağa ikinci sipariş düşmez.

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/s/x/siparis',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));

import { CheckoutPage } from './checkout-page';
import { IDEM_TTL_MS, checkoutIdempotencyKey, clearCheckoutIdempotencyKey, rejectsAttempt } from './idempotency';

const SLUG = 'x';
const P = '00000000-0000-4000-8000-000000000001';
const store = {
  tenant: { name: 'Bozok Pide', slug: SLUG, brandColor: null, logoUrl: null, coverUrl: null, phone: '+905551112233' },
  branch: { id: P, name: 'Merkez', address: null, orderingState: 'open', nextOpenAt: null, phone: null, acceptsDelivery: false, acceptsPickup: true, paymentMethods: ['cash_on_delivery'], mealCardBrands: [], prepMinutes: 20, busyExtraMinutes: 0 },
  orderingEnabled: true,
  live: true,
  zones: [],
  categories: [],
} as unknown as StorefrontView;

type Reply = () => Promise<Response>;
const json = (status: number, body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
let sent: { idempotencyKey: string }[] = [];
let reply: Reply;
const created = json(201, { orderId: P, number: 1011, status: 'new', trackingUrl: 'https://yemekgelsin.net/t/abc.def', verification: { required: false, smsAvailable: false } });

beforeEach(() => {
  sent = [];
  push.mockClear();
  window.sessionStorage.clear();
  clearCheckoutIdempotencyKey(SLUG);
  seedCart();
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/session')) return json(200, { customer: null, lastOrder: null, linkStatus: 'none', lastOrderSource: null })();
      if (url.includes('/quote')) return json(200, { lines: [], subtotalKurus: 21000, deliveryFeeKurus: 0, totalKurus: 21000, minOrderKurus: 0, meetsMinimum: true, zone: null, problems: [] })();
      sent.push(JSON.parse(String(init?.body)));
      return reply();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function seedCart() {
  window.localStorage.setItem(`siparisinonunde:cart:${SLUG}`, JSON.stringify({ lines: [{ key: `${P}||`, productId: P, quantity: 1, optionIds: [], name: 'Pide', unitPriceKurus: 21000, optionLabels: [] }], updatedAt: 1 }));
}
const settle = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const button = (s: RenderedScreen, text: string) => [...s.container.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent?.includes(text));

/** Sayfayı açar, formu doldurur ve onaylar. */
async function confirm(): Promise<RenderedScreen> {
  const s = renderForAudit(<CheckoutPage slug={SLUG} store={store} />);
  await settle(500);
  act(() => {
    type(s.container.querySelector<HTMLInputElement>('[data-field="customerName"] input')!, 'Ayşe');
    type(s.container.querySelector<HTMLInputElement>('[data-field="customerPhone"] input')!, '0532 111 22 33');
    s.container.querySelector<HTMLInputElement>('[data-field="paymentMethod"] input')!.click();
    s.container.querySelector<HTMLInputElement>('[data-field="acceptPreInfo"] input')!.click();
  });
  act(() => button(s, 'Siparişi onayla')!.click());
  await settle(50);
  return s;
}

describe('sipariş gönderim anahtarı', () => {
  it('yanıt kaybı + sayfa yenileme → aynı anahtar; başarıda anahtar silinir', async () => {
    reply = json(502, { error: { code: 'bad_gateway', message: 'x' } });
    (await confirm()).unmount();
    reply = created;
    const s = await confirm();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.idempotencyKey).toBe(sent[0]!.idempotencyKey);
    expect(push).toHaveBeenCalledWith('/t/abc.def');
    expect(window.sessionStorage.length).toBe(0);
    s.unmount();
  });

  it('409 order_already_created: önceki sipariş ve bağlantısı gösterilir, anahtar korunur; istenirse yeni sipariş açılır', async () => {
    reply = json(409, { error: { code: 'order_already_created', message: 'x', details: { number: 1011, totalKurus: 21000, status: 'new', trackingUrl: 'https://yemekgelsin.net/t/abc.def' } } });
    const s = await confirm();
    expect(s.container.textContent).toContain('Önceki siparişiniz #1011 alınmış');
    expect(button(s, 'Siparişi gör')!.getAttribute('href')).toBe('/t/abc.def');
    expect(checkoutIdempotencyKey(SLUG)).toBe(sent[0]!.idempotencyKey);
    act(() => button(s, 'Ayrı bir sipariş daha')!.click());
    expect(s.container.textContent).not.toContain('Önceki siparişiniz');
    reply = created;
    act(() => button(s, 'Siparişi onayla')!.click());
    await settle(50);
    expect(sent[1]!.idempotencyKey).not.toBe(sent[0]!.idempotencyKey);
    s.unmount();
  });

  it('kesin ret (4xx) yeni anahtar üretir', async () => {
    reply = json(409, { error: { code: 'ordering_closed', message: 'x' } });
    (await confirm()).unmount();
    (await confirm()).unmount();
    expect(sent[1]!.idempotencyKey).not.toBe(sent[0]!.idempotencyKey);
  });

  it('kurallar: 30 dk ömür; 429 ve 408 kesin ret sayılmaz; sessionStorage yoksa bellekte', () => {
    const k = checkoutIdempotencyKey('y', 1_000);
    expect(checkoutIdempotencyKey('y', 1_000 + IDEM_TTL_MS - 1)).toBe(k);
    expect(checkoutIdempotencyKey('y', 1_000 + IDEM_TTL_MS)).not.toBe(k);
    expect([rejectsAttempt(400, 'x'), rejectsAttempt(409, 'cart_changed')]).toEqual([true, true]);
    expect([rejectsAttempt(409, 'order_already_created'), rejectsAttempt(429, 'rate_limited'), rejectsAttempt(408, 'x'), rejectsAttempt(0, 'network_error'), rejectsAttempt(502, 'x')]).toEqual([false, false, false, false, false]);
    const block = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('kapalı');
    });
    const m = checkoutIdempotencyKey('z', 5);
    expect(checkoutIdempotencyKey('z', 6)).toBe(m);
    block.mockRestore();
  });
});
