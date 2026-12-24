// Kayıt kötüye kullanım koruması (14 §12.2; 00 §12a madde 12): kayıt insan onayı beklemez, sınırlar otomatiktir.
// Sayım `audit_log`'daki `tenant.signup` satırlarındandır: süreç yeniden başlayınca sıfırlanmaz.

import { auditLog, type Database } from '@siparis/db';
import { and, eq, gt } from 'drizzle-orm';
import { alert, type AlertContext } from '../../lib/alert';
import { tooManyRequests } from '../../lib/errors';
import { rateLimitIpKey } from '../../lib/rate-limit';

const HOUR = 60 * 60_000;
/** Aynı IP'den (IPv6'da /64) 24 saatte en çok bu kadar BAŞARILI kayıt. */
export const SIGNUP_DAILY_PER_IP = 20;
/** Son 1 saatte bundan çok kayıt: `signup_spike` uyarısı (kayıt durmaz; acil kapatma `signup_open`). */
export const SIGNUP_SPIKE_PER_HOUR = 50;

export async function enforceSignupQuota(db: Database, ip: string, ctx: AlertContext, now: Date = new Date()): Promise<void> {
  const rows = await db
    .select({ ip: auditLog.ip, at: auditLog.createdAt })
    .from(auditLog)
    .where(and(eq(auditLog.action, 'tenant.signup'), gt(auditLog.createdAt, new Date(now.getTime() - 24 * HOUR))));
  const lastHour = rows.filter((r) => r.at.getTime() > now.getTime() - HOUR).length;
  if (lastHour > SIGNUP_SPIKE_PER_HOUR) {
    alert(ctx, {
      kind: 'signup_spike',
      severity: 'warning',
      message: `Son 1 saatte ${lastHour} yeni işletme kaydı açıldı. Sahte kayıt dalgasıysa /admin/bayraklar'dan signup_open'ı kapatın.`,
      data: { lastHour, last24h: rows.length },
      cooldownMs: HOUR,
    });
  }
  const key = rateLimitIpKey(ip);
  const mine = rows.filter((r) => r.ip && rateLimitIpKey(r.ip) === key);
  if (mine.length >= SIGNUP_DAILY_PER_IP) {
    const oldest = Math.min(...mine.map((r) => r.at.getTime()));
    throw tooManyRequests(Math.max(1, Math.ceil((oldest + 24 * HOUR - now.getTime()) / 1000)));
  }
}
