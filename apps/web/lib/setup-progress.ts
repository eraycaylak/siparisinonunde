// Kurulumda "sıradaki tek adım" (14 §12.8): sihirbaz, yayın ekranı ve bantlar aynı kararı kullanır. Saf mantık.

import { PUBLISH_MISSING_LABELS } from '@siparis/core/onboarding/publish';
import { SETUP_GUIDE, type SetupGuideCode } from '@siparis/core/onboarding/guide';
import { IMPRINT_FIELD_LABELS } from '@siparis/core/settings/imprint';
import type { OnboardingStatus, OnboardingStepCode } from '@siparis/core/settings/contracts';

export type PublishState =
  /** Zorunlu adımlarda eksik var, onay verilmemiş */
  | 'incomplete'
  /** Zorunlu adımlar tamam, yalnız onay bekleniyor */
  | 'needs_approval'
  /** Onay verildi; kalan eksikler tamamlanınca kendiliğinden yayınlanır */
  | 'waiting'
  /** Deneme bitti ya da hesap askıda: sipariş alınmıyor (sayfa daha önce yayınlanmış olsa da) */
  | 'blocked'
  | 'live';

type StatusSlice = Pick<OnboardingStatus, 'steps' | 'publish' | 'webLiveAt' | 'testOrder'>;

export function publishState(s: StatusSlice): PublishState {
  // Önce hesap durumu: askıdaki işletmeye "sayfanız yayında, sipariş verebilirler" denmez
  if (s.publish.missing.includes(PUBLISH_MISSING_LABELS.stage)) return 'blocked';
  if (s.webLiveAt) return 'live';
  if (s.publish.approvedAt) return 'waiting';
  return requiredLeft(s).length ? 'incomplete' : 'needs_approval';
}

/** Yayın için zorunlu ve eksik adımlar (sihirbaz sırasıyla). */
export function requiredLeft(s: Pick<StatusSlice, 'steps'>): OnboardingStatus['steps'] {
  return s.steps.filter((x) => x.requiredForWeb && !x.done);
}

export interface NextStep {
  /** Sihirbazda açılacak adım */
  step: OnboardingStepCode;
  title: string;
  text: string;
}

const fromGuide = (step: OnboardingStepCode, code: SetupGuideCode): NextStep => ({ step, title: SETUP_GUIDE[code].title, text: SETUP_GUIDE[code].summary });

/** Adımın tek eksiği KEP adresi mi: başvurusu günler sürebilir, işletmenin yapabileceği başka iş varken onu bekletmez. */
const waitsOnlyForKep = (x: OnboardingStatus['steps'][number]): boolean =>
  x.code === 'business_info' && x.missing.length === 1 && x.missing[0] === IMPRINT_FIELD_LABELS.kepAddress;

/** Şu an yapılacak TEK iş; yapılacak bir şey kalmadıysa null. */
export function nextStep(s: StatusSlice): NextStep | null {
  const state = publishState(s);
  if (state === 'blocked') return null;
  const left = requiredLeft(s);
  const first = left.find((x) => !waitsOnlyForKep(x));
  if (first) return fromGuide(first.code, first.code as SetupGuideCode);
  if (left.length) {
    if (!s.publish.approvedAt) return fromGuide('go_live', 'approval');
    return {
      step: 'business_info',
      title: 'KEP adresiniz bekleniyor',
      text: 'Kalan tek eksik KEP adresiniz. Yetkili bir KEP hizmet sağlayıcısından alınca “İşletme bilgileri” adımına yazın; sayfanız kendiliğinden yayına çıkar.',
    };
  }
  if (state === 'needs_approval') return fromGuide('go_live', 'approval');
  if (state === 'waiting') {
    return s.publish.missing.includes(PUBLISH_MISSING_LABELS.email) ? fromGuide('go_live', 'email') : null;
  }
  return s.testOrder ? null : fromGuide('test_order', 'test_order');
}

/** Yayın adımında gösterilen eksikler: onayın kendisi zaten aynı ekranda olduğu için listeye yazılmaz. */
export function publishBlockers(s: Pick<StatusSlice, 'publish'>): string[] {
  return s.publish.missing.filter((m) => m !== PUBLISH_MISSING_LABELS.approval);
}
