// SMS gönderim hatası. En önemli alan `outcome`: Netgsm'de istek tekilleştirmesi YOKTUR (aynı istek iki kez giderse iki
// SMS oluşur), bu yüzden "yeniden denenebilir mi" sorusu yalnız "HİÇBİR ŞEYİN gönderilmediği kesin mi" sorusudur.

/**
 * - `retryable`: hiçbir şey gönderilmediği kesin (oran sınırı, OTP hizmetinde 503, bağlantı kurulamadı, token alınamadı) → kuyruk yeniden dener
 * - `permanent`: aynı istek yine reddedilir (başlık, bakiye, yetki, metin) → yeniden denenmez
 * - `unknown`: istek sağlayıcıya ulaşmış olabilir (yanıt zaman aşımı, 500, toplu gönderimde 503) → YENİDEN GÖNDERİLMEZ
 */
export type SmsFailureOutcome = 'retryable' | 'permanent' | 'unknown';

/**
 * Hesap düzeyi sorun: tek bir mesajın değil, hesabın durumudur; yöneticinin yapacağı bir iş vardır (uyarı kanalı, admin
 * > SMS kurulumu). Doğrulama kodunun kanalında yaşandıysa vitrin SMS doğrulamasını geçici olarak teklif etmez.
 */
export const SMS_ACCOUNT_PROBLEMS = {
  auth: 'API anahtarı ya da hesap erişimi reddedildi',
  sender: 'Gönderici başlığı kullanılamıyor',
  credit: 'Bakiye ya da paket yok',
  service: 'SMS hizmeti ya da alt kullanıcı yetkisi kapalı',
  suspended: 'Hesabın gönderimi askıya alınmış',
} as const;
export type SmsAccountProblem = keyof typeof SMS_ACCOUNT_PROBLEMS;

export class SmsSendError extends Error {
  readonly outcome: SmsFailureOutcome;
  readonly accountProblem: SmsAccountProblem | null;
  readonly retryAfterSec: number | null;
  constructor(
    readonly code: string,
    message: string,
    outcome: SmsFailureOutcome,
    opts: { accountProblem?: SmsAccountProblem | null; retryAfterSec?: number | null } = {},
  ) {
    super(message);
    this.name = 'SmsSendError';
    this.outcome = outcome;
    this.accountProblem = opts.accountProblem ?? null;
    this.retryAfterSec = opts.retryAfterSec ?? null;
  }
  get retryable(): boolean {
    return this.outcome === 'retryable';
  }
}
