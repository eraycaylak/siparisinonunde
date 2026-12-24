// İşletmenin sözleşme kabulleri (00 §9 "DPA kabul kaydı"; 08 §2.2, §7.4, §7.5; 14 §6.3).
// GET  /panel/legal/dpa         → işletmenin DPA durumu (yalnız owner)
// POST /panel/legal/dpa/accept  → yürürlükteki sürümü kabul: kullanım koşulları (`abonelik`) ve DPA BİRLİKTE (yalnız owner,
//                                 kişisel oturum; denetim kaydı)
// Admin işletme detayı (`adminTenantDetailSchema.dpa`) aynı durum nesnesini taşır.

import { z } from 'zod';

/** İşletmenin veri işleme sözleşmesi (DPA) durumu. */
export const dpaStatusSchema = z.object({
  /** Yürürlükteki yasal metin sürümü (`LEGAL_DOCUMENT_VERSION`). */
  currentVersion: z.string(),
  /** Yürürlükteki sürüm kabul edilmiş mi. false ise owner'a panelde kapanmayan bant gösterilir. */
  accepted: z.boolean(),
  /** Gösterilen kabulün sürümü: yürürlükteki sürümün kabulü, yoksa en son kabul; hiç kabul yoksa null. */
  acceptedVersion: z.string().nullable(),
  /** Gösterilen kabulün zamanı (ISO, UTC). */
  acceptedAt: z.string().nullable(),
  /** Kabul eden kullanıcının adı (kullanıcı silinmişse null). */
  acceptedByName: z.string().nullable(),
  /** Kabul edilen metnin içerik özeti (sha256; `scripts/check-legal.ts --ozet`). */
  textDigest: z.string().nullable(),
});
export type DpaStatus = z.infer<typeof dpaStatusSchema>;

export const panelDpaStatusResponseSchema = dpaStatusSchema.extend({
  /** Bu oturum kabul edebilir mi: owner + kişisel oturum (destek görünümü kabul edemez). */
  canAccept: z.boolean(),
  /**
   * Yeni sürüm bu işletme için henüz yürürlükte değil: duyuru bandı (tarih + özet) gösterilir, eski koşullar sürer.
   * null: yürürlükte (kabul edilmediyse kabul bandı) ya da duyurulacak değişiklik yok.
   */
  upcoming: z.object({ effectiveAt: z.string(), summary: z.string() }).nullable(),
});
export type PanelDpaStatusResponse = z.infer<typeof panelDpaStatusResponseSchema>;

/**
 * Kabul isteği. `version` ekranda gösterilen sürümdür: arada yeni sürüm yayınlandıysa 409 `legal_version_changed`
 * döner ve owner güncel metni görmeden kabul etmiş sayılmaz. İşletme kimliği GÖVDEDEN ALINMAZ, oturumdan gelir.
 */
export const dpaAcceptRequestSchema = z.object({
  version: z.string().trim().min(1).max(64),
  accept: z.literal(true),
  /**
   * Ekranda kullanım koşulları da gösterildi mi: true ise `abonelik` satırı da yazılır. Açık kalmış eski ekran göndermez;
   * görmediği belgeyi kabul etmiş sayılmaz.
   */
  acceptTerms: z.literal(true).optional(),
});
export type DpaAcceptRequest = z.infer<typeof dpaAcceptRequestSchema>;
