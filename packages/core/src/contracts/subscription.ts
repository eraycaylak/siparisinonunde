// Panelden abonelik (04 §7.13; 00 §9; 14 §6.3). Yalnız işletme sahibi.
// GET  /panel/subscription                     → durum, paketler ve fiyatlar, bekleyen talep, iptal, SMS kullanımı
// POST /panel/subscription/plan-request        → paket seçimi (talep; paketi ödeme kaydı değiştirir)
// POST /panel/subscription/plan-request/withdraw
// POST /panel/subscription/cancel              → dönem sonunda iptal
// POST /panel/subscription/cancel/undo
// Kart bilgisi hiçbir uçta yoktur. İşletme kimliği gövdeden alınmaz, oturumdan gelir.

import { z } from 'zod';
import { BILLING_PERIODS, SELECTABLE_PLANS } from '../plans';
import { lifecycleStageSchema, planCodeSchema, SUSPENSION_REASONS } from '../enums';

const isoOrNull = z.string().nullable();
const kurus = z.number().int();

export const planPriceSchema = z.object({ netKurus: kurus, vatKurus: kurus, grossKurus: kurus, discountBp: z.number().int() });

export const panelSubscriptionSchema = z.object({
  lifecycleStage: lifecycleStageSchema,
  suspensionReason: z.enum(SUSPENSION_REASONS).nullable(),
  planCode: planCodeSchema,
  billingPeriod: z.enum(BILLING_PERIODS).nullable(),
  trialEndsAt: isoOrNull,
  /** Ödenmiş dönemin bitişi; hiç ödeme kaydedilmediyse null */
  currentPeriodEnd: isoOrNull,
  cancelRequestedAt: isoOrNull,
  /** İptalin geçerli olacağı an */
  cancelAt: isoOrNull,
  /** Verinin silineceği an; silinmeyecekse null */
  dataDeletionAt: isoOrNull,
  /** Bu ayki SMS kullanımı; SMS kanalı kapalıysa null (ekranda hiç gösterilmez) */
  sms: z.object({ used: z.number().int(), quota: z.number().int() }).nullable(),
  plans: z.array(z.object({ code: z.enum(SELECTABLE_PLANS), monthly: planPriceSchema, yearly: planPriceSchema })),
  /** Talepte onaylanan koşulların sürümü */
  documentVersion: z.string(),
  pendingRequest: z
    .object({
      id: z.string(),
      planCode: planCodeSchema,
      billingPeriod: z.enum(BILLING_PERIODS),
      netKurus: kurus,
      grossKurus: kurus,
      createdAt: z.string(),
    })
    .nullable(),
  payments: z.array(
    z.object({
      id: z.string(),
      paidAt: z.string(),
      amountKurus: kurus,
      planCode: planCodeSchema,
      periodStart: z.string(),
      periodEnd: z.string(),
      invoiceNo: z.string().nullable(),
    }),
  ),
  /** Bu oturum paket seçebilir / iptal edebilir mi (sahip, kendi hesabı, uygun aşama) */
  canRequestPlan: z.boolean(),
  canCancel: z.boolean(),
  canUndoCancel: z.boolean(),
});
export type PanelSubscription = z.infer<typeof panelSubscriptionSchema>;

export const planRequestSchema = z.object({
  planCode: z.enum(SELECTABLE_PLANS),
  billingPeriod: z.enum(BILLING_PERIODS),
  /** Ekranda görülen KDV dahil tutar; sunucunun hesabından farklıysa 409 `price_changed` (fiyat istemciden ALINMAZ) */
  shownGrossKurus: kurus,
  /** Ekranda onaylanan koşulların sürümü; farklıysa 409 `legal_version_changed` */
  documentVersion: z.string().trim().min(1).max(64),
  acceptTerms: z.literal(true),
});
export type PlanRequestInput = z.infer<typeof planRequestSchema>;

export const subscriptionCancelSchema = z.object({
  confirm: z.literal(true),
  /** İsteğe bağlı; zorunlu tutulmaz */
  reason: z.string().trim().max(500).optional(),
});
export type SubscriptionCancelInput = z.infer<typeof subscriptionCancelSchema>;

// ---------------------------------------------------------------------------
// Sahibin telefon doğrulaması (kayıttan SONRA, isteğe bağlı). SMS kanalı kapalıyken `available: false` ve ekran adımı göstermez.
// GET /auth/phone/verification · POST /auth/phone/verification/start · POST /auth/phone/verification/confirm

export const phoneVerificationStatusSchema = z.object({
  available: z.boolean(),
  verified: z.boolean(),
  phoneMasked: z.string().nullable(),
});
export type PhoneVerificationStatus = z.infer<typeof phoneVerificationStatusSchema>;

export const phoneVerificationStartedSchema = z.object({
  verificationId: z.string(),
  phoneMasked: z.string(),
  resendAfterSec: z.number().int(),
  /** false: SMS sağlayıcısı yanıt vermedi, kod gitmiş olabilir */
  confirmed: z.boolean(),
});
export type PhoneVerificationStarted = z.infer<typeof phoneVerificationStartedSchema>;

export const phoneVerificationConfirmSchema = z.object({
  verificationId: z.uuid(),
  code: z.string().trim().regex(/^\d{6}$/, 'Kod 6 haneli olmalı.'),
});
