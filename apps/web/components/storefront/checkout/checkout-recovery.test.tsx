/** @vitest-environment jsdom */

// Ödeme sayfasında çıkmaz bırakmama: taslak (MK-04), sorunlu ürünü çıkarma (MK-06), asılı istek (MK-07),
// Akış A'da telefon (MK-09), canlı açık/kapalı durumu (MK-14).

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children, replace: _r, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));

import { CheckoutPage } from './checkout-page';
import { checkoutDraft, clearCheckoutDraft } from './draft';
import { clearCheckoutIdempotencyKey } from './idempotency';

const SLUG = 'x';
const P = '00000000-0000-4000-8000-000000000001';
const Q = '00000000-0000-4000-8000-000000000002';
const product = (id: string, name: string, soldOut = false) => ({ id, name, description: null, priceKurus: 21000, imageUrl: null, soldOut, optionGroups: [] });
function makeStore(branch: object = {}, products = [product(P, 'Pide'), product(Q, 'Ayran')]): StorefrontView {
  return {
    tenant: { name: 'Bozok Pide', slug: SLUG, brandColor: null, logoUrl: null, coverUrl: null, phone: '+905551112233' },
    branch: { id: P, name: 'Merkez', address: null, orderingState: 'open', nextOpenAt: null, phone: null, acceptsDelivery: true, acceptsPickup: true, paymentMethods: ['cash_on_delivery'], mealCardBrands: [], prepMinutes: 20, busyExtraMinutes: 0, ...branch },
    orderingEnabled: true,
    live: true,
    zones: [{ id: Q, name: 'Merkez', kind: 'neighborhoods', neighborhoods: ['Çarşı'], feeKurus: 0, minOrderKurus: 0, etaMinutes: 15 }],
    categories: [{ id: P, name: 'Menü', products }],
  } as unknown as StorefrontView;
}

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const quoteOk = { lines: [], subtotalKurus: 21000, deliveryFeeKurus: 0, totalKurus: 21000, minOrderKurus: 0, meetsMinimum: true, zone: null, problems: [] as object[] };
let session: object;
let problems: (items: { productId: string }[]) => object[];
let live: StorefrontView;
let order: (init?: RequestInit) => Promise<Response>;
let sent: Record<string, unknown>[];
let screen: RenderedScreen;

