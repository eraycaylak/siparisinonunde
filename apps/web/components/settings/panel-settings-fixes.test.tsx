/** @vitest-environment jsdom */

// Ödeme yöntemleri formu, bölge penceresi ve üst çubuk durumu (04 §2.2, §7.5, §7.6).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';
import { button, field, pageText, press, settle, stubApi, stubDialog, typeInto, type ApiCall } from '@/test/dom';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/panel' }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));
vi.mock('./map/zone-map', () => ({ ZoneMap: () => null }));

import { PaymentForm } from './branch-options';
import { OrderingQuickActions } from './ordering-quick-actions';
import { ZonesManager } from './zones-manager';

const B = '00000000-0000-4000-8000-000000000001';
let calls: ApiCall[];
let screen: RenderedScreen;

async function open(el: React.ReactElement, { branch = {}, webLiveAt = null as string | null, role = 'owner' } = {}) {
  const b = {
    id: B, name: 'Merkez', lat: null, lng: null, acceptsDelivery: true, acceptsPickup: true, defaultPrepMinutes: 20, paymentMethods: ['cash_on_delivery'], mealCardBrands: [],
    state: { orderingState: 'open', pausedUntil: null, busyExtraMinutes: 0, nextOpenAt: null }, hours: [], specialDays: [], ...branch,
  };
  calls = stubApi({
    '/auth/me': { user: { id: B, name: 'A', email: 'a@b.co' }, tenant: { id: B, name: 'Bozok', slug: 'bozok', webLiveAt, lifecycleStage: 'trial' }, role, branchId: B, memberships: [], isPlatformAdmin: false, totpEnabled: false, readOnly: false, impersonating: null },
    [`GET /panel/branches/${B}`]: b,
    [`PATCH /panel/branches/${B}`]: (c: ApiCall) => ({ ...b, ...c.body }),
    '/panel/zones': { items: [] },
  });
  screen = renderForAudit(el);
  await settle(60);
}
beforeEach(stubDialog);
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});
const toggle = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find((s) => (s.closest('label') ?? s.parentElement)?.textContent?.includes(label)) as HTMLInputElement;
const isOn = (el: HTMLInputElement) => el.checked || el.getAttribute('aria-checked') === 'true';

describe('"Kasada öde" anahtarı', () => {
  it('gel-al açıkken açık ve kilitlidir; kayıtlı değer farklı diye form "kaydedilmemiş" görünmez', async () => {
    await open(<PaymentForm />);
    expect(isOn(toggle('Kasada öde'))).toBe(true);
    expect(toggle('Kasada öde').disabled).toBe(true);
    expect(pageText()).toContain('Gel-al siparişlerinde her zaman sunulur');
    expect(pageText()).toContain('Tüm değişiklikler kayıtlı');
  });

  it('kaydedince kasada ödeme de yazılır', async () => {
    await open(<PaymentForm />);
    toggle('Kapıda kredi').click();
    await settle();
    await press('Kaydet');
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect([...patch.body.paymentMethods].sort()).toEqual(['card_on_delivery', 'cash_on_delivery', 'pay_at_counter']);
  });

  it('paket servis açıkken bütün kapıda yöntemleri kapatmak kaydedilmez', async () => {
    await open(<PaymentForm />);
    toggle('Kapıda nakit').click();
    await settle();
    expect(pageText()).toContain('en az bir kapıda ödeme yöntemi');
    await press('Kaydet');
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('gel-al kapalıyken anahtar eskisi gibi serbesttir', async () => {
    await open(<PaymentForm />, { branch: { acceptsPickup: false } });
    expect(toggle('Kasada öde').disabled).toBe(false);
    expect(isOn(toggle('Kasada öde'))).toBe(false);
  });
});

describe('bölge penceresi', () => {
  it('süre alanı yalnız yol süresidir; hazırlık süresi ve müşterinin göreceği aralık yazılır', async () => {
    await open(<ZonesManager />);
    await press('Bölge ekle');
    expect(pageText()).toContain('Yalnız yol süresi');
    expect(pageText()).toContain('hazırlık süresi (20 dk)');
    expect(pageText()).toContain('50–60 dk');
    typeInto(field('Tahmini süre'), '10');
    expect(pageText()).toContain('30–40 dk');
  });

  it('alan düzeltilince yalnız o alanın hatası silinir', async () => {
    await open(<ZonesManager />);
    await press('Bölge ekle');
    typeInto(field('Tahmini süre'), '');
    await press('Kaydet');
    expect(pageText()).toContain('Bölgeye bir ad verin.');
    typeInto(field('Bölge adı'), 'Merkez');
    expect(pageText()).not.toContain('Bölgeye bir ad verin.');
    expect(pageText()).toContain('En az bir mahalle ekleyin.');
  });
});

describe('üst çubuk durumu', () => {
  it('sayfa yayında değilken "Sipariş alıyor" demez, sahibi kuruluma götürür', async () => {
    await open(<OrderingQuickActions />);
    expect(pageText()).toContain('Yayında değil');
    expect(pageText()).not.toContain('Sipariş alıyor');
    expect(document.querySelector('a[href="/panel/kurulum"]')?.getAttribute('aria-label')).toContain('Yayında değil');
  });
  it('kasiyere bağlantı verilmez', async () => {
    await open(<OrderingQuickActions />, { role: 'cashier' });
    expect(pageText()).toContain('Yayında değil');
    expect(document.querySelector('a[href="/panel/kurulum"]')).toBeNull();
  });
  it('yayındaysa ve yayında olmayıp durdurulduysa gerçek durum görünür', async () => {
    await open(<OrderingQuickActions />, { webLiveAt: '2026-12-01T10:00:00.000Z' });
    expect(pageText()).toContain('Sipariş alıyor');
    expect(button('Sipariş alma durumu: Sipariş alıyor')).toBeTruthy();
    screen.unmount();
    await open(<OrderingQuickActions />, { branch: { state: { orderingState: 'paused', pausedUntil: null, busyExtraMinutes: 0, nextOpenAt: null } } });
    expect(pageText()).toContain('Durduruldu');
  });
});
