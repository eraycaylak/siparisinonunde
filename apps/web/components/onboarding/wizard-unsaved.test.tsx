/** @vitest-environment jsdom */

// Kurulum sihirbazı: kaydedilmemiş yazı varken adım değiştirmek önce sorar (04 §3). Dört form da kapsamdadır.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ONBOARDING_STEPS, type OnboardingStepCode } from '@siparis/core/settings/contracts';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';
import { field, pageText, press, settle, stubApi, stubDialog, typeInto, type ApiCall } from '@/test/dom';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }), usePathname: () => '/panel/kurulum' }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: any) => <a href={String(href)} {...rest}>{children}</a> }));
vi.mock('@/components/settings/map/location-picker', () => ({ LocationPicker: () => null }));
vi.mock('@/components/settings/map/zone-map', () => ({ ZoneMap: () => null }));

import { OnboardingWizard } from './wizard';

const B = '00000000-0000-4000-8000-000000000001';
const LABEL: Record<OnboardingStepCode, string> = { business_info: 'İşletme bilgileri', menu: 'Menü', hours: 'Saatler', zones: 'Teslimat ve ödeme', whatsapp: 'WhatsApp', test_order: 'Test', go_live: 'Yayın onayı' };
const onboarding = {
  steps: ONBOARDING_STEPS.map((code) => ({ code, label: LABEL[code], done: false, requiredForWeb: true, missing: [], detail: null })),
  doneCount: 0, totalCount: 7, whatsapp: { connected: true, whatsappless: false, displayPhone: null, mode: 'shared', code: 'BOZOK' },
  testOrder: null, canGoLiveWeb: false, canGoLiveFull: false, missingForWeb: [], missingForFull: [], liveAt: null, webLiveAt: null,
  lifecycleStage: 'trial', slug: 'bozok', branchId: B, publish: { approvedAt: null, ready: false, missing: ['Menü'] }, account: null,
};
const tenant = { id: B, name: 'Bozok Pide', slug: 'bozok', legalName: 'Eski Unvan', taxNo: null, taxOffice: null, phone: null, email: null, address: null, legalEntityKind: null, mersisNo: null, kepAddress: null, professionalChamber: null, codeOfConductUrl: null, etbisVerificationId: null, foodRegistrationNo: null, brandColor: null, logoUrl: null, coverUrl: null, marketplaceCommissionBp: 3000, imprintMissing: [], webLiveAt: null };
const branch = {
  id: B, name: 'Merkez', addressLine: 'Lise Cad. 5', neighborhood: null, district: 'Merkez', city: 'Yozgat', lat: null, lng: null, acceptsDelivery: true, acceptsPickup: true,
  defaultPrepMinutes: 20, paymentMethods: ['cash_on_delivery'], mealCardBrands: [], hours: [], specialDays: [],
};
const me = { user: { id: B, name: 'A', email: 'a@b.co' }, tenant: { id: B, name: 'Bozok Pide', slug: 'bozok', webLiveAt: null, lifecycleStage: 'trial' }, role: 'owner', branchId: B, memberships: [], isPlatformAdmin: false, totpEnabled: false, readOnly: false, impersonating: null };

let screen: RenderedScreen;
const QUESTION = 'Kaydedilmemiş değişiklikler silinecek';

async function open(step: OnboardingStepCode) {
  window.history.replaceState(null, '', `/panel/kurulum?adim=${step}`);
  screen = renderForAudit(<OnboardingWizard />);
  await settle(80);
  // Formlar kendi verisini adım açılınca ister
  for (let i = 0; i < 40 && document.querySelector('[aria-busy="true"]'); i++) await settle(25);
  expect(pageText()).toContain(LABEL[step]);
}

beforeEach(() => {
  stubDialog();
  push.mockClear();
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = (() => {}) as never;
  stubApi({
    '/panel/onboarding': onboarding,
    '/panel/tenant': tenant,
    [`/panel/branches/${B}`]: branch,
    [`PATCH /panel/branches/${B}`]: (c: ApiCall) => ({ ...branch, ...c.body }),
    '/panel/zones': { items: [] },
    '/auth/me': me,
  });
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});

describe('kaydedilmemiş değişiklik', () => {
  it('"Şimdilik geç" önce sorar; "Kal" yazılanı korur, "Kaydetmeden geç" ilerler', async () => {
    await open('business_info');
    typeInto(field('Unvan'), 'Yeni Unvan Ltd');
    await press('Şimdilik geç');
    expect(pageText()).toContain(QUESTION);
    await press('Kal');
    expect(field('Unvan')!.value).toBe('Yeni Unvan Ltd');
    await press('Şimdilik geç');
    await press('Kaydetmeden geç');
    expect(pageText()).toContain('2. Menü');
    expect(pageText()).not.toContain(QUESTION);
  });

  it('değişiklik yoksa hiçbir adımda sorulmaz', async () => {
    for (const step of ['business_info', 'hours', 'zones'] as const) {
      await open(step);
      await press('Şimdilik geç');
      expect(pageText(), step).not.toContain(QUESTION);
      screen.unmount();
    }
    await open('business_info');
  });

  it('şube adresi formu: yazınca sorar, kaydedince (sonda boşluk olsa da) sormaz', async () => {
    await open('business_info');
    typeInto(field('Açık adres'), 'Çapanoğlu Cad. 9 ');
    await press('Şimdilik geç');
    expect(pageText()).toContain(QUESTION);
    await press('Kal');
    await press('Adresi kaydet');
    await settle();
    await press('Şimdilik geç');
    expect(pageText()).not.toContain(QUESTION);
    expect(pageText()).toContain('2. Menü');
  });

  it('çalışma saatleri ve ödeme yöntemleri formu da sorar', async () => {
    await open('hours');
    await press('Her gün 11.00–23.00');
    await press('Geri');
    expect(pageText()).toContain(QUESTION);
    screen.unmount();
    await open('zones');
    const card = [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find((b) => b.parentElement?.textContent?.includes('Kapıda kredi'))!;
    card.click();
    await settle();
    await press('Şimdilik geç');
    expect(pageText()).toContain(QUESTION);
  });

  it('sihirbazdan çıkan bağlantılar ve sekme kapatma da korunur', async () => {
    await open('business_info');
    const leaving = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leaving()).toBe(false);
    typeInto(field('Unvan'), 'Yeni');
    expect(leaving()).toBe(true);
    await press('Sonra devam et');
    expect(pageText()).toContain(QUESTION);
    await press('Kaydetmeden geç');
    expect(push).toHaveBeenCalledWith('/panel');
  });
});
