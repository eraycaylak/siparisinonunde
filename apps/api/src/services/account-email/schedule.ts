// `cron.account_emails` (14 §12.6, §12.8): kurulum hatırlatması ve deneme süresi e-postalarını kutuya yazar.
//
// SINIRLAR (00 §12a madde 12): kurulum hatırlatması işletme başına EN ÇOK 3, aralarında en az 48 saat; ilerleyen
// işletme rahat bırakılır; yayına çıkınca, deneme bitince ya da hesap engellenince durur. Deneme e-postaları her deneme
// tarihi için birer kez. Veri silme ve yasal değişiklik bildirimleri hukuki sonuç doğurur, duraklatılamaz. Yalnız 10:00–19:59 (İstanbul). Durma koşulu gönderim anında oluşturucuda bir daha denetlenir.

import { localParts } from '@siparis/core';
import { ORDERING_BLOCKED_STAGES, TRIAL_GRACE_DAYS } from '@siparis/core/admin/lifecycle';
import { emailMessages, subscriptions, tenants, type Database } from '@siparis/db';
import { and, asc, desc, eq, gt, isNull, lte, notExists, notInArray, or, sql } from 'drizzle-orm';
import { dayKey } from '../../email/templates/common';
import { primaryOwner } from '../auth/account';
import { recordLegalChangeNotices } from '../legal/notices';
import { emailChannelState, enqueueEmail, type OutboxDeps } from './index';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** n. hatırlatma: başlangıçtan bu kadar sonra. */
export const SETUP_REMINDER_AFTER_MS = [DAY, 3 * DAY, 7 * DAY] as const;
export const SETUP_REMINDER_MIN_GAP_MS = 2 * DAY;
/** Son bu süre içinde kurulumda ilerleyen işletmeye hatırlatma gitmez (sonraki tura kalır). */
export const SETUP_PROGRESS_QUIET_MS = DAY;
/** Yalnız son 14 günde açılmış işletmeler (özellikten önceki eski kayıtlar rahatsız edilmez). */
export const SETUP_REMINDER_WINDOW_MS = 14 * DAY;
export const TRIAL_ENDING_BEFORE_MS = 3 * DAY;
const HOURS = { from: 10, to: 20 };

export interface AccountEmailsResult {
  setupReminder: number;
  trialEnding: number;
  trialEnded: number;
  dataDeletion: number;
  legalChange: number;
}

/**
 * Sıradaki hatırlatmanın numarası (1–3) ya da null. SAF: `startedAt` kayıt anı ya da karşılama e-postasının gittiği an
 * (hangisi sonraysa); böylece kanal günler sonra açılınca karşılama ile hatırlatma arka arkaya gitmez.
 */
export function dueSetupReminder(input: { startedAt: Date; sent: number; lastReminderAt: Date | null; lastProgressAt: Date | null; now: Date }): number | null {
  const now = input.now.getTime();
  const after = SETUP_REMINDER_AFTER_MS[input.sent];
  if (after === undefined || now < input.startedAt.getTime() + after) return null;
  if (input.lastReminderAt && now < input.lastReminderAt.getTime() + SETUP_REMINDER_MIN_GAP_MS) return null;
  if (input.lastProgressAt && now < input.lastProgressAt.getTime() + SETUP_PROGRESS_QUIET_MS) return null;
  return input.sent + 1;
}

/** İşletmenin kuruluma son dokunduğu an: künye, şube, saat, bölge, kategori, ürün ya da sihirbaz adımı. */
async function lastProgressAt(db: Database, tenantId: string): Promise<Date | null> {
  const [r] = (await db.execute<{ ms: string | null }>(sql`
    select extract(epoch from greatest(
      (select max(updated_at) from tenants where id = ${tenantId}),
      (select max(updated_at) from branches where tenant_id = ${tenantId}),
      (select max(created_at) from opening_hours where tenant_id = ${tenantId}),
      (select max(updated_at) from delivery_zones where tenant_id = ${tenantId}),
      (select max(updated_at) from categories where tenant_id = ${tenantId}),
      (select max(updated_at) from products where tenant_id = ${tenantId}),
      (select max(updated_at) from tenant_onboarding where tenant_id = ${tenantId})
    )) * 1000 as ms`)) as unknown as { ms: string | null }[];
  return r?.ms ? new Date(Number(r.ms)) : null;
}

