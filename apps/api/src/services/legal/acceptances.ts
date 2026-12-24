// İşletmenin sözleşme kabulleri (00 §9 "DPA kabul kaydı"; 08 §2.2, §7.4, §7.5; 14 §6.3).
//
// Kayıt akışı (`POST /auth/signup`) kullanım koşulları/abonelik (`abonelik`) ve veri işleme sözleşmesi (`dpa`) için
// AYRI onay kutularından iki ayrı satır yazar; aydınlatma metni "okundu" kaydıdır (`kvkk_aydinlatma`). Her satır
// işletme + kabul eden kullanıcı + sürüm + içerik özeti + zaman + IP + tarayıcı taşır.
//
// Mevcut işletmeler ve yeni sürüm: işletmenin YÜRÜRLÜKTEKİ sürüm için `dpa` satırı yoksa owner'a panelde kapanmayan
// bant gösterilir ve `POST /panel/legal/dpa/accept` ile kabul edilir. Sürüm değişince (LEGAL_DOCUMENT_VERSION) eski
// kabul yürürlükteki sürümü karşılamaz, bant geri gelir. Esaslı değişiklik 30 gün önceden duyurulur (notices.ts).
// Bant kullanım koşullarını da gösterir: `alsoTerms` ile aynı kabul iki ayrı satır (`abonelik` + `dpa`) yazar.
//
// Kişisel veri: IP ve tarayıcı yalnız kabul satırına (kanıt) ve denetim kaydına yazılır; loga yazılmaz, panel ve admin
// yanıtlarında gösterilmez. İşletme kabullerinin IP'si sözleşme kanıtıdır, son müşteri kabullerindeki gibi 1 yılda
// boşaltılmaz (08 §2.8 satır 10; `retention.access_logs.legal_acceptances` yalnız sipariş kabullerine dokunur).

import { LEGAL_DOCUMENT_VERSION, type DpaStatus, type LegalDocument } from '@siparis/core';
import { legalAcceptances, users, type Database } from '@siparis/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { audit } from '../../lib/audit';
import { legalTextDigest } from '../orders/legal-gate';

/** Tarayıcı bilgisinin kabul satırında tutulan en fazla uzunluğu (sipariş kabulleriyle aynı). */
const USER_AGENT_MAX = 300;

export interface AcceptanceContext {
  tenantId: string;
  userId: string;
  ip: string | null;
  userAgent: string | null;
  /** Verilmezse yürürlükteki sürüm. */
  version?: string;
}

/** İşletme adına belge kabul satırları: her belge ayrı satır, sürüm + içerik özetiyle. */
export async function recordTenantAcceptances(tx: Database, ctx: AcceptanceContext, documents: readonly LegalDocument[]): Promise<void> {
  if (!documents.length) return;
  const version = ctx.version ?? LEGAL_DOCUMENT_VERSION;
  const textDigest = legalTextDigest(version);
  await tx.insert(legalAcceptances).values(
    documents.map((document) => ({
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      document,
      version,
      textDigest,
      ip: ctx.ip,
      userAgent: ctx.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
    })),
  );
}

/**
 * İşletmenin DPA durumu. Yalnız bu işletmenin (`tenant_id`) ve siparişe bağlı olmayan satırları okunur.
 * `currentVersion` testlerde yeni sürüm yayınını taklit etmek içindir; üretimde yürürlükteki sürümdür.
 */
export async function loadDpaStatus(db: Database, tenantId: string, currentVersion: string = LEGAL_DOCUMENT_VERSION): Promise<DpaStatus> {
  const rows = await db
    .select({
      version: legalAcceptances.version,
      acceptedAt: legalAcceptances.acceptedAt,
      textDigest: legalAcceptances.textDigest,
      acceptedByName: users.name,
    })
    .from(legalAcceptances)
    .leftJoin(users, eq(users.id, legalAcceptances.userId))
    .where(and(eq(legalAcceptances.tenantId, tenantId), eq(legalAcceptances.document, 'dpa'), isNull(legalAcceptances.orderId)))
    .orderBy(desc(legalAcceptances.acceptedAt), desc(legalAcceptances.id))
    .limit(50);
  const current = rows.find((r) => r.version === currentVersion);
  const shown = current ?? rows[0];
  return {
    currentVersion,
    accepted: Boolean(current),
    acceptedVersion: shown?.version ?? null,
    acceptedAt: shown ? shown.acceptedAt.toISOString() : null,
    acceptedByName: shown?.acceptedByName ?? null,
    textDigest: shown?.textDigest ?? null,
  };
}

export interface AcceptDpaResult {
  status: DpaStatus;
  /** false: yürürlükteki sürüm zaten kabul edilmişti, yeni satır yazılmadı. */
  created: boolean;
}

/**
 * Yürürlükteki DPA sürümünü (ve `alsoTerms` ise kullanım koşullarını) işletme adına kabul eder (owner). Tek transaction:
 * kabul satırları + denetim kaydı. Zaten kabul edilmişse yeni satır yazılmaz (idempotent). Yetki ve sürüm denetimi çağıran rotadadır.
 */
export async function acceptDpa(db: Database, ctx: AcceptanceContext & { impersonatorUserId?: string | null; alsoTerms?: boolean }): Promise<AcceptDpaResult> {
  const version = ctx.version ?? LEGAL_DOCUMENT_VERSION;
  const created = await db.transaction(async (tx) => {
    // Aynı işletmede eşzamanlı iki kabul tek satır yazsın: işletme başına danışma kilidi (transaction sonunda bırakılır)
    await tx.execute(sqlLock(ctx.tenantId));
    const before = await loadDpaStatus(tx, ctx.tenantId, version);
    const missing: LegalDocument[] = before.accepted ? [] : ['dpa'];
    if (ctx.alsoTerms && !(await tenantAcceptedDocument(tx, ctx.tenantId, 'abonelik', version))) missing.unshift('abonelik');
    if (!missing.length) return false;
    await recordTenantAcceptances(tx, { ...ctx, version }, missing);
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      impersonatorUserId: ctx.impersonatorUserId ?? null,
      action: 'legal.dpa_accept',
      entityType: 'tenant',
      entityId: ctx.tenantId,
      data: { document: 'dpa', documents: missing, version, textDigest: legalTextDigest(version), previousVersion: before.acceptedVersion },
      ip: ctx.ip,
    });
    return true;
  });
  return { status: await loadDpaStatus(db, ctx.tenantId, version), created };
}

async function tenantAcceptedDocument(db: Database, tenantId: string, document: LegalDocument, version: string): Promise<boolean> {
  const [r] = await db
    .select({ id: legalAcceptances.id })
    .from(legalAcceptances)
    .where(
      and(eq(legalAcceptances.tenantId, tenantId), eq(legalAcceptances.document, document), eq(legalAcceptances.version, version), isNull(legalAcceptances.orderId)),
    )
    .limit(1);
  return Boolean(r);
}

/** İşletme başına DPA kabul kilidi (transaction sonunda bırakılır). */
function sqlLock(tenantId: string) {
  return sql`select pg_advisory_xact_lock(hashtextextended(${`legal_dpa:${tenantId}`}, 0))`;
}
