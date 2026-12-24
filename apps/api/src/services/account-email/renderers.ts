// Hesap e-postalarının oluşturucuları (14 §12.6 "Şablon bağlama", §12.8): veritabanından güncel durumu okur, durma
// koşulunu GÖNDERİM ANINDA yeniden denetler ve saf şablonu (`email/templates/*`) çağırır. `registerAllJobs` ile API ve
// worker açılışında bağlanır.
//
// Tenant yalıtımı: her oluşturucu yalnız satırın kendi kullanıcısını (`user`) ve kendi işletmesini (`tenant`) okur.

import { DUNNING_SUSPEND_DAYS, dunningReadOnlyAt, isOrderingBlockedStage } from '@siparis/core/admin/lifecycle';
import type { SetupGuideCode } from '@siparis/core/onboarding/guide';
import { PLAN_CODE_LABELS, qrLinkUrl } from '@siparis/core';
import type { OnboardingStatus } from '@siparis/core/settings/contracts';
import { branches, subscriptionPayments, subscriptionRequests, type Database } from '@siparis/db';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { passwordChangedEmail, passwordResetEmail, verifyAdminEmail,
  verifyEmail, welcomeEmail, type AccountTemplateData, type PasswordChangedData } from '../../email/templates/account';
import { platformIdentity } from '../../email/templates/identity';
import { renderEmail, type EmailContent } from '../../email/templates/layout';
import { setupReminderEmail, storePublishedEmail } from '../../email/templates/setup';
import {
  dataDeletionEmail,
  legalChangeEmail,
  paymentOverdueEmail,
  paymentReceivedEmail,
  planRequestEmail,
  subscriptionCancelEmail,
  type OverdueStage,
} from '../../email/templates/subscription';
import { trialEndedEmail, trialEndingEmail, trialPausedEmail, type TrialEmailData } from '../../email/templates/trial';
import { displayName } from '../../email/text';
import { trialStopsAt } from '../admin/trial';
import { currentSubscription } from '../admin/tenants';
import { accountEmailLink } from '../auth/account-tokens';
import { loadDpaStatus } from '../legal/acceptances';
import { emailedEffectiveAt, pendingLegalChange, recordNoticeEmailed } from '../legal/notices';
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
  return finish(ctx, setupReminderEmail({ baseUrl: ctx.config.APP_BASE_URL, ...names(ctx), remaining, trialEndsAt: tenant.trialEndsAt, kepMissing: !tenant.kepAddress?.trim() }));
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
    const sub = await currentSubscription(db, tenant.id);
    // Ücretli pakete geçmiş ya da ayrılmak istemiş işletmeye "paket seçin" denmez
    if (sub?.status === 'active' || sub?.cancelRequestedAt) return NOT_NEEDED;
    return finish(
      ctx,
      build({
        baseUrl: ctx.config.APP_BASE_URL,
        ...names(ctx),
        supportEmail: platformIdentity().supportEmail,
        trialEndsAt: endsAt,
        stopsAt: trialStopsAt(endsAt),
        published: tenant.webLiveAt !== null,
      }),
    );
  };
}

// ---------------------------------------------------------------------------
// Abonelik (şablonlar: email/templates/subscription.ts). Her biri bugünkü duruma yeniden bakar: bayatlayan e-posta gitmez.

const common = (ctx: EmailRenderContext) => ({ baseUrl: ctx.config.APP_BASE_URL, ...names(ctx), supportEmail: platformIdentity().supportEmail });
const DAY = 86_400_000;

async function renderPlanRequest(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, row } = ctx;
  if (!tenant || typeof row.data.requestId !== 'string') return NOT_NEEDED;
  const [r] = await db.select().from(subscriptionRequests).where(and(eq(subscriptionRequests.id, row.data.requestId), eq(subscriptionRequests.tenantId, tenant.id)));
  if (!r || r.status !== 'pending') return NOT_NEEDED;
  return finish(
    ctx,
    planRequestEmail({
      ...common(ctx),
      planName: PLAN_CODE_LABELS[r.planCode],
      period: r.billingPeriod,
      netKurus: r.netKurus,
      vatKurus: r.vatKurus,
      grossKurus: r.grossKurus,
      renewalRule: r.renewalRule,
      cancelUndone: row.data.cancelUndone === true,
    }),
  );
}

async function renderPaymentReceived(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, row } = ctx;
  if (!tenant || typeof row.data.paymentId !== 'string') return NOT_NEEDED;
  const [p] = await db
    .select()
    .from(subscriptionPayments)
    .where(and(eq(subscriptionPayments.id, row.data.paymentId), eq(subscriptionPayments.tenantId, tenant.id), isNull(subscriptionPayments.voidedAt)));
  if (!p) return NOT_NEEDED;
  return finish(
    ctx,
    paymentReceivedEmail({ ...common(ctx), planName: PLAN_CODE_LABELS[p.planCode], amountKurus: p.amountKurus, periodEnd: p.periodEnd, invoiceNo: p.invoiceNo ?? null }),
  );
}

