// Sipariş doğrulama kodunun saatlik tavanı (SMS pompalama; 03 §3.2.1). Her kod ücretli bir SMS'tir ve kod isteme ucu
// herkese açıktır: IP ve numara sınırlarını adres/numara değiştirerek aşan saldırı burada durur. Sayım veritabanındadır
// (süreç yeniden başlayınca sıfırlanmaz). İşletme tavanı, tek dükkana saldırının diğerlerinin kodunu kesmemesi içindir.

import { otpVerifications, type Database } from '@siparis/db';
import { gt, sql } from 'drizzle-orm';
import { alert, type AlertContext } from '../../lib/alert';

export const OTP_TENANT_PER_HOUR = 60;
export const OTP_PLATFORM_PER_HOUR = 300;

/** Danışma kilidi: sayım + ekleme tek sırada (sms/netgsm/token.ts ve phone-verification.ts anahtarlarından farklı). */
export const OTP_LOCK_KEY = 727274922;

export type OtpCap = 'tenant' | 'platform';

/** Son bir saatte tavan doldu mu. OTP_LOCK_KEY kilidi altında çağrılır. */
export async function otpHourlyCap(tx: Database, tenantId: string): Promise<OtpCap | null> {
  const [n] = await tx
    .select({
      platform: sql<number>`count(*)::int`,
      tenant: sql<number>`(count(*) filter (where ${otpVerifications.tenantId} = ${tenantId}))::int`,
    })
    .from(otpVerifications)
    .where(gt(otpVerifications.createdAt, new Date(Date.now() - 60 * 60_000)));
  if (n!.platform >= OTP_PLATFORM_PER_HOUR) return 'platform';
  return n!.tenant >= OTP_TENANT_PER_HOUR ? 'tenant' : null;
}

export function alertOtpHourlyCap(ctx: AlertContext, cap: OtpCap, tenantId: string): void {
  alert(ctx, {
    kind: 'sms_otp_cap',
    severity: 'critical',
    message:
      cap === 'platform'
        ? `Son bir saatte platform genelinde ${OTP_PLATFORM_PER_HOUR} sipariş doğrulama kodu istendi: yeni kod gönderilmiyor. SMS pompalama saldırısı olabilir.`
        : `Bir işletmede son bir saatte ${OTP_TENANT_PER_HOUR} sipariş doğrulama kodu istendi: o işletmede yeni kod gönderilmiyor. SMS pompalama saldırısı olabilir.`,
    data: { cap, ...(cap === 'tenant' ? { tenantId } : {}) },
    dedupeKey: `sms_otp_cap:${cap === 'tenant' ? tenantId : 'platform'}`,
    cooldownMs: 60 * 60_000,
  });
}
