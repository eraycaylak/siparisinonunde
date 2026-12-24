-- Hesabın e-postasını kişi değil işletmesi yazdı (00 §4 "Davette kendi parolası"). Drizzle: schema/platform.ts (users).
-- Yalnız EKLEME: eski sürüm bu kolonu okumaz ve yazmaz.
--
-- Dolu olduğunda o adrese giden bağlantı kişinin kendisini KANITLAMAZ: kutu işverenin olabilir. Yazan işletme dışındaki bir
-- işletmenin daveti ancak davet de aynı adrese gönderildiyse kabul edilir. Destek ekibi kimliği doğrulayıp adresi yazınca boşalır.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_set_by_tenant_id" uuid;
--> statement-breakpoint
-- Mevcut hesaplar: denetim kaydına göre personel ekranından açılmış ve sonradan destek ekibince adresi yazılmamış olanlar.
-- Giriş etkilenmez.
UPDATE "users" u
   SET "email_set_by_tenant_id" = c.tenant_id
  FROM (
    SELECT DISTINCT ON (a.entity_id) a.entity_id, a.tenant_id
      FROM "audit_log" a
     WHERE a.entity_type = 'user' AND a.action = 'staff.create' AND a.data->>'existingUser' = 'false' AND a.tenant_id IS NOT NULL
     ORDER BY a.entity_id, a.created_at
  ) c
 WHERE u.id::text = c.entity_id
   AND u.email IS NOT NULL
   AND u.email_set_by_tenant_id IS NULL
   AND NOT u.is_platform_admin
   AND NOT EXISTS (SELECT 1 FROM "audit_log" s WHERE s.entity_id = c.entity_id AND s.action = 'admin.user_recovery_email');
