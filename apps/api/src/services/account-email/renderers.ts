// Hesap e-postalarının oluşturucuları (14 §12.6 "Şablon bağlama", §12.8): veritabanından güncel durumu okur, durma
// koşulunu GÖNDERİM ANINDA yeniden denetler ve saf şablonu (`email/templates/*`) çağırır. `registerAllJobs` ile API ve
// worker açılışında bağlanır.
//
// Tenant yalıtımı: her oluşturucu yalnız satırın kendi kullanıcısını (`user`) ve kendi işletmesini (`tenant`) okur.

import { isOrderingBlockedStage } from '@siparis/core/admin/lifecycle';
import type { SetupGuideCode } from '@siparis/core/onboarding/guide';
import { qrLinkUrl } from '@siparis/core';
import type { OnboardingStatus } from '@siparis/core/settings/contracts';
import { branches, type Database } from '@siparis/db';
import { asc, desc, eq } from 'drizzle-orm';
import { passwordChangedEmail, passwordResetEmail, verifyEmail, welcomeEmail, type AccountTemplateData, type PasswordChangedData } from '../../email/templates/account';
import { platformIdentity } from '../../email/templates/identity';
import { renderEmail, type EmailContent } from '../../email/templates/layout';
import { setupReminderEmail, storePublishedEmail } from '../../email/templates/setup';
import { trialEndedEmail, trialEndingEmail, trialPausedEmail, type TrialEmailData } from '../../email/templates/trial';
import { displayName } from '../../email/text';
import { trialStopsAt } from '../admin/trial';
import { currentSubscription } from '../admin/tenants';
import { accountEmailLink } from '../auth/account-tokens';
import { storefrontUrl } from '../messaging/context';
import { onboardingStatus } from '../onboarding/index';
import { normalizeAlarmPolicy } from '../orders/alarm-policy';
import { registerEmailRenderer, type EmailRenderContext, type EmailRenderResult, type EmailTenant } from './index';

const NOT_NEEDED: EmailRenderResult = { skip: 'not_needed' };

function finish(ctx: EmailRenderContext, content: EmailContent, tokenId?: string): EmailRenderResult {
  const mail = renderEmail(content, { baseUrl: ctx.config.APP_BASE_URL, identity: platformIdentity() });
  return tokenId ? { ...mail, tokenId } : mail;
}

/** Alıcı ve işletme adı: adresi doğrulanmamış alıcıya basılmaz (email/text.ts displayName). */
const names = ({ user, tenant }: EmailRenderContext) => ({
  name: displayName(user.name, user.emailVerifiedAt !== null),
  business: displayName(tenant?.name, user.emailVerifiedAt !== null),
});

/** Bağlantılı e-postalar: bağlantı ve durma koşulu `accountEmailLink`'ten gelir. */
function linkEmail(build: (d: AccountTemplateData, ctx: EmailRenderContext) => EmailContent) {
  return async (ctx: EmailRenderContext): Promise<EmailRenderResult> => {
    const link = await accountEmailLink(ctx);
    if ('skip' in link) return link;
    return finish(ctx, build({ baseUrl: ctx.config.APP_BASE_URL, name: names(ctx).name, email: ctx.user.email!, link }, ctx), link.tokenId);
  };
}

function renderPasswordChanged(ctx: EmailRenderContext): EmailRenderResult {
  const { via, sessionsClosed, changedAt } = ctx.row.data;
  const at = typeof changedAt === 'string' ? new Date(changedAt) : ctx.row.createdAt;
  return finish(
    ctx,
    passwordChangedEmail({
      baseUrl: ctx.config.APP_BASE_URL,
      name: names(ctx).name,
      supportEmail: platformIdentity().supportEmail,
      changedAt: at,
      via: (['reset', 'panel', 'support'] as const).find((v) => v === via) ?? ('panel' satisfies PasswordChangedData['via']),
      sessionsClosed: sessionsClosed === true,
    }),
  );
}

// ---------------------------------------------------------------------------
// İşletme e-postaları

const defaultBranch = async (db: Database, tenantId: string) =>
  (await db.select().from(branches).where(eq(branches.tenantId, tenantId)).orderBy(desc(branches.isDefault), asc(branches.createdAt)).limit(1))[0];

/** Hatırlatmada sayılan işler: zorunlu Kapı 1 adımları + e-posta doğrulaması + yayın onayı (önerilen adımlar sayılmaz). */
export function remainingSetup(status: OnboardingStatus, verificationRequired: boolean): { code: SetupGuideCode; missing: string[] }[] {
  const out: { code: SetupGuideCode; missing: string[] }[] = status.steps
    .filter((s) => s.requiredForWeb && !s.done && s.code !== 'go_live')
    .map((s) => ({ code: s.code as SetupGuideCode, missing: s.missing }));
  if (verificationRequired) out.push({ code: 'email', missing: [] });
  if (!status.publish.approvedAt) out.push({ code: 'approval', missing: [] });
  return out;
}