/** Kanal kapalıyken hatırlatma üretilmez: 24 saatte bayatlar, üç hakkı boşa harcardı. Bekleyen satır yoksa yoklama olsun diye üretilir. */
async function channelClosedAndProbed(deps: OutboxDeps): Promise<boolean> {
  if ((await emailChannelState(deps.db, deps.config)) !== 'not_ready') return false;
  const [waiting] = await deps.db.select({ id: emailMessages.id }).from(emailMessages).where(eq(emailMessages.status, 'pending')).limit(1);
  return waiting !== undefined;
}

async function enqueueSetupReminders(deps: OutboxDeps, now: Date): Promise<number> {
  const { db } = deps;
  if (await channelClosedAndProbed(deps)) return 0;
  const candidates = await db
    .select({ id: tenants.id, createdAt: tenants.createdAt })
    .from(tenants)
    .where(
      and(
        isNull(tenants.webLiveAt),
        eq(tenants.isDemo, false),
        notInArray(tenants.lifecycleStage, [...ORDERING_BLOCKED_STAGES]),
        or(isNull(tenants.trialEndsAt), gt(tenants.trialEndsAt, now)),
        gt(tenants.createdAt, new Date(now.getTime() - SETUP_REMINDER_WINDOW_MS)),
        lte(tenants.createdAt, new Date(now.getTime() - SETUP_REMINDER_AFTER_MS[0])),
      ),
    )
    .orderBy(asc(tenants.createdAt));
  let n = 0;
  for (const t of candidates) {
    const owner = await primaryOwner(db, t.id);
    if (!owner) continue;
    const [welcome] = await db
      .select({ status: emailMessages.status, sentAt: emailMessages.sentAt })
      .from(emailMessages)
      .where(and(eq(emailMessages.userId, owner.id), eq(emailMessages.purpose, 'account_welcome')))
      .orderBy(asc(emailMessages.createdAt))
      .limit(1);
    // Karşılama hâlâ yolda: hatırlatma ondan önce gitmesin
    if (welcome?.status === 'pending') continue;
    const reminders = await db
      .select({ at: emailMessages.createdAt })
      .from(emailMessages)
      .where(and(eq(emailMessages.tenantId, t.id), eq(emailMessages.purpose, 'setup_reminder')))
      .orderBy(desc(emailMessages.createdAt));
    const step = dueSetupReminder({
      startedAt: welcome?.sentAt && welcome.sentAt > t.createdAt ? welcome.sentAt : t.createdAt,
      sent: reminders.length,
      lastReminderAt: reminders[0]?.at ?? null,
      lastProgressAt: await lastProgressAt(db, t.id),
      now,
    });
    // 2. ve 3. hatırlatma yalnız doğrulanmış adrese: yanlış yazılmış adresteki yabancı bir kez rahatsız edilir
    if (step === null || (step > 1 && !owner.emailVerifiedAt)) continue;
    if (await enqueueEmail(db, { purpose: 'setup_reminder', tenantId: t.id, dedupeKey: `setup:${t.id}:${step}`, data: { step } }, now)) n++;
  }
  return n;
}

