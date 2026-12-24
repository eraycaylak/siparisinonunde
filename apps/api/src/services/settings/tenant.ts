// İşletme bilgileri ve künye (04 §7.2, P-26): GET/PATCH /panel/tenant.

import { isValidSlug, normalizePhone, RESERVED_SLUGS, SLUG_PATTERN, type TenantRole } from '@siparis/core';
import type { TenantPatch, TenantSettings } from '@siparis/core/settings/contracts';
import { IMPRINT_FIELD_LABELS, tenantImprintMissing } from '@siparis/core/settings/imprint';
import { branches, tenants, type Database } from '@siparis/db';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors';
import { isoOrNull, isUniqueViolation, validationError } from './common';

export type TenantRow = typeof tenants.$inferSelect;

/**
 * Künye (6563 m.3; 08 §4.7; 00 §9 "İşletme künyesi") eksik ZORUNLU alanları: vitrinin yayına açılması (Kapı 1) için
 * gerekli. Kural tek yerde, `@siparis/core/settings/imprint` → `tenantImprintMissing` (panel ve vitrin aynısını kullanır).
 */
export function imprintMissing(t: TenantImprintRow, branchAddress?: string | null): string[] {
  return tenantImprintMissing(
    {
      legalEntityKind: t.legalEntityKind ?? null,
      legalName: t.legalName ?? null,
      taxNo: t.taxNo ?? null,
      phone: t.phone ?? null,
      email: t.email ?? null,
      address: t.address ?? null,
      mersisNo: t.mersisNo ?? null,
      professionalChamber: t.professionalChamber ?? null,
    },
    branchAddress,
  );
}

/** Künye etiketinden form alanı (unvan etiketi işletme türüne göre değişir, alan aynıdır). */
const IMPRINT_LABEL_FIELD = new Map<string, string>(
  Object.entries(IMPRINT_FIELD_LABELS).map(([key, label]) => [label, key === 'merchantName' || key === 'tradesmanName' ? 'legalName' : key]),
);

/**
 * Vitrin YAYINDAYKEN zorunlu künye alanı boşaltılamaz: müşteri satıcı kimliği olmayan ön bilgilendirme ve sözleşme
 * onaylardı (6563 m.3, Mesafeli Sözleşmeler Yön. m.5). Yalnız bu düzenlemeyle DOĞAN eksik engellenir; eskiden eksik olan
 * alan diğer düzenlemeleri durdurmaz. KEP yalnız uyarıdır (`tenantImprintWarnings`), bu denetime girmez.
 */
export function assertImprintStaysComplete(
  before: { tenant: TenantRow; branchAddress: string | null },
  after: { tenant: TenantRow; branchAddress: string | null },
  addressPath = 'address',
): void {
  if (!before.tenant.webLiveAt) return;
  const fields = (x: typeof before) => new Set(imprintMissing(x.tenant, x.branchAddress).map((l) => IMPRINT_LABEL_FIELD.get(l) ?? l));
  const had = fields(before);
  const issues = [...fields(after)]
    .filter((f) => !had.has(f))
    .map((f) => ({ path: f === 'address' ? addressPath : f, message: 'Sipariş sayfanız yayındayken bu alan boş bırakılamaz.' }));
  if (issues.length) throw new AppError(422, 'imprint_required', issues[0]!.message, { issues });
}

/** Künyede adres yerine geçen varsayılan şube adresi. */
export async function defaultBranchAddress(db: Database, tenantId: string): Promise<string | null> {
  const [b] = await db
    .select({ addressLine: branches.addressLine })
    .from(branches)
    .where(eq(branches.tenantId, tenantId))
    .orderBy(desc(branches.isDefault), asc(branches.createdAt))
    .limit(1);
  return b?.addressLine ?? null;
}

export type TenantImprintRow = Pick<
  TenantRow,
  'legalEntityKind' | 'legalName' | 'taxNo' | 'phone' | 'email' | 'address' | 'mersisNo' | 'professionalChamber'
>;

export function toTenantSettings(t: TenantRow, branchAddress?: string | null): TenantSettings {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    legalName: t.legalName ?? null,
    taxNo: t.taxNo ?? null,
    taxOffice: t.taxOffice ?? null,
    phone: t.phone ?? null,
    email: t.email ?? null,
    address: t.address ?? null,
    legalEntityKind: t.legalEntityKind ?? null,
    mersisNo: t.mersisNo ?? null,
    kepAddress: t.kepAddress ?? null,
    professionalChamber: t.professionalChamber ?? null,
    codeOfConductUrl: t.codeOfConductUrl ?? null,
    etbisVerificationId: t.etbisVerificationId ?? null,
    foodRegistrationNo: t.foodRegistrationNo ?? null,
    brandColor: t.brandColor ?? null,
    logoUrl: t.logoUrl ?? null,
    coverUrl: t.coverUrl ?? null,
    marketplaceCommissionBp: t.marketplaceCommissionBp,
    lifecycleStage: t.lifecycleStage,
    planCode: t.planCode,
    trialEndsAt: isoOrNull(t.trialEndsAt),
    liveAt: isoOrNull(t.liveAt),
    webLiveAt: isoOrNull(t.webLiveAt),
    orderingEnabled: t.orderingEnabled,
    imprintMissing: imprintMissing(t, branchAddress),
  };
}

