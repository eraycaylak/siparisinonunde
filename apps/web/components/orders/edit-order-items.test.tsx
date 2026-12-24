/** @vitest-environment jsdom */

// "Düzelt" ekranında ürün çıkarma (04 §4.12): yeni tutar görünür, müşteri onayı olmadan kaydedilmez, hepsi çıkarsa iptal
// yolu gösterilir, önceden ödenmiş siparişte iade uyarısı çıkar. Takip sayfası değişikliği açıkça yazar.

import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { OrderDetailExt } from '@siparis/core/orders/contracts';
import { auditA11y, renderForAudit, type RenderedScreen } from '@/test/a11y';
import { editFormOf } from './edit-order-form';
import { EditOrderItems } from './edit-order-items';
import { ItemsChangeNote, reprintNeeded } from './items-change-note';
import { ItemsChangeNotice } from './items-change-notice';

const ORDER = {
  id: 'o1', status: 'accepted', addressLine: 'Lise Cad.', directions: null, customerPhone: '+905321234567', internalNote: null, paymentMethod: 'cash_on_delivery', paymentStatus: 'unpaid',
  mealCardBrand: null, changeForKurus: null, subtotalKurus: 27_500, deliveryFeeKurus: 1_000, totalKurus: 28_500, fulfillmentType: 'delivery',
  items: [
    { id: 'p', productId: null, name: 'Kıymalı Pide', quantity: 1, unitPriceKurus: 22_500, optionsUnitKurus: 0, lineTotalKurus: 22_500, note: null, options: [] },
    { id: 'a', productId: null, name: 'Ayran', quantity: 2, unitPriceKurus: 2_500, optionsUnitKurus: 0, lineTotalKurus: 5_000, note: null, options: [] },
  ],
} as unknown as OrderDetailExt;

let screen: RenderedScreen | null = null;
afterEach(() => {
  screen?.unmount();
  screen = null;
});
const text = () => screen!.container.textContent!;
const press = (label: string) => act(async () => (screen!.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? [...screen!.container.querySelectorAll('button')].find((b) => b.textContent === label))!.click());

function Host({ order, onCancelOrder }: { order: OrderDetailExt; onCancelOrder: () => void }) {
  const [form, setForm] = useState(() => editFormOf(order));
  return <EditOrderItems order={order} form={form} errors={{}} onChange={(p) => setForm((f) => ({ ...f, ...p }))} onCancelOrder={onCancelOrder} />;
}
const open = (over: object = {}, onCancelOrder = vi.fn()) => {
  screen = renderForAudit(<Host order={{ ...ORDER, ...over }} onCancelOrder={onCancelOrder} />);
};

it('adet azalınca yeni tutar, sebep, arama ve onay kutusu çıkar; yeni azaltma eski onayı düşürür', async () => {
  open();
  expect(text()).not.toContain('Yeni tutar');
  await press('Ayran: bir azalt');
  expect(text()).toMatch(/Yeni tutar: ₺?260,00/);
  expect(text()).toContain('2 yerine 1');
  expect(text()).toContain('fişi yeniden yazdırın');
  expect(text()).not.toContain('iade');
  expect(screen!.container.querySelector('a[href="tel:+905321234567"]')).toBeTruthy();
  const box = () => screen!.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box().checked).toBe(false);
  await act(async () => box().click());
  expect(box().checked).toBe(true);
  await press('Ayran: çıkar');
  expect(box().checked).toBe(false);
  expect(await auditA11y(screen!.container)).toEqual([]);
  await press('Ayran: geri al');
  expect(text()).not.toContain('Yeni tutar');
});

it('hepsi çıkarsa iptal yolu gösterilir', async () => {
  const cancel = vi.fn();
  open({}, cancel);
  await press('Ayran: çıkar');
  await press('Kıymalı Pide: çıkar');
  expect(text()).toContain('En az bir ürün kalmalı');
  expect(text()).not.toContain('Yeni tutar');
  await press('Siparişi iptal et');
  expect(cancel).toHaveBeenCalledOnce();
});

it('önceden ödenen siparişte farkı işletmenin iade edeceği yazar; yoldaki siparişte düğme yoktur', async () => {
  open({ paymentMethod: 'online_card' });
  await press('Ayran: çıkar');
  expect(text()).toMatch(/₺?50,00( TL)? farkı müşteriye siz iade edersiniz/);
  screen!.unmount();
  open({ status: 'on_the_way' });
  expect(text()).toContain('yola çıktı');
  expect(screen!.container.querySelectorAll('button')).toHaveLength(0);
});

it('takip sayfası ne çıktığını ve yeni tutarı yazar; mutfak satırında tutar yoktur; eski fiş uyarısı yeni baskıda kalkar', () => {
  const change = { at: '2026-12-24T10:20:00.000Z', reason: 'item_unavailable' as const, removed: [{ name: 'Ayran', options: [], quantity: 2 }], previousTotalKurus: 28_500, totalKurus: 23_500 };
  screen = renderForAudit(<ItemsChangeNotice change={change} canRequestCancel />);
  expect(text()).toContain('İşletme siparişinizden şunu çıkardı: 2× Ayran');
  expect(text()).toMatch(/Yeni tutar ₺?235,00/);
  expect(text()).toContain('iptal talebi gönderin');
  screen.unmount();
  const { previousTotalKurus: _p, totalKurus: _t, ...kitchen } = change;
  screen = renderForAudit(<ItemsChangeNote change={kitchen} />);
  expect(text()).toBe('Çıkarıldı: 2× Ayran');
  const d = (...printed: string[]) => ({ card: { itemsChange: change }, events: printed.map((createdAt) => ({ type: 'printed', createdAt })) }) as unknown as Pick<OrderDetailExt, 'card' | 'events'>;
  expect([d(), d('2026-12-24T10:00:00.000Z'), d('2026-12-24T10:00:00.000Z', '2026-12-24T10:30:00.000Z')].map(reprintNeeded)).toEqual([false, true, false]);
});
