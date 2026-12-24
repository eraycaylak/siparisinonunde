-- Parolayı kişi değil başkası belirledi (00 §4 "Personel daveti"). Drizzle: schema/platform.ts (users).
-- Yalnız EKLEME: eski sürüm bu kolonları okumaz ve yazmaz.
--
-- password_set_by_other_at: işletme (personel ekleme, parola sıfırlama) ya da destek ekibi parolayı yazdığında dolar; yalnız
-- kişinin e-postasındaki bağlantıyla belirlediği parola boşaltır. Doluyken o parolayla açılan oturum başka işletmenin
-- davetini kabul edemez.
-- password_set_by_tenant_id: parolayı yazan işletme (destek yazdıysa boş).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_set_by_other_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_set_by_tenant_id" uuid;
--> statement-breakpoint
-- Mevcut hesaplar: denetim kaydına göre parolasını son olarak başkası yazmış ve sonradan e-posta bağlantısıyla kendisi
-- belirlememiş olanlar işaretlenir. Giriş etkilenmez; yalnız yeni bir daveti kabul ederken kendi parolası istenir.
UPDATE "users" u
   SET "password_set_by_other_at" = w.at, "password_set_by_tenant_id" = w.tenant_id
  FROM (
    SELECT DISTINCT ON (a.entity_id) a.entity_id, a.created_at AS at,
           CASE WHEN a.action LIKE 'staff.%' THEN a.tenant_id END AS tenant_id
      FROM "audit_log" a
     WHERE a.entity_type = 'user'
       AND ((a.action = 'staff.create' AND a.data->>'existingUser' = 'false')
         OR (a.action = 'staff.update' AND a.data->'changes' @> '"password"' AND a.actor_user_id::text IS DISTINCT FROM a.entity_id)
         OR a.action IN ('admin.user_password_reset', 'user.password_reset_cli'))
     ORDER BY a.entity_id, a.created_at DESC
  ) w
 WHERE u.id::text = w.entity_id
   AND u.password_hash IS NOT NULL
   AND u.password_set_by_other_at IS NULL
   AND NOT u.is_platform_admin
   AND NOT EXISTS (
     SELECT 1 FROM "audit_log" s
      WHERE s.entity_id = w.entity_id AND s.action IN ('auth.password_reset', 'auth.password_set')
        AND s.data->>'via' = 'email_link' AND s.created_at >= w.at
   );
