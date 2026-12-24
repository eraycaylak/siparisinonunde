// SMS sağlayıcı arayüzü: mock | netgsm (14 §3).

import type { SmsProviderName, SmsPurpose } from '@siparis/core';

export interface SmsSendInput {
  /** E.164, yalnız Türkiye cep (+905XXXXXXXXX) */
  to: string;
  body: string;
  /** otp: doğrulama kodu (kanalı NETGSM_OTP_CHANNEL seçer), diğerleri bilgilendirme */
  purpose: SmsPurpose;
  /** İletim raporunda geri dönen iç kimlik (sms_messages.id) */
  referenceId?: string;
}

export interface SmsProvider {
  readonly name: SmsProviderName;
  /** Dönüş: sağlayıcı isteği KABUL ETTİ (teslim sonradan olur). `id` sağlayıcının görev numarası; yanıtta yoksa null. */
  send(input: SmsSendInput): Promise<{ id: string | null }>;
}
