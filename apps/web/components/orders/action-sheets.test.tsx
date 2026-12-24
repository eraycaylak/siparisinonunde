/** @vitest-environment jsdom */

// Ret ve iptal pencereleri: müşteriye mesaj gitmeyecekse (bildirim onayı olmayan telefon siparişi) bunu söyler ve arama
// bağlantısı verir (04 §4.7, §4.9).

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrderCard } from '@siparis/core/orders/contracts';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';
import { pageText, press, settle, stubApi, stubDialog } from '@/test/dom';
import { CancelSheet, RejectSheet } from './action-sheets';

const order = (over: Partial<OrderCard> = {}) => ({ id: 'o1', number: 1004, status: 'accepted', customerNotifiable: true, ...over }) as OrderCard;
const CALL = 'Bu müşteriye mesaj gitmez';
let screen: RenderedScreen;
beforeEach(() => {
  stubDialog();
  stubApi({ '/panel/orders/o1': { items: [], customerPhone: '+905321234567' } });
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});
const chip = (label: string) => [...document.querySelectorAll<HTMLElement>('label')].find((l) => l.textContent?.trim() === label)!.click();
const base = { open: true, onOpenChange: () => {}, onSubmit: async () => {} };

async function openCancel(o: OrderCard) {
  screen = renderForAudit(<CancelSheet order={o} {...base} />);
  await settle();
  const first = pageText();
  const label = document.querySelector<HTMLElement>('fieldset label')!;
  chip(label.textContent!.trim());
  await press('İptal et');
  return { first, confirm: pageText() };
}

it('iptal: mesaj gitmeyecekse iki pencerede de "arayın" der, telefon bağlantısı verir', async () => {
  const { first, confirm } = await openCancel(order({ customerNotifiable: false }));
  for (const t of [first, confirm]) {
    expect(t).toContain(CALL);
    expect(t).not.toContain('bilgi gider');
    expect(t).not.toContain('iptal mesajı gidecek');
  }
  expect(document.querySelectorAll('a[href="tel:+905321234567"]').length).toBeGreaterThan(0);
});

it.each([{ customerNotifiable: true }, { customerNotifiable: undefined }])('iptal: mesaj gidecekse metin değişmez (%o)', async (over) => {
  const { first, confirm } = await openCancel(order(over));
  expect(first).toContain('müşteriye bilgi gider');
  expect(confirm).toContain('Müşteriye iptal mesajı gidecek');
  expect(confirm).not.toContain(CALL);
});

it('ret: mesaj gitmeyecekse mesaj önizlemesi yerine arama uyarısı çıkar', async () => {
  screen = renderForAudit(<RejectSheet order={order({ status: 'new', customerNotifiable: false })} {...base} />);
  await settle();
  expect(pageText()).toContain(CALL);
  document.querySelector<HTMLElement>('fieldset label')!.click();
  await press('Vazgeç');
  expect(pageText()).not.toContain('Müşteriye gidecek mesaj');
  expect(document.querySelector('a[href="tel:+905321234567"]')).toBeTruthy();
});
