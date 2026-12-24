// Yasal metin değişikliğinin 30 gün önceden bildirilmesi (08 §7.5; 00 §9; kullanım koşulları "Değişiklikler").
//
// Yeni sürüm yayımlanınca saatlik iş (cron.account_emails) onu henüz kabul etmemiş her işletmeye bir bildirim satırı
// yazar ve e-posta kuyruklar. SÜRE SATIRIN YAZILDIĞI ANDAN DEĞİL, BİLDİRİMİN ULAŞTIĞI ANDAN sayılır: e-posta gittiği
// (`email_sent_at`) ya da panel bandı sahibe gösterildiği (`panel_shown_at`) an. E-posta kanalı günlerce kapalı kalabilir;
// ikisi de boşken değişiklik o işletme için yürürlüğe GİRMEZ. Yürürlük: ilan edilen gün, ama ulaşmadan en az 30 gün sonra
// (core/legal/versions legalEffectiveAt); e-posta daha sonra giderse gün ileri alınır, hiçbir zaman geri alınmaz.
// O güne kadar panelde bilgi, sonra kabul bandı görünür. Son müşterinin gördüğü metinler beklemez: müşteri siparişte zaten
// güncel metni kabul eder.

import { LEGAL_DOCUMENT_VERSION, LEGAL_VERSIONS, legalEffectiveAt, localDateString, type LegalVersion } from '@siparis/core';
import { emailMessages, legalAcceptances, legalChangeNotices, tenants, type Database } from '@siparis/db';
import { and, desc, eq, inArray, isNotNull, isNull, ne, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { enqueueEmail, type OutboxDeps } from '../account-email/index';

const DAY = 86_400_000;

/** Yürürlükteki sürüm ve sürüm listesi (en yeni en üstte). Test yeni sürüm yayınını bununla taklit eder. */
export interface LegalCalendar {
  current: string;
  versions: readonly LegalVersion[];
}
const PUBLISHED: LegalCalendar = { current: LEGAL_DOCUMENT_VERSION, versions: LEGAL_VERSIONS };

/**
 * İşletmenin kabul ettiği sürümden sonra yayımlanmış EN YENİ esaslı sürüm; yoksa null. Özet, birikmiş bütün esaslı
 * değişiklikleri söyler: araya giren sürümün bildirimi hiç ulaşmamış olabilir, yerine yenisi geçer. Üstüne esaslı olmayan
 * bir sürüm gelmesi esaslı değişikliğin 30 gününü düşürmez. Hiç kabulü olmayana "değişiyor" denmez.
 */
export function pendingLegalChange(acceptedVersion: string | null, { current, versions }: LegalCalendar = PUBLISHED): LegalVersion | null {
  const newest = versions.findIndex((v) => v.version === current);
  if (!acceptedVersion || newest < 0) return null;
  const accepted = versions.findIndex((v) => v.version === acceptedVersion);
  const material = versions.slice(newest, accepted < 0 ? undefined : accepted).filter((v) => v.material);
  return material[0] ? { ...material[0], summary: material.map((v) => v.summary).join('; ') } : null;
}

// ---------------------------------------------------------------------------
// Kuyruğa yazma

/** E-posta gitmeden kapanan satır: bu kodlarda bir gün sonra yenisi yazılır (kanal kapalıydı, adresin günlük sınırı doluydu, işletme kapanıp dönmüştü). */
const RETRY_CODES: readonly string[] = ['gave_up', 'recipient_cap', 'not_needed'];

interface DueNotice {
  tenantId: string;
  change: LegalVersion;
  /** Aynı sürüm için daha önce yazılmış ama gitmemiş e-posta var */
  again: boolean;
}

/** Duyurulacak değişikliği olup e-postası yolda ya da gitmiş olmayan işletmeler. Kapanmış, silinmiş ve demo işletme dışarıdadır. */
async function dueLegalNotices(db: Database, now: Date, calendar: LegalCalendar): Promise<DueNotice[]> {
  if (!calendar.versions.some((v) => v.material)) return [];
  const done = alias(legalAcceptances, 'done');
  const ofTenant = (la: typeof legalAcceptances | typeof done) => and(eq(la.tenantId, tenants.id), eq(la.document, 'dpa'), isNull(la.orderId));
  const rows = await db
    .selectDistinctOn([tenants.id], { tenantId: tenants.id, accepted: legalAcceptances.version })
    .from(tenants)
    .innerJoin(legalAcceptances, ofTenant(legalAcceptances))
    .where(
      and(
        ne(tenants.lifecycleStage, 'churned'),
        eq(tenants.isDemo, false),
        isNull(tenants.dataDeletedAt),
        notExists(
          db
            .select({ one: sql`1` })
            .from(done)
            .where(and(ofTenant(done), eq(done.version, calendar.current))),
        ),
      ),
    )
    .orderBy(tenants.id, desc(legalAcceptances.acceptedAt), desc(legalAcceptances.id));
  const pending = rows.flatMap((r) => {
    const change = pendingLegalChange(r.accepted, calendar);
    return change ? [{ tenantId: r.tenantId, change }] : [];
  });
  if (!pending.length) return [];
  const ids = pending.map((p) => p.tenantId);
  const emailed = await db
    .select({ tenantId: legalChangeNotices.tenantId, version: legalChangeNotices.version })
    .from(legalChangeNotices)
    .where(and(inArray(legalChangeNotices.tenantId, ids), isNotNull(legalChangeNotices.emailSentAt)));
  const mails = await db
    .select({ tenantId: emailMessages.tenantId, version: sql<string>`${emailMessages.data}->>'version'`, code: emailMessages.lastErrorCode, status: emailMessages.status, createdAt: emailMessages.createdAt })
    .from(emailMessages)
    .where(and(inArray(emailMessages.tenantId, ids), eq(emailMessages.purpose, 'legal_change')));
  return pending.flatMap(({ tenantId, change }) => {
    const same = (x: { tenantId: string | null; version: string }) => x.tenantId === tenantId && x.version === change.version;
    if (emailed.some(same)) return [];
    const mine = mails.filter(same);
    const open = mine.some(
      (m) => m.status === 'pending' || m.status === 'sent' || !RETRY_CODES.includes(m.code ?? '') || m.createdAt.getTime() > now.getTime() - DAY,
    );
    return open ? [] : [{ tenantId, change, again: mine.length > 0 }];
  });
}

/**
 * Bildirim satırını ve e-postayı işletme başına TEK transaction'da yazar: biri yazılamazsa öteki de yoktur ve sonraki tur
 * tamamlar. Bir işletmenin hatası ötekileri durdurmaz. Gönderilmemiş eski sürüm bildirimi kapanır, yerine bu geçer.
 */
export async function enqueueLegalChangeNotices({ db, log }: Pick<OutboxDeps, 'db' | 'log'>, now: Date, calendar: LegalCalendar = PUBLISHED): Promise<number> {
  let n = 0;
  for (const { tenantId, change, again } of await dueLegalNotices(db, now, calendar)) {
    const { version } = change;
    try {
      const row = await db.transaction(async (tx) => {
        await tx
          .insert(legalChangeNotices)
          .values({ tenantId, version, noticedAt: now, effectiveAt: legalEffectiveAt(change, now) })
          .onConflictDoNothing();
        await tx
          .update(emailMessages)
          .set({ status: 'skipped', lastErrorCode: 'superseded' })
          .where(
            and(
              eq(emailMessages.tenantId, tenantId),
              eq(emailMessages.purpose, 'legal_change'),
              eq(emailMessages.status, 'pending'),
              sql`${emailMessages.data}->>'version' <> ${version}`,
            ),
          );
        const key = `legal_change:${tenantId}:${version}`;
        return enqueueEmail(tx, { purpose: 'legal_change', tenantId, dedupeKey: again ? `${key}:${localDateString(now)}` : key, data: { version } }, now);
      });
      if (row) n++;
    } catch (err) {
      log.error({ err, tenantId, version }, 'yasal değişiklik bildirimi yazılamadı; sonraki turda yeniden denenir');
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Ulaşma ve yürürlük

const loadNotice = async (db: Database, tenantId: string, version: string) =>
  (await db.select().from(legalChangeNotices).where(and(eq(legalChangeNotices.tenantId, tenantId), eq(legalChangeNotices.version, version))))[0] ?? null;

/** E-postaya yazılacak yürürlük günü: söylenmiş günden önce değil, ŞU ANDAN da en az 30 gün sonra. */
export async function emailedEffectiveAt(db: Database, tenantId: string, change: LegalVersion, now: Date): Promise<Date> {
  const known = (await loadNotice(db, tenantId, change.version))?.effectiveAt.getTime() ?? 0;
  return new Date(Math.max(known, legalEffectiveAt(change, now).getTime()));
}

/** E-posta GERÇEKTEN gitti: gittiği an ve içinde yazan gün kaydedilir. Başarısız denemede çağrılmaz, tarih kaymaz. */
export async function recordNoticeEmailed(tx: Database, tenantId: string, version: string, effectiveAt: Date, now: Date): Promise<void> {
  await tx
    .insert(legalChangeNotices)
    .values({ tenantId, version, noticedAt: now, effectiveAt, emailSentAt: now })
    .onConflictDoUpdate({
      target: [legalChangeNotices.tenantId, legalChangeNotices.version],
      set: { emailSentAt: now, effectiveAt: sql`greatest(${legalChangeNotices.effectiveAt}, excluded.effective_at)` },
    });
}

/** Bant sahibe ilk kez gösterildi. Süre yalnız bildirim daha önce hiç ulaşmadıysa buradan başlar. */
async function recordNoticeShown(db: Database, tenantId: string, change: LegalVersion, now: Date): Promise<Date> {
  const { emailSentAt, panelShownAt, effectiveAt } = legalChangeNotices;
  const [row] = await db
    .insert(legalChangeNotices)
    .values({ tenantId, version: change.version, noticedAt: now, effectiveAt: legalEffectiveAt(change, now), panelShownAt: now })
    .onConflictDoUpdate({
      target: [legalChangeNotices.tenantId, legalChangeNotices.version],
      set: {
        panelShownAt: sql`coalesce(${panelShownAt}, excluded.panel_shown_at)`,
        effectiveAt: sql`case when ${emailSentAt} is null and ${panelShownAt} is null then greatest(${effectiveAt}, excluded.effective_at) else ${effectiveAt} end`,
      },
    })
    .returning({ at: effectiveAt });
  return row!.at;
}

export interface UpcomingLegalChange {
  effectiveAt: string;
  summary: string;
}

/**
 * Bu işletme için henüz yürürlüğe girmemiş değişiklik ya da null (yok ya da yürürlükte). `shown`: bant şu an işletme
 * sahibinin kendi oturumunda gösteriliyor (destek görünümü değil); ilk gösterim kaydedilir. Bildirim daha ulaşmadıysa süre
 * bugünden sayılır.
 */
export async function upcomingLegalChange(
  db: Database,
  tenantId: string,
  status: { accepted: boolean; acceptedVersion: string | null },
  { shown, now = new Date(), calendar }: { shown: boolean; now?: Date; calendar?: LegalCalendar },
): Promise<UpcomingLegalChange | null> {
  const change = status.accepted ? null : pendingLegalChange(status.acceptedVersion, calendar);
  if (!change) return null;
  const n = await loadNotice(db, tenantId, change.version);
  let effectiveAt: Date;
  if (shown && !n?.panelShownAt) effectiveAt = await recordNoticeShown(db, tenantId, change, now);
  else if (n && (n.emailSentAt || n.panelShownAt)) effectiveAt = n.effectiveAt;
  else effectiveAt = new Date(Math.max(n?.effectiveAt.getTime() ?? 0, legalEffectiveAt(change, now).getTime()));
  return effectiveAt > now ? { effectiveAt: effectiveAt.toISOString(), summary: change.summary } : null;
}
