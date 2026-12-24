// Kritik uyarıların e-posta alıcısı (docs/18 §5; denetim 24.12.2026 ISL-04). Uyarıyı Worker gönderir (container ölüyken de
// çalışsın; deploy/cloudflare/src/uyari-eposta.ts); alıcı adresini ise yalnız veritabanı bilir. Buradan okunup Worker'ın iç
// ucuna bildirilir, orada Durable Object deposunda durur. Adres koda, ortama ve günlüğe YAZILMAZ.

import type { AdminOpsAlertStatus } from '@siparis/core/admin/ops-alerts';
import { emailMessages, users, type Database } from '@siparis/db';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../../config';
import { maskEmail } from '../../email/types';
import { resolveAlertConfig } from '../../lib/alert';
import { fetchWithTimeout } from '../../wa/http';
import { LINK_EMAIL_PURPOSES } from '../account-email/index';

export const OPS_ALERT_RECIPIENT_PATH = '/v1/uyari-alicisi';

type OpsConfig = Pick<Config, 'APP_BASE_URL' | 'EMAIL_PROVIDER' | 'EMAIL_GATEWAY_URL'>;

function platformDomain(config: Pick<Config, 'APP_BASE_URL'>): string {
  return new URL(config.APP_BASE_URL).hostname.toLowerCase().replace(/^www\./, '');
}

/**
 * Alıcı: etkin `platform_owner`ın doğrulanmış adresi. Doğrulanmış adres yoksa yalnız platformun KENDİ alan adındaki adres
 * (ilk kurulumun yönetici hesabı) kabul edilir: posta kutusu zaten platformundur, uyarı yabancı birine gidemez. Başka alan
 * adındaki adres doğrulanmadan kullanılmaz.
 */
export async function opsAlertRecipient(db: Database, config: Pick<Config, 'APP_BASE_URL'>): Promise<string | null> {
  const owners = await db
    .select({ email: users.email, verifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(and(eq(users.isPlatformAdmin, true), eq(users.platformRole, 'platform_owner'), isNull(users.disabledAt), isNotNull(users.email)))
    .orderBy(asc(users.createdAt), asc(users.id));
  const own = `@${platformDomain(config)}`;
  return (owners.find((o) => o.verifiedAt) ?? owners.find((o) => o.email!.toLowerCase().endsWith(own)))?.email ?? null;
}

/** Bu ortamda uyarı e-postası Worker üzerinden gönderilebilir mi. */
export const opsAlertEmailAvailable = (config: OpsConfig): boolean => config.EMAIL_PROVIDER === 'cloudflare' && Boolean(config.EMAIL_GATEWAY_URL);

/** Alıcıyı Worker'a bildirir (açılışta ve saatte bir; Worker aynı adresi yeniden yazmaz). Hata ATMAZ. */
export async function syncOpsAlertRecipient(deps: { db: Database; config: OpsConfig; log: FastifyBaseLogger }): Promise<'ok' | 'disabled' | 'failed'> {
  const { db, config, log } = deps;
  if (!opsAlertEmailAvailable(config)) return 'disabled';
  try {
    const eposta = await opsAlertRecipient(db, config);
    if (!eposta) log.warn('kritik uyarı e-postası için platform sahibinin doğrulanmış adresi yok (docs/18 §5)');
    const res = await fetchWithTimeout(
      `${config.EMAIL_GATEWAY_URL!.replace(/\/+$/, '')}${OPS_ALERT_RECIPIENT_PATH}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eposta }) },
      10_000,
    );
    if (res.ok) return 'ok';
    log.warn({ status: res.status }, 'kritik uyarı alıcısı Worker’a bildirilemedi; saat başı yeniden denenir');
  } catch (err) {
    log.warn({ error: (err as Error).name }, 'kritik uyarı alıcısı Worker’a bildirilemedi; saat başı yeniden denenir');
  }
  return 'failed';
}

export async function opsAlertStatus(db: Database, config: OpsConfig & Pick<Config, 'ALERT_WEBHOOK_URL'>, userId: string): Promise<AdminOpsAlertStatus> {
  const [me] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId));
  const [sent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(emailMessages)
    .where(and(eq(emailMessages.userId, userId), inArray(emailMessages.purpose, [...LINK_EMAIL_PURPOSES]), inArray(emailMessages.status, ['pending', 'sent'])));
  const recipient = await opsAlertRecipient(db, config);
  return {
    webhookSet: resolveAlertConfig(config).webhookUrl !== null,
    emailAvailable: opsAlertEmailAvailable(config),
    recipientMasked: recipient ? maskEmail(recipient) : null,
    myEmailMasked: me?.email ? maskEmail(me.email) : null,
    myEmailVerified: Boolean(me?.verifiedAt),
    verificationPending: !me?.verifiedAt && Number(sent?.n ?? 0) > 0,
  };
}
