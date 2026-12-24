// Senaryo 11 — "Bu cihazı unut" ve ödeme sayfası uyarıları (03 §4.4), 375 px:
// (a) "Bu cihazda hatırla" ile verilen sipariş teslim edilmeden de kayıt menüden ve ödeme sayfasından silinebilir;
//     açık siparişin takibi sürer. (b) Düzeltilen alanın ve yeniden açılan dükkanın uyarısı ekranda kalmaz.

import { expect, test } from './support/test';
import { branchIdOf, latestOtp, newApiContext, uniqueName, uniquePhone, apiLogin } from './support/api';
import { setWaAccountStatus } from './support/db';
import { DEMO } from './support/env';
import { expectNoHorizontalOverflow, goToCheckout, labelRe } from './support/ui';

test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

const FORGET = { name: 'Bu cihazı unut' };

test('Bu cihazı unut: teslim edilmeden menüde ve ödeme sayfasında; takip bozulmaz', async ({ page, request }) => {
  const customer = { phone: uniquePhone(), name: uniqueName('Derya') };
  // WhatsApp kanalı kapalıyken doğrulama SMS koduyla yapılır (çerez yalnız bu yolda yazılır)
  await setWaAccountStatus(DEMO.slug, 'error');
  try {
    await page.goto(`/s/${DEMO.slug}`);
    await expect(page.getByRole('button', FORGET)).toHaveCount(0);
    await page.getByRole('button', { name: 'Kıymalı Pide: seçenekleri gör' }).click();
    await page.getByRole('dialog', { name: 'Kıymalı Pide' }).getByRole('button', { name: /^Sepete ekle/ }).click();
    await goToCheckout(page);
    await page.getByLabel(labelRe('Mahalle')).selectOption('Medrese');
    await page.getByLabel(labelRe('Adres')).fill('Lise Cad. 5 D:3');
    await page.getByLabel(labelRe('Adınız')).fill(customer.name);
    await page.getByLabel(labelRe('Teslimat telefonu')).fill(customer.phone);
    await page.getByRole('radio', { name: /^Kapıda nakit|^Nakit/ }).check();
    await page.getByRole('checkbox', { name: /Ön bilgilendirme formunu/ }).check();
    await page.getByRole('checkbox', { name: /bu cihazda sonraki siparişlerim için hatırla/ }).check();
    await page.getByRole('button', { name: /^Siparişi onayla/ }).click();
    await page.getByRole('button', { name: /numarasına kod gönder$/ }).click();
    await page.getByLabel('Doğrulama kodu').fill(await latestOtp(request, customer.phone));
    await expect(page).toHaveURL(/\/t\/[^/]+$/, { timeout: 30_000 });
  } finally {
    await setWaAccountStatus(DEMO.slug, 'connected');
  }
  const trackUrl = page.url();

  // Sipariş "yeni": menüde satır, ödeme sayfasında dolu alanlar ve aynı düğme
  await page.goto(`/s/${DEMO.slug}`);
  await expect(page.getByText('Bilgileriniz bu cihazda kayıtlı.')).toBeVisible();
  await expect(page.getByRole('button', FORGET)).toHaveCount(1);
  await expectNoHorizontalOverflow(page, 'menü (kayıtlı cihaz)');
  await page.screenshot({ path: test.info().outputPath('menu.png') });
  await page.getByRole('button', { name: 'Ayran sepete ekle' }).click();
  await goToCheckout(page);
  await expect(page.getByLabel(labelRe('Adınız'))).toHaveValue(customer.name);
  await expect(page.getByLabel(labelRe('Adres'))).toHaveValue('Lise Cad. 5 D:3');
  const forget = page.getByRole('button', FORGET);
  await forget.scrollIntoViewIfNeeded();
  expect((await forget.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalOverflow(page, 'ödeme (kayıtlı cihaz)');
  await page.screenshot({ path: test.info().outputPath('odeme.png') });
  await forget.click();
  await expect(page.getByText('Bilgileriniz bu cihazdan silindi.')).toBeVisible();
  await expect(forget).toHaveCount(0);
  for (const label of ['Adınız', 'Adres', 'Teslimat telefonu', 'Mahalle']) await expect(page.getByLabel(labelRe(label))).toHaveValue('');

  // Yenilenince de boş; açık siparişin takibi sürer
  await page.reload();
  await expect(page.getByRole('button', { name: /^Siparişi onayla ·/ })).toBeVisible();
  await expect(page.getByLabel(labelRe('Adınız'))).toHaveValue('');
  await page.goto(trackUrl);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Siparişiniz alındı');
});

test('Ödeme sayfasında uyarı, sorun giderilince kalkar', async ({ page }) => {
  const owner = await newApiContext();
  await apiLogin(owner, DEMO.owner.email, DEMO.owner.password);
  const branchId = await branchIdOf(owner);
  await page.goto(`/s/${DEMO.slug}`);
  await page.getByRole('button', { name: 'Ayran sepete ekle' }).click();
  await goToCheckout(page);
  await page.getByText('Gel-al', { exact: true }).click();
  const confirm = page.getByRole('button', { name: /^Siparişi onayla ·/ });
  await confirm.click();
  await expect(page.getByText('Adınızı yazın.')).toBeVisible();
  await page.getByLabel(labelRe('Adınız')).fill('Ayşe');
  await expect(page.getByText('Adınızı yazın.')).toHaveCount(0);
  await expect(page.getByText(/Telefon numarası 10 haneli/)).toBeVisible();
  await page.getByLabel(labelRe('Teslimat telefonu')).fill(uniquePhone());
  await page.getByRole('radio', { name: /^Kasada öde/ }).check();
  await page.getByRole('checkbox', { name: /Ön bilgilendirme formunu/ }).check();
  for (const t of [/Telefon numarası 10 haneli/, 'Ödeme yöntemini seçin.', 'Ön bilgilendirmeyi onaylayın.']) await expect(page.getByText(t)).toHaveCount(0);

  const paused = await owner.post(`/api/v1/panel/branches/${branchId}/pause`, { data: { minutes: 30 } });
  expect(paused.ok(), await paused.text()).toBeTruthy();
  const closed = page.getByText('İşletme şu an sipariş almıyor. Sepetiniz saklandı.');
  try {
    await confirm.click();
    await expect(closed).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('kapali.png') });
  } finally {
    const resumed = await owner.post(`/api/v1/panel/branches/${branchId}/pause`, { data: { minutes: null } });
    expect(resumed.ok(), await resumed.text()).toBeTruthy();
  }
  // Açık sayfa kendini tazeler (kapalıyken 20 sn, açık görünüyorsa 60 sn)
  await expect(closed).toHaveCount(0, { timeout: 90_000 });
  await expect(confirm).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('acildi.png') });
  await owner.dispose();
});
