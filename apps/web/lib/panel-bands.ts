// Panelin hesap bantları (00 §9, 04 §7.13, 14 §12.9): deneme, salt-okunur, askı, yayında değil, parolasız hesap.
// Saf mantık; saat dışarıdan gelir. Cümleler gerçeği söyler: read_only'de sipariş alma DURUR (ORDERING_BLOCKED_STAGES), panelden
// ödeme yoktur, paket seçimi kayıtlı e-postadan destek adresine yazılarak yapılır.

import { isOrderingBlockedStage, trialDeadline } from '@siparis/core/admin/lifecycle';
import type { MeTenant } from './auth';
import { formatDate } from './format';
import { SUPPORT_EMAIL } from './site';

const DAY = 86_400_000;

export interface PanelBandModel {
  id: 'read_only' | 'suspended' | 'churned' | 'trial_ended' | 'trial_ending';
  tone: 'alarm' | 'warn';
  text: string;
  /** Paket ya da destek yazışması düğmesi */
  action: { label: string; href: string };
}

/** Hazır konulu destek e-postası; işletme adı konuya yazılır ki kim olduğu anlaşılsın. */
export function planMailto(businessName?: string | null): string {
  const subject = businessName ? `Paket seçimi: ${businessName}` : 'Paket seçimi';
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}

export function accountBand(tenant: Pick<MeTenant, 'name' | 'lifecycleStage' | 'trialEndsAt'> | null, now: Date): PanelBandModel | null {
  if (!tenant) return null;
  const write = { label: 'Bize yazın', href: planMailto(tenant.name) };
  switch (tenant.lifecycleStage) {
    case 'read_only':
      return {
        id: 'read_only',
        tone: 'alarm',
        text: `Online sipariş alma durdu: deneme süreniz bitti ya da ödemeniz alınmadı. Geçmişiniz ve verileriniz açık, ayarlar kilitli. Yeniden açmak için ${SUPPORT_EMAIL} adresine yazın.`,
        action: write,
      };
    case 'suspended':
      return { id: 'suspended', tone: 'alarm', text: `Hesabınız askıda, online sipariş alma durdu. Nedenini öğrenmek ve açtırmak için ${SUPPORT_EMAIL} adresine yazın.`, action: write };
    case 'churned':
      return { id: 'churned', tone: 'alarm', text: `Hesabınız kapatıldı, online sipariş alınmıyor. Yeniden başlamak için ${SUPPORT_EMAIL} adresine yazın.`, action: write };
    case 'trial':
      break;
    default:
      return null;
  }
  const ends = tenant.trialEndsAt ? new Date(tenant.trialEndsAt) : null;
  if (!ends) return null;
  // Panelde paket seçme ekranı yoktur: düğme e-posta açar, metin de adresi yazar (posta uygulaması olmayan cihazda okunur)
  const choose = { label: 'Paket için yazın', href: planMailto(tenant.name) };
  const how = `Paketinizi kayıtlı e-postanızdan ${SUPPORT_EMAIL} adresine yazarak seçersiniz.`;
  if (ends <= now) {
    return {
      id: 'trial_ended',
      tone: 'alarm',
      // Kesin saat yazılmaz: durdurma, uyarı süresi dolduktan sonraki ilk gece turunda olur (e-posta kesin günü söyler)
      text:
        now < trialDeadline(ends)
          ? `Deneme süreniz ${formatDate(ends)} günü bitti. ${formatDate(trialDeadline(ends))} gününe kadar paket seçmezseniz online sipariş alma durur. ${how}`
          : `Deneme süreniz bitti; online sipariş alma bu gece durur. ${how}`,
      action: choose,
    };
  }
  if (ends.getTime() - now.getTime() < 3 * DAY) {
    return { id: 'trial_ending', tone: 'warn', text: `Deneme süreniz ${formatDate(ends)} günü bitiyor. Paket seçmezseniz online sipariş alma durur. ${how}`, action: choose };
  }
  return null;
}

/** "Sayfanız henüz yayında değil" bandı: yalnız kurulumu yapabilen rolde ve sipariş alınabilen aşamada. */
export function showsSetupBand(tenant: Pick<MeTenant, 'webLiveAt' | 'lifecycleStage'> | null, role: string | null, pathname: string): boolean {
  if (!tenant || tenant.webLiveAt || (role !== 'owner' && role !== 'manager')) return false;
  if (isOrderingBlockedStage(tenant.lifecycleStage)) return false;
  return !pathname.startsWith('/panel/kurulum');
}
