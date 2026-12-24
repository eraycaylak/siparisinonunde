// Kimlik uç noktaları (14 §6.1).

import { z } from 'zod';
import {
  ACCOUNT_TOKEN_PURPOSES,
  lifecycleStageSchema,
  planCodeSchema,
  platformRoleSchema,
  tenantRoleSchema,
} from '../enums';
import { containsLink } from '../sms-text';
import { idSchema, isoDateTimeSchema } from './common';

export const userDtoSchema = z.object({
  id: idSchema,
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  isPlatformAdmin: z.boolean(),
  platformRole: platformRoleSchema.nullable(),
});
export type UserDto = z.infer<typeof userDtoSchema>;

export const tenantDtoSchema = z.object({
  id: idSchema,
  name: z.string(),
  slug: z.string(),
  lifecycleStage: lifecycleStageSchema,
  planCode: planCodeSchema,
  trialEndsAt: isoDateTimeSchema.nullable(),
  orderingEnabled: z.boolean(),
  brandColor: z.string().nullable(),
  logoUrl: z.string().nullable(),
  /** Sipariş sayfasının ilk yayın anı (Kapı 1); null iken panel "henüz yayında değil" bandını gösterir (14 §12.9). */
  webLiveAt: isoDateTimeSchema.nullable(),
  defaultBranchId: idSchema.nullable(),
});
export type TenantDto = z.infer<typeof tenantDtoSchema>;

export const membershipDtoSchema = z.object({
  tenantId: idSchema,
  tenantName: z.string(),
  tenantSlug: z.string(),
  role: tenantRoleSchema,
  branchId: idSchema.nullable(),
});
export type MembershipDto = z.infer<typeof membershipDtoSchema>;

/** Kabul bekleyen personel daveti: kişi kabul edene kadar davet eden işletmede hiçbir yetkisi yoktur. */
export const invitationDtoSchema = z.object({
  tenantId: idSchema,
  tenantName: z.string(),
  role: tenantRoleSchema,
  invitedAt: z.string(),
});
export type InvitationDto = z.infer<typeof invitationDtoSchema>;

/** Yeni parola kuralı (kayıt, ilk belirleme, sıfırlama). */
export const newPasswordSchema = z.string().min(8).max(200);

/**
 * Kayıttaki işletme ve yetkili adı (14 §12.2): bağlantı, "@" ve satır sonu içeremez. Bu alanlar henüz doğrulanmamış bir
 * adrese giden e-postada görünür; saldırgan bizim alan adımızdan üçüncü kişiye bağlantı göndertememelidir.
 */
const NAME_FORBIDDEN = /https?:\/\/|www\.|@|[\p{Cc}\u2028\u2029]/iu;
const signupNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .refine((v) => !NAME_FORBIDDEN.test(v) && !containsLink(v), 'Bağlantı, "@" işareti ve satır sonu içeremez.');

/** İşletme adı (kayıt + ayarlar ortak): her SMS bu adla başlar, bağlantı taşıyamaz (sms-text `containsLink`). */
export const businessNameSchema = signupNameSchema;

