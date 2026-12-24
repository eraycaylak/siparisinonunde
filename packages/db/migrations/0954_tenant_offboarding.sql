-- Ayrılan işletmenin verisinin silinmesi (00 §9; 08 §2.8 satır 12 ve 14; DPA). Drizzle karşılığı: schema/platform.ts (tenants).
-- Yalnız EKLEME ve HİÇBİR satır doldurulmaz: tarihleri günlük iş yazar, en erken bugün + 30 gün. Silme ayrıca
-- TENANT_DELETION_ENABLED=1 olmadan hiç çalışmaz (services/admin/offboarding.ts).
-- data_deletion_at: silinecek an (boş = silinmeyecek) · data_deletion_postponed_at: yönetici tarihi elle değiştirdi, günlük iş
-- öne çekmez · data_deleted_at: veri silindi, satır yalnız anonim iskelettir.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "data_deletion_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "data_deletion_postponed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "data_deleted_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tenants_data_deletion_idx" ON "tenants" USING btree ("data_deletion_at") WHERE data_deletion_at is not null;
