// Admin "Kritik uyarılar" sözleşmesi (docs/18 §5): uyarıların nereye gittiği ve yöneticinin adresini doğrulaması.

import { z } from 'zod';

export const adminOpsAlertStatusSchema = z.object({
  /** Anlık uyarı kanalı (ALERT_WEBHOOK_URL) tanımlı mı */
  webhookSet: z.boolean(),
  /** Bu ortamda uyarı e-postası gönderilebilir mi (Cloudflare e-posta ucu) */
  emailAvailable: z.boolean(),
  /** Uyarı e-postalarının gittiği adres (maskeli); uygun yönetici yoksa null */
  recipientMasked: z.string().nullable(),
  /** İstekteki yöneticinin kendi adresi */
  myEmailMasked: z.string().nullable(),
  myEmailVerified: z.boolean(),
  /** Doğrulama e-postası kuyrukta ya da gönderildi */
  verificationPending: z.boolean(),
});
export type AdminOpsAlertStatus = z.infer<typeof adminOpsAlertStatusSchema>;
