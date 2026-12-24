import { describe, expect, it } from 'vitest';
import { PUBLISH_MISSING_LABELS } from '@siparis/core/onboarding/publish';
import { ONBOARDING_STEP_LABELS, type OnboardingStatus, type OnboardingStepCode } from '@siparis/core/settings/contracts';
import { nextStep, publishBlockers, publishState } from './setup-progress';

const REQUIRED: OnboardingStepCode[] = ['business_info', 'menu', 'hours', 'zones'];

function status(done: OnboardingStepCode[], over: Partial<OnboardingStatus> = {}): Pick<OnboardingStatus, 'steps' | 'publish' | 'webLiveAt' | 'testOrder'> {
  const codes: OnboardingStepCode[] = [...REQUIRED, 'whatsapp', 'test_order', 'go_live'];
  return {
    steps: codes.map((code) => ({
      code,
      label: ONBOARDING_STEP_LABELS[code],
      done: done.includes(code),
      requiredForWeb: REQUIRED.includes(code),
      detail: null,
      missing: [],
      href: '/panel/kurulum',
    })),
    publish: { approvedAt: null, ready: false, missing: [PUBLISH_MISSING_LABELS.approval] },
    webLiveAt: null,
    testOrder: null,
    ...over,
  };
}
const AT = '2026-12-23T10:00:00.000Z';

describe('sıradaki tek adım', () => {
  it('zorunlu eksikler sihirbaz sırasıyla gelir; WhatsApp ve test siparişi araya girmez', () => {
    expect(nextStep(status([]))?.step).toBe('business_info');
    expect(nextStep(status(['business_info', 'hours']))?.step).toBe('menu');
    expect(nextStep(status(['business_info', 'hours', 'menu']))?.step).toBe('zones');
  });

  it('zorunlular tamamsa tek iş yayın onayıdır', () => {
    const s = status(REQUIRED);
    expect(publishState(s)).toBe('needs_approval');
    expect(nextStep(s)).toMatchObject({ step: 'go_live', title: 'Kontrol edip yayın onayı verin' });
  });

  it('onay erken verildiyse kalan zorunlu adım gösterilir', () => {
    const s = status(['business_info'], { publish: { approvedAt: AT, ready: false, missing: ['Çalışma saatleri: x'] } });
    expect(publishState(s)).toBe('waiting');
    expect(nextStep(s)?.step).toBe('menu');
  });

  it('onaydan sonra yalnız e-posta doğrulaması bekleniyorsa o söylenir; hiçbir şey kalmadıysa iş yoktur', () => {
    const email = status(REQUIRED, { publish: { approvedAt: AT, ready: false, missing: [PUBLISH_MISSING_LABELS.email] } });
    expect(nextStep(email)?.title).toBe('E-postanızı doğrulayın');
    expect(nextStep(status(REQUIRED, { publish: { approvedAt: AT, ready: true, missing: [] } }))).toBeNull();
  });

  it('yayından sonra yalnız verilmemiş test siparişi önerilir', () => {
    expect(nextStep(status(REQUIRED, { webLiveAt: AT }))?.step).toBe('test_order');
    expect(nextStep(status(REQUIRED, { webLiveAt: AT, testOrder: { id: 'x', number: 1, status: 'delivered', testKind: 'onboarding_test' } }))).toBeNull();
  });

  it('deneme bitmiş ya da askıdaki işletmeye adım gösterilmez', () => {
    const s = status(REQUIRED, { publish: { approvedAt: null, ready: false, missing: [PUBLISH_MISSING_LABELS.approval, PUBLISH_MISSING_LABELS.stage] } });
    expect(publishState(s)).toBe('blocked');
    expect(nextStep(s)).toBeNull();
    // Daha önce yayınlanmış olsa da: "sayfanız yayında" denmez, test siparişi önerilmez
    expect(publishState({ ...s, webLiveAt: AT })).toBe('blocked');
    expect(nextStep({ ...s, webLiveAt: AT })).toBeNull();
  });
});

describe('publishBlockers', () => {
  it('onay satırını tekrar etmez', () => {
    expect(publishBlockers({ publish: { approvedAt: null, ready: false, missing: ['Menü: En az 1 aktif ürün', PUBLISH_MISSING_LABELS.approval] } })).toEqual([
      'Menü: En az 1 aktif ürün',
    ]);
  });
});
