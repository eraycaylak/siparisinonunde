// İş kuyruğu yükündeki kişisel verinin maskesi. İki yer kullanır: saklama işi (DLQ satırları, jobs/system) ve KVKK
// silmesi (müşterinin bitmiş işleri, services/customers). Sorguda `jobs` tablosunun takma adı `j` olmalıdır.

import { sql } from 'drizzle-orm';

/**
 * Kalıcı hata (DLQ) işinin yükünde kişisel veri ya da sır taşıyan anahtar DESENİ. Admin yük maskesinin üç deseni
 * (`services/admin/util.ts` PHONE/ADDRESS/SECRET_KEYS, 05 A-11) birebir buraya taşınır: orada da anahtar DESENLE
 * eşleşir, tam liste `toPhone`, `phoneE164`, `secret`, `password`, `apiKey` gibi yazım farklarını kaçırırdı. Buna ek
 * olarak serbest metin alanları (`body`: düz metin OTP kodu, `text`: uyarı metni) ve `customerName` de boşaltılır.
 * Kısa adlar çapalanır: `^to$` `totalKurus`'u, `^text$` `test`'i, `^lat$` `translatedAt`'i tutmasın. Değer silinmez,
 * `"***"` olur: iş türü ve yükün şekli DLQ teşhisi için kalsın. Yalnız ÜST DÜZEY anahtarlar taranır (bugünkü iş
 * yükleri düz; iç içe yük gelirse bu adım onu kaçırır).
 */
export const JOB_PII_KEY_RE = sql.raw(
  `'(phone|^to$|msisdn|wa_?id|bsuid|address|directions|^lat$|^lng$|location|token|secret|password|api_?key|code_?hash|^code$|^body$|^text$|^customerName$)'`,
);
export const JOB_PII_MASK = sql.raw(`'"***"'::jsonb`);
/** Hata metnindeki telefon benzeri rakam dizisi (safeError ile aynı desen). */
export const PHONE_IN_TEXT = sql.raw(`'\\+?\\d[\\d\\s-]{6,}\\d'`);

/** `jobs j` yükünün maskeli hâli. */
export const MASKED_JOB_PAYLOAD = sql`(
                 select coalesce(jsonb_object_agg(e.k, case when e.k ~* ${JOB_PII_KEY_RE} then ${JOB_PII_MASK} else e.v end), '{}'::jsonb)
                   from jsonb_each(j.payload) as e(k, v))`;
/** `jobs j` hata metninin telefonsuz hâli. */
export const MASKED_JOB_ERROR = sql`case when j.last_error is null then null else regexp_replace(j.last_error, ${PHONE_IN_TEXT}, '***', 'g') end`;