async function enqueueTrialEmails(db: Database, now: Date): Promise<Pick<AccountEmailsResult, 'trialEnding' | 'trialEnded'>> {
  const rows = await db
    .select({ id: tenants.id, trialEndsAt: tenants.trialEndsAt })
    .from(tenants)
    .where(
      and(
        eq(tenants.lifecycleStage, 'trial'),
        eq(tenants.isDemo, false),
        lte(tenants.trialEndsAt, new Date(now.getTime() + TRIAL_ENDING_BEFORE_MS)),
        // Uyarı bandı çoktan dolmuşsa `trial_paused` konuşur (+1 gün: durduran iş günde bir koşar)
        gt(tenants.trialEndsAt, new Date(now.getTime() - (TRIAL_GRACE_DAYS + 1) * DAY)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(subscriptions)
            .where(and(eq(subscriptions.tenantId, tenants.id), eq(subscriptions.status, 'active'))),
        ),
      ),
    );
  const out = { trialEnding: 0, trialEnded: 0 };
  for (const { id, trialEndsAt } of rows) {
    if (!trialEndsAt) continue;
    const ended = trialEndsAt <= now;
    const purpose = ended ? 'trial_ended' : 'trial_ending';
    const row = await enqueueEmail(db, { purpose, tenantId: id, dedupeKey: `${purpose}:${id}:${dayKey(trialEndsAt)}`, data: { trialEndsAt: trialEndsAt.toISOString() } }, now);
    if (row) out[ended ? 'trialEnded' : 'trialEnding']++;
  }
  return out;
}

/** Silmeden bu kadar gün kala birer bildirim. İlki silme işinin önkoşuludur (services/admin/offboarding.ts). */
export const DELETION_NOTICE_DAYS = [30, 7] as const;

/** Ayrılan işletmenin verisi silinmeden 30 ve 7 gün önce. Tarih ertelenirse yeni tarih için yeniden yazılır. */
async function enqueueDeletionNotices(db: Database, now: Date): Promise<number> {
  const rows = await db
    .select({ id: tenants.id, at: tenants.dataDeletionAt })
    .from(tenants)
    .where(and(isNull(tenants.dataDeletedAt), eq(tenants.isDemo, false), lte(tenants.dataDeletionAt, new Date(now.getTime() + DELETION_NOTICE_DAYS[0] * DAY))));
  let n = 0;
  for (const { id, at } of rows) {
    if (!at) continue;
    const left = at.getTime() - now.getTime();
    for (const days of DELETION_NOTICE_DAYS) {
      // Son bildirim yalnız silme hâlâ öndeyken; ilki gecikse de yazılır, silme onu bekler
      if (left > days * DAY || (days !== DELETION_NOTICE_DAYS[0] && left <= 0)) continue;
      const key = `data_deletion:${id}:${dayKey(at)}:${days}`;
      if (await enqueueEmail(db, { purpose: 'data_deletion', tenantId: id, dedupeKey: key, data: { deletionAt: at.toISOString(), days } }, now)) n++;
    }
  }
  return n;
}

/** Yasal metnin esaslı değişikliği: yeni sürümü kabul etmemiş her işletmeye bir kez (services/legal/notices.ts). */
async function enqueueLegalChangeNotices(db: Database, now: Date): Promise<number> {
  let n = 0;
  for (const { tenantId, version } of await recordLegalChangeNotices(db, now)) {
    if (await enqueueEmail(db, { purpose: 'legal_change', tenantId, dedupeKey: `legal_change:${tenantId}:${version}`, data: { version } }, now)) n++;
  }
  return n;
}

/** Saatlik tur; gece ve sabah erken hiçbir şey üretmez. */
export async function runAccountEmails(deps: OutboxDeps, now: Date = new Date()): Promise<AccountEmailsResult> {
  const { hour } = localParts(now);
  if (hour < HOURS.from || hour >= HOURS.to) return { setupReminder: 0, trialEnding: 0, trialEnded: 0, dataDeletion: 0, legalChange: 0 };
  const trial = await enqueueTrialEmails(deps.db, now);
  const dataDeletion = await enqueueDeletionNotices(deps.db, now);
  const legalChange = await enqueueLegalChangeNotices(deps.db, now);
  return { setupReminder: await enqueueSetupReminders(deps, now), ...trial, dataDeletion, legalChange };
}
