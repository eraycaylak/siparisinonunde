import type { PushEnableResult } from './push-client';

/** enablePush başarısızlığının kullanıcı metni. */
export function pushFailureText(result: Exclude<PushEnableResult, { ok: true }>): string {
  switch (result.reason) {
    case 'denied':
      return 'Bildirim izni engellendi. Tarayıcı ayarlarından bu site için bildirimlere izin verin.';
    case 'dismissed':
      return 'Bildirim izni verilmedi. Tekrar denediğinizde çıkan pencerede "İzin ver"e dokunun.';
    case 'server_disabled':
      return 'Bildirim servisi henüz açılmadı. Platform yöneticisine haber verin.';
    case 'needs_home_screen':
      return 'iPhone ve iPad\'de bildirim için önce paneli ana ekrana ekleyin.';
    case 'unsupported':
      return 'Bu tarayıcı bildirimleri desteklemiyor.';
    case 'opted_out':
      return 'Bu cihazda bildirimler kapalı.';
    default:
      return 'Bildirimler açılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.';
  }
}
