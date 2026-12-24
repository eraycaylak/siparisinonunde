-- Giriş bağlantısıyla kabul edilen davette kuryenin BU işletmedeki son girişi (00 §4). Drizzle: schema/platform.ts (memberships).
-- Hesabın genel son girişi (`users.last_login_at`) başka işletmedeki hareketi de gösterir; o işletmeye gösterilmez. Bu kolon
-- olmadan teslimat yapan kurye "Henüz giriş yapmadı" görünüyordu. Yalnız EKLEME.
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "link_login_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "memberships" m
   SET "link_login_at" = l.at
  FROM (SELECT tenant_id, user_id, max(used_at) AS at FROM "courier_login_links" WHERE used_at IS NOT NULL GROUP BY 1, 2) l
 WHERE l.tenant_id = m.tenant_id AND l.user_id = m.user_id AND m.role = 'courier' AND m.link_login_at IS NULL;
