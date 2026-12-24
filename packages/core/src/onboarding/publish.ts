// Yayın ölçütleri (14 §12.5; 00 §12a madde 12) — SAF: saat ve veritabanı dışarıda kalır. Üç yol da (sahibin yayın onayı,
// "Canlıya geç" ve `cron.onboarding_publish`) aynı kararı buradan alır; platform onayı diye bir ölçüt YOKTUR.
//
//   Kapı 1 adımları (künye, en az 1 aktif ürün, saatler, teslimat/ödeme)
//   + işletme sahibinin tek seferlik yayın onayı
//   + e-posta ölçütü (yalnız doğrulama bağlantısı gerçekten gönderilebildiyse, ilk gönderimden sonra en çok 48 saat)

import type { LifecycleStage } from '../enums';
import { isOrderingBlockedStage } from '../admin/lifecycle';

/** İlk başarılı doğrulama e-postasından bu kadar sonra ölçüt düşer: e-postası ulaşmayan işletme kilitlenmesin. */
export const EMAIL_VERIFICATION_GRACE_MS = 48 * 60 * 60_000;

export interface EmailCriterionInput {
  emailVerifiedAt: Date | null;
  /** Doğrulama bağlantısı taşıyan e-postaların İLK `sent` anı (hiç gitmediyse null). Adres değişince sıfırlanmaz. */
  firstLinkSentAt: Date | null;
  now: Date;
}

/** E-posta doğrulaması yayını ŞU AN bekletiyor mu. */
export function emailVerificationRequired({ emailVerifiedAt, firstLinkSentAt, now }: EmailCriterionInput): boolean {
  if (emailVerifiedAt || !firstLinkSentAt) return false;
  return now.getTime() < firstLinkSentAt.getTime() + EMAIL_VERIFICATION_GRACE_MS;
}

export const PUBLISH_MISSING_LABELS = {
  approval: 'Yayın onayı: menünüzü, fiyatlarınızı ve saatlerinizi kontrol edip onaylayın',
  email: 'E-posta doğrulaması: size gönderdiğimiz bağlantıyı açıp e-postanızı doğrulayın',
  stage: 'Hesap durumu: online sipariş alma şu an kapalı (deneme süresi bitmiş ya da hesap askıda)',
} as const;

export interface PublishInput extends EmailCriterionInput {
  /** Kapı 1 eksikleri (`onboardingStatus().missingForWeb`) */
  missingForWeb: readonly string[];
  approvedAt: Date | null;
  lifecycleStage: LifecycleStage;
}

export interface PublishReadiness {
  ready: boolean;
  /** Kullanıcıya gösterilecek eksikler (Kapı 1 + onay + e-posta + hesap durumu). */
  missing: string[];
  verificationRequired: boolean;
}

export function publishReadiness(input: PublishInput): PublishReadiness {
  const verificationRequired = emailVerificationRequired(input);
  const missing = [...input.missingForWeb];
  if (!input.approvedAt) missing.push(PUBLISH_MISSING_LABELS.approval);
  if (verificationRequired) missing.push(PUBLISH_MISSING_LABELS.email);
  if (isOrderingBlockedStage(input.lifecycleStage)) missing.push(PUBLISH_MISSING_LABELS.stage);
  return { ready: missing.length === 0, missing, verificationRequired };
}
