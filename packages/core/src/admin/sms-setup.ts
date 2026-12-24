// Admin "SMS (Netgsm) kurulumu" sözleşmesi (yalnız platform_owner, izin sms:setup; docs/18 §2). API anahtarı hiçbir
// yanıtta yer almaz — son karakterleri bile; yalnız tanımlı olup olmadığı döner.

import { z } from 'zod';

export const adminSmsSetupStatusSchema = z.object({
  provider: z.enum(['mock', 'netgsm']),
  /** Doğrulama kodunun kanalı: sms = normal SMS (varsayılan), otp = ayrı Netgsm OTP hizmeti */
  codeChannel: z.enum(['sms', 'otp']),
  /** Bu ortamda SMS gerçekten birine ulaşır mı (canlıda taklit sağlayıcı: hayır) */
  delivers: z.boolean(),
  apiKeySet: z.boolean(),
  /** NETGSM_HEADER: gönderici başlığı (gizli değildir, müşteri telefonunda görür) */
  header: z.string().nullable(),
  /** `sms_fallback` bayrağı: kapalıysa doğrulama kodu ve durum SMS'i gitmez */
  flagEnabled: z.boolean(),
  token: z.object({
    state: z.enum(['none', 'ok', 'error']),
    /** Hata açıklaması (Türkçe) */
    message: z.string().nullable(),
    at: z.string().nullable(),
  }),
  /** Doğrulama kodunun kanalı bilinen bir hesap sorunu yüzünden bekletiliyor: vitrin SMS doğrulamasını teklif etmez */
  otpBlocked: z.object({ code: z.string(), until: z.string() }).nullable(),
  last24h: z.object({ sent: z.number().int(), delivered: z.number().int(), failed: z.number().int(), unknown: z.number().int() }),
  /** Son 24 saatin hata nedenleri (telefon ve metin içermez) */
  errors: z.array(z.object({ reason: z.string(), count: z.number().int() })),
  /** Yöneticinin kendi profilindeki cep numarası (maskeli); yoksa null → numara elle girilir */
  myPhoneMasked: z.string().nullable(),
  /** Bilgilendirme SMS'i denemesinin gideceği doğrulanmış numara (maskeli) */
  verifiedPhoneMasked: z.string().nullable(),
  problems: z.array(z.string()),
});
export type AdminSmsSetupStatus = z.infer<typeof adminSmsSetupStatusSchema>;

export const adminSmsCheckSchema = z.object({
  /** NETGSM_HEADER kullanılabilir mi */
  headerOk: z.boolean(),
  headerMessage: z.string(),
  senders: z.array(z.object({ name: z.string(), usable: z.boolean(), note: z.string().nullable() })),
  /** `otpCount` null: OTP hizmeti kullanılmıyor */
  balance: z.object({ smsCount: z.number(), otpCount: z.number().nullable(), creditTl: z.number(), postpaid: z.boolean(), low: z.boolean() }),
});
export type AdminSmsCheck = z.infer<typeof adminSmsCheckSchema>;

/** Numara yalnız yöneticinin profilinde cep numarası yoksa kullanılır. */
export const adminSmsTestOtpBodySchema = z.object({ phone: z.string().trim().max(20).optional() });
export const adminSmsTestOtpSchema = z.object({
  verificationId: z.uuid(),
  phoneMasked: z.string(),
  expiresAt: z.string(),
  resendAfterSec: z.number().int(),
  /** false: Netgsm yanıt vermedi; SMS gitmiş olabilir */
  confirmed: z.boolean(),
});
export type AdminSmsTestOtp = z.infer<typeof adminSmsTestOtpSchema>;

export const adminSmsTestVerifyBodySchema = z.object({ verificationId: z.uuid(), code: z.string().trim().regex(/^\d{6}$/, '6 haneli kodu yazın.') });
export const adminSmsTestVerifySchema = z.object({ ok: z.literal(true), phoneMasked: z.string() });
export type AdminSmsTestVerify = z.infer<typeof adminSmsTestVerifySchema>;

export const adminSmsTestInfoSchema = z.object({ phoneMasked: z.string(), confirmed: z.boolean() });
export type AdminSmsTestInfo = z.infer<typeof adminSmsTestInfoSchema>;
