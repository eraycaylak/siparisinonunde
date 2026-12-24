// Yasal metin değişikliğinin 30 gün önceden bildirilmesi (08 §7.5; 00 §9; kullanım koşulları "Değişiklikler").
//
// Yeni sürüm yayımlanınca saatlik iş (cron.account_emails) onu henüz kabul etmemiş her işletmeye bir bildirim satırı
// yazar ve e-posta kuyruklar. İşletme için yürürlük: ilan edilen gün, ama BİLDİRİMDEN en az 30 gün sonra
// (core/legal/versions legalEffectiveAt). O güne kadar panelde bilgi, sonra kabul bandı görünür. Son müşterinin gördüğü
// metinler beklemez: müşteri siparişte zaten güncel metni kabul eder.

import { LEGAL_DOCUMENT_VERSION, findLegalVersion, legalEffectiveAt } from '@siparis/core';
import { legalAcceptances, legalChangeNotices, tenants, type Database } from '@siparis/db';
import { and, eq, exists, isNull, ne, notExists, sql } from 'drizzle-orm';

const tenantAccepted = (db: Database, version: string, same: boolean) =>
  db
    .select({ one: sql`1` })
    .from(legalAcceptances)
    .where(
      and(
        eq(legalAcceptances.tenantId, tenants.id),
        eq(legalAcceptances.document, 'dpa'),
        isNull(legalAcceptances.orderId),
        same ? eq(legalAcceptances.version, version) : ne(legalAcceptances.version, version),
      ),
    );

/**
 * Bildirim satırlarını yazar ve YENİ yazılanları döner. Yalnız daha önceki bir sürümü kabul etmiş işletme: hiç kabulü
 * olmayana "değişiyor" denmez, o zaten kabul bandını görür. Kapanmış, silinmiş ve demo işletme dışarıdadır.
 */
export async function recordLegalChangeNotices(db: Database, now: Date, current: string = LEGAL_DOCUMENT_VERSION): Promise<{ tenantId: string; version: string }[]> {
  const v = findLegalVersion(current);
  if (!v?.material) return [];
  const due = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(
      and(
        ne(tenants.lifecycleStage, 'churned'),
        eq(tenants.isDemo, false),
        isNull(tenants.dataDeletedAt),
        exists(tenantAccepted(db, v.version, false)),
        notExists(tenantAccepted(db, v.version, true)),
        notExists(
          db
            .select({ one: sql`1` })
            .from(legalChangeNotices)
            .where(and(eq(legalChangeNotices.tenantId, tenants.id), eq(legalChangeNotices.version, v.version))),
        ),
      ),
    );
  if (!due.length) return [];
  return db
    .insert(legalChangeNotices)
    .values(due.map((t) => ({ tenantId: t.id, version: v.version, noticedAt: now, effectiveAt: legalEffectiveAt(v, now) })))
    .onConflictDoNothing()
    .returning({ tenantId: legalChangeNotices.tenantId, version: legalChangeNotices.version });
}

export interface UpcomingLegalChange {
  effectiveAt: string;
  summary: string;
}

/**
 * Bu işletme için henüz yürürlüğe girmemiş değişiklik ya da null (bildirim yok, yürürlükte ya da esaslı değil).
 * Bildirim satırı henüz yazılmadıysa (yayından sonraki ilk saat) süre bugünden sayılır.
 */
export async function upcomingLegalChange(
  db: Database,
  tenantId: string,
  status: { accepted: boolean; acceptedVersion: string | null; currentVersion: string },
  now: Date = new Date(),
): Promise<UpcomingLegalChange | null> {
  const v = findLegalVersion(status.currentVersion);
  if (status.accepted || !status.acceptedVersion || !v?.material) return null;
  const [n] = await db
    .select({ at: legalChangeNotices.effectiveAt })
    .from(legalChangeNotices)
    .where(and(eq(legalChangeNotices.tenantId, tenantId), eq(legalChangeNotices.version, v.version)));
  const effectiveAt = n?.at ?? legalEffectiveAt(v, now);
  return effectiveAt > now ? { effectiveAt: effectiveAt.toISOString(), summary: v.summary } : null;
}
