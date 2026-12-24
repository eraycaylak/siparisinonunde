-- Netgsm SMS API v3 (docs/18 §2; 14 §4). Aralık 0900–0999. Drizzle karşılığı: schema/sms-ext.ts ve schema/whatsapp.ts
-- (smsMessages).
--
-- 1) sms_provider_accounts: Netgsm'de HER token yenilemesi önceki access token'ı geçersiz kılar; API ve worker ayrı
--    süreçlerdir. Token tek yerde (burada, ENCRYPTION_KEY ile şifreli) durur ve danışma kilidi altında yenilenir.
--    Platformun sağlayıcı hesabıdır: işletmeye ait değildir, kişisel veri içermez (küresel tablo istisnası).
-- 2) phone_verifications: siparişe bağlı olmayan telefon doğrulaması (işletme kaydı, yönetici testi). Kod yalnız
--    özet (HMAC) olarak durur (Netgsm'e giden metnin sms_messages kopyasında da maskelidir). İşletme henüz yokken de çalışır: tenant_id boş olabilir (küresel tablo istisnası).
-- 3) sms_messages: iletim raporu, iş tekrarına karşı tekillik ve "sonucu belirsiz" durumu.
-- 4) otp_verifications: sipariş kodlarının saatlik tavanı (SMS pompalama) her istekte sayılır → created_at indeksi.
CREATE TABLE IF NOT EXISTS "sms_provider_accounts" (
	"provider" text PRIMARY KEY NOT NULL,
	"key_fingerprint" text NOT NULL,
	"access_token_enc" text,
	"refresh_token_enc" text,
	"access_expires_at" timestamp with time zone,
	"refreshed_at" timestamp with time zone,
	"auth_error_code" text,
	"auth_error_kind" text,
	"auth_error_at" timestamp with time zone,
	"auth_retry_at" timestamp with time zone,
	"invalidated_count" integer DEFAULT 0 NOT NULL,
	"invalidated_window_at" timestamp with time zone,
	"otp_error_code" text,
	"otp_error_at" timestamp with time zone,
	"otp_retry_at" timestamp with time zone,
	"otp_error_fingerprint" text,
	"checked_fingerprint" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_provider_accounts_provider_ck" CHECK ("provider" in ('mock', 'netgsm')),
	CONSTRAINT "sms_provider_accounts_auth_error_kind_ck" CHECK ("auth_error_kind" is null or "auth_error_kind" in ('permanent', 'rate_limited', 'transient'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "phone_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"user_id" uuid,
	"purpose" text NOT NULL,
	"phone_e164" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"verified_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_verifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "phone_verifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "phone_verifications_purpose_ck" CHECK ("purpose" in ('signup', 'platform_test')),
	CONSTRAINT "phone_verifications_phone_ck" CHECK ("phone_e164" ~ '^\+905[0-9]{9}$')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "phone_verifications_phone_idx" ON "phone_verifications" USING btree ("phone_e164","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "phone_verifications_ip_idx" ON "phone_verifications" USING btree ("ip_hash","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "phone_verifications_created_idx" ON "phone_verifications" USING btree ("created_at");
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "delivered_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD COLUMN IF NOT EXISTS "report_checked_at" timestamp with time zone;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sms_messages_idempotency_uk" ON "sms_messages" USING btree ("idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sms_messages_report_idx" ON "sms_messages" USING btree ("provider","status","created_at");
--> statement-breakpoint
ALTER TABLE "sms_messages" DROP CONSTRAINT IF EXISTS "sms_messages_status_ck";
--> statement-breakpoint
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_status_ck" CHECK ("sms_messages"."status" in ('queued', 'sent', 'delivered', 'failed', 'unknown'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "otp_verifications_created_idx" ON "otp_verifications" USING btree ("created_at");
