// İşletme yaşam döngüsü geçiş kuralları (05 §A.2.1; 00 §7). Admin aksiyonları: deneme uzatma, pilot atama,
// askıya alma, geri açma ve abonelik akışının elle yönetimi (Faz 1 manuel).

import type { LifecycleStage, SubscriptionStatus, SuspensionReason } from '../enums';
import type { AdminPermission } from './permissions';

/**
 * İzinli geçişler: 05 §A.2.1 durum diyagramı + admin askısı (policy/abuse/legal: canlı her aşamadan)
 * + askıdan geri açma (askıdan önceki aşamalara) + pilot atama (kurulum/deneme → pilot).
 */
export const LIFECYCLE_TRANSITIONS: Record<LifecycleStage, readonly LifecycleStage[]> = {
  lead: ['onboarding'],
  onboarding: ['pilot', 'trial', 'suspended'],
  pilot: ['active', 'suspended'],
  // trial → read_only: deneme bitişi (00 §9; uyarı bandı dolunca online sipariş alma durur)
  // trial/past_due/read_only → churned: işletmenin iptali (gönüllü ayrılış, 05 §A.2.1). Bu kenarlar olmadan ayrılmak
  // isteyen işletme ancak "askıya alınıp" kapatılabiliyordu.
  trial: ['active', 'pilot', 'read_only', 'suspended', 'churned'],
  active: ['past_due', 'suspended', 'churned'],
  past_due: ['active', 'read_only', 'suspended', 'churned'],
  // read_only → trial: deneme bitişi uygulandıktan sonra denemenin elle uzatılması (05 §A.2.1). Bu kenar
  // olmazsa `cron.trial_watch`'ın düşürdüğü işletmenin tek çıkışı `active` olur, yani hiç ödeme almadan
  // "ödedi" sayılır (MRR'a sızar; 05 §MRR). `suspended → trial` ile aynı mantık.
  read_only: ['active', 'trial', 'suspended', 'churned'],
  suspended: ['active', 'trial', 'pilot', 'onboarding', 'churned'],
  churned: ['onboarding'],
};

export function canTransitionLifecycle(from: LifecycleStage, to: LifecycleStage): boolean {
  return from === to || LIFECYCLE_TRANSITIONS[from].includes(to);
}

/**
 * Sipariş alınmayan aşamalar (00 §9, 05 §A.2.1): `read_only` (deneme bitti ya da dunning G+10),
 * `suspended` (askı), `churned` (kapanış). Bu liste **tek kaynaktır**; `read_only`'de panel ve veriler
 * okunabilir kalır (dışa aktarma, 90 gün dönüş hakkı), yalnız yeni sipariş alınmaz: vitrin "şu an online
 * sipariş alınmıyor, lütfen arayın" moduna geçer.
 *
 * **Listeyi KOPYALAMAYIN** — `isOrderingBlockedStage()` çağırın. Denetim 04.10.2026 (D) bulgusunda liste üç ayrı
 * dosyada elle yazılıydı (`messaging/context.ts`, `messaging/shared.ts`, `panel/menu-guards.ts`); üçü o gün
 * AYNI üç aşamayı içeriyordu, yani kanallar arasında fark henüz oluşmamıştı. Bulgu da zarar değil YOLDU: dört
 * kopyadan biri 00 §9 güncellenirken atlanırsa vitrin düğmeyi gizlerken aynı işletme başka kanaldan sipariş
 * almaya devam eder ve bunu hiçbir test yakalamaz. Tüketiciler (hepsi bu fonksiyonu çağırır): vitrin
 * `services/storefront/load.ts`, sipariş ucu
 * `services/orders/store-context.ts`, WhatsApp kanalı `services/messaging/context.ts`, ortak numara dükkan
 * seçici `services/messaging/shared.ts`, panel yazma kapısı `routes/panel/menu-guards.ts`.
 * Listenin uzunluğu `packages/core/test/lifecycle.test.ts` ile sabitlenmiştir: yeni bir aşama eklenince test
 * kırılır ve kararın 00 §9'a yazılması gerekir.
 */
export const ORDERING_BLOCKED_STAGES: readonly LifecycleStage[] = ['read_only', 'suspended', 'churned'];

/** Aşama sipariş almayı kapatıyor mu (00 §9). Tek kaynak: `ORDERING_BLOCKED_STAGES`. */
export function isOrderingBlockedStage(stage: LifecycleStage): boolean {
  return ORDERING_BLOCKED_STAGES.includes(stage);
}

/** Deneme bitişi uyarı bandı (00 §9, 04 §7.13: "3 gün içinde paket seçmezseniz online sipariş alma durur"). */
export const TRIAL_GRACE_DAYS = 3;

/** Deneme bitişinin fiilen uygulandığı an: `trial_ends_at` + uyarı bandı. */
export function trialDeadline(trialEndsAt: Date, graceDays: number = TRIAL_GRACE_DAYS): Date {
  return new Date(trialEndsAt.getTime() + graceDays * 86_400_000);
}

