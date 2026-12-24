-- Panelden abonelik: paket talebi, dönem sonunda iptal ve elle kaydedilen ödemeler (04 §7.13; 05 A-08; 08 §6; 00 §9).
-- Drizzle karşılığı: schema/subscription-ext.ts, schema/platform.ts (subscriptions).
-- Yalnız EKLEME: eski sürüm bu kolon ve tabloları okumaz, yayın geri alınırsa çalışmaya devam eder.
-- cancel_at: iptalin geçerli olacağı an (ödenmiş dönemin ya da denemenin sonu). Günlük iş bu tarihte işletmeyi kapatır.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "billing_period" text;
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "cancel_requested_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "cancel_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "cancel_reason" text;
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "cancel_requested_by_user_id" uuid;
--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT IF EXISTS "subscriptions_billing_period_ck";
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_billing_period_ck" CHECK ("billing_period" in ('monthly', 'yearly'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscriptions_cancel_at_idx" ON "subscriptions" USING btree ("cancel_at") WHERE cancel_at is not null;
--> statement-breakpoint
-- İşletme sahibinin panelden verdiği paket talebi. Fiyat talep anında SUNUCUDA hesaplanıp kopyalanır (snapshot); belge
-- sürümü, özeti, onaylanan yenileme kuralı, IP ve an sözleşme kanıtıdır. Paketi ve dönemi ödeme kaydı değiştirir, talep değil.
CREATE TABLE IF NOT EXISTS "subscription_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "user_id" uuid REFERENCES "users"("id") ON DELETE set null,
  "plan_code" text NOT NULL,
  "billing_period" text NOT NULL,
  "net_kurus" integer NOT NULL,
  "vat_kurus" integer NOT NULL,
  "gross_kurus" integer NOT NULL,
  "discount_bp" integer DEFAULT 0 NOT NULL,
  "currency" text DEFAULT 'TRY' NOT NULL,
  "document_version" text NOT NULL,
  "text_digest" text,
  "renewal_rule" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "ip" text,
  "resolved_at" timestamp with time zone,
  "resolved_by_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "subscription_requests_plan_code_ck" CHECK ("plan_code" in ('esnaf', 'pro', 'zincir')),
  CONSTRAINT "subscription_requests_billing_period_ck" CHECK ("billing_period" in ('monthly', 'yearly')),
  CONSTRAINT "subscription_requests_status_ck" CHECK ("status" in ('pending', 'completed', 'withdrawn', 'replaced')),
  CONSTRAINT "subscription_requests_amount_ck" CHECK ("net_kurus" >= 0 and "gross_kurus" = "net_kurus" + "vat_kurus")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "subscription_requests_pending_uk" ON "subscription_requests" USING btree ("tenant_id") WHERE status = 'pending';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscription_requests_tenant_idx" ON "subscription_requests" USING btree ("tenant_id","created_at");
--> statement-breakpoint
-- Elle alınan abonelik ödemesi (kart saklanmaz, tahsilat platform dışındadır). `previous_*`: kayıt hatalıysa geri alınabilsin.
CREATE TABLE IF NOT EXISTS "subscription_payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "request_id" uuid REFERENCES "subscription_requests"("id") ON DELETE set null,
  "plan_code" text NOT NULL,
  "billing_period" text NOT NULL,
  "amount_kurus" integer NOT NULL,
  "currency" text DEFAULT 'TRY' NOT NULL,
  "method" text NOT NULL,
  "paid_at" timestamp with time zone NOT NULL,
  "period_start" timestamp with time zone NOT NULL,
  "period_end" timestamp with time zone NOT NULL,
  "invoice_no" text,
  "previous_period_end" timestamp with time zone,
  "recorded_by_user_id" uuid,
  "voided_at" timestamp with time zone,
  "voided_by_user_id" uuid,
  "void_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "subscription_payments_plan_code_ck" CHECK ("plan_code" in ('esnaf', 'pro', 'zincir')),
  CONSTRAINT "subscription_payments_billing_period_ck" CHECK ("billing_period" in ('monthly', 'yearly')),
  CONSTRAINT "subscription_payments_method_ck" CHECK ("method" in ('bank_transfer', 'card', 'cash', 'other')),
  CONSTRAINT "subscription_payments_amount_ck" CHECK ("amount_kurus" > 0),
  CONSTRAINT "subscription_payments_period_ck" CHECK ("period_end" > "period_start")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscription_payments_tenant_idx" ON "subscription_payments" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "subscription_payments_invoice_uk" ON "subscription_payments" USING btree ("invoice_no") WHERE invoice_no is not null and voided_at is null;
