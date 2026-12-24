-- Hiçbir işletmede üyeliği ve daveti kalmayan hesabın 30 gün sonra anonimleştirilmesi (08 §2.8 satır 14, retention.users).
-- Drizzle: schema/platform.ts (users). Damgayı günlük iş yazar ve siler; bu dosya kimseyi işaretlemez, yani bugünkü
-- üyeliksiz hesaplarda 30 gün ilk koşudan başlar. Yalnız EKLEME.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "memberless_since" timestamp with time zone;
