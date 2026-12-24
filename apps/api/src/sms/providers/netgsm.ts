// Netgsm SMS sağlayıcısı (SMS API v3): amaca göre gönderim. Doğrulama kodu varsayılan olarak normal SMS'tir (ASCII);
// NETGSM_OTP_CHANNEL=otp ise ayrı OTP hizmetinden gider. Durum ve alarm her zaman normal SMS. ../netgsm/client.ts, docs/18 §2.

import type { Config } from '../../config';
import type { SmsProvider } from '../types';
import type { NetgsmClient } from '../netgsm/client';

export function createNetgsmProvider(client: NetgsmClient, otpChannel: Config['NETGSM_OTP_CHANNEL']): SmsProvider {
  return {
    name: 'netgsm',
    async send({ to, body, purpose, referenceId }) {
      if (purpose !== 'otp') return client.sendInfo(to, body, referenceId);
      return otpChannel === 'otp' ? client.sendOtp(to, body) : client.sendCode(to, body, referenceId);
    },
  };
}
