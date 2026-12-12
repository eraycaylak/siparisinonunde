-- Veri işleme sözleşmesi (DPA) kabul kaydı (00 §9 "DPA kabul kaydı"; 08 §2.2, §7.4, §7.5; 14 §4).
-- Drizzle karşılığı: schema/platform.ts (legalAcceptances). Numara: son migration'dan sonraki (0905 → 0906).
--
-- NEDEN: LEGAL_DOCUMENTS'a 'dpa' eklenmişti ama 0000'daki `legal_acceptances_document_ck` kısıtı eski dört değerde
-- kalmıştı; kayıt akışı DPA kabulünü yazamıyordu (yazsaydı insert 23514 ile düşerdi). Kısıt şemayla birebir olur.
-- Kabul edilen metnin içerik özeti (sha256) artık kabul satırına yazılır (`text_digest`); önceki satırlarda boştur.
-- Not: `legal_acceptances` küresel tablo istisnasıdır (tenant_id nullable: son müşteri kabulü siparişe bağlanır);
-- işletme kabullerinde tenant_id her zaman doludur ve uygulama katmanı oturumun tenant'ından yazar.
ALTER TABLE "legal_acceptances" DROP CONSTRAINT IF EXISTS "legal_acceptances_document_ck";
--> statement-breakpoint
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_document_ck" CHECK ("legal_acceptances"."document" in ('abonelik', 'kvkk_aydinlatma', 'mesafeli_satis', 'on_bilgilendirme', 'dpa'));
--> statement-breakpoint
ALTER TABLE "legal_acceptances" ADD COLUMN IF NOT EXISTS "text_digest" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "legal_acceptances_tenant_document_idx" ON "legal_acceptances" USING btree ("tenant_id","document","accepted_at");
