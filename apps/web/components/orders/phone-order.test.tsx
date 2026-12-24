/** @vitest-environment jsdom */

// Telefon siparişi: düzeltilen alanın hatası hemen kalkar, öbürleri durur (04 §4.13).

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';
import { field, pageText, press, settle, stubApi, stubDialog, typeInto, type ApiCall } from '@/test/dom';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/panel' }));

import { PhoneOrder } from './phone-order';

const Z = '00000000-0000-4000-8000-000000000002';
const menu = {
  branch: { acceptsDelivery: true, acceptsPickup: true, paymentMethods: ['cash_on_delivery', 'card_on_delivery', 'meal_card_on_delivery'], mealCardBrands: ['multinet'], prepMinutes: 20, busyExtraMinutes: 0 },
  zones: [{ id: Z, name: 'Merkez', kind: 'neighborhoods', neighborhoods: ['Çarşı'], feeKurus: 0, minOrderKurus: 0, etaMinutes: 15 }],
  categories: [{ id: 'c', name: 'Pide', products: [{ id: 'p', name: 'Kıymalı', priceKurus: 20000, soldOut: false, optionGroups: [] }] }],
};
let calls: ApiCall[];
let screen: RenderedScreen;
beforeEach(async () => {
  stubDialog();
  calls = stubApi({ '/panel/orders/manual/menu': menu, '/auth/me': { user: { id: Z, name: 'A' }, tenant: { id: Z, slug: 'x', name: 'X' }, role: 'owner', branchId: Z, memberships: [] } });
  screen = renderForAudit(<PhoneOrder />);
  await settle(60);
  await press('Siparişi kaydet');
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});
const pick = async (label: string) => {
  await act(async () => [...document.querySelectorAll<HTMLElement>('label')].find((l) => l.textContent?.trim() === label)!.click());
  await settle(10);
};
const ERR = { address: 'Adresi yazın.', area: 'Mahalle ya da bölge seçin.', pay: 'Ödeme yöntemini seçin.', items: 'En az bir ürün ekleyin.', name: 'Müşterinin adını yazın.', phone: 'Türkiye telefon numarası yazın' };

it('her alanın hatası o alan değişince kalkar', async () => {
  for (const e of Object.values(ERR)) expect(pageText()).toContain(e);
  const gone = (key: keyof typeof ERR) => {
    expect(pageText()).not.toContain(ERR[key]);
  };
  typeInto(document.querySelector('textarea'), 'Deneme cad. 5');
  gone('address');
  expect(pageText()).toContain(ERR.area);
  typeInto(document.querySelector('select'), document.querySelector<HTMLOptionElement>('select option[value^="n:"]')!.value);
  gone('area');
  await pick('Kapıda nakit');
  gone('pay');
  expect(pageText()).toContain(ERR.items);
  await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Kıymalı'))!.click());
  gone('items');
  typeInto(document.querySelector('input[type="tel"], input[inputmode="tel"]'), '05321112233');
  gone('phone');
  typeInto(field('Ad'), 'Ayşe');
  gone('name');
});

it('gel-ala geçince adres ve bölge hatası kalkar; yöntem adları gel-ala uyar', async () => {
  await pick('Gel-al');
  expect(pageText()).not.toContain(ERR.address);
  expect(pageText()).toContain('Kasada öde');
  expect(pageText()).toContain('Nakit (teslim alırken)');
  expect(pageText()).not.toContain('Kapıda');
});

it('kasada öde seçiliyken pakete dönülürse yöntem yeniden istenir', async () => {
  await pick('Gel-al');
  await pick('Kasada öde');
  await pick('Paket');
  await press('Siparişi kaydet');
  expect(pageText()).toContain(ERR.pay);
  expect(calls.some((c) => c.path === '/panel/orders/manual')).toBe(false);
});
