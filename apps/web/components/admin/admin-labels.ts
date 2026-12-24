// Admin arayüzü etiketleri: kanonik değerler @siparis/core/enums'tan; burada yalnız admin'e özgü metinler.

import type { EmailMessageStatus, EmailPurpose } from '@siparis/core/enums';

export {
  JOB_STATUS_LABELS,
  KILL_SWITCH_LABELS,
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  QUEUES,
  QUEUE_LABELS,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUS_LABELS,
  SUSPENSION_REASONS,
  SUSPENSION_REASON_LABELS,
  WA_ACCOUNT_STATUS_LABELS,
  WA_PROVIDER_LABELS,
} from '@siparis/core/enums';

/** Hesap e-postalarının admin adları (14 §12.8). */
export const EMAIL_PURPOSE_LABELS: Record<EmailPurpose, string> = {
  account_welcome: 'Karşılama ve parola bağlantısı',
  email_verify: 'E-posta doğrulama',
  password_reset: 'Parola sıfırlama',
  password_changed: 'Parola değişti',
  setup_reminder: 'Kurulum hatırlatması',
  store_published: 'Sayfa yayında',
  trial_ending: 'Deneme bitiyor',
  trial_ended: 'Deneme bitti',
  trial_paused: 'Sipariş alma durdu',
  lead_notice: 'İletişim formu',
  kvkk_request: 'KVKK başvurusu',
  plan_request: 'Paket talebi alındı',
  invoice: 'Ödeme alındı',
  payment_overdue: 'Ödeme gecikti',
  subscription_cancel: 'İptal talebi alındı',
  data_deletion: 'Veri silme bildirimi',
  legal_change: 'Yasal metin değişikliği',
  ops_test: 'Test',
};

export const EMAIL_STATUS_LABELS: Record<EmailMessageStatus, string> = {
  pending: 'Bekliyor',
  sent: 'Gitti',
  failed: 'Gidemedi',
  skipped: 'Atlandı',
};

export const LEAD_SOURCE_LABELS: Record<string, string> = {
  demo_form: 'Demo formu',
  calculator: 'Hesaplayıcı',
  field: 'Saha',
  referral: 'Referans',
  inbound_call: 'Gelen arama',
  other: 'Diğer',
};

export const HEALTH_LABELS = { red: 'Kırmızı', yellow: 'Sarı', green: 'Yeşil' } as const;

/** Kill-switch kapatılınca ne olur (05 A-13 etki özeti). */
export const KILL_SWITCH_IMPACT: Record<string, string> = {
  signup_open: 'Kayıt formu yeni işletme kabul etmez; mevcut işletmeler etkilenmez.',
  wa_onboarding: 'Yeni WhatsApp bağlantısı başlatılamaz; bağlı hesaplar çalışmaya devam eder. İşletmeler web siparişiyle sürer.',
  sms_fallback:
    'SMS yedeği tamamen durur: SMS doğrulama kodu ve kritik durum SMS’leri gitmez. Web siparişi yalnız WhatsApp ile doğrulanır; WhatsApp’ı bağlı olmayan işletmede müşteri “lütfen arayın” görür.',
  llm_parsing: 'Yapay zekâ ile yazılı sipariş okuma kapanır; müşteri menü linki akışına düşer (Faz 2).',
  campaigns_global: 'Tüm kampanya ve toplu mesaj gönderimleri durur (Faz 2).',
};

/** Denetim kaydı aksiyonlarının Türkçe karşılıkları (bilinmeyen kod olduğu gibi gösterilir). */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'admin.tenant_view': 'İşletme detayı görüntülendi',
  'admin.tenant_orders_view': 'İşletme siparişleri görüntülendi',
  'admin.tenant_update': 'İşletme güncellendi',
  'admin.subscription_update': 'Abonelik güncellendi',
  'admin.payment_record': 'Ödeme kaydedildi',
  'admin.payment_void': 'Ödeme kaydı geri alındı',
  'admin.data_deletion_postpone': 'Veri silme tarihi ertelendi',
  'subscription.plan_request': 'Paket seçildi',
  'subscription.plan_request_withdraw': 'Paket talebi geri çekildi',
  'subscription.cancel_request': 'Abonelik iptali istendi',
  'subscription.cancel_undo': 'Abonelik iptalinden vazgeçildi',
  'admin.impersonation_start': 'Destek erişimi başladı',
  'admin.impersonation_end': 'Destek erişimi bitti',
  'admin.impersonation_request': 'Destek oturumunda istek',
  'admin.user_password_reset': 'Kullanıcı parolası sıfırlandı',
  'admin.user_recovery_email': 'Kişinin e-postası eklendi, parola bağlantısı gönderildi',
  'admin.note_create': 'Not eklendi',
  'admin.note_update': 'Not düzenlendi',
  'admin.note_delete': 'Not silindi',
  'admin.job_retry': 'İş yeniden kuyruğa alındı',
  'admin.flag_update': 'Bayrak değiştirildi',
  'admin.lead_update': 'Lead güncellendi',
  'admin.wa_setup_reveal': 'WhatsApp kurulumu: webhook bilgileri gösterildi',
  'admin.wa_setup_test': 'WhatsApp kurulumu: bağlantı testi',
  'admin.wa_setup_register': 'WhatsApp kurulumu: numara etkinleştirme',
  'admin.wa_setup_subscription_view': 'WhatsApp kurulumu: webhook aboneliği kontrolü',
  'admin.wa_setup_subscribe': 'WhatsApp kurulumu: webhook aboneliği açıldı',
  'admin.wa_setup_webhook_view': "WhatsApp kurulumu: 360dialog webhook adresi kontrolü",
  'admin.wa_setup_webhook_register': "WhatsApp kurulumu: webhook 360dialog'a kaydedildi",
  'admin.wa_setup_templates_view': 'WhatsApp kurulumu: şablon durumları',
  'admin.wa_setup_templates_sync': 'WhatsApp kurulumu: şablonlar gönderildi',
  'admin.sms_setup_check': 'SMS kurulumu: Netgsm hesabı denetlendi',
  'admin.sms_setup_test_otp': 'SMS kurulumu: test kodu gönderildi',
  'admin.sms_setup_test_verify': 'SMS kurulumu: test kodu doğrulandı',
  'admin.sms_setup_test_info': 'SMS kurulumu: test bilgilendirme SMS’i gönderildi',
  'admin.ops_alert_verify_requested': 'Uyarı e-postası: adres doğrulama istendi',
  'tenant.signup': 'İşletme kaydı',
  'tenant.trial_ended': 'Deneme bitti, sipariş alma durdu',
  'tenant.payment_overdue': 'Ödeme gecikmesi uygulandı',
  'tenant.cancelled': 'İptal uygulandı, hesap kapandı',
  'tenant.data_deleted': 'İşletmenin verisi silindi',
  'auth.phone_verified': 'Telefon numarası doğrulandı',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}
