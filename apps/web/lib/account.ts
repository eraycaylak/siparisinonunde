// Hesap akışı (14 §12.4–§12.6): ekranda ilk parola, "Parolamı unuttum", tek kullanımlık bağlantı, e-posta doğrulama.
// Ekran dili kuralı: "gönderdik" yalnız e-posta GERÇEKTEN gittiyse (`welcomeEmail === 'sent'`) yazılır.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AccountResponse,
  AccountStatus,
  EmailChangeRequest,
  PasswordCompleteRequest,
  PasswordCompleteResponse,
  PasswordFirstRequest,
  PasswordForgotRequest,
  PasswordForgotResponse,
  TokenInspectResponse,
} from '@siparis/core/contracts/auth';
import type { OnboardingStatus } from '@siparis/core/settings/contracts';
import { ApiError, apiFetch, isApiError } from './api';
import { ME_QUERY_KEY } from './auth';

export type { AccountStatus, TokenInspectResponse };

/** Kayıttan sonraki ekran: e-posta durumu + parolayı burada belirleme. */
export const SIGNUP_DONE_PATH = '/panel/kayit/tamam';
/** E-postalardaki tek kullanımlık bağlantının sayfası (`?t=<belirteç>`). */
export const PASSWORD_LINK_PATH = '/panel/parola';
export const FORGOT_PATH = '/panel/parolami-unuttum';

export const PASSWORD_MIN = 8;
const PASSWORD_MAX = 200;

export function passwordError(value: string): string | null {
  if (value.length < PASSWORD_MIN) return `Parola en az ${PASSWORD_MIN} karakter olmalı.`;
  if (value.length > PASSWORD_MAX) return `Parola en çok ${PASSWORD_MAX} karakter olabilir.`;
  return null;
}

/** Kurulum durumundaki `account` alanı; settings/api SETTINGS_KEYS.onboarding ile aynı anahtar. */
const ONBOARDING_KEY = ['panel', 'onboarding'] as const;

/** Yanıttaki yeni hesap durumunu kurulum önbelleğine yazar, oturum bilgisini tazeler. */
function useAccountMutation<TBody>(path: string, method: 'POST' | 'PATCH') {
  const qc = useQueryClient();
  return useMutation<AccountResponse, ApiError, TBody>({
    mutationFn: (body) => apiFetch<AccountResponse>(path, { method, body: body ?? {} }),
    onSuccess: ({ account }) => {
      qc.setQueryData<OnboardingStatus>(ONBOARDING_KEY, (cur) => (cur ? { ...cur, account } : cur));
      void qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ONBOARDING_KEY });
    },
  });
}

export const useSetFirstPassword = () => useAccountMutation<PasswordFirstRequest>('/auth/password/first', 'POST');
export const useResendAccountEmail = () => useAccountMutation<void>('/auth/email/resend', 'POST');
export const useChangeAccountEmail = () => useAccountMutation<EmailChangeRequest>('/auth/email', 'PATCH');

export function useForgotPassword() {
  return useMutation<PasswordForgotResponse, ApiError, PasswordForgotRequest>({
    mutationFn: (body) => apiFetch<PasswordForgotResponse>('/auth/password/forgot', { method: 'POST', body }),
  });
}

/** Belirteç yalnız GÖVDEDE gider; sormak tüketmez. */
export function inspectAccountToken(token: string): Promise<TokenInspectResponse> {
  return apiFetch<TokenInspectResponse>('/auth/token/inspect', { method: 'POST', body: { token } });
}

export function useCompletePassword() {
  const qc = useQueryClient();
  return useMutation<PasswordCompleteResponse, ApiError, PasswordCompleteRequest>({
    mutationFn: (body) => apiFetch<PasswordCompleteResponse>('/auth/password/complete', { method: 'POST', body }),
    onSuccess: async () => {
      // Bu tarayıcıda başka hesabın verisi kalmasın (girişteki kuralla aynı)
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_QUERY_KEY[0] });
      await qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
    },
  });
}

export function useVerifyEmail() {
  const qc = useQueryClient();
  return useMutation<unknown, ApiError, { token: string }>({
    mutationFn: (body) => apiFetch('/auth/email/verify', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ONBOARDING_KEY }),
  });
}

/** Sayfa açıldıktan sonra işletmeye kişi eklenmiş: bağlantı yeniden sorulup liste gösterilmeli. */
export const isAccessReviewRequired = (err: unknown): boolean => isApiError(err) && err.code === 'access_review_required';

/** Bağlantı artık kullanılamaz mı (kullanılmış, süresi dolmuş, iptal edilmiş; sebep bilerek ayırt edilmez). */
export function isTokenInvalid(err: unknown): boolean {
  return isApiError(err) && (err.code === 'token_invalid' || err.code === 'validation_error');
}

export interface AccountEmailModel {
  variant: 'info' | 'success' | 'danger';
  title: string;
  body: string;
  /** Yeniden gönderme: bekleyen e-posta varken ikincisi üretilmediği için gösterilmez. */
  canResend: boolean;
}

/**
 * Hesap e-postasının ekrandaki anlatımı (14 §12.6 "Ekran dili"). Doğrulanmışsa ya da hiç e-posta üretilmemişse (göçten önce
 * açılmış hesap) null.
 */
export function accountEmailModel(account: AccountStatus, email: string | null = account.emailMasked): AccountEmailModel | null {
  if (account.emailVerified || account.welcomeEmail === 'none') return null;
  const to = email ?? 'e-posta adresiniz';
  switch (account.welcomeEmail) {
    case 'sent':
      return {
        variant: 'success',
        title: account.hasPassword ? `Doğrulama bağlantısını ${to} adresine gönderdik` : `Giriş bilgilerinizi ${to} adresine gönderdik`,
        body: account.hasPassword
          ? 'E-postadaki düğmeye basıp adresinizi doğrulayın. Parolanızı unutursanız yeni bağlantı bu adrese gelir. Gelmediyse istenmeyen (spam) klasörüne bakın.'
          : 'E-postada giriş adresiniz, parola bağlantınız ve kurulum adımlarınız var. Gelmediyse istenmeyen (spam) klasörüne bakın.',
        canResend: true,
      };
    case 'pending':
      return {
        variant: 'info',
        title: 'E-postanızı hazırlıyoruz; henüz gitmedi',
        body: account.hasPassword
          ? `Hazır olunca ${to} adresine kendiliğinden gider. Beklemeniz gerekmez, kuruluma devam edin.`
          : `Hazır olunca ${to} adresine kendiliğinden gider. Beklemeden parolanızı buradan belirleyin.`,
        canResend: false,
      };
    case 'failed':
      return {
        variant: 'danger',
        title: `${to} adresine e-posta gönderemedik`,
        body: 'Adresi kontrol edin; yanlışsa düzeltin, doğruysa yeniden deneyin. Hesabınız açık, kuruluma devam edebilirsiniz.',
        canResend: true,
      };
  }
}

/** Parola adımı yalnız bağlantı e-postayla gerçekten gittiyse sonraya bırakılabilir (14 §12.1 satır 3). */
export function canPostponePassword(account: AccountStatus): boolean {
  return !account.hasPassword && account.welcomeEmail === 'sent';
}

/** Kurulum ekranına girmeden önce parola belirlenmeli mi. */
export function mustSetPassword(account: AccountStatus | null | undefined): boolean {
  return Boolean(account) && !account!.hasPassword && !canPostponePassword(account!);
}
