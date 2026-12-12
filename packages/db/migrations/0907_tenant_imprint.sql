-- İşletme (satıcı) künyesi ve ETBİS doğrulaması (00 §9 "İşletme künyesi"; 08 §4.3, §4.7; 14 §4).
-- Drizzle karşılığı: schema/platform.ts (tenants). Numara: son migration'dan sonraki (0906 → 0907).
--
-- NEDEN: "yalnız yazılım" modelinde satıcı işletmedir (00 §12a madde 11); vitrin künyesi 6563 m.3 ve Yönetmelik m.5
-- gereği tacir/esnaf ayrımıyla MERSİS, KEP ve meslek odası taşımalıydı, `tenants`'ta bu kolonlar yoktu. Biçim
-- kuralları uygulama katmanında Zod ile (packages/core/src/settings/imprint.ts); buradaki CHECK'ler ikinci savunma
-- hattıdır. ETBİS'ten YALNIZ doğrulama kimliği saklanır: Bakanlığın verdiği HTML parçası hiçbir kolonda tutulmaz
-- (XSS), bağlantı ve rozet vitrinde kimlikten üretilir.
-- Tenant yalıtımı: kolonlar `tenants` satırındadır; okuma/yazma oturumun tenant'ıyla (PATCH /panel/tenant) yapılır.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "legal_entity_kind" text;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "mersis_no" text;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "kep_address" text;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "professional_chamber" text;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "code_of_conduct_url" text;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "etbis_verification_id" text;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "food_registration_no" text;
--> statement-breakpoint
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "tenants_legal_entity_kind_ck";
--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_legal_entity_kind_ck" CHECK ("tenants"."legal_entity_kind" in ('merchant', 'tradesman'));
--> statement-breakpoint
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "tenants_mersis_no_ck";
--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_mersis_no_ck" CHECK ("tenants"."mersis_no" is null or "tenants"."mersis_no" ~ '^[0-9]{16}$');
--> statement-breakpoint
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "tenants_kep_address_ck";
--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_kep_address_ck" CHECK ("tenants"."kep_address" is null or "tenants"."kep_address" ~ '^[a-z0-9._%+-]+@([a-z0-9-]+[.])*kep[.]tr$');
--> statement-breakpoint
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "tenants_code_of_conduct_url_ck";
--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_code_of_conduct_url_ck" CHECK ("tenants"."code_of_conduct_url" is null or "tenants"."code_of_conduct_url" ~ '^https://[^[:space:]<>"]+$');
--> statement-breakpoint
ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "tenants_etbis_verification_id_ck";
--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_etbis_verification_id_ck" CHECK ("tenants"."etbis_verification_id" is null or "tenants"."etbis_verification_id" ~ '^[A-Za-z0-9]{6,40}$');
