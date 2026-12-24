// Şablonların örnek verisi: testler (email-templates.test.ts) ve önizleme (scripts/email-preview.ts) kullanır. Kişi ve
// işletme kurgusaldır; bağlantıdaki belirteç sahtedir.

import type { TemplateLink } from '../src/email/templates/account';
import { passwordChangedEmail, passwordResetEmail, verifyAdminEmail, verifyEmail, welcomeEmail } from '../src/email/templates/account';
import type { EmailContent } from '../src/email/templates/layout';
import { setupReminderEmail, storePublishedEmail } from '../src/email/templates/setup';
import {
  dataDeletionEmail,
  legalChangeEmail,
  paymentOverdueEmail,
  paymentReceivedEmail,
  planRequestEmail,
  subscriptionCancelEmail,
} from '../src/email/templates/subscription';
import { RENEWAL_RULES, planPrice } from '@siparis/core';
import { trialEndedEmail, trialEndingEmail, trialPausedEmail } from '../src/email/templates/trial';

export interface SampleOptions {
  baseUrl: string;
  supportEmail: string;
  name?: string | null;
  business?: string | null;
}

/** Ad → içerik; amacın birden çok biçimi varsa hepsi. */
export function emailSamples({ baseUrl, supportEmail, name = 'Eray Usta', business = 'Bozok Pide' }: SampleOptions): Record<string, EmailContent> {
  const now = new Date('2026-12-24T09:30:00Z');
  const trialEndsAt = new Date('2027-01-07T09:30:00Z');
  const link = (mode: TemplateLink['mode'], hours: number): TemplateLink => ({
    url: `${baseUrl}/panel/parola?t=ornek-belirtec-9kq2vXhT0uJr4mYb7sWcLeZ1dNfGpAoI`,
    mode,
    expiresAt: new Date(now.getTime() + hours * 3_600_000),
  });
  const account = { baseUrl, name, email: 'eray.usta@ornek.com' };
  const sub = { baseUrl, name, business, supportEmail };
  const periodEnd = new Date('2027-02-07T09:30:00Z');
  const overdue = { ...sub, periodEnd, readOnlyAt: new Date('2027-02-17T09:30:00Z'), suspendAt: new Date('2027-02-28T09:30:00Z'), deletionAt: new Date('2027-04-23T09:30:00Z') };
  const trial = { baseUrl, name, business, supportEmail, trialEndsAt, stopsAt: new Date('2027-01-11T01:00:00Z'), published: true };
  return {
    account_welcome: welcomeEmail({ ...account, business, link: link('set_password', 72), trialEndsAt, now }),
    account_welcome_parola_var: welcomeEmail({ ...account, business, link: link('verify_email', 168), trialEndsAt, now }),
    email_verify: verifyEmail({ ...account, link: link('verify_email', 168) }),
    email_verify_yonetici: verifyAdminEmail({ ...account, link: link('verify_email', 168) }),
    password_reset: passwordResetEmail({ ...account, link: link('reset_password', 1) }),
    password_changed: passwordChangedEmail({ baseUrl, name, supportEmail, changedAt: now, via: 'reset', sessionsClosed: true }),
    setup_reminder: setupReminderEmail({
      baseUrl,
      name,
      business,
      remaining: [
        { code: 'business_info', missing: ['E-posta', 'Meslek odası'] },
        { code: 'zones', missing: ['En az 1 teslimat bölgesi (ya da paket servisi kapatın)'] },
        { code: 'approval', missing: [] },
      ],
      trialEndsAt,
    }),
    setup_reminder_onay: setupReminderEmail({ baseUrl, name, business, remaining: [{ code: 'approval', missing: [] }], trialEndsAt, kepMissing: true }),
    store_published: storePublishedEmail({ baseUrl, name, business, storeUrl: `${baseUrl}/s/bozok-pide`, qrUrl: `${baseUrl}/q/BOZOK`, autoCancelMinutes: 15, trialEndsAt }),
    trial_ending: trialEndingEmail(trial),
    trial_ending_yayinda_degil: trialEndingEmail({ ...trial, published: false }),
    trial_ended: trialEndedEmail(trial),
    trial_paused: trialPausedEmail(trial),
    plan_request: planRequestEmail({ ...sub, planName: 'Pro', period: 'yearly', ...planPrice('pro', 'yearly'), renewalRule: RENEWAL_RULES.yearly, cancelUndone: true }),
    invoice: paymentReceivedEmail({ ...sub, planName: 'Esnaf', amountKurus: 118_800, periodEnd, invoiceNo: 'YGN2027000000001' }),
    payment_overdue: paymentOverdueEmail({ ...overdue, stage: 'past_due' }),
    payment_overdue_durdu: paymentOverdueEmail({ ...overdue, stage: 'read_only' }),
    payment_overdue_aski: paymentOverdueEmail({ ...overdue, stage: 'suspended' }),
    subscription_cancel: subscriptionCancelEmail({ ...sub, cancelAt: periodEnd, immediate: false }),
    subscription_cancel_hemen: subscriptionCancelEmail({ ...sub, cancelAt: now, immediate: true }),
    data_deletion: dataDeletionEmail({ ...sub, deletionAt: new Date('2027-04-23T09:30:00Z'), canReturn: true }),
    data_deletion_kapanmis: dataDeletionEmail({ ...sub, deletionAt: new Date('2027-04-23T09:30:00Z'), canReturn: false }),
    legal_change: legalChangeEmail({ ...sub, effectiveAt: new Date('2027-01-22T21:00:00Z'), summary: 'paketinizi panelden seçip iptal edebilirsiniz' }),
  };
}
