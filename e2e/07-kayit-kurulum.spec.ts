// Senaryo 7 — Otonom işletme kabulü (00 §12a madde 12; 14 §12): başvuru → ekranda parola → sihirbaz → yayın onayı → son
// eksik tamamlanınca KENDİLİĞİNDEN yayın; e-postadaki bağlantıyla parola belirleme; "Parolamı unuttum". Platform ekibinin
// hiçbir adımı yoktur. E-posta kutusu mock'tur: bağlantının belirteci veritabanındaki satır kimliğinden türetilir.

import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { branchIdOf, newApiContext, uniquePhone } from './support/api';
import { accountEmailToken, setFeatureFlag } from './support/db';
import { expectNoHorizontalOverflow, labelRe, loginPanel, orderCard, skipShiftStart } from './support/ui';

const PASSWORD = 'e2e-parola-123';

/** Başvuru formunu doldurup gönderir; kayıt sonrası ekranı bekler. */
async function apply(page: Page, input: { businessName: string; email: string; phone?: string }): Promise<void> {
  await page.goto('/panel/kayit');
  await page.getByLabel(labelRe('İşletme adı')).fill(input.businessName);
  await page.getByLabel(labelRe('Adınız soyadınız')).fill('Deneme Kurucu');
  await page.getByLabel(labelRe('Cep telefonu')).fill(input.phone ?? uniquePhone());
  await page.getByLabel(labelRe('E-posta')).fill(input.email);
  await expect(page.getByLabel(labelRe('İl'))).toHaveValue('Yozgat');
  await page.getByLabel(labelRe('İlçe')).fill('Merkez');
  // Parola formda İSTENMEZ (00 §12a madde 12)
  await expect(page.getByLabel(/^Parola/)).toHaveCount(0);
  await page.getByRole('checkbox', { name: /Kullanım koşullarını/ }).check();
  // DPA ayrı onay kutusudur (00 §9 "DPA kabul kaydı")
  await page.getByRole('checkbox', { name: /Veri işleme sözleşmesini/ }).check();
  // Aydınlatma bilgilendirmedir, onay kutusu yoktur (08 §7.4)
  await expect(page.getByRole('checkbox', { name: /aydınlatma/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'KVKK aydınlatma metnine' })).toBeVisible();
  await page.getByRole('checkbox', { name: /satmayacağımı beyan ederim/ }).check();
  await page.getByRole('button', { name: 'Hesabımı aç' }).click();
}

async function setPasswordOnScreen(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/panel\/kayit\/tamam$/);
  await expect(page.getByRole('heading', { name: 'Hesabınız açıldı, şimdi parolanızı belirleyin', level: 1 })).toBeVisible();
  await page.getByLabel(labelRe('Yeni parola')).fill(PASSWORD);
  await page.getByRole('button', { name: 'Kaydet, kuruluma geç' }).click();
  await expect(page).toHaveURL(/\/panel\/kurulum$/);
}

const wizardNav = (page: Page) => page.getByRole('navigation', { name: 'Kurulum adımları' });
const stepDone = (page: Page, label: string) => wizardNav(page).getByRole('button', { name: new RegExp(`${label}.*\\(tamamlandı\\)`) });
const openStep = (page: Page, label: string) => wizardNav(page).getByRole('button', { name: new RegExp(label) }).click();