export const signupRequestSchema = z.object({
  businessName: businessNameSchema,
  ownerName: signupNameSchema,
  phone: z.string().trim().min(10).max(20),
  email: z.email().trim().max(254),
  /** İsteğe bağlı: kayıt formu parola istemez, parola hesap açılınca belirlenir (14 §12.2). */
  password: newPasswordSchema.optional(),
  city: z.string().trim().min(2).max(40).optional(),
  /** İlçe (`branches.district`); verilmezse 'Merkez'. */
  district: z.string().trim().min(2).max(60).optional(),
  /** Kullanım koşulları ve abonelik sözleşmesi (`abonelik` kabul kaydı). */
  acceptTerms: z.literal(true),
  /** Veri işleme sözleşmesi (DPA; `dpa` kabul kaydı). Kullanım koşullarından AYRI onay kutusudur (00 §9). */
  acceptDpa: z.literal(true),
  /** Yasak ürün beyanı (alkol, tütün, ilaç, tüp gazı satılmayacak); `tenant.signup` denetim kaydına yazılır. */
  acceptProductPolicy: z.literal(true),
  /** Bal küpü: insan görmez. Doluysa hiçbir şey yazılmaz, 400 döner. */
  website: z.string().max(500).optional(),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

/**
 * Oturumdaki kullanıcının hesap durumu (14 §12.5). `welcomeEmail` doğrulama bağlantısı taşıyan SON e-postanın gerçek
 * durumudur: ekran yalnız `sent` iken "gönderdik" der, `sent` değilken parola adımı atlanamaz.
 */
export const accountStatusSchema = z.object({
  emailMasked: z.string().nullable(),
  emailVerified: z.boolean(),
  hasPassword: z.boolean(),
  welcomeEmail: z.enum(['none', 'pending', 'sent', 'failed']),
  /** E-posta doğrulaması yayını şu an bekletiyor mu (ilk gönderimden sonra en çok 48 saat). */
  verificationRequired: z.boolean(),
});
export type AccountStatus = z.infer<typeof accountStatusSchema>;

export const signupResponseSchema = z.object({
  user: userDtoSchema,
  tenant: tenantDtoSchema,
  account: accountStatusSchema,
});
export type SignupResponse = z.infer<typeof signupResponseSchema>;

// ---------------------------------------------------------------------------
// Parola belirleme/sıfırlama ve e-posta doğrulama (14 §12.4, §12.5). Belirteç hiçbir API adresinde yer almaz, yalnız gövdede.

export const accountTokenSchema = z.string().trim().min(20).max(200);

/** POST /auth/password/first — oturumdaki parolasız hesap parolasını ekranda belirler. */
export const passwordFirstRequestSchema = z.object({ password: newPasswordSchema });
export type PasswordFirstRequest = z.infer<typeof passwordFirstRequestSchema>;

/** `{account}` dönen hesap uçları (password/first, email/resend, PATCH email). */
export const accountResponseSchema = z.object({ account: accountStatusSchema });
export type AccountResponse = z.infer<typeof accountResponseSchema>;

/** POST /auth/password/forgot — yanıt hesabın var olup olmadığını SÖYLEMEZ. */
export const passwordForgotRequestSchema = z.object({ email: z.email().trim().max(254) });
export type PasswordForgotRequest = z.infer<typeof passwordForgotRequestSchema>;
export const passwordForgotResponseSchema = z.object({
  ok: z.literal(true),
  /**
   * Yalnız kanalın GENEL durumu (hesapla ilgisi yok). `not_ready`: şu an e-posta gönderemiyoruz. `unknown`: yakın zamanda
   * gönderim olmadı, gidip gitmeyeceği bilinmiyor; ekran "gelir" diye söz vermez.
   */
  emailChannel: z.enum(['ready', 'unknown', 'not_ready']),
});
export type PasswordForgotResponse = z.infer<typeof passwordForgotResponseSchema>;

/** POST /auth/token/inspect — belirteci TÜKETMEZ. Geçersizin nedeni (süre, kullanılmış, yok) ayırt edilmez. */
export const tokenInspectRequestSchema = z.object({ token: accountTokenSchema });
export type TokenInspectRequest = z.infer<typeof tokenInspectRequestSchema>;
export const tokenInspectResponseSchema = z.object({
  valid: z.boolean(),
  /** Bağlantının şu an yapabileceği iş: parola ekranda belirlendiyse `set_password` bağlantısı `verify_email` olur. */
  mode: z.enum(ACCOUNT_TOKEN_PURPOSES).nullable(),
  emailMasked: z.string().nullable(),
  expiresAt: isoDateTimeSchema.nullable(),
  /**
   * Adresi hiç doğrulanmamış hesapta, bağlantıdan ÖNCE işletmesine eklenmiş öteki kişiler (boşsa soru sorulmaz). Hesabı bu
   * adresle bir başkası açmış olabilir: parola yazılırken bu kişilerin kalıp kalmayacağı sorulur (14 §12.4).
   */
  otherMembers: z.array(z.object({ name: z.string(), role: tenantRoleSchema })),
});
export type TokenInspectResponse = z.infer<typeof tokenInspectResponseSchema>;

/** POST /auth/password/complete */
export const passwordCompleteRequestSchema = z.object({
  token: accountTokenSchema,
  password: newPasswordSchema,
  /** `token/inspect` → `otherMembers` doluysa zorunlu (yoksa 409 `access_review_required`): öteki kişilerin erişimi kalsın mı. */
  otherMembers: z.enum(['keep', 'remove']).optional(),
});
export type PasswordCompleteRequest = z.infer<typeof passwordCompleteRequestSchema>;
export const passwordCompleteResponseSchema = z.object({
  ok: z.literal(true),
  /** false: iki adımlı doğrulama açık (ya da panel üyeliği yok) → giriş ekranına yönlendirin. */
  signedIn: z.boolean(),
});
export type PasswordCompleteResponse = z.infer<typeof passwordCompleteResponseSchema>;

/** POST /auth/email/verify */
export const emailVerifyRequestSchema = z.object({ token: accountTokenSchema });
export type EmailVerifyRequest = z.infer<typeof emailVerifyRequestSchema>;

/** PATCH /auth/email — yalnız adres doğrulanmamışken. */
export const emailChangeRequestSchema = z.object({ email: z.email().trim().max(254) });
export type EmailChangeRequest = z.infer<typeof emailChangeRequestSchema>;

/** Doğrulama uygulamasındaki 6 haneli TOTP kodu. */
export const totpCodeSchema = z.string().trim().regex(/^\d{6}$/, '6 haneli kodu yazın.');

/** Tek kullanımlık kurtarma kodu ("ABCD-EFGH"; küçük harf, boşluk ve tire serbest). */
export const recoveryCodeSchema = z.string().trim().min(8).max(20);

/** İkinci adım kodu: 6 haneli TOTP ya da kurtarma kodu (kapatma ve kod yenilemede). */
export const secondFactorCodeSchema = z.string().trim().min(6).max(20);

export const loginRequestSchema = z.object({
  /** E-posta ya da telefon. */
  login: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(200),
  /** İki adımlı doğrulama açıksa (API önce `totp_required` döner). */
  totp: totpCodeSchema.optional(),
  /** Telefon yoksa: tek kullanımlık kurtarma kodu (totp yerine). */
  recoveryCode: recoveryCodeSchema.optional(),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const loginResponseSchema = z.object({
  user: userDtoSchema,
  memberships: z.array(membershipDtoSchema),
  isPlatformAdmin: z.boolean(),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const meResponseSchema = z.object({
  user: userDtoSchema,
  tenant: tenantDtoSchema.nullable(),
  role: tenantRoleSchema.nullable(),
  branchId: idSchema.nullable(),
  memberships: z.array(membershipDtoSchema),
  /** Kabul bekleyen personel davetleri (yoksa alan gelmez) */
  invitations: z.array(invitationDtoSchema).optional(),
  isPlatformAdmin: z.boolean(),
  /** Kullanıcının iki adımlı doğrulaması (TOTP) açık mı. */
  totpEnabled: z.boolean(),
  /** Yalnız kişisel oturumda: hesabın parolası var mı. false → panel "parolanızı belirleyin" bandını gösterir (14 §12.9). */
  hasPassword: z.boolean().optional(),
  /** Yalnız platform yöneticisinde: TOTP zorunlu mu (ADMIN_TOTP_REQUIRED). Zorunlu ve kapalıysa admin uçları 403 `totp_enrollment_required`. */
  totpRequired: z.boolean().optional(),
  readOnly: z.boolean(),
  impersonating: z
    .object({
      tenantId: idSchema,
      impersonatorUserId: idSchema,
      expiresAt: isoDateTimeSchema,
    })
    .nullable(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const switchTenantRequestSchema = z.object({ tenantId: idSchema });
export type SwitchTenantRequest = z.infer<typeof switchTenantRequestSchema>;

export const courierExchangeRequestSchema = z.object({ token: z.string().min(16).max(200) });
export type CourierExchangeRequest = z.infer<typeof courierExchangeRequestSchema>;

// ---------------------------------------------------------------------------
// İki adımlı doğrulama (TOTP; 00 §12a madde 7). Yalnız kişisel oturum (kind 'user'); destek görünümü, kurye ve
// cihaz oturumları kullanamaz.

/** GET /auth/totp */
export const totpStatusResponseSchema = z.object({
  enabled: z.boolean(),
  enabledAt: isoDateTimeSchema.nullable(),
  /** Kullanılmamış kurtarma kodu sayısı */
  recoveryCodesRemaining: z.number().int().min(0),
  /** Platform yöneticisi ve ADMIN_TOTP_REQUIRED açık: kapatılamaz */
  required: z.boolean(),
});
export type TotpStatusResponse = z.infer<typeof totpStatusResponseSchema>;

/** POST /auth/totp/setup — bekleyen sır üretir (etkinleştirilene kadar girişte kullanılmaz). */
export const totpSetupResponseSchema = z.object({
  /** Base32 sır (elle girmek için) */
  secret: z.string(),
  /** otpauth://totp/… adresi */
  otpauthUrl: z.string(),
  /** Aynı adresin QR kodu (SVG metni; istemci data: URL ile <img> içinde gösterir) */
  qrSvg: z.string(),
});
export type TotpSetupResponse = z.infer<typeof totpSetupResponseSchema>;

/** POST /auth/totp/enable */
export const totpEnableRequestSchema = z.object({ code: totpCodeSchema });
export type TotpEnableRequest = z.infer<typeof totpEnableRequestSchema>;

/** Yeni kurtarma kodları: yalnız bu yanıtta düz metin görünür. */
export const totpRecoveryCodesResponseSchema = z.object({ recoveryCodes: z.array(z.string()) });
export type TotpRecoveryCodesResponse = z.infer<typeof totpRecoveryCodesResponseSchema>;

/** POST /auth/totp/disable */
export const totpDisableRequestSchema = z.object({
  password: z.string().min(1).max(200),
  code: secondFactorCodeSchema,
});
export type TotpDisableRequest = z.infer<typeof totpDisableRequestSchema>;

/** POST /auth/totp/recovery-codes */
export const totpRegenerateRequestSchema = z.object({ code: secondFactorCodeSchema });
export type TotpRegenerateRequest = z.infer<typeof totpRegenerateRequestSchema>;
