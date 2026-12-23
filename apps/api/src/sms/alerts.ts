// SMS uyarıları (lib/alert.ts; türler docs/17 §1). Hepsi hesap ya da kanal durumudur: telefon, metin, anahtar taşımaz.
// Sel koruması: aynı sorun için en çok 6 saatte bir (soğuma süreç belleğindedir).

import { alert, type AlertContext } from '../lib/alert';
import { SMS_ACCOUNT_PROBLEMS, type SmsAccountProblem } from './errors';

const COOLDOWN_MS = 6 * 60 * 60_000;

const PROBLEM_ALERT_KIND: Record<SmsAccountProblem, string> = {
  auth: 'sms_auth_failed',
  sender: 'sms_sender_rejected',
  credit: 'sms_credit_empty',
  service: 'sms_service_not_active',
  suspended: 'sms_account_suspended',
};

/** Gönderim hesap düzeyi bir nedenle reddedildi. */
export function alertSmsAccountProblem(ctx: AlertContext, problem: SmsAccountProblem, code: string, message: string): void {
  alert(ctx, {
    kind: PROBLEM_ALERT_KIND[problem],
    severity: 'critical',
    message: `SMS gönderilemiyor — ${SMS_ACCOUNT_PROBLEMS[problem]}: ${message} Admin > SMS kurulumu (docs/18 §2).`,
    data: { code },
    dedupeKey: `sms_account:${problem}:${code}`,
    cooldownMs: COOLDOWN_MS,
  });
}

export function alertSmsAuth(ctx: AlertContext, code: string, message: string): void {
  alertSmsAccountProblem(ctx, 'auth', `auth.${code}`, message);
}

export function alertSmsContention(ctx: AlertContext, count: number): void {
  alert(ctx, {
    kind: 'sms_token_contention',
    severity: 'warning',
    message:
      `Netgsm token'ımız son bir saatte ${count} kez dışarıdan geçersiz kılındı: aynı API anahtarını başka bir sistem de kullanıyor olabilir. ` +
      'Yemek Gelsin için ayrı bir API alt kullanıcısı açın (docs/18 §2).',
    data: { count },
    cooldownMs: COOLDOWN_MS,
  });
}

/** Tek mesajın kalıcı/tükenmiş hatası ya da belirsiz sonucu. */
export function alertSmsSendProblem(ctx: AlertContext, kind: 'sms_send_failed' | 'sms_outcome_unknown', code: string, purpose: string): void {
  alert(ctx, {
    kind,
    severity: 'warning',
    message:
      kind === 'sms_send_failed'
        ? `SMS gönderilemedi (${purpose}): ${code}.`
        : `Netgsm yanıt vermedi (${purpose}): SMS gitmiş olabilir, mükerrer olmasın diye yeniden gönderilmedi (${code}).`,
    data: { code, purpose },
    dedupeKey: `${kind}:${code}`,
    cooldownMs: 60 * 60_000,
  });
}

export function alertSmsBalanceLow(ctx: AlertContext, b: { smsCount: number; otpCount: number | null; creditTl: number }): void {
  alert(ctx, {
    kind: 'sms_balance_low',
    severity: 'warning',
    message: `Netgsm bakiyesi azaldı: ${b.smsCount} SMS${b.otpCount === null ? '' : `, ${b.otpCount} OTP SMS`}, ${b.creditTl.toFixed(2)} TL kredi. Biterse doğrulama kodu ve sipariş SMS'leri durur.`,
    data: b,
    cooldownMs: 12 * 60 * 60_000,
  });
}
