-- İş günü sınırı, "Yoğunum" bitişi, ürün alerjen bildirimi ve seçenek satış kısıtı. Drizzle: schema/platform.ts, schema/menu.ts.
-- Yalnız EKLEME: eski sürüm bu kolonları hiç okumaz, yayın geri alınırsa davranışı değişmez.
--
-- business_day_cutoff: gün sonu kasası bu saatte kapanır (04 §11.1; 07 §1). 01.30'daki sipariş ÖNCEKİ iş gününe yazılır.
ALTER TABLE "branches" ADD COLUMN IF NOT EXISTS "business_day_cutoff" text DEFAULT '05:00' NOT NULL;
--> statement-breakpoint
ALTER TABLE "branches" DROP CONSTRAINT IF EXISTS "branches_business_day_cutoff_ck";
--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_business_day_cutoff_ck" CHECK ("branches"."business_day_cutoff" ~ '^(0[0-9]|1[0-2]):[0-5][0-9]$');
--> statement-breakpoint
-- busy_until: "Yoğunum" bu ana kadar sürer (04 §4.10). Açık kalmış eski kayıtların bitişini bir dakika içinde
-- cron.branch_pause_end yazar (o günün kapanışı); burada kullanıcı verisi değiştirilmez.
ALTER TABLE "branches" ADD COLUMN IF NOT EXISTS "busy_until" timestamp with time zone;
--> statement-breakpoint
-- allergens: null = işletme bildirmedi, {} = "alerjen içermez" beyanı. İkisi ekranda ASLA aynı yazılmaz (03 §3.4).
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "allergens" text[];
--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_allergens_ck";
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_allergens_ck" CHECK ("products"."allergens" is null or "products"."allergens" <@ array['gluten', 'crustaceans', 'egg', 'fish', 'peanut', 'soy', 'milk', 'tree_nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs']::text[]);
--> statement-breakpoint
-- wa_restricted (seçenek): alkol/tütün seçeneği ("İçecek: Efes Pilsen") vitrinde gösterilmez, siparişe giremez (00 §6.10).
ALTER TABLE "options" ADD COLUMN IF NOT EXISTS "wa_restricted" boolean DEFAULT false NOT NULL;