test('Başvuru → parola → sihirbaz → yayın onayı → kendiliğinden yayın', async ({ page }) => {
  test.setTimeout(360_000);
  const stamp = Date.now().toString(36);
  const email = `kayit-${stamp}@e2e.local`;

  // 1) Başvuru ve ekranda parola
  await apply(page, { businessName: `E2E Kebap ${stamp}`, email });
  await setPasswordOnScreen(page);

  // 2) Sihirbaz sıradaki TEK adımı ve nasıl yapılacağını söyler
  await expect(page.getByRole('heading', { name: 'İşletmenizi hazırlayalım', level: 1 })).toBeVisible();
  await expect(page.getByText('Sıradaki adım: İşletme bilgilerinizi girin')).toBeVisible();
  await expect(page.getByText('Nereden bulurum?')).toBeVisible();
  await expect(page.getByText(/ekibimize gönderin/)).toHaveCount(0);

  // Künye (esnaf) ve şube adresi
  await page.getByLabel(labelRe('Açık adres')).fill('Lise Cad. 5');
  await page.getByRole('button', { name: 'Adresi kaydet' }).click();
  await expect(page.getByText('Şube adresi kaydedildi.')).toBeVisible();
  await page.getByText('Esnaf ve sanatkâr', { exact: true }).click();
  await page.getByLabel(labelRe('Ad-soyad')).fill('Deneme Kurucu');
  await page.getByLabel(labelRe('VKN / T.C. kimlik no')).fill('12345678901');
  await page.getByLabel(labelRe('KEP adresi')).fill('deneme.kurucu@hs01.kep.tr');
  await page.getByLabel(labelRe('Meslek odası')).fill('Yozgat Esnaf ve Sanatkârlar Odası');
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(stepDone(page, 'İşletme bilgileri')).toBeVisible();

  // Menü: sihirbazdan menü sayfasına, oradan üst bantla geri
  await page.getByRole('button', { name: 'Sıradaki: Menü' }).click();
  await page.getByRole('link', { name: 'Menüye ürün ekle' }).click();
  await expect(page.getByRole('heading', { name: 'Menü', level: 1 })).toBeVisible();
  await expect(page.getByText('Sipariş sayfanız henüz yayında değil.')).toBeVisible();
  await page.getByRole('tab', { name: /Kategoriler/ }).click();
  await page.getByLabel('Yeni kategori adı').fill('Kebaplar');
  await page.getByRole('button', { name: 'Kategori ekle' }).click();
  await expect(page.getByText('Kategori eklendi.')).toBeVisible();
  await page.getByRole('button', { name: 'Ürün ekle' }).first().click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel(labelRe('Ürün adı')).fill('Adana Dürüm');
  await editor.getByLabel(labelRe('Fiyat (KDV dahil)')).fill('180');
  await editor.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(editor).toBeHidden();
  await page.getByRole('link', { name: 'Kuruluma devam et' }).click();
  await expect(stepDone(page, 'Menü')).toBeVisible();

  // 3) Yayın onayı ERKEN verilir: teslimat eksik, sayfa yayına çıkmaz ama kalan iş söylenir
  await openStep(page, 'Yayın onayı');
  const approve = page.getByRole('button', { name: 'Yayın onayı ver' });
  await expect(approve).toBeDisabled();
  await page.getByRole('checkbox', { name: /Menümü, fiyatlarımı ve çalışma saatlerimi kontrol ettim/ }).check();
  await approve.click();
  const approved = page.getByRole('status').filter({ hasText: 'Yayın onayınızı aldık' });
  await expect(approved).toContainText('Teslimat ve ödeme');
  // Karşılama e-postası gittiği için doğrulama da ölçüttür (14 §12.5)
  await expect(approved).toContainText('E-posta doğrulaması');

  // 4) E-postadaki bağlantı: parola ekranda belirlendiği için yalnız adresi doğrular; sayfayı açmak hiçbir şey yapmaz
  const token = await accountEmailToken(email);
  await page.goto(`/panel/parola?t=${token}`);
  await expect(page.getByRole('heading', { name: 'E-postanızı doğrulayın', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/panel\/parola$/);
  await page.getByRole('button', { name: 'E-postamı doğrula' }).click();
  await expect(page.getByRole('heading', { name: 'E-postanız doğrulandı', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Kuruluma dön' }).click();

  // Saatler hazır gelir (10–22); test günün her saatinde koşsun diye 7/24 yapılır
  const hours = await page.request.put(`/api/v1/panel/branches/${await branchIdOf(page.request)}/hours`, {
    data: { days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ opensAt: '00:00', closesAt: '23:59' }] })) },
  });
  expect(hours.ok(), await hours.text()).toBeTruthy();

  // 5) Son eksik: teslimat bölgesi. Kaydedince KİMSE bir şeye basmadan sayfa yayına çıkar (cron en geç 1 dk)
  await expect(page.getByText('Sıradaki adım: Teslimat ve ödemeyi ayarlayın')).toBeVisible();
  await openStep(page, 'Teslimat ve ödeme');
  await page.getByRole('button', { name: 'Bölge ekle' }).click();
  const zone = page.getByRole('dialog', { name: 'Yeni bölge' });
  await zone.getByLabel(labelRe('Bölge adı')).fill('Merkez');
  await zone.getByLabel(/Mahalleler/).fill('Medrese');
  await zone.getByLabel(/Mahalleler/).press('Enter');
  await zone.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(zone).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Sipariş sayfanız yayında', level: 1 })).toBeVisible({ timeout: 100_000 });
  const menuUrl = await page.getByLabel('Menü bağlantınız').inputValue();
  expect(menuUrl).toMatch(/\/s\/e2e-kebap-/);

  // Vitrin gerçekten açık
  const store = await page.context().newPage();
  await store.goto(menuUrl);
  await expect(store.getByRole('button', { name: 'Adana Dürüm sepete ekle' })).toBeVisible();
  await store.close();

  // 6) Test siparişi: canlı ekranda TEST etiketiyle görünür ve onaylanır
  await page.getByRole('button', { name: 'Test siparişine git' }).click();
  await page.getByRole('button', { name: 'Test siparişi oluştur' }).click();
  const testOrder = page.getByText(/^Test siparişi #\d+$/);
  await expect(testOrder).toBeVisible();
  const number = Number((await testOrder.textContent())!.match(/#(\d+)/)![1]);
  await page.getByRole('link', { name: /Canlı ekranda görün ve onaylayın/ }).click();
  await expect(page).toHaveURL(/\/panel$/);
  await skipShiftStart(page);
  const card = orderCard(page, number);
  await expect(card).toContainText('TEST');
  await expect(card).toContainText('Adana Dürüm');
  await card.getByRole('button', { name: /^Onayla · \d+ dk$/ }).click();
  await expect(card).toContainText('Onaylandı');
  // Yayına çıkan işletmede "yayında değil" bandı kalmaz
  await expect(page.getByText('Sipariş sayfanız henüz yayında değil.')).toHaveCount(0);

  // 7) Kalıcı yardım sayfası
  await page.goto('/panel/yardim#etbis');
  await expect(page.getByRole('heading', { name: 'Yardım', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'ETBİS rehberini aç' })).toBeVisible();
});

test('Parola e-postadaki bağlantıyla belirlenir; bağlantı bir kez kullanılır; yinelenen kayıt yol gösterir', async ({ page, openContext }) => {
  const stamp = `b${Date.now().toString(36)}`;
  const email = `baglanti-${stamp}@e2e.local`;
  await apply(page, { businessName: `E2E Pide ${stamp}`, email });
  // Atlama yolu yalnız e-posta GERÇEKTEN gidince çıkar
  const later = page.getByRole('link', { name: 'E-postadaki bağlantıyla sonra belirleyeceğim' });
  await expect(later).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`Giriş bilgilerinizi ${email} adresine gönderdik`)).toBeVisible();
  await later.click();
  await expect(page).toHaveURL(/\/panel\/kurulum$/);
  await expect(page.getByText('Parolanızı henüz belirlemediniz.')).toBeVisible();

  // Bağlantı başka cihazda açılır
  const token = await accountEmailToken(email);
  const phone = await (await openContext({ viewport: { width: 375, height: 760 } })).newPage();
  await phone.goto(`/panel/parola?t=${token}`);
  await expect(phone.getByRole('heading', { name: 'Parolanızı belirleyin', level: 1 })).toBeVisible();
  await phone.getByLabel(labelRe('Yeni parola')).fill('kisa');
  await phone.getByRole('button', { name: 'Kaydet, paneli aç' }).click();
  await expect(phone.getByText('Parola en az 8 karakter olmalı.')).toBeVisible();
  await phone.getByLabel(labelRe('Yeni parola')).fill(PASSWORD);
  await phone.getByRole('button', { name: 'Kaydet, paneli aç' }).click();
  await expect(phone).toHaveURL(/\/panel\/kurulum$/);
  await expect(phone.getByRole('heading', { name: 'İşletmenizi hazırlayalım', level: 1 })).toBeVisible();
  await expect(phone.getByText('Parolanızı henüz belirlemediniz.')).toHaveCount(0);

  // İkinci kullanım
  await phone.goto(`/panel/parola?t=${token}`);
  await expect(phone.getByRole('heading', { name: 'Bu bağlantı artık geçerli değil', level: 1 })).toBeVisible();

  // Aynı e-postayla yeniden başvuru: iki düğme
  await apply(phone, { businessName: 'Başka İşletme', email });
  const dup = phone.getByRole('alert').filter({ hasText: 'Bu e-posta ile zaten bir hesap var' });
  await expect(dup.getByRole('link', { name: 'Giriş yap' })).toBeVisible();
  await expect(dup.getByRole('link', { name: 'Parolamı unuttum' })).toHaveAttribute('href', '/panel/parolami-unuttum');
});

test('Parolamı unuttum: bağlantıyla yeni parola; hesap olup olmadığı ekrandan anlaşılmaz', async ({ page }) => {
  const stamp = `u${Date.now().toString(36)}`;
  const email = `unuttum-${stamp}@e2e.local`;
  const owner = await newApiContext();
  const signup = await owner.post('/api/v1/auth/signup', {
    headers: { 'x-forwarded-for': `10.77.${Math.floor(Math.random() * 250)}.7` },
    data: {
      businessName: `E2E Lokanta ${stamp}`,
      ownerName: 'Deneme Sahip',
      phone: uniquePhone(),
      email,
      password: PASSWORD,
      city: 'Yozgat',
      acceptTerms: true,
      acceptDpa: true,
      acceptProductPolicy: true,
    },
  });
  expect(signup.ok(), await signup.text()).toBeTruthy();

  const ask = async (address: string) => {
    await page.goto('/panel/giris');
    await page.getByRole('link', { name: 'Parolamı unuttum' }).click();
    await expect(page.getByRole('heading', { name: 'Parolamı unuttum', level: 1 })).toBeVisible();
    await page.getByLabel(labelRe('E-posta')).fill(address);
    await page.getByRole('button', { name: 'Bağlantı gönder' }).click();
    const result = page.getByRole('status').filter({ hasText: 'İsteğinizi aldık' });
    await expect(result).toBeVisible();
    return (await result.innerText()).replace(address, '<adres>');
  };
  const known = await ask(email);
  expect(await ask(`yok-${stamp}@e2e.local`)).toBe(known);

  const token = await accountEmailToken(email, ['password_reset']);
  await page.goto(`/panel/parola?t=${token}`);
  await expect(page.getByRole('heading', { name: 'Yeni parola belirleyin', level: 1 })).toBeVisible();
  await page.getByLabel(labelRe('Yeni parola')).fill('yeni-parola-456');
  await page.getByRole('button', { name: 'Yeni parolamı kaydet' }).click();
  await expect(page).toHaveURL(/\/panel$/);
  // Diğer cihazdaki eski oturum kapandı
  expect((await owner.get('/api/v1/auth/me')).status()).toBe(401);

  await page.context().clearCookies();
  await loginPanel(page, { email, password: 'yeni-parola-456' });
  await owner.dispose();
});

test('Hesap ekranları 375 px: yatay taşma yok', async ({ openContext }) => {
  const page = await (await openContext({ viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true })).newPage();
  for (const path of ['/panel/kayit', '/panel/kayit/tamam', '/panel/parola', '/panel/parolami-unuttum', '/demo']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, path);
  }
  // Kayıt açıkken /demo form göstermez, kayda yönlendirir
  await expect(page.getByLabel(labelRe('İşletme adı'))).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('link', { name: 'Hesabını aç' })).toHaveAttribute('href', '/panel/kayit');

  const stamp = `m${Date.now().toString(36)}`;
  await apply(page, { businessName: `E2E Mobil ${stamp}`, email: `mobil-${stamp}@e2e.local` });
  await setPasswordOnScreen(page);
  for (const label of ['İşletme bilgileri', 'Menü', 'Çalışma saatleri', 'Teslimat ve ödeme', 'WhatsApp', 'Test siparişi', 'Yayın onayı']) {
    await openStep(page, label);
    await expect(page.getByRole('heading', { level: 2, name: new RegExp(label) }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, `kurulum: ${label}`);
  }
  await page.goto('/panel/yardim');
  await expect(page.getByRole('heading', { name: 'Yardım', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page, 'yardım');
});

test('Kayıt kapalıyken (signup_open) kayıt sayfası "çok yakında" bilgisini, /demo iletişim formunu gösterir', async ({ page }) => {
  await setFeatureFlag('signup_open', false);
  try {
    await page.goto('/panel/kayit');
    await expect(page.getByRole('heading', { name: 'Kayıtlar çok yakında açılıyor', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hesabımı aç' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Bize ulaşın' }).click();
    await expect(page).toHaveURL(/\/demo$/);
    await expect(page.getByLabel(labelRe('İşletme adı'))).toBeVisible();
    await expect(page.getByText(/iş günü içinde/)).toHaveCount(0);
  } finally {
    await setFeatureFlag('signup_open', true);
  }
  await page.goto('/panel/kayit');
  await expect(page.getByRole('heading', { name: 'İşletme hesabınızı açın', level: 1 })).toBeVisible();
});
