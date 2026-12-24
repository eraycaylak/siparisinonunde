/** @vitest-environment jsdom */

// CSV içe aktarma penceresi: Türkçe Excel'in Windows-1254 dosyası ve UTF-8 (BOM'lu / BOM'suz) aynı metni verir; bozuk dosya
// önizlemeye geçmez, emin olunamayan dosyada uyarı çıkar (04 §6.6).

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuImportResponse } from '@siparis/core/menu/contracts';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';
import { pageText, settle, stubApi, stubDialog, type ApiCall } from '@/test/dom';
import { CsvImportDialog } from './csv-import-dialog';

const TEXT = 'kategori;ürün;açıklama;fiyat\r\nİçecekler;Şalgam Büyük;;45\r\nKöfteler;Köfte Şiş;Izgara, soğanlı;210,50\r\n';

const CP1254: Record<string, number> = { ç: 0xe7, ğ: 0xf0, ı: 0xfd, ö: 0xf6, ş: 0xfe, ü: 0xfc, Ç: 0xc7, Ğ: 0xd0, İ: 0xdd, Ö: 0xd6, Ş: 0xde, Ü: 0xdc };
const CP857: Record<string, number> = { ç: 0x87, ğ: 0xa7, ı: 0x8d, ö: 0x94, ş: 0x9f, ü: 0x81, Ç: 0x80, Ğ: 0xa6, İ: 0x98, Ö: 0x99, Ş: 0x9e, Ü: 0x9a };
const single = (text: string, map: Record<string, number>) => Uint8Array.from([...text].map((c) => map[c] ?? c.charCodeAt(0)));
const utf8 = (text: string) => new TextEncoder().encode(text);

const PREVIEW: MenuImportResponse = {
  preview: true,
  draftDigest: 'd',
  rows: [{ line: 2, action: 'create', category: 'İçecekler', name: 'Su', description: null, priceKurus: 0, previousPriceKurus: null, restrictedSuggested: false, error: null }],
  summary: { create: 1, update: 0, unchanged: 0, error: 0, newCategories: [] },
} as unknown as MenuImportResponse;

let calls: ApiCall[];
let screen: RenderedScreen;
beforeEach(() => {
  stubDialog();
  calls = stubApi({ '/panel/menu/import.csv': PREVIEW });
  screen = renderForAudit(<CsvImportDialog open onOpenChange={() => {}} />);
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});

async function upload(bytes: Uint8Array) {
  const input = document.querySelector<HTMLInputElement>('#menu-csv')!;
  const file = new File([bytes as BlobPart], 'menu.csv', { type: 'text/csv' });
  // jsdom sürümünden bağımsız: baytlar olduğu gibi
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  Object.defineProperty(file, 'text', { value: async () => new TextDecoder().decode(bytes) });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
  await settle();
}
const sentCsv = () => calls.map((c) => c.body?.csv);

it.each([
  ['Windows-1254 (Türkçe Excel)', single(TEXT, CP1254)],
  ['UTF-8', utf8(TEXT)],
  ["UTF-8 BOM'lu", Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8(TEXT)])],
  ['UTF-16 (Excel Unicode metni)', new Uint8Array(new Uint16Array([0xfeff, ...[...TEXT].map((c) => c.charCodeAt(0))]).buffer)],
])('%s dosyası Türkçe harfleriyle okunur, uyarı çıkmaz', async (_name, bytes) => {
  await upload(bytes);
  expect(sentCsv()).toEqual([TEXT]);
  expect(pageText()).toContain('Taslak');
  expect(pageText()).not.toContain('Türkçe harfler');
});

it('içinde "\uFFFD" kalan (daha önce bozulmuş) dosya önizlemeye geçmez', async () => {
  await upload(utf8('İçecekler;K\uFFFDfte;;45'));
  expect(sentCsv()).toEqual([]);
  expect(pageText()).toContain('Türkçe harfler okunamadı');
  expect(pageText()).toContain('CSV UTF-8');
});

it('başka kodlamadaki (MS-DOS) dosya bozuk harflerle önizlemeye geçmez', async () => {
  await upload(single(TEXT, CP857));
  expect(sentCsv()).toEqual([]);
  expect(pageText()).toContain('Türkçe harfler okunamadı');
});

it.each([
  ['yalnız ö harfi olan MS-DOS dosyası', single('Izgara;Köfte;;210', CP857)],
  ['iki kez çevrilmiş UTF-8', utf8('Izgara;KÃ¶fte;;210')],
  ['bir baytı bozuk UTF-8', Uint8Array.from([...utf8('İçecek;Köfte;;210'), 0xff])],
])('%s: önizleme uyarıyla açılır', async (_name, bytes) => {
  await upload(bytes);
  expect(sentCsv()).toHaveLength(1);
  expect(pageText()).toContain('Türkçe harfler yanlış okunmuş olabilir');
});

it('0 TL satır önizlemede işaretlenir', async () => {
  await upload(utf8('İçecekler;Su;;0'));
  expect(pageText()).toContain("0,00 TL'den satılacak");
});
