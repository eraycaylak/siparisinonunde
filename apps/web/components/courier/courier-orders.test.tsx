/** @vitest-environment jsdom */

// Kurye ekranı bağlantı koparken (denetim KY-01, KY-02): teslim kaybolmaz, liste silinmez, sayfa yenilense de gönderilir.

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/kurye' }));
vi.mock('next/link', () => ({ default: ({ href, children, prefetch: _p, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));

import { createQueryClient } from '@/lib/api';
import { ME_QUERY_KEY } from '@/lib/auth';
import { CourierOrders } from './courier-orders';
import { queueKey } from './courier-queue';

const ME = { user: { id: 'u1', name: 'Burak' }, tenant: { id: 't1', name: 'Bozok Pide' }, role: 'courier', memberships: [], isPlatformAdmin: false };
const ORDER = {
  id: 'o1', number: 41, status: 'ready', fulfillmentType: 'delivery', customerName: 'Ayşe Kaya', customerPhone: '+905321234567', neighborhood: 'Medrese',
  addressLine: 'Lise Cad. No 4', directions: null, lat: null, lng: null, zoneName: 'Merkez', branchCity: 'Yozgat', branchDistrict: 'Sorgun',
  paymentMethod: 'cash_on_delivery', mealCardBrand: null, allowedPaymentMethods: ['cash_on_delivery'], acceptedMealCardBrands: [], totalKurus: 28500,
  changeForKurus: null, changeKurus: null, note: null, items: [], estimatedReadyAt: null, readyAt: null, onTheWayAt: null, deliveryAttempts: 0, lastDeliveryFailure: null, version: 1,
};
const KEY = queueKey('t1', 'u1');
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let online: boolean;
let items: object[];
let posts: { url: string; body: any }[];
let reject: Response | null;
let screen: RenderedScreen | null;

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const text = () => screen!.container.textContent ?? '';
const button = (name: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === name && !b.closest('dialog:not([open])')).at(-1);
const press = async (name: string) => {
  const b = button(name);
  expect(b, `${name} düğmesi yok: ${text()}`).toBeTruthy();
  await act(async () => b!.click());
  await settle();
};
async function openScreen() {
  const client = createQueryClient();
  client.setQueryData(ME_QUERY_KEY, ME);
  screen = renderForAudit(<QueryClientProvider client={client}><CourierOrders /></QueryClientProvider>);
  await settle(10);
}
const close = () => {
  screen?.unmount();
  screen = null;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-10-05T10:00:00Z') });
  online = true;
  items = [ORDER];
  posts = [];
  reject = null;
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!online) throw new TypeError('ağ yok');
    if (init?.method === 'POST') {
      if (reject) return reject.clone();
      posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith('/on-the-way')) items = items.map((o) => ({ ...o, status: 'on_the_way' }));
      if (url.endsWith('/delivered')) items = [];
      return res(200, { order: null, status: 'x' });
    }
    if (url.includes('/auth/me')) return res(200, ME);
    return res(200, { items, deliveredToday: 2, serverTime: new Date().toISOString() });
  }));
});
afterEach(() => {
  close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('kurye ekranı çevrimdışıyken', () => {
  it('yola çıkış ve teslim bağlantı yokken yazılır, sayfa kapanıp açılınca sırayla ve basıldığı saatle gönderilir', async () => {
    await openScreen();
    online = false;
    await press('Yola çıktım');
    expect(text()).toContain('Gönderilmeyi bekliyor (1)');
    await settle(60_000);
    await press('Teslim ettim');
    await press('Teslim ettim');
    expect(text()).toContain('#41 teslim edildi olarak işaretlendi');
    // "Geri al" süresi dolmadan sekme kapanır
    close();
    const raw = window.localStorage.getItem(KEY)!;
    for (const pii of ['Ayşe', '532', 'Lise', 'Medrese']) expect(raw).not.toContain(pii);

    online = true;
    await settle(30_000);
    expect(posts).toEqual([]);
    await openScreen();
    await settle(100);
    expect(posts.map((p) => p.url.split('/').at(-1))).toEqual(['on-the-way', 'delivered']);
    expect(posts[0]!.body.occurredAt).toMatch(/^2026-10-05T10:00:/);
    expect(posts[1]!.body.occurredAt).toMatch(/^2026-10-05T10:01:/);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(text()).toContain('Size atanmış sipariş yok');
  });

  it('bağlantı gelince beklemeden gönderilir', async () => {
    await openScreen();
    online = false;
    await press('Yola çıktım');
    online = true;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await settle(10);
    expect(posts).toHaveLength(1);
    expect(text()).not.toContain('Gönderilmeyi bekliyor');
  });

  it('"Geri al" kaydı siler, istek gitmez', async () => {
    items = [{ ...ORDER, status: 'on_the_way' }];
    await openScreen();
    await press('Teslim ettim');
    await press('Teslim ettim');
    await press('Geri al');
    await settle(20_000);
    expect(posts).toEqual([]);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(button('Teslim ettim')).toBeTruthy();
  });

  it('sunucu kabul etmezse nedeni kartta kalır', async () => {
    await openScreen();
    reject = res(409, { error: { code: 'order_not_ready', message: 'Sipariş mutfakta hazırlanıyor.' } });
    await press('Yola çıktım');
    await settle(60_000);
    expect(text()).toContain('#41 gönderilemedi');
    expect(text()).toContain('Sipariş mutfakta hazırlanıyor.');
    await press('Tamam');
    expect(text()).not.toContain('gönderilemedi');
  });

  it('yoklama hatasında liste kalır, son güncelleme saati ve "Yenile" görünür; tam hata yalnız hiç veri yokken', async () => {
    await openScreen();
    online = false;
    await settle(60_000);
    expect(text()).toContain('Bağlantı yok · son güncelleme 13.00');
    expect(text()).toContain('#41');
    online = true;
    await press('Yenile');
    await settle(10);
    expect(text()).not.toContain('Bağlantı yok');
    close();
    online = false;
    await openScreen();
    await settle(60_000);
    expect(text()).toContain('Siparişler yüklenemedi');
  });
});
