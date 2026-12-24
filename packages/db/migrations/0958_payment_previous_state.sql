-- Ödeme kaydından önceki aşama, askı sebebi, paket ve abonelik durumu (00 §9; 05 A-08): yanlış kayıt geri alınınca işletme
-- ücretsiz "aktif" kalmaz, kayıttan önceki hâline döner. Drizzle: schema/subscription-ext.ts.
-- Yalnız EKLEME: eski sürüm bu kolonu okumaz ve yazmaz. Boş kayıtta geri alma eskisi gibi yalnız dönemi değiştirir.
ALTER TABLE "subscription_payments" ADD COLUMN IF NOT EXISTS "previous_state" jsonb;
