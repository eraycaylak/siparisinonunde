// Panelin hesap bantları (00 §9, 04 §7.13, 14 §12.9): deneme, ödeme gecikmesi, salt-okunur, askı, kapanış, yayında değil.
// Saf mantık; saat dışarıdan gelir. Cümleler gerçeği söyler: read_only'de sipariş alma DURUR (ORDERING_BLOCKED_STAGES).
// Paket ve iptal Ayarlar > Abonelik'tedir (yalnız sahip); diğer rollere bağlantı yerine kime söyleyecekleri yazılır.

import { isOrderingBlockedStage, trialDeadline } from '@siparis/core/admin/lifecycle';
import type { MeTenant } from './auth';
import { formatDate } from './format';
import { SUPPORT_EMAIL } from './site';

const DAY = 86_400_000;
export const SUBSCRIPTION_PATH = '/panel/ayarlar/abonelik';

export interface PanelBandModel {
  id: 'read_only' | 'suspended' | 'churned' | 'past_due' | 'trial_ended' | 'trial_ending';
  tone: 'alarm' | 'warn';
  text: string;
  /** Yalnız sahipte: abonelik ekranı */
  action: { label: string; href: string } | null;
}

/** Hazır konulu destek e-postası; işletme adı konuya yazılır ki kim olduğu anlaşılsın. */
export function supportMailto(subject: string, businessName?: string | null): string {
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(businessName ? `${subject}: ${businessName}` : subject)}`;
}

export function accountBand(
  tenant: Pick<MeTenant, 'name' | 'lifecycleStage' | 'trialEndsAt'> | null,
  role: string | null,
  now: Date,
): PanelBandModel | null {
  if (!tenant) return null;
  const owner = role === 'owner';
  const link = (label: string) => (owner ? { label, href: SUBSCRIPTION_PATH } : null);
  const how = owner ? 'Paketinizi Ayarlar > Abonelik ekranından seçin.' : 'Paketi işletme sahibi Ayarlar > Abonelik ekranından seçer.';
  switch (tenant.lifecycleStage) {
    case 'past_due':
      return {
        id: 'past_due',
        tone: 'warn',
        // Tutar ve kesin gün yalnız sahibin gördüğü abonelik ekranındadır
        text: `Abonelik ödemeniz bize ulaşmadı. Sipariş almaya devam ediyorsunuz; ödeme gecikirse online sipariş alma durur.${owner ? '' : ' İşletme sahibine haber verin.'}`,
        action: link('Ayrıntıyı görün'),
      };
    case 'read_only':
      return {
        id: 'read_only',
        tone: 'alarm',
        text: `Online sipariş alma durdu: deneme süreniz bitti ya da ödemeniz alınmadı. Geçmişiniz ve verileriniz açık, ayarlar kilitli. ${how}`,
        action: link('Paket seçin'),
      };
    case 'suspended':
      return {
        id: 'suspended',
        tone: 'alarm',
        text: `Hesabınız askıda, online sipariş alma durdu. Nedenini öğrenmek ve açtırmak için ${SUPPORT_EMAIL} adresine yazın.`,
        action: link('Aboneliği görün'),
      };
    case 'churned':
      return {
        id: 'churned',
        tone: 'alarm',
        text: `Hesabınız kapatıldı, online sipariş alınmıyor. Yeniden başlamak için ${SUPPORT_EMAIL} adresine yazın.`,
        action: link('Aboneliği görün'),
      };
    case 'trial':
      break;
    default:
      return null;
  }
  const ends = tenant.trialEndsAt ? new Date(tenant.trialEndsAt) : null;
  if (!ends) return null;
  if (ends <= now) {
    return {
      id: 'trial_ended',
      tone: 'alarm',
      // Kesin saat yazılmaz: durdurma, uyarı süresi dolduktan sonraki ilk gece turunda olur (e-posta kesin günü söyler)
      text:
        now < trialDeadline(ends)
          ? `Deneme süreniz ${formatDate(ends)} günü bitti. ${formatDate(trialDeadline(ends))} gününe kadar paket seçip ödemezseniz online sipariş alma durur. ${how}`
          : `Deneme süreniz bitti; online sipariş alma bu gece durur. ${how}`,
      action: link('Paket seçin'),
    };
  }
  if (ends.getTime() - now.getTime() < 3 * DAY) {
    return {
      id: 'trial_ending',
      tone: 'warn',
      text: `Deneme süreniz ${formatDate(ends)} günü bitiyor. Paket seçmezseniz online sipariş alma durur. ${how}`,
      action: link('Paket seçin'),
    };
  }
  return null;
}

/** "Sayfanız henüz yayında değil" bandı: yalnız kurulumu yapabilen rolde ve sipariş alınabilen aşamada. */
export function showsSetupBand(tenant: Pick<MeTenant, 'webLiveAt' | 'lifecycleStage'> | null, role: string | null, pathname: string): boolean {
  if (!tenant || tenant.webLiveAt || (role !== 'owner' && role !== 'manager')) return false;
  if (isOrderingBlockedStage(tenant.lifecycleStage)) return false;
  return !pathname.startsWith('/panel/kurulum');
}
