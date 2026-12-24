-- Giden e-posta kutusu (00 §12a madde 12; 14 §12.3, §12.6). Drizzle karşılığı: schema/account-email-ext.ts.
-- Numara: son migration'dan sonraki (0907 → 0908).
--
-- NEDEN ayrı tablo: e-posta kanalı (Cloudflare Email Service) alan adı gönderime alınana kadar ÇALIŞMAZ. İş kuyruğunun
-- 5 denemesi günler süren bir beklemeyi taşıyamaz (DLQ dolar); bekleyen karşılama e-postası burada `pending` durur ve
-- kanal açılınca kendiliğinden gider (`cron.email_outbox`).
-- KÜRESEL tablo istisnası: `tenant_id` boş olabilir (parola sıfırlama işletmeye değil kullanıcıya aittir).
-- Adres, konu, gövde ve belirteç yazılmaz; adres gönderim anında `users.email`'den okunur. `recipient_hash` yalnız GİDEN
-- e-postanın alıcı adresinin anahtarlı özetidir (HMAC): aynı yabancı adrese hesaptan hesaba taşınarak e-posta yağdırılmasını
-- sınırlamak içindir, adrese geri çevrilemez.
CREATE TABLE IF NOT EXISTS "email_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid REFERENCES "tenants"("id") ON DELETE cascade,
  "user_id" uuid REFERENCES "users"("id") ON DELETE cascade,
  "purpose" text NOT NULL,
  "dedupe_key" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "token_id" uuid,
  "attempts" integer DEFAULT 0 NOT NULL,
  "error_streak" integer DEFAULT 0 NOT NULL,
  "last_attempt_at" timestamp with time zone,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "give_up_at" timestamp with time zone NOT NULL,
  "last_error_code" text,
  "last_error_class" text,
  "provider_message_id" text,
  "recipient_hash" text,
  "sent_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "email_messages_purpose_ck" CHECK ("purpose" in ('account_welcome', 'email_verify', 'password_reset', 'password_changed', 'setup_reminder', 'store_published', 'trial_ending', 'trial_ended', 'trial_paused', 'lead_notice', 'kvkk_request', 'invoice', 'ops_test')),
  CONSTRAINT "email_messages_status_ck" CHECK ("status" in ('pending', 'sent', 'failed', 'skipped')),
  CONSTRAINT "email_messages_error_class_ck" CHECK ("last_error_class" in ('not_ready', 'transient', 'recipient', 'permanent'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "email_messages_dedupe_key_uk" ON "email_messages" USING btree ("dedupe_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_status_next_idx" ON "email_messages" USING btree ("status","next_attempt_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_tenant_created_idx" ON "email_messages" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_user_created_idx" ON "email_messages" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_last_attempt_idx" ON "email_messages" USING btree ("last_attempt_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_messages_recipient_sent_idx" ON "email_messages" USING btree ("recipient_hash","sent_at");
