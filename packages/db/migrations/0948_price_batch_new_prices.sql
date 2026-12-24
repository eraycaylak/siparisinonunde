-- Toplu fiyatın yazdığı yeni fiyatlar (04 §6.5): geri alma yalnız hâlâ bu fiyatta duran ürünü eski haline döndürür,
-- sonradan elle değiştirilen fiyatı ezmez. Drizzle: schema/menu.ts.
-- Yalnız EKLEME: eski sürüm bu kolonu okumaz ve yazmaz. Kolonu boş kayıtlarda geri alma eskisi gibi koşulsuzdur.
ALTER TABLE "price_change_batches" ADD COLUMN IF NOT EXISTS "new_prices" jsonb;