/** Deneme bitişi kararının girdisi (saf: saat ve veritabanı dışarıda kalır). */
export interface TrialEnforcementInput {
  lifecycleStage: LifecycleStage;
  trialEndsAt: Date | null;
  /** Güncel abonelik durumu (abonelik satırı yoksa null). */
  subscriptionStatus: SubscriptionStatus | null;
  now: Date;
  /** Uyarı bandı (gün); varsayılan TRIAL_GRACE_DAYS. */
  graceDays?: number;
}

/**
 * Denemesi biten işletmenin geçmesi gereken aşama; geçiş gerekmiyorsa `null`. Tablo güdümlü karar (00 §9):
 * yalnız `trial` aşamasındaki, ücretli plana geçmemiş ve `trial_ends_at` + uyarı bandı dolmuş işletme
 * `read_only` olur. Pilot, aktif, askıdaki ve zaten `read_only` işletmeye dokunulmaz; `trial_ends_at` boşsa
 * (deneme bitişi hiç yazılmamışsa) karar verilmez — sessizce sipariş kapatmaktan iyidir.
 */
export function trialEnforcementTarget(input: TrialEnforcementInput): LifecycleStage | null {
  const { lifecycleStage, trialEndsAt, subscriptionStatus, now } = input;
  if (lifecycleStage !== 'trial') return null;
  if (!trialEndsAt) return null;
  // Ücretli plana geçmiş (aşama türetmesi ayrıca düzeltir): deneme bitişi uygulanmaz
  if (subscriptionStatus === 'active') return null;
  if (now < trialDeadline(trialEndsAt, input.graceDays ?? TRIAL_GRACE_DAYS)) return null;
  return 'read_only';
}

/** Abonelik durumu → aşama (05 §A.2.1 eşlemesi). */
export const SUBSCRIPTION_STATUS_TO_STAGE: Record<SubscriptionStatus, LifecycleStage> = {
  trialing: 'trial',
  active: 'active',
  past_due: 'past_due',
  read_only: 'read_only',
  suspended: 'suspended',
  cancelled: 'churned',
};

/** Aşama → abonelik durumu (yalnız abonelikten türeyen aşamalar). */
export const STAGE_TO_SUBSCRIPTION_STATUS: Partial<Record<LifecycleStage, SubscriptionStatus>> = {
  trial: 'trialing',
  active: 'active',
  past_due: 'past_due',
  read_only: 'read_only',
  suspended: 'suspended',
  churned: 'cancelled',
};

/**
 * Abonelik durumundan aşama türetir. Öncelik (05 §A.2.1): churned > suspended > read_only > past_due >
 * onboarding > pilot > trial > active — kurulumu bitmemiş ya da pilot işletme deneme/aktif abonelikte aşamasını korur.
 */
export function deriveLifecycleStage(current: LifecycleStage, status: SubscriptionStatus): LifecycleStage {
  const mapped = SUBSCRIPTION_STATUS_TO_STAGE[status];
  if (mapped === 'trial' || mapped === 'active') {
    if (current === 'onboarding' || current === 'pilot') return current;
  }
  return mapped;
}

/** Geçiş için gereken yetki (05 §A.3). */
export function lifecycleTransitionPermission(from: LifecycleStage, to: LifecycleStage): AdminPermission {
  if (to === 'suspended') return 'tenants:suspend';
  if (from === 'suspended') return 'tenants:unsuspend';
  if (to === 'pilot') return 'tenants:assign_pilot';
  return 'tenants:lifecycle';
}

// ---------------------------------------------------------------------------
// Abonelik takvimi (00 §9 kanonik; 08 §6.3): ödeme gecikmesi, dönem sonunda iptal ve ayrılan işletmenin verisi.
// Hepsi saf karardır; günlük iş (services/admin/billing.ts, services/admin/offboarding.ts) satır kilidi altında uygular.

const DAY_MS = 86_400_000;
const addDays = (d: Date, days: number): Date => new Date(d.getTime() + days * DAY_MS);

/** Gün sayısı ödenmiş dönemin BİTİŞİNDEN (G0) sayılır. */
export const DUNNING_READ_ONLY_DAYS = 10;
export const DUNNING_SUSPEND_DAYS = 21;

export interface DunningInput {
  lifecycleStage: LifecycleStage;
  suspensionReason: SuspensionReason | null;
  /** Ödenmiş dönemin bitişi; BOŞSA hiçbir şey yapılmaz (ödemesi hiç kaydedilmemiş işletme cezalandırılmaz) */
  currentPeriodEnd: Date | null;
  now: Date;
}

/**
 * Ödenmiş dönemi biten işletmenin geçeceği aşama; gerekmiyorsa null. Her çağrı EN ÇOK BİR basamak ilerletir
 * (active → past_due → read_only → suspended): iş günlerce durmuş olsa bile işletme bir gecede askıya düşmez.
 * Pilot, deneme, kurulum ve başka sebeple askıdaki işletmeye dokunulmaz.
 */
