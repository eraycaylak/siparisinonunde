-- Müşterinin onayladığı sözleşmenin örneği (08 §4.4, §7.5; denetim H19): doldurulmuş ön bilgilendirme + mesafeli satış
-- metni, künye, kalemler ve tutar. Sipariş transaction'ında yazılır, sonradan değişmez. Müşterinin adı, telefonu, adresi ve
-- notu YAZILMAZ (siparişten birleştirilir). Yalnız EKLEME: eski sürüm tabloyu tanımaz, o sürede verilen siparişin örneği olmaz.
-- Drizzle karşılığı: schema/orders-ext.ts → orderContractSnapshots.

CREATE TABLE IF NOT EXISTS "order_contract_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"version" text NOT NULL,
	"body" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_contract_snapshots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "order_contract_snapshots_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "order_contract_snapshots_order_uq" ON "order_contract_snapshots" USING btree ("order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_contract_snapshots_tenant_idx" ON "order_contract_snapshots" USING btree ("tenant_id");
