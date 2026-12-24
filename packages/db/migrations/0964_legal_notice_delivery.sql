-- Yasal değişiklik bildiriminin gerçekten ulaştığı an (00 §9 madde 7; 08 §7.5): e-postanın gittiği ve panel bandının sahibe ilk
-- gösterildiği an. İkisi de boşken 30 günlük süre başlamamıştır. Drizzle: schema/subscription-ext.ts.
-- Yalnız EKLEME: eski sürüm bu kolonları okumaz ve yazmaz; effective_at'i bugünkü gibi kullanmayı sürdürür.
ALTER TABLE "legal_change_notices" ADD COLUMN IF NOT EXISTS "email_sent_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "legal_change_notices" ADD COLUMN IF NOT EXISTS "panel_shown_at" timestamp with time zone;
--> statement-breakpoint
-- Daha önce gitmiş e-postalar sayılır; yürürlük günü yalnız ileri alınır
UPDATE "legal_change_notices" n
   SET "email_sent_at" = m."sent_at", "effective_at" = greatest(n."effective_at", m."sent_at" + interval '30 days')
  FROM "email_messages" m
 WHERE n."email_sent_at" IS NULL AND m."tenant_id" = n."tenant_id" AND m."purpose" = 'legal_change' AND m."status" = 'sent'
   AND m."sent_at" IS NOT NULL AND m."data"->>'version' = n."version";
