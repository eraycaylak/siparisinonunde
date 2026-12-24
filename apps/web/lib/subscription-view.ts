// Panel abonelik ekranının metinleri (04 §7.13; 00 §9). Saf mantık; saat dışarıdan gelir.
// Tahsilat elledir: kart bilgisi istenmez, ödeme bilgisi (IBAN) ekranda uydurulmaz, işletmeye e-postayla yazılı gider.

import { dunningReadOnlyAt, isOrderingBlockedStage, trialDeadline } from '@siparis/core/admin/lifecycle';
import type { PanelSubscription } from '@siparis/core/contracts/subscription';
import { PLAN_CODE_LABELS } from '@siparis/core/enums';
import { BILLING_PERIOD_LABELS } from '@siparis/core/plans';
import { formatDateLong } from './format';
import { SUPPORT_EMAIL } from './site';

export interface SubscriptionStatusView {
  variant: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  lines: string[];
}

export function subscriptionStatusView(s: PanelSubscription, now: Date): SubscriptionStatusView {
  const view = baseStatus(s, now);
  if (s.dataDeletionAt) {
    view.lines.push(
      `Verileriniz ${formatDateLong(s.dataDeletionAt)} gününden sonra silinir ve geri getirilemez. Müşteri listenizi ve sipariş geçmişinizi bu tarihten önce Raporlar sayfasından indirin.`,
    );
  }
  return view;
}

function baseStatus(s: PanelSubscription, now: Date): SubscriptionStatusView {
  const planName = PLAN_CODE_LABELS[s.planCode];
  const blocked = isOrderingBlockedStage(s.lifecycleStage);
  if (s.lifecycleStage === 'churned') {
    return { variant: 'danger', title: 'Hesabınız kapalı', lines: [`Online sipariş alınmıyor. Yeniden başlamak için ${SUPPORT_EMAIL} adresine yazın.`] };
  }
  if (s.cancelRequestedAt && s.cancelAt) {
    const at = new Date(s.cancelAt);
    return {
      variant: 'warning',
      title: 'İptal talebiniz alındı',
      lines: [
        at > now
          ? `Aboneliğiniz ${formatDateLong(at)} günü sona erer.${blocked ? '' : ' O güne kadar hizmetiniz aynen sürer.'} Sonraki dönem için ücret alınmaz.`
          : 'Hesabınız en geç yarın kapanır. Sonraki dönem için ücret alınmaz.',
      ],
    };
  }
  const periodEnd = s.currentPeriodEnd ? new Date(s.currentPeriodEnd) : null;
  const trialEnd = s.trialEndsAt ? new Date(s.trialEndsAt) : null;
  switch (s.lifecycleStage) {
    case 'past_due':
      return {
        variant: 'warning',
        title: 'Ödemeniz gecikti',
        lines: [
          periodEnd
            ? `Ödenmiş döneminiz ${formatDateLong(periodEnd)} günü bitti. Ödeme ${formatDateLong(dunningReadOnlyAt(periodEnd))} gününe kadar ulaşmazsa online sipariş alma durur.`
            : 'Ödeme ulaşmazsa online sipariş alma durur.',
        ],
      };
    case 'read_only':
      return {
        variant: 'danger',
        title: 'Online sipariş alma durdu',
        lines: [
          periodEnd
            ? `Ödenmiş döneminiz ${formatDateLong(periodEnd)} günü bitti ve yeni ödeme ulaşmadı.`
            : trialEnd
              ? `Deneme süreniz ${formatDateLong(trialEnd)} günü bitti.`
              : 'Deneme süreniz bitti ya da ödemeniz ulaşmadı.',
          'Geçmişiniz ve verileriniz duruyor. Aşağıdan paketinizi seçin; ödemeniz kaydedilince sipariş alma yeniden açılır.',
        ],
      };
    case 'suspended':
      return {
        variant: 'danger',
        title: 'Hesabınız askıda',
        lines: s.canRequestPlan
          ? ['Online sipariş alma durdu. Aşağıdan paketinizi seçin; ödemeniz kaydedilince hesabınız yeniden açılır.']
          : [`Online sipariş alma durdu. Nedenini öğrenmek ve açtırmak için ${SUPPORT_EMAIL} adresine yazın.`],
      };
    case 'active':
      return {
        variant: 'success',
        title: `${planName} paketi`,
        lines: [
          periodEnd
            ? `${s.billingPeriod ? `${BILLING_PERIOD_LABELS[s.billingPeriod]}, ` : ''}${formatDateLong(periodEnd)} gününe kadar ödendi.`
            : 'Aboneliğiniz açık.',
        ],
      };
    case 'pilot':
      return { variant: 'info', title: 'Pilot işletme', lines: ['Bütün özellikler açık. Pilot süreniz bitmeden size yazarız; paket seçmeden ücret doğmaz.'] };
    default: {
      const lines = ['Bütün özellikler açık. Siz paket seçip ödemeden ücret doğmaz; kart bilgisi istemeyiz.'];
      if (trialEnd && trialEnd > now) lines.unshift(`Deneme süreniz ${formatDateLong(trialEnd)} günü bitiyor.`);
      else if (trialEnd) lines.unshift(`Deneme süreniz ${formatDateLong(trialEnd)} günü bitti. ${formatDateLong(trialDeadline(trialEnd))} gününden sonra online sipariş alma durur.`);
      return { variant: trialEnd && trialEnd <= now ? 'warning' : 'info', title: 'Ücretsiz deneme', lines };
    }
  }
}

/** İptal onayındaki sonuç cümleleri: kullanıcı neyi kaybettiğini onaydan ÖNCE görür. */
export function cancelConsequences(s: PanelSubscription, now: Date): string[] {
  const end = s.currentPeriodEnd ?? s.trialEndsAt;
  const at = end ? new Date(end) : null;
  return [
    at && at > now
      ? `Hizmetiniz ${formatDateLong(at)} gününe kadar sürer; o gün online sipariş alma durur ve hesabınız kapanır.`
      : 'Ödenmiş döneminiz olmadığı için hesabınız en geç yarın kapanır ve online sipariş alma durur.',
    'Sonraki dönem için ücret alınmaz; ceza ya da ek ücret yoktur.',
    'Hesap kapandıktan en az 30 gün sonra verileriniz silinir. Silmeden önce size yazarız.',
  ];
}
