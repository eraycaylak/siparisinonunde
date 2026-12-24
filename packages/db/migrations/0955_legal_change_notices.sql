-- Yasal metin değişikliğinin işletmeye duyurulması (kullanım koşulları "Değişiklikler"; 08 §7.5): işletme + sürüm başına bir
-- satır. effective_at bu işletme için yürürlük anıdır: esaslı değişiklikte duyurudan en az 30 gün sonra.
-- Drizzle karşılığı: schema/subscription-ext.ts. Yalnız EKLEME.
CREATE TABLE IF NOT EXISTS "legal_change_notices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
  "version" text NOT NULL,
  "noticed_at" timestamp with time zone NOT NULL,
  "effective_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "legal_change_notices_tenant_version_uk" ON "legal_change_notices" USING btree ("tenant_id","version");
