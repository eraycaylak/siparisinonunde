/** @vitest-environment jsdom */

// Takip ve doğrulama ekranında çıkmaz bırakmama: SMS kodu (MK-08), biten siparişten yeniden sipariş (MK-10),
// işletmeyi arama yolu (MK-12), bağlantı kopması (MK-13).

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditA11y, formatViolations, renderForAudit, type RenderedScreen } from '@/test/a11y';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn(), back: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children, prefetch: _p, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));

import { TrackingPage } from './tracking-page';

const P = '00000000-0000-4000-8000-000000000001';
const GONE = '00000000-0000-4000-8000-000000000002';
const SMS = { phoneMasked: '0*** *** 22 33', expiresAt: '2099-01-01T00:05:00.000Z', resendAfterSec: 40 };
const item = (productId: string | null, name: string, quantity = 1) => ({ name, quantity, options: [], lineTotalKurus: 21000 * quantity, productId, optionIds: [] });
function track(order: object = {}, verification: object | null = null) {
  return {
    order: {
      id: P, number: 41, status: 'delivered', statusLabel: 'Teslim edildi', fulfillmentType: 'delivery', channel: 'web', etaAt: null, readyAt: null, courierName: null,
      timeline: [], items: [item(P, 'Pide', 2)], totals: { subtotalKurus: 42000, deliveryFeeKurus: 0, totalKurus: 42000 },
      phoneMasked: '0*** *** 22 33', addressMasked: null, note: null, paymentMethod: null, mealCardBrand: null, changeForKurus: null,
      canCancel: false, canRequestCancel: false, cancelRequestStatus: null, approvalDelay: null, reasonText: null, review: { rating: 'good', comment: null }, verification, ...order,
    },
    business: { name: 'Bozok Pide', slug: 'x', phone: '+903542120000', legal: {} },
    expired: false,
  };
}
const waiting = (v: object = {}) =>
  track({ status: 'awaiting_customer', statusLabel: 'Onayınız bekleniyor' }, { method: 'wa_code', code: 'K7M2Q9', waLink: 'https://wa.me/90', smsAvailable: true, expiresAt: '2099-01-01T00:30:00.000Z', smsCode: null, ...v });
const store = {
  tenant: { name: 'Bozok Pide', slug: 'x' }, branch: { orderingState: 'open' }, zones: [],
  categories: [{ id: P, name: 'Menü', products: [{ id: P, name: 'Pide', description: null, priceKurus: 21000, imageUrl: null, soldOut: false, optionGroups: [] }] }],
};

