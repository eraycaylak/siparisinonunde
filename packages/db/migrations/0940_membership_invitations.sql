-- Personel daveti (00 §4): başka işletmede kayıtlı bir kişi, KENDİSİ kabul etmeden personel sayılmaz.
-- Yalnız EKLEME. Davet bekleyen satır aynı anda `disabled_at` da taşır: bu kolonları tanımayan eski sürüm (yayın geri alınırsa)
-- satırı "devre dışı" görür, yani onaysız üyelik hiçbir sürümde yetki vermez. Mevcut üyeliklere dokunulmaz.
-- invite_name/email/phone: davet edenin YAZDIĞI bilgiler; kişinin kayıtlı bilgileri kabul edene kadar gösterilmez.
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_pending_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_name" text;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_email" text;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_phone" text;