export async function loadTenant(db: Database, tenantId: string): Promise<TenantRow> {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t) throw notFound('İşletme bulunamadı.');
  return t;
}

/** Slug kuralı: biçim + ayrılmış adlar (core). Hata metni Türkçe. */
export function slugProblem(slug: string): string | null {
  if (!SLUG_PATTERN.test(slug)) return 'Adres yalnız küçük harf, rakam ve tire içerebilir (3–40 karakter, tire ile başlayamaz/bitemez).';
  if (RESERVED_SLUGS.has(slug) || !isValidSlug(slug)) return 'Bu adres ayrılmış, başka bir adres seçin.';
  return null;
}

export interface TenantPatchResult {
  row: TenantRow;
  changed: Record<string, { from: unknown; to: unknown }>;
}

/** PATCH /panel/tenant — değişen alanları yazar (çağıran transaction'ında) ve farkı döner. */
export async function patchTenant(tx: Database, tenantId: string, role: TenantRole, body: TenantPatch): Promise<TenantPatchResult> {
  const [current] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
  if (!current) throw notFound('İşletme bulunamadı.');
  const patch: Partial<typeof tenants.$inferInsert> = {};

  if (body.name !== undefined) patch.name = body.name;
  if (body.phone !== undefined) {
    if (body.phone === null || body.phone === '') patch.phone = null;
    else {
      const p = normalizePhone(body.phone);
      if (!p) throw validationError('Geçerli bir telefon numarası girin.', 'phone');
      patch.phone = p;
    }
  }
  if (body.email !== undefined) patch.email = body.email ? body.email.toLowerCase() : null;
  if (body.legalName !== undefined) patch.legalName = body.legalName;
  if (body.taxNo !== undefined) patch.taxNo = body.taxNo;
  if (body.taxOffice !== undefined) patch.taxOffice = body.taxOffice;
  if (body.address !== undefined) patch.address = body.address;
  // Künye (0907): biçimler Zod'da doğrulandı (MERSİS 16 hane, KEP …kep.tr, ETBİS yalnız kimlik)
  if (body.legalEntityKind !== undefined) patch.legalEntityKind = body.legalEntityKind;
  if (body.mersisNo !== undefined) patch.mersisNo = body.mersisNo;
  if (body.kepAddress !== undefined) patch.kepAddress = body.kepAddress;
  if (body.professionalChamber !== undefined) patch.professionalChamber = body.professionalChamber;
  if (body.codeOfConductUrl !== undefined) patch.codeOfConductUrl = body.codeOfConductUrl;
  if (body.etbisVerificationId !== undefined) patch.etbisVerificationId = body.etbisVerificationId;
  if (body.foodRegistrationNo !== undefined) patch.foodRegistrationNo = body.foodRegistrationNo;
  if (body.brandColor !== undefined) patch.brandColor = body.brandColor ? body.brandColor.toUpperCase() : null;
  if (body.logoUrl !== undefined) patch.logoUrl = body.logoUrl;
  if (body.coverUrl !== undefined) patch.coverUrl = body.coverUrl;
  if (body.marketplaceCommissionBp !== undefined) patch.marketplaceCommissionBp = body.marketplaceCommissionBp;

  if (body.slug !== undefined && body.slug !== current.slug) {
    if (role !== 'owner') throw forbidden('Mağaza adresini yalnız işletme sahibi değiştirebilir.');
    const problem = slugProblem(body.slug);
    if (problem) throw validationError(problem, 'slug');
    const [hit] = await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.slug, body.slug), ne(tenants.id, tenantId)));
    if (hit) throw conflict('slug_taken', 'Bu adres başka bir işletme tarafından kullanılıyor.', { issues: [{ path: 'slug', message: 'Bu adres kullanılıyor.' }] });
    patch.slug = body.slug;
  }

  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, v] of Object.entries(patch)) {
    const before = (current as Record<string, unknown>)[k];
    if (before !== v) changed[k] = { from: before ?? null, to: v ?? null };
  }
  if (Object.keys(changed).length === 0) return { row: current, changed };
  if (current.webLiveAt) {
    const branchAddress = await defaultBranchAddress(tx, tenantId);
    assertImprintStaysComplete({ tenant: current, branchAddress }, { tenant: { ...current, ...patch } as TenantRow, branchAddress });
  }

  try {
    const [row] = await tx
      .update(tenants)
      .set({ ...patch, version: current.version + 1 })
      .where(eq(tenants.id, tenantId))
      .returning();
    return { row: row!, changed };
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('slug_taken', 'Bu adres başka bir işletme tarafından kullanılıyor.');
    throw err;
  }
}