export function dunningTarget({ lifecycleStage, currentPeriodEnd, now }: DunningInput): LifecycleStage | null {
  if (!currentPeriodEnd || now < currentPeriodEnd) return null;
  switch (lifecycleStage) {
    case 'active':
      return 'past_due';
    case 'past_due':
      return now >= addDays(currentPeriodEnd, DUNNING_READ_ONLY_DAYS) ? 'read_only' : null;
    case 'read_only':
      return now >= addDays(currentPeriodEnd, DUNNING_SUSPEND_DAYS) ? 'suspended' : null;
    default:
      return null;
  }
}

/** Online siparişin duracağı gün (past_due bandı ve e-postası). */
export const dunningReadOnlyAt = (currentPeriodEnd: Date): Date => addDays(currentPeriodEnd, DUNNING_READ_ONLY_DAYS);

/** İşletme sahibinin kendi başına iptal edebildiği aşamalar; pilotta ücretli abonelik yoktur. */
export const CANCELLABLE_STAGES: readonly LifecycleStage[] = ['trial', 'active', 'past_due', 'read_only', 'suspended'];

/** İptalin geçerli olacağı an: ödenmiş dönemin, yoksa denemenin sonu; ikisi de geçtiyse hemen. */
export function defaultCancelAt(t: { currentPeriodEnd: Date | null; trialEndsAt: Date | null }, now: Date): Date {
  const end = t.currentPeriodEnd ?? t.trialEndsAt;
  return end && end > now ? end : now;
}

/**
 * Yönetici eliyle, ödeme dışı bir sebeple (politika, kötüye kullanım, hukuk…) askıda mı. Kayıt delil olabilir: işletme bu
 * askıdayken paket seçemez, ödeme alamaz, kapanamaz ve verisi silinmez.
 */
export function heldByAdmin(t: { lifecycleStage: LifecycleStage; suspensionReason: SuspensionReason | null }): boolean {
  return t.lifecycleStage === 'suspended' && t.suspensionReason !== null && !['payment', 'trial_ended', 'pilot_ended'].includes(t.suspensionReason);
}

/** İptali vadesi gelen işletme kapanır mı (geçiş tablosu izin veriyorsa). Yönetici askısında bekler, askı kalkınca işler. */
export function cancellationDue(t: { lifecycleStage: LifecycleStage; suspensionReason: SuspensionReason | null; cancelAt: Date | null }, now: Date): boolean {
  if (heldByAdmin(t)) return false;
  return t.cancelAt !== null && now >= t.cancelAt && t.lifecycleStage !== 'churned' && canTransitionLifecycle(t.lifecycleStage, 'churned');
}

/** Ayrılan işletmenin verisi bu kadar gün sonra silinir (08 §2.8 satır 12). */
export const DATA_DELETION_AFTER_DAYS = { trialEnd: 90, unpaidPeriodEnd: 75, cancellation: 30 } as const;
/** Silmeden önce en az bu kadar gün dışa aktarma penceresi ve bildirim (DPA). */
export const DATA_EXPORT_WINDOW_DAYS = 30;

export interface DataDeletionInput {
  lifecycleStage: LifecycleStage;
  suspensionReason: SuspensionReason | null;
  isDemo: boolean;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAt: Date | null;
  now: Date;
}

/**
 * İşletmenin verisinin silineceği an ya da null (silinmeyecek). Yalnız hizmeti kesin biten işletmede dolar:
 * denemesi bitip paket seçmeyen, ödemesi alınamadığı için askıya alınan ve ayrılan. Deneme, aktif, pilot, gecikmiş ve
 * politika/kötüye kullanım/hukuk askısındaki işletmede HER ZAMAN null (askıdaki kayıt delil olabilir).
 * Geçmişte kalan tarih yazılmaz: en erken bugün + 30 gün.
 */
export function dataDeletionAt(input: DataDeletionInput): Date | null {
  const { lifecycleStage, suspensionReason, isDemo, trialEndsAt, currentPeriodEnd, cancelAt, now } = input;
  if (isDemo) return null;
  const { trialEnd, unpaidPeriodEnd, cancellation } = DATA_DELETION_AFTER_DAYS;
  let due: Date | null = null;
  if (lifecycleStage === 'churned') due = addDays(cancelAt && cancelAt < now ? cancelAt : now, cancellation);
  else if (lifecycleStage === 'suspended' && suspensionReason === 'payment') {
    due = currentPeriodEnd ? addDays(currentPeriodEnd, unpaidPeriodEnd) : trialEndsAt ? addDays(trialEndsAt, trialEnd) : null;
  } else if (lifecycleStage === 'suspended' && suspensionReason === 'trial_ended') due = trialEndsAt ? addDays(trialEndsAt, trialEnd) : null;
  else if (lifecycleStage === 'read_only' && !currentPeriodEnd && trialEndsAt) due = addDays(trialEndsAt, trialEnd);
  if (!due) return null;
  return new Date(Math.max(due.getTime(), addDays(now, DATA_EXPORT_WINDOW_DAYS).getTime()));
}
