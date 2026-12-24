-- İşletme sahibinin tek seferlik yayın onayı (00 §12a madde 12; 14 §12.3, §12.5). Drizzle: schema/settings-ext.ts.
-- Onay varken son eksik tamamlanınca `cron.onboarding_publish` işletmeyi kendiliğinden yayına alır.
ALTER TABLE "tenant_onboarding" ADD COLUMN IF NOT EXISTS "publish_approved_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tenant_onboarding" ADD COLUMN IF NOT EXISTS "publish_approved_by_user_id" uuid;
--> statement-breakpoint
-- Zaten yayında olan işletmede sahip "Canlıya geç"e basmıştır: aynı irade onay sayılır, ekran yeniden onay istemez.
-- YENİ yayın doğurmaz: web_live_at dolu; kalan ölçütler tamamsa yalnız live_at (Kapı 2, bilgi alanı) dolar.
INSERT INTO "tenant_onboarding" ("tenant_id", "step", "publish_approved_at")
SELECT "id", CASE WHEN "live_at" IS NULL THEN 'web_live' ELSE 'live' END, "web_live_at" FROM "tenants" WHERE "web_live_at" IS NOT NULL
ON CONFLICT ("tenant_id") DO UPDATE SET "publish_approved_at" = EXCLUDED."publish_approved_at";