async function renderPaymentOverdue(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, row } = ctx;
  const stage = (['past_due', 'read_only', 'suspended'] as const satisfies readonly OverdueStage[]).find((v) => v === row.data.stage);
  if (!tenant || !stage || tenant.lifecycleStage !== stage) return NOT_NEEDED;
  const periodEnd = (await currentSubscription(db, tenant.id))?.currentPeriodEnd;
  if (!periodEnd || row.data.periodEnd !== periodEnd.toISOString()) return NOT_NEEDED;
  return finish(
    ctx,
    paymentOverdueEmail({
      ...common(ctx),
      stage,
      periodEnd,
      readOnlyAt: dunningReadOnlyAt(periodEnd),
      suspendAt: new Date(periodEnd.getTime() + DUNNING_SUSPEND_DAYS * DAY),
      deletionAt: tenant.dataDeletionAt,
    }),
  );
}

async function renderSubscriptionCancel(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, row } = ctx;
  if (!tenant) return NOT_NEEDED;
  const sub = await currentSubscription(db, tenant.id);
  if (!sub?.cancelAt || sub.cancelRequestedAt?.toISOString() !== row.data.requestedAt) return NOT_NEEDED;
  return finish(ctx, subscriptionCancelEmail({ ...common(ctx), cancelAt: sub.cancelAt, immediate: sub.cancelAt <= sub.cancelRequestedAt! }));
}

function renderDataDeletion(ctx: EmailRenderContext): EmailRenderResult {
  const { tenant, row, now } = ctx;
  if (!tenant?.dataDeletionAt || tenant.dataDeletedAt || row.data.deletionAt !== tenant.dataDeletionAt.toISOString()) return NOT_NEEDED;
  // Kanal kapalıyken geç giden ilk bildirimde 30 günlük pencere yine tam yazılır (silme işi de bunu bekler)
  const earliest = new Date(now.getTime() + (row.data.days === 7 ? 0 : 30 * DAY));
  const deletionAt = tenant.dataDeletionAt > earliest ? tenant.dataDeletionAt : earliest;
  return finish(ctx, dataDeletionEmail({ ...common(ctx), deletionAt, canReturn: tenant.lifecycleStage !== 'churned' }));
}

async function renderLegalChange(ctx: EmailRenderContext): Promise<EmailRenderResult> {
  const { db, tenant, row, now } = ctx;
  if (!tenant || tenant.lifecycleStage === 'churned') return NOT_NEEDED;
  const status = await loadDpaStatus(db, tenant.id);
  const change = status.accepted ? null : pendingLegalChange(status.acceptedVersion);
  if (!change) return NOT_NEEDED;
  // Kuyrukta beklerken daha yeni bir sürüm yayımlandı: onun bildirimi gider
  if (change.version !== row.data.version) return { skip: 'superseded' };
  // Kanal kapalıyken geç giden bildirimde de 30 gün tam verilir; gün ancak e-posta gidince kaydedilir
  const effectiveAt = await emailedEffectiveAt(db, tenant.id, change, now);
  return {
    ...renderEmail(legalChangeEmail({ ...common(ctx), effectiveAt, summary: change.summary }), { baseUrl: ctx.config.APP_BASE_URL, identity: platformIdentity() }),
    onSent: (tx) => recordNoticeEmailed(tx, tenant.id, change.version, effectiveAt, now),
  };
}

export function registerAccountEmailRenderers(): void {
  registerEmailRenderer('plan_request', renderPlanRequest);
  registerEmailRenderer('invoice', renderPaymentReceived);
  registerEmailRenderer('payment_overdue', renderPaymentOverdue);
  registerEmailRenderer('subscription_cancel', renderSubscriptionCancel);
  registerEmailRenderer('data_deletion', renderDataDeletion);
  registerEmailRenderer('legal_change', renderLegalChange);
  registerEmailRenderer(
    'account_welcome',
    // Kanal geç açıldıysa işletme çoktan yayında olabilir: "yayın onayı verin" yazan karşılama yerine yalnız doğrulama gider
    linkEmail((d, ctx) =>
      ctx.tenant?.webLiveAt ? verifyEmail(d) : welcomeEmail({ ...d, business: names(ctx).business, trialEndsAt: ctx.tenant?.trialEndsAt ?? null, now: ctx.now }),
    ),
  );
  registerEmailRenderer('email_verify', linkEmail((d, ctx) => (ctx.user.isPlatformAdmin ? verifyAdminEmail(d) : verifyEmail(d))));
  registerEmailRenderer('password_reset', linkEmail(passwordResetEmail));
  registerEmailRenderer('password_changed', renderPasswordChanged);
  registerEmailRenderer('setup_reminder', renderSetupReminder);
  registerEmailRenderer('store_published', renderStorePublished);
  registerEmailRenderer('trial_ending', trialEmail('trial', (end, now) => end > now, trialEndingEmail));
  registerEmailRenderer('trial_ended', trialEmail('trial', (end, now) => end <= now, trialEndedEmail));
  registerEmailRenderer('trial_paused', trialEmail('read_only', () => true, trialPausedEmail));
}
