-- Tek kullanımlık hesap bağlantıları ve e-posta doğrulama durumu (00 §12a madde 12; 14 §12.3, §12.4).
-- Drizzle karşılığı: schema/account-email-ext.ts (account_tokens), schema/platform.ts (users.email_verified_at).
--
-- HAM BELİRTEÇ YAZILMAZ: yalnız SHA-256 özeti. Bağlantıyı açmak satırı değiştirmez; kullanım koşullu UPDATE'tir.
-- KÜRESEL tablo istisnası (tenant_id yok): bağlantı işletmeye değil kullanıcıya aittir.
-- Mevcut kullanıcılar etkilenmez: email_verified_at boş kalır; doğrulama ölçütü yalnız doğrulama e-postası GÖNDERİLMİŞ
-- hesapta aranır (packages/core/src/onboarding/publish.ts).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "account_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "purpose" text NOT NULL,
  "token_hash" text NOT NULL,
  "email_sha256" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "account_tokens_purpose_ck" CHECK ("purpose" in ('set_password', 'reset_password', 'verify_email'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_tokens_token_hash_uk" ON "account_tokens" USING btree ("token_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_tokens_active_uk" ON "account_tokens" USING btree ("user_id","purpose") WHERE "used_at" is null and "revoked_at" is null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_tokens_expires_idx" ON "account_tokens" USING btree ("expires_at");
