// E-posta sağlayıcı arayüzü: mock | cloudflare | resend (docs/18 §3). SMS katmanıyla (`apps/api/src/sms/`) aynı şekle
// sahiptir: tek bir `send` sözleşmesi, sağlayıcı seçimi ortam değişkeninden (`EMAIL_PROVIDER`).
// Amaç listesi (`EMAIL_PURPOSES`) ve hata sınıfları `packages/core/src/enums.ts`'tedir.

import { EMAIL_PURPOSES, type EmailErrorClass, type EmailProviderName, type EmailPurpose } from '@siparis/core';

export { EMAIL_PURPOSES, type EmailErrorClass, type EmailPurpose };

/** Tek alıcılı e-posta. Toplu gönderim (çok alıcı) bilerek yoktur: alıcılar birbirinin adresini görmemeli. */
export interface EmailMessage {
  /** Tek alıcı adresi. */
  to: string;
  subject: string;
  /** Düz metin gövde ZORUNLUDUR (yalnız HTML gönderen e-posta spam'e düşer ve okuyucu erişilebilirliğini kırar). */
  text: string;
  /** İsteğe bağlı HTML gövde; verilirse `text` ile aynı bilgiyi taşır. */
  html?: string | undefined;
  /** Yanıtların gideceği adres; boşsa `EMAIL_REPLY_TO`, o da boşsa gönderici adresi. */
  replyTo?: string | undefined;
  /** Hangi akış; cloudflare sağlayıcısı Worker günlüğüne yalnız bunu yazar. */
  purpose?: EmailPurpose | undefined;
  /**
   * Aynı e-postanın yeniden denemelerinde DEĞİŞMEYEN anahtar (`<email_messages.id>` ya da `<id>_<belirteç satırı id>`).
   * cloudflare: Worker aynı anahtarı ikinci kez göndermez (14 §12.7). Verilmezse sağlayıcı kendisi üretir.
   */
  idempotencyKey?: string | undefined;
}

export interface EmailProvider {
  readonly name: EmailProviderName;
  /** Dönen id sağlayıcı mesaj kimliğidir (teslim takibi ve destek yazışması için). */
  send(message: EmailMessage): Promise<{ id: string }>;
}

/**
 * SMS tarafındaki `SmsSendError` ile aynı sözleşme: `retryable` kuyruk yeniden denemesini belirler. `errorClass` giden
 * kutusunun kararıdır (14 §12.6); verilmezse `retryable`'dan türetilir. İleti adres TAŞIMAZ.
 */
export class EmailSendError extends Error {
  readonly errorClass: EmailErrorClass;
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    errorClass?: EmailErrorClass,
  ) {
    super(message);
    this.name = 'EmailSendError';
    this.errorClass = errorClass ?? (retryable ? 'transient' : 'permanent');
  }
}

/**
 * Kabaca RFC 5322'nin kullanılan alt kümesi: tek `@`, etki alanında en az bir nokta, boşluk yok.
 * Sınırda doğrulama (CLAUDE.md "Validate input at system boundaries") içindir, adres doğruluğunu kanıtlamaz.
 */
const EMAIL_RE = /^[^\s<>@,"]+@[^\s<>@,".]+\.[^\s<>@,"]{2,}$/;

export function isEmailAddress(v: string): boolean {
  return EMAIL_RE.test(v.trim());
}

/**
 * Günlüğe yazılabilir maskeli adres: `er***@gmail.com`. Telefon maskelemesiyle (CLAUDE.md değişmez kural 7) aynı
 * gerekçe — e-posta adresi kişisel veridir, log ve uyarı kanalına açık yazılmaz. Yerel kısmın ilk iki karakteri
 * destek yazışmasında "doğru adres mi" sorusunu cevaplamaya yeter.
 */
export function maskEmail(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  const at = v.lastIndexOf('@');
  if (at <= 0) return '***';
  const local = v.slice(0, at);
  const domain = v.slice(at + 1);
  const head = local.slice(0, 2);
  // Sabit genişlik: yıldız sayısı yerel bölümün uzunluğunu sızdırmasın (maskPhone ile aynı üslup)
  return `${head}***@${domain}`;
}
