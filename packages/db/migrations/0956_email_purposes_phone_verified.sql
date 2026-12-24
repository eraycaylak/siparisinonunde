-- Abonelik ve yasal değişiklik e-postaları + sahibin doğrulanmış telefonu (14 §12.3, §12.8). Drizzle karşılığı:
-- schema/account-email-ext.ts, schema/platform.ts (users). CHECK yalnız GENİŞLER: mevcut satırlar ve eski sürüm etkilenmez.
ALTER TABLE "email_messages" DROP CONSTRAINT IF EXISTS "email_messages_purpose_ck";
--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_purpose_ck" CHECK ("purpose" in ('account_welcome', 'email_verify', 'password_reset', 'password_changed', 'setup_reminder', 'store_published', 'trial_ending', 'trial_ended', 'trial_paused', 'plan_request', 'subscription_cancel', 'payment_overdue', 'data_deletion', 'legal_change', 'lead_notice', 'kvkk_request', 'invoice', 'ops_test'));
--> statement-breakpoint
-- Telefonun SMS koduyla doğrulandığı an; telefon değişince boşalır. Boş olması hiçbir şeyi engellemez.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "phone_verified_at" timestamp with time zone;
