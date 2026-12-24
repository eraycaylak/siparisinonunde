// Şablonların örnek verisi: testler (email-templates.test.ts) ve önizleme (scripts/email-preview.ts) kullanır. Kişi ve
// işletme kurgusaldır; bağlantıdaki belirteç sahtedir.

import type { TemplateLink } from '../src/email/templates/account';
import { passwordChangedEmail, passwordResetEmail, verifyEmail, welcomeEmail } from '../src/email/templates/account';
import type { EmailContent } from '../src/email/templates/layout';
import { setupReminderEmail, storePublishedEmail } from '../src/email/templates/setup';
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
  const trial = { name, business, supportEmail, trialEndsAt, stopsAt: new Date('2027-01-11T01:00:00Z'), published: true };
  return {
    account_welcome: welcomeEmail({ ...account, business, link: link('set_password', 72), trialEndsAt, now }),
    account_welcome_parola_var: welcomeEmail({ ...account, business, link: link('verify_email', 168), trialEndsAt, now }),
    email_verify: verifyEmail({ ...account, link: link('verify_email', 168) }),
    password_reset: passwordResetEmail({ ...account, link: link('reset_password', 1) }),
    password_changed: passwordChangedEmail({ baseUrl, name, supportEmail, changedAt: now, via: 'reset', sessionsClosed: true }),
    setup_reminder: setupReminderEmail({
      baseUrl,
      name,
      business,
      remaining: [
        { code: 'business_info', missing: ['KEP adresi', 'Meslek odası'] },
        { code: 'zones', missing: ['En az 1 teslimat bölgesi (ya da paket servisi kapatın)'] },
        { code: 'approval', missing: [] },
      ],
      trialEndsAt,
    }),
    setup_reminder_onay: setupReminderEmail({ baseUrl, name, business, remaining: [{ code: 'approval', missing: [] }], trialEndsAt }),
    store_published: storePublishedEmail({ baseUrl, name, business, storeUrl: `${baseUrl}/s/bozok-pide`, qrUrl: `${baseUrl}/q/BOZOK`, autoCancelMinutes: 15, trialEndsAt }),
    trial_ending: trialEndingEmail(trial),
    trial_ending_yayinda_degil: trialEndingEmail({ ...trial, published: false }),
    trial_ended: trialEndedEmail(trial),
    trial_paused: trialPausedEmail(trial),
  };
}