let data: object;
let trackUp: boolean;
let sms: (body: { phone?: string }) => Promise<Response>;
let smsBodies: { phone?: string }[];
let screen: RenderedScreen;
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  push.mockClear();
  trackUp = true;
  smsBodies = [];
  sms = async () => res(200, SMS);
  window.localStorage.clear();
  // jsdom <dialog> yöntemlerini tanımaz
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/sms-otp')) {
      const body = JSON.parse(String(init!.body));
      smsBodies.push(body);
      return sms(body);
    }
    if (url.endsWith('/cancel')) return res(200, { result: 'requested' });
    if (url.endsWith('/store/x')) return res(200, store);
    if (!trackUp) throw new TypeError('ağ');
    return res(200, data);
  }));
});
afterEach(() => {
  screen.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => screen.container.textContent ?? '';
const button = (t: string) => [...document.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent?.includes(t));
const click = async (t: string) => {
  await act(async () => button(t)!.click());
  await settle();
};
async function open(d: object) {
  data = d;
  screen = renderForAudit(<TrackingPage token="abc.def" />);
  await settle();
}
const cart = () => JSON.parse(window.localStorage.getItem('siparisinonunde:cart:x') ?? '{"lines":[]}').lines as { name: string; quantity: number }[];

describe('SMS kodu', () => {
  it('siparişteki numaraya tek dokunuşla gider; "Başka numara" kod alanını kaybettirmez', async () => {
    await open(waiting({ method: 'sms_otp', code: null, waLink: null }));
    expect(text()).not.toContain('Cep telefonu');
    await click('0*** *** 22 33 numarasına kod gönder');
    expect(smsBodies).toEqual([{}]);
    expect(text()).toContain('Doğrulama kodu');
    await click('Başka numara');
    expect(text()).toContain('Cep telefonu');
    await click('Kodu girmeye dön');
    expect(text()).toContain('Doğrulama kodu');
    const violations = await auditA11y(screen.container);
    expect(violations, formatViolations(violations)).toEqual([]);
  });

  it('kod gönderilmişken sayfa yenilenirse doğrudan kod alanı açılır (WhatsApp yöntemi seçiliyken de)', async () => {
    await open(waiting({ smsCode: SMS }));
    expect(text()).toContain('0*** *** 22 33 numarasına 6 haneli kod gönderdik.');
    expect(button('Kodu tekrar gönder (0:4')).toBeTruthy();
  });

  it('başka numaraya gitmiş kod yenilemeden sonra yanlış numaraya yinelenmez: numara yeniden sorulur', async () => {
    await open(waiting({ smsCode: { ...SMS, phoneMasked: '0*** *** 99 99', resendAfterSec: 0 } }));
    await settle(1_100);
    await click('Kodu tekrar gönder');
    expect(smsBodies).toEqual([]);
    expect(text()).toContain('Cep telefonu');
  });

  it('yanıtı kaybolan gönderim: takip yoklaması kodu bildirince kod alanı açılır', async () => {
    await open(waiting({ method: 'sms_otp', code: null, waLink: null }));
    sms = async () => {
      data = waiting({ method: 'sms_otp', code: null, waLink: null, smsCode: SMS });
      throw new TypeError('ağ');
    };
    await click('numarasına kod gönder');
    expect(text()).toContain('Sunucuya ulaşılamadı');
    await settle(3_200);
    expect(text()).toContain('Doğrulama kodu');
    expect(text()).not.toContain('Sunucuya ulaşılamadı');
    expect(smsBodies).toHaveLength(1);
  });
});

describe('arama yolu', () => {
  it('her doğrulama yönteminde sipariş numarasıyla durur; yöntem yoksa iki kez yazılmaz', async () => {
    await open(waiting({ smsAvailable: false }));
    expect(text()).toContain("WhatsApp'ınız yoksa");
    expect(button('İşletmeyi arayın · Sipariş #41')!.getAttribute('href')).toBe('tel:+903542120000');
    screen.unmount();
    await open(waiting({ method: null, code: null, waLink: null, smsAvailable: false }));
    expect([...screen.container.querySelectorAll('a[href^="tel:"]')]).toHaveLength(1);
  });
});

describe('biten sipariş', () => {
  it('[Aynısını sipariş ver] sepeti kurup ödeme sayfasını açar; iki kez basılınca adet katlanmaz', async () => {
    await open(track());
    expect(button('Menüye dön')!.getAttribute('href')).toBe('/s/x');
    await click('Aynısını sipariş ver');
    await click('Aynısını sipariş ver');
    expect(cart()).toMatchObject([{ name: 'Pide', quantity: 2 }]);
    expect(push).toHaveBeenLastCalledWith('/s/x/siparis');
  });

  it('kalkan ürün önce söylenir; reddedilen siparişte de çalışır', async () => {
    await open(track({ status: 'rejected', statusLabel: 'Reddedildi', items: [item(P, 'Pide'), item(GONE, 'Künefe')] }));
    await click('Aynısını sipariş ver');
    expect(document.body.textContent).toContain('Künefe artık menüde yok, sepete eklenmedi.');
    expect(cart()).toEqual([]);
    await click('Devam et');
    expect(cart()).toHaveLength(1);
    expect(push).toHaveBeenCalledWith('/s/x/siparis');
  });

  it('süren siparişte görünmez', async () => {
    await open(track({ status: 'preparing', statusLabel: 'Hazırlanıyor' }));
    expect(button('Aynısını sipariş ver')).toBeUndefined();
  });
});

describe('iptal talebi', () => {
  it('sonuç sunucudan gelince yerel "iletildi" cümlesi kalmaz: bekleyende tek kutu, kabul ve rette hiç', async () => {
    const accepted = { status: 'accepted', statusLabel: 'Onaylandı', timeline: [] };
    const sentences = () => text().split('İptal talebiniz işletmeye iletildi.').length - 1;
    for (const [end, seen] of [
      [{ status: 'cancelled', statusLabel: 'İptal edildi · isteğiniz üzerine', cancelRequestStatus: 'approved' }, 'isteğiniz üzerine'],
      [{ ...accepted, cancelRequestStatus: 'rejected' }, 'hazırlamaya devam ediyor'],
    ] as const) {
      vi.useFakeTimers();
      data = track({ ...accepted, canRequestCancel: true });
      screen = renderForAudit(<TrackingPage token="abc.def" />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
      await act(async () => button('İptal talebi gönder')!.click());
      data = track({ ...accepted, cancelRequestStatus: 'pending' });
      await act(async () => {
        button('Talebi gönder')!.click();
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(sentences()).toBe(1);
      expect(text()).toContain('Yanıt bekleniyor.');
      data = track(end);
      await act(async () => void (await vi.advanceTimersByTimeAsync(16_000)));
      expect(text()).toContain(seen);
      expect(sentences()).toBe(0);
      if (end.status === 'cancelled') screen.unmount();
      vi.useRealTimers();
    }
  });
});

describe('bağlantı koptu', () => {
  it('son güncelleme saati ve [Yenile] gösterilir; bağlantı gelince kaybolur', async () => {
    vi.useFakeTimers();
    data = track({ status: 'preparing', statusLabel: 'Hazırlanıyor' });
    screen = renderForAudit(<TrackingPage token="abc.def" />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
    expect(text()).not.toContain('Bağlantı yok');
    trackUp = false;
    // 15 sn yoklama + 3 yeniden deneme (1+2+4 sn)
    await act(async () => void (await vi.advanceTimersByTimeAsync(24_000)));
    expect(text()).toMatch(/Bağlantı yok · Son güncelleme \d\d\.\d\d/);
    expect(text()).toContain('Hazırlanıyor');
    trackUp = true;
    await act(async () => {
      button('Yenile')!.click();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(text()).not.toContain('Bağlantı yok');
  });
});
