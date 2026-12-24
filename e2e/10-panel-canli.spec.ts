// Senaryo 10 — Yoğun saatte panel (04 §4): dar ekranda sütun sayaçları görünür, geri alma sayfa değişince kaybolmaz,
// iptal edilen sipariş mutfakta uyarı olur, telefon siparişinde önceki müşterinin adresi kalmaz ve haritayla tanımlı
// bölge ücretiyle seçilir, verilmiş sipariş düzeltilir.

import { randomUUID } from 'node:crypto';
import { expect, test } from './support/test';
import { apiLogin, uniqueName, uniquePhone } from './support/api';
import { DEMO } from './support/env';
import { expectNoHorizontalOverflow, labelRe, loginPanel, orderCard, skipShiftStart } from './support/ui';
import type { APIRequestContext, Page } from '@playwright/test';

const KITCHEN = { email: 'mutfak@yemekgelsin.net', password: 'mutfak1234' };

interface ManualMenu {
  zones: { kind: string; neighborhoods: string[] }[];
  categories: { products: { id: string; name: string }[] }[];
}

/** Onaylı telefon siparişi (kurulum); arayüz yalnız denenen adımda kullanılır. */
async function phoneOrder(api: APIRequestContext, input: { name?: string; phone?: string; pickup?: boolean } = {}): Promise<{ id: string; number: number }> {
  const menu = (await (await api.get('/api/v1/panel/orders/manual/menu')).json()) as ManualMenu;
  const product = menu.categories.flatMap((c) => c.products).find((p) => p.name === 'Kaşarlı Pide')!;
  const neighborhood = menu.zones.find((z) => z.kind === 'neighborhoods')!.neighborhoods[0]!;
  const res = await api.post('/api/v1/panel/orders/manual', {
    data: {
      items: [{ productId: product.id, quantity: 2, optionIds: [] }],
      ...(input.pickup ? { fulfillmentType: 'pickup' } : { fulfillmentType: 'delivery', neighborhood, addressLine: 'Lise Caddesi No: 7' }),
      customerName: input.name ?? uniqueName('Panel'),
      customerPhone: input.phone ?? uniquePhone(),
      paymentMethod: 'cash_on_delivery',
      acceptNow: true,
      etaMinutes: 20,
      idempotencyKey: randomUUID(),
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { order: { id: string; number: number } }).order;
}

async function openLive(page: Page, user: { email: string; password: string } = DEMO.owner): Promise<void> {
  await loginPanel(page, user);
  await page.getByRole('button', { name: 'Sesi açmadan devam et' }).click();
}

test('Yatay tablette bütün sayaçlar görünür; geri al şeridi sayfa değişince kaybolmaz', async ({ page, request }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await apiLogin(request, DEMO.owner.email, DEMO.owner.password);
  const order = await phoneOrder(request);
  await loginPanel(page);
  await skipShiftStart(page);
  await expect(page.getByRole('button', { name: /^Hazır: \d+ sipariş/ })).toBeInViewport();
  await expect(page.getByRole('button', { name: /^Yolda: \d+ sipariş/ })).toBeInViewport();
  await expectNoHorizontalOverflow(page, 'canlı ekran 1024');

  await page.getByRole('button', { name: /^Onaylandı: \d+ sipariş/ }).click();
  await orderCard(page, order.number).getByRole('button', { name: 'Hazır', exact: true }).click();
  const bars = page.getByRole('region', { name: 'Geri alınabilir işlemler' });
  await expect(bars).toContainText(`#${order.number}`);
  await page.getByRole('link', { name: 'Menü', exact: true }).first().click();
  await expect(page).toHaveURL(/\/panel\/menu$/);
  // Süre dolunca geçiş yapılır: başka sayfaya bakmak siparişi "Onaylandı"da bırakmaz
  await expect
    .poll(async () => ((await (await request.get(`/api/v1/panel/orders/${order.id}`)).json()) as { status: string }).status, { timeout: 30_000 })
    .toBe('ready');
});

test('İptal edilen sipariş mutfakta "yapmayın" uyarısı olur', async ({ page, request }) => {
  await apiLogin(request, DEMO.owner.email, DEMO.owner.password);
  const order = await phoneOrder(request);
  await openLive(page, KITCHEN);
  await expect(page.getByText(`#${order.number}`, { exact: true })).toBeVisible();
  expect((await request.post(`/api/v1/panel/orders/${order.id}/cancel`, { data: { reason: 'customer_request' } })).status()).toBe(200);
  const warning = page.getByRole('alert').filter({ hasText: `#${order.number}` });
  await expect(warning).toContainText('İPTAL, YAPMAYIN');
  await warning.getByRole('button', { name: 'Gördüm' }).click();
  await expect(warning).toHaveCount(0);
});

test('Telefon siparişi: önceki müşterinin adresi kalmaz, haritayla tanımlı bölge seçilir', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await apiLogin(request, DEMO.owner.email, DEMO.owner.password);
  const [withAddress, withoutAddress] = [uniqueName('Adresli'), uniqueName('Gelal')];
  await phoneOrder(request, { name: withAddress });
  await phoneOrder(request, { name: withoutAddress, pickup: true });
  await openLive(page);
  await page.goto('/panel/telefon-siparisi');

  const name = page.getByLabel(labelRe('Ad'));
  const address = page.getByLabel(labelRe('Adres'));
  const pick = async (customer: string) => {
    await name.fill(customer);
    await page.getByRole('option', { name: new RegExp(customer) }).click();
  };
  await pick(withAddress);
  await expect(address).toHaveValue('Lise Caddesi No: 7');
  await pick(withoutAddress);
  await expect(address).toHaveValue('');
  await expect(page.getByLabel(labelRe('Mahalle ya da bölge'))).toHaveValue('');

  await page.getByRole('button', { name: /^Ayran/ }).click();
  await address.fill('Köy yolu 3');
  await page.getByText('Kapıda nakit', { exact: true }).click();
  // Bölge seçilmeden "bölge dışı" denmez
  await expect(page.getByText('Bu adres teslimat bölgesi dışında')).toHaveCount(0);
  const area = page.getByLabel(labelRe('Mahalle ya da bölge'));
  await area.selectOption({ label: (await area.locator('option', { hasText: 'Çevre' }).textContent())! });
  await expect(page.getByText(/^Bölge: Çevre/)).toBeVisible();
  await expectNoHorizontalOverflow(page, 'telefon siparişi 375');
  const saved = page.waitForResponse((r) => r.url().endsWith('/panel/orders/manual') && r.request().method() === 'POST');
  await page.getByRole('button', { name: /^Siparişi kaydet/ }).click();
  const { order } = (await (await saved).json()) as { order: { id: string } };
  const detail = (await (await request.get(`/api/v1/panel/orders/${order.id}`)).json()) as { deliveryFeeKurus: number; zoneName: string | null };
  expect(detail.deliveryFeeKurus).toBeGreaterThan(0);
  expect(detail.zoneName).toMatch(/^Çevre/);
});

test('Verilmiş sipariş düzeltilir: adres, iç not ve ödeme yöntemi', async ({ page, request }) => {
  await apiLogin(request, DEMO.owner.email, DEMO.owner.password);
  const order = await phoneOrder(request);
  await openLive(page);
  await orderCard(page, order.number).getByRole('button', { name: 'Diğer işlemler ve ayrıntı' }).click();
  const drawer = page.getByRole('dialog', { name: `#${order.number}`, exact: true });
  await drawer.getByRole('button', { name: 'Düzelt', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: `#${order.number} siparişi düzelt` });
  await sheet.getByLabel(labelRe('Adres')).fill('Lise Caddesi No: 9 Daire 5');
  await sheet.getByLabel('İç not').fill('Zile basmayın');
  await sheet.getByText('Kapıda kredi/banka kartı', { exact: true }).click();
  await sheet.getByRole('button', { name: 'Kaydet' }).click();
  await expect(sheet).toBeHidden();
  await expect(drawer).toContainText('Lise Caddesi No: 9 Daire 5');
  await expect(drawer).toContainText('Zile basmayın');
  await expect(drawer).toContainText('Düzeltildi · adres, iç not');
  await expect(drawer).toContainText('Ödeme yöntemi değişti');
});