beforeEach(() => {
  push.mockClear();
  sent = [];
  session = { customer: null, lastOrder: null, linkStatus: 'none', lastOrderSource: null };
  problems = () => [];
  live = makeStore();
  order = async () => res(201, { orderId: P, number: 7, status: 'new', trackingUrl: 'https://yemekgelsin.net/t/abc.def', verification: { required: false, smsAvailable: false } });
  window.sessionStorage.clear();
  clearCheckoutIdempotencyKey(SLUG);
  clearCheckoutDraft(SLUG);
  const line = (id: string, name: string) => ({ key: `${id}||`, productId: id, quantity: 1, optionIds: [], name, unitPriceKurus: 21000, optionLabels: [] });
  window.localStorage.setItem(`siparisinonunde:cart:${SLUG}`, JSON.stringify({ lines: [line(P, 'Pide'), line(Q, 'Ayran')], updatedAt: 1 }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith('/session')) return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : res(200, session);
      if (input.endsWith('/quote')) return res(200, { ...quoteOk, problems: problems(JSON.parse(String(init?.body)).items) });
      if (input.endsWith('/orders')) {
        sent.push(JSON.parse(String(init?.body)));
        return order(init);
      }
      return res(200, live);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const settle = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const field = (name: string) => screen.container.querySelector<HTMLInputElement>(`[data-field="${name}"] input, [data-field="${name}"] textarea, [data-field="${name}"] select`)!;
function type(name: string, value: string) {
  const el = field(name);
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
const button = (text: string) => [...document.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent?.includes(text));
const text = () => screen.container.textContent ?? '';
async function open(store = makeStore()) {
  screen = renderForAudit(<CheckoutPage slug={SLUG} store={store} />);
  await settle(480);
}
function fill() {
  act(() => {
    type('neighborhood', 'Çarşı');
    type('addressLine', 'Lise Cad. 5 D:3');
    type('customerName', 'Ayşe');
    type('customerPhone', '0532 111 22 33');
    field('paymentMethod').click();
    field('acceptPreInfo').click();
  });
}

describe('ödeme formu taslağı', () => {
  it('menüye dönüp gelince yazılanlar durur; onay kutusu yeniden istenir; sipariş verilince silinir', async () => {
    await open();
    fill();
    screen.unmount();
    await open();
    expect(field('customerName').value).toBe('Ayşe');
    expect(field('addressLine').value).toBe('Lise Cad. 5 D:3');
    expect(field('neighborhood').value).toBe('Çarşı');
    expect(field('paymentMethod').checked).toBe(true);
    expect(field('acceptPreInfo').checked).toBe(false);
    // Kişisel veri tarayıcı deposuna yazılmaz (kural 7)
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain('Ayşe');

    act(() => field('acceptPreInfo').click());
    await act(async () => button('Siparişi onayla')!.click());
    await settle(30);
    expect(push).toHaveBeenCalledWith('/t/abc.def');
    expect(checkoutDraft(SLUG)).toBeUndefined();
    screen.unmount();
  });

  it('min. sepet uyarısında menüye götüren [Ürün ekle] var', async () => {
    problems = () => [{ code: 'min_basket_not_met', message: 'Minimum sepet tutarı 300,00 TL.', missingKurus: 9000 }];
    await open();
    expect(button('Ürün ekle')!.getAttribute('href')).toBe('/s/x');
    screen.unmount();
  });
});

describe('sorunlu ürün', () => {
  it('[Sepetten çıkar] yalnız o ürünü çıkarır, tutar yeniden hesaplanır ve onay açılır', async () => {
    problems = (items) => (items.some((i) => i.productId === P) ? [{ code: 'item_unavailable', message: 'Pide şu an satışta değil.', productId: P }] : []);
    await open(makeStore({}, [product(P, 'Pide', true), product(Q, 'Ayran')]));
    expect((button('Siparişi onayla') as HTMLButtonElement).disabled).toBe(true);
    act(() => button('Sepetten çıkar')!.click());
    await settle(480);
    expect(text()).not.toContain('satışta değil');
    expect((button('Siparişi onayla') as HTMLButtonElement).disabled).toBe(false);
    const cart = JSON.parse(window.localStorage.getItem(`siparisinonunde:cart:${SLUG}`)!);
    expect(cart.lines.map((l: { productId: string }) => l.productId)).toEqual([Q]);
    screen.unmount();
  });

  it('gönderimde gelen cart_invalid de aynı düğmeyi gösterir; silinmiş ürün sepetteki adıyla yazılır', async () => {
    await open();
    fill();
    await settle(480);
    const gone = [{ code: 'product_not_found', message: 'Ürün bulunamadı.', productId: P }];
    order = async () => {
      problems = (items) => (items.some((i) => i.productId === P) ? gone : []);
      return res(422, { error: { code: 'cart_invalid', message: 'x', details: { problems: gone } } });
    };
    await act(async () => button('Siparişi onayla')!.click());
    await settle(30);
    expect(text()).toContain('Pide artık menüde yok.');
    expect(button('Sepetten çıkar')!.getAttribute('aria-label')).toBe('Pide: sepetten çıkar');
    screen.unmount();
  });
});

describe('Akış A telefonu', () => {
  it('numara biliniyorsa paket siparişte de boş bırakılabilir', async () => {
    session = { customer: { name: 'Ayşe', phoneMasked: '0*** *** 12 34' }, lastOrder: null, linkStatus: 'active', lastOrderSource: 'link', prefill: { name: 'Ayşe', phone: null, phoneMasked: '0*** *** 12 34', phoneKnown: true, address: null } };
    await open();
    fill();
    act(() => type('customerPhone', ''));
    await settle(480);
    await act(async () => button('Siparişi onayla')!.click());
    await settle(30);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ fulfillmentType: 'delivery' });
    expect(sent[0]).not.toHaveProperty('customerPhone');
    screen.unmount();
  });
});

describe('asılı kalan gönderim', () => {
  it('5 sn sonra "sayfayı kapatmayın" yazar, 15 sn sonra aynı anahtarla yeniden dener', async () => {
    await open();
    fill();
    await settle(480);
    const ok = order;
    order = (init) =>
      sent.length > 1 ? ok() : new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('x', 'AbortError'))));
    vi.useFakeTimers();
    act(() => button('Siparişi onayla')!.click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_100)));
    expect(text()).toContain('Bağlantınız yavaş, sayfayı kapatmayın');
    await act(async () => void (await vi.advanceTimersByTimeAsync(11_500)));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.idempotencyKey).toBe(sent[0]!.idempotencyKey);
    expect(push).toHaveBeenCalledWith('/t/abc.def');
    screen.unmount();
  });
});

describe('canlı açık/kapalı durumu', () => {
  const paused = () => makeStore({ orderingState: 'paused' });

  it('kapalıyken neden ve arama yolu yazılır; açılınca (20 sn yoklama) form bozulmadan onay açılır', async () => {
    vi.useFakeTimers();
    live = paused();
    screen = renderForAudit(<CheckoutPage slug={SLUG} store={paused()} />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    fill();
    expect(text()).toContain('Kısa süreliğine sipariş almıyoruz');
    expect(button('İşletmeyi ara')!.getAttribute('href')).toBe('tel:+905551112233');
    expect((button('Siparişi onayla') as HTMLButtonElement).disabled).toBe(true);
    live = makeStore();
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_500)));
    expect(text()).not.toContain('Kısa süreliğine');
    expect((button('Siparişi onayla') as HTMLButtonElement).disabled).toBe(false);
    expect(field('customerName').value).toBe('Ayşe');
    screen.unmount();
  });

  it('gönderimde kapandıysa durum hemen tazelenir', async () => {
    await open();
    fill();
    await settle(480);
    live = paused();
    order = async () => res(409, { error: { code: 'ordering_closed', message: 'x' } });
    await act(async () => button('Siparişi onayla')!.click());
    await settle(60);
    expect(text()).toContain('Kısa süreliğine sipariş almıyoruz');
    screen.unmount();
  });

  it('sayfa açıkken paket servis kapanırsa gel-al seçilir', async () => {
    await open();
    fill();
    await settle(480);
    expect(field('addressLine')).toBeTruthy();
    live = makeStore({ acceptsDelivery: false });
    order = async () => res(409, { error: { code: 'ordering_closed', message: 'x' } });
    await act(async () => button('Siparişi onayla')!.click());
    await settle(60);
    expect(field('addressLine')).toBeNull();
    expect(text()).toContain('Gel-al');
    screen.unmount();
  });
});
