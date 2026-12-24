-- Personel davetinin güvenliği (00 §4). Drizzle: schema/platform.ts (memberships, sessions).
-- Yalnız EKLEME: geçersiz davette `disabled_at` zaten doludur, bu kolonları bilmeyen eski sürüm de erişim vermez.
--
-- Bekleyen davet geçersiz oldu: hesabın parolasını kişi değil başka bir işletme ya da destek ekibi değiştirdi. O parolayı
-- bilen kişi daveti onun adına kabul edemesin; davet eden işletme yeniden davet eder.
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "invite_voided_at" timestamp with time zone;
--> statement-breakpoint
-- Oturum kurye giriş bağlantısıyla mı açıldı: bağlantıyı işletme de açabildiği için o oturum daveti kişi adına yanıtlayamaz.
-- Boş = bu kolondan önce açılmış oturum; kurye oturumunda bağlantı sayılır (en çok 12 saat).
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "via_link" boolean;