/** Hatırlatma hâlâ anlamlı mı (cron ve gönderim anı aynı kuralı kullanır). */
export function setupReminderApplies(t: Pick<EmailTenant, 'webLiveAt' | 'isDemo' | 'lifecycleStage' | 'trialEndsAt'>, now: Date): boolean {
  return !t.webLiveAt && !t.isDemo && !isOrderingBlockedStage(t.lifecycleStage) && (!t.trialEndsAt || t.trialEndsAt > now);
}

async function renderSetupReminder(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, user, now, row } = ctx;
  if (!tenant || !setupReminderApplies(tenant, now)) return NOT_NEEDED;
  if (Number(row.data.step) > 1 && !user.emailVerifiedAt) return NOT_NEEDED;
  const status = await onboardingStatus(db, tenant.id, { accountUserId: user.id, now });
  const remaining = remainingSetup(status, status.account?.verificationRequired ?? false);
  // Eksik yok ve onay var: `cron.onboarding_publish` bir dakika içinde yayınlar, hatırlatılacak iş kalmadı
  if (!remaining.length) return NOT_NEEDED;
  return finish(ctx, setupReminderEmail({ baseUrl: ctx.config.APP_BASE_URL, ...names(ctx), remaining, trialEndsAt: tenant.trialEndsAt }));
}

async function renderStorePublished(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, config, now } = ctx;
  if (!tenant?.webLiveAt || isOrderingBlockedStage(tenant.lifecycleStage)) return NOT_NEEDED;
  const branch = await defaultBranch(db, tenant.id);
  const onTrial = tenant.lifecycleStage === 'trial' && tenant.trialEndsAt !== null && tenant.trialEndsAt > now;
  return finish(
    ctx,
    storePublishedEmail({
      baseUrl: config.APP_BASE_URL,
      ...names(ctx),
      storeUrl: storefrontUrl(config, tenant.slug),
      qrUrl: tenant.waCode ? qrLinkUrl(config.APP_BASE_URL, tenant.waCode) : null,
      autoCancelMinutes: normalizeAlarmPolicy(branch?.alarmPolicy).autoCancelMinutes,
      trialEndsAt: onTrial ? tenant.trialEndsAt : null,
    }),
  );
}

/**
 * Deneme e-postaları: satır hangi bitiş tarihi için yazıldıysa o tarih hâlâ geçerli olmalı (deneme uzatıldıysa eski e-posta
 * yanlış tarih söyler) ve işletme ücretli pakete geçmemiş olmalı.
 */
function trialEmail(stage: 'trial' | 'read_only', timely: (endsAt: Date, now: Date) => boolean, build: (d: TrialEmailData) => EmailContent) {
  return async (ctx: EmailRenderContext): Promise<EmailRenderResult> => {
    const { db, tenant, row, now } = ctx;
    const endsAt = tenant?.trialEndsAt;
    if (!tenant || !endsAt || tenant.isDemo || tenant.lifecycleStage !== stage) return NOT_NEEDED;
    if (row.data.trialEndsAt !== endsAt.toISOString() || !timely(endsAt, now)) return NOT_NEEDED;
    if ((await currentSubscription(db, tenant.id))?.status === 'active') return NOT_NEEDED;
    return finish(
      ctx,
      build({
        ...names(ctx),
        supportEmail: platformIdentity().supportEmail,
        trialEndsAt: endsAt,
        stopsAt: trialStopsAt(endsAt),
        published: tenant.webLiveAt !== null,
      }),
    );
  };
}

export function registerAccountEmailRenderers(): void {
  registerEmailRenderer(
    'account_welcome',
    // Kanal geç açıldıysa işletme çoktan yayında olabilir: "yayın onayı verin" yazan karşılama yerine yalnız doğrulama gider
    linkEmail((d, ctx) =>
      ctx.tenant?.webLiveAt ? verifyEmail(d) : welcomeEmail({ ...d, business: names(ctx).business, trialEndsAt: ctx.tenant?.trialEndsAt ?? null, now: ctx.now }),
    ),
  );
  registerEmailRenderer('email_verify', linkEmail(verifyEmail));
  registerEmailRenderer('password_reset', linkEmail(passwordResetEmail));
  registerEmailRenderer('password_changed', renderPasswordChanged);
  registerEmailRenderer('setup_reminder', renderSetupReminder);
  registerEmailRenderer('store_published', renderStorePublished);
  registerEmailRenderer('trial_ending', trialEmail('trial', (end, now) => end > now, trialEndingEmail));
  registerEmailRenderer('trial_ended', trialEmail('trial', (end, now) => end <= now, trialEndedEmail));
  registerEmailRenderer('trial_paused', trialEmail('read_only', () => true, trialPausedEmail));
}
