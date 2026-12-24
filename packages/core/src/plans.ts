// Abonelik paketleri: satılan paketler, fiyat ve paket sınırları (00 §8; 01 §6.2–§6.3). Tek kaynak: panel, admin ve API
// buradan okur; ekrandaki paket metinleri (apps/web/lib/plans.ts) sınırları da buradan yazar.

import { DEFAULT_CALCULATOR_CONFIG } from './calculator';
import type { LifecycleStage, PlanCode } from './enums';

/** Bugün satın alınabilen paketler (Zincir "Yakında"). */
export const SELECTABLE_PLANS = ['esnaf', 'pro'] as const satisfies readonly PlanCode[];
export type SelectablePlan = (typeof SELECTABLE_PLANS)[number];

export const BILLING_PERIODS = ['monthly', 'yearly'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];
export const BILLING_PERIOD_LABELS: Record<BillingPeriod, string> = { monthly: 'Aylık', yearly: 'Yıllık peşin' };

/** Yıllık peşin indirimi (baz puan). */
export const YEARLY_DISCOUNT_BP = 2000;

export interface PlanLimits {
  /** Açık teslimat bölgesi; null = sınırsız */
  maxZones: number | null;
  /** Panel kullanıcısı (kurye hariç; bekleyen davet dahil); null = sınırsız */
  maxUsers: number | null;
  /** Kurye ekranı ve kurye ekleme */
  couriers: boolean;
}

export const PLAN_LIMITS: Record<PlanCode, PlanLimits> = {
  esnaf: { maxZones: 3, maxUsers: 2, couriers: false },
  pro: { maxZones: null, maxUsers: null, couriers: true },
  zincir: { maxZones: null, maxUsers: null, couriers: true },
};

/** Bu aşamalarda işletme Pro haklarıyla dener (00 §8): paket ücretli dönemle başlar. */
export const PRO_RIGHTS_STAGES: readonly LifecycleStage[] = ['lead', 'onboarding', 'pilot', 'trial'];

export function planLimitsFor(t: { planCode: PlanCode; lifecycleStage: LifecycleStage }): PlanLimits {
  return PRO_RIGHTS_STAGES.includes(t.lifecycleStage) ? PLAN_LIMITS.pro : PLAN_LIMITS[t.planCode];
}

export type PlanResource = 'zone' | 'user' | 'courier';

/**
 * YENİ kayıt paket sınırına takılıyor mu? Takılıyorsa kullanıcıya gösterilecek cümle, yoksa null. Mevcut kayıtlar sınırın
 * üstünde olabilir (paket düşürüldü): onlara dokunulmaz, yalnız ekleme durur.
 */
export function planLimitProblem(limits: PlanLimits, resource: PlanResource, existing: number): string | null {
  const how = ' Paketi Ayarlar > Abonelik ekranından değiştirebilirsiniz.';
  if (resource === 'courier') return limits.couriers ? null : `Kurye eklemek Pro pakete dahildir.${how}`;
  const max = resource === 'zone' ? limits.maxZones : limits.maxUsers;
  if (max === null || existing < max) return null;
  return resource === 'zone' ? `Paketiniz en fazla ${max} teslimat bölgesi içerir.${how}` : `Paketiniz en fazla ${max} kullanıcı içerir.${how}`;
}

export interface PlanPrice {
  /** Dönem ücreti, KDV hariç */
  netKurus: number;
  vatKurus: number;
  /** Ödenecek tutar (KDV dahil) */
  grossKurus: number;
  /** Uygulanan indirim (baz puan); 0 = yok */
  discountBp: number;
}

/**
 * Dönem ücreti. Kurucu üye indirimi ile yıllık peşin indirimi BİRLEŞMEZ, yüksek olan uygulanır (00 §13 madde 14).
 * Fiyat yalnız sunucuda hesaplanır; istemci yalnız ekranda gördüğü tutarı teyit için gönderir (CLAUDE.md kural 3).
 */
export function planPrice(plan: PlanCode, period: BillingPeriod, founderDiscountBp: number | null = null): PlanPrice {
  const { planPricesKurus, vatRate } = DEFAULT_CALCULATOR_CONFIG;
  const months = period === 'yearly' ? 12 : 1;
  const discountBp = Math.max(period === 'yearly' ? YEARLY_DISCOUNT_BP : 0, founderDiscountBp ?? 0);
  const netKurus = Math.round((planPricesKurus[plan] * months * (10_000 - discountBp)) / 10_000);
  const vatKurus = Math.round(netKurus * vatRate);
  return { netKurus, vatKurus, grossKurus: netKurus + vatKurus, discountBp };
}

/** Yenileme kuralı: paket seçerken ekranda gösterilen ve talep kaydına yazılan cümle (00 §9 "Abonelik sözleşmesi kuralları"). */
export const RENEWAL_RULES: Record<BillingPeriod, string> = {
  monthly:
    'Aboneliğiniz her ay aynı paketle yenilenir ve yeni dönemin ücreti doğar. İstediğiniz zaman iptal edebilirsiniz; iptal, ödenmiş dönemin sonunda geçerli olur.',
  yearly:
    'Bir yıllık ücreti peşin ödersiniz. Dönem sonunda aboneliğiniz aynı paketle bir yıl daha yenilenir ve yeni dönemin ücreti doğar. İstediğiniz zaman iptal edebilirsiniz; iptal, ödenmiş dönemin sonunda geçerli olur.',
};

/** Yeni açılan işletmenin WhatsApp modu: kayıt bunu yazar, yasal ve tanıtım metinleri bunu anlatır (testle bağlı). */
export const DEFAULT_WA_MODE = 'shared' as const;
