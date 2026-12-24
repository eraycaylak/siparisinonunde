/** @vitest-environment jsdom */

// Seçenek grubu ve ürün düzenleyici: porsiyon farkı boş geçilmez, 0 TL ürün onay ister (04 §6.2, §6.3).

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PanelMenuResponse, PanelProduct } from '@siparis/core/menu/contracts';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';
import { field, pageText, press, settle, stubApi, stubDialog, typeInto, type ApiCall } from '@/test/dom';
import { OptionGroupEditor } from './option-group-editor';
import { ProductEditor } from './product-editor';

let calls: ApiCall[];
let screen: RenderedScreen;
beforeEach(() => {
  stubDialog();
  calls = stubApi({ '/panel/option-groups': {}, '/panel/products': {}, '/panel/products/p1': {} });
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});
const deltas = () => calls.at(-1)!.body.options.map((o: { name: string; priceDeltaKurus: number }) => [o.name, o.priceDeltaKurus]);

it('Porsiyon şablonunda "1,5 porsiyon" farkı boş gelir ve yazılmadan kaydedilmez', async () => {
  screen = renderForAudit(<OptionGroupEditor open onOpenChange={() => {}} group={null} />);
  await press('Porsiyon');
  expect(field('Tam fiyat farkı')!.value).toBe('0');
  expect(field('1,5 porsiyon fiyat farkı')!.value).toBe('');
  await press('Kaydet');
  expect(calls).toEqual([]);
  expect(pageText()).toContain('"1,5 porsiyon" için fiyat farkını yazın');
  // Uyarı alanın kendisinde: 375 px'te formun altındaki kutu görünmüyordu, "Kaydet" çalışmıyor sanılıyordu
  const missing = field('1,5 porsiyon fiyat farkı')!;
  expect(document.activeElement).toBe(missing);
  expect(missing.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(missing.getAttribute('aria-describedby')!)!.textContent).toContain('fiyat farkını yazın');
  typeInto(field('1,5 porsiyon fiyat farkı'), '85');
  await press('Kaydet');
  expect(deltas()).toEqual([['Tam', 0], ['1,5 porsiyon', 8500]]);
});

it('başka alandaki eksikte de odak o alana gider; yazınca uyarı kalkar', async () => {
  screen = renderForAudit(<OptionGroupEditor open onOpenChange={() => {}} group={null} />);
  await press('Kaydet');
  expect(document.activeElement).toBe(field('Grup adı'));
  typeInto(field('Grup adı'), 'Sos');
  expect(pageText()).not.toContain('Grup adını yazın');
  await press('Kaydet');
  expect(document.activeElement).toBe(field('Seçenek 1 adı'));
  expect(calls).toEqual([]);
});

it('öbür şablonlarda fark 0 gelir; elle eklenen satırda boş fark eskisi gibi 0 sayılır', async () => {
  screen = renderForAudit(<OptionGroupEditor open onOpenChange={() => {}} group={null} />);
  await press('Ekmek');
  typeInto(field('Lavaş fiyat farkı'), '');
  await press('Kaydet');
  expect(deltas()).toEqual([['Lavaş', 0], ['Tombik', 0], ['Ekmek arası', 0]]);
});

it('seçenek satırı dar ekranda taşmaz: fieldset daralabilir, fiyat ve düğmeler alt satıra iner (375 px)', () => {
  screen = renderForAudit(<OptionGroupEditor open onOpenChange={() => {}} group={null} />);
  const row = field('1. seçenek fiyat farkı') ?? document.querySelector('input[aria-label$="fiyat farkı"]')!;
  expect(row.closest('fieldset')!.className).toContain('min-w-0');
  expect(row.closest('.flex.items-center.gap-2:has(button)')!.className).toContain('flex-wrap');
});

const menu = { categories: [{ id: 'c1', name: 'İçecekler' }], optionGroups: [], products: [] } as unknown as PanelMenuResponse;

it('0 TL ürün onaysız kaydedilmez; "Vazgeç" formu açık tutar', async () => {
  screen = renderForAudit(<ProductEditor open onOpenChange={() => {}} menu={menu} product={null} defaultCategoryId="c1" />);
  typeInto(field('Ürün adı'), 'Su');
  typeInto(field('Fiyat (KDV dahil)'), '0');
  await press('Kaydet');
  expect(calls).toEqual([]);
  expect(pageText()).toContain("Bu ürün 0,00 TL'den satılacak");
  await press('Ücretsiz kaydet');
  await settle();
  expect(calls[0]).toMatchObject({ method: 'POST', path: '/panel/products', body: { name: 'Su', priceKurus: 0 } });
});

it('fiyatı olan ürün onay istemeden kaydedilir', async () => {
  const product = { id: 'p1', categoryId: 'c1', name: 'Su', description: null, priceKurus: 1000, imageUrl: null, optionGroupIds: [], waRestricted: false, isActive: true, allergens: null } as unknown as PanelProduct;
  screen = renderForAudit(<ProductEditor open onOpenChange={() => {}} menu={menu} product={product} />);
  await press('Kaydet');
  expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/panel/products/p1' });
});
