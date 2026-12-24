// Cloudflare Email Service sağlayıcısı (14 §12.7; 18 §3). API anahtarı YOKTUR: istek container'ın iç adresine
// (`http://eposta.internal/v1/gonder`) gider, container'dan çıkarken Worker'a düşer (deploy/cloudflare/src/eposta.ts) ve
// Worker kendi `send_email` bağlamasıyla gönderir. İstek internete çıkmaz; yeni bir alt işleyen de yoktur.
//
// Gönderen ve yanıt adresini Worker belirler (wrangler.jsonc vars): `EMAIL_FROM` burada kullanılmaz.
// Hata sınıfını Worker verir (kod → sınıf tablosu tek yerde, eposta.ts); burada yalnız uygulanır. Hata METNİ taşınmaz:
// sağlayıcının iletisi alıcı adresini içerebilir.

import { EMAIL_ERROR_CLASSES, type EmailErrorClass } from '@siparis/core';
import { randomUUID } from 'node:crypto';
import { fetchWithTimeout } from '../../wa/http';
import { EmailSendError, type EmailMessage, type EmailProvider } from '../types';

export const EMAIL_GATEWAY_DEFAULT_URL = 'http://eposta.internal';
export const EMAIL_GATEWAY_PATH = '/v1/gonder';
/** Worker sağlayıcıya 12 sn verir; container biraz daha uzun bekler ki cevabı Worker versin. */
export const CLOUDFLARE_EMAIL_TIMEOUT_MS = 15_000;

const RETRYABLE: Record<EmailErrorClass, boolean> = { not_ready: true, transient: true, recipient: false, permanent: false };

/** Yalnız beklenen biçimdeki kod günlüğe ve tabloya geçer (ör. `E_RATE_LIMIT_EXCEEDED`, `zaman_asimi`). */
const safeCode = (v: unknown, fallback: string) => (typeof v === 'string' && /^[A-Za-z_]{1,64}$/.test(v) ? v : fallback);

export function createCloudflareEmailProvider(opts: { gatewayUrl?: string | undefined } = {}): EmailProvider {
  const url = `${(opts.gatewayUrl ?? EMAIL_GATEWAY_DEFAULT_URL).replace(/\/+$/, '')}${EMAIL_GATEWAY_PATH}`;
  return {
    name: 'cloudflare',
    async send(message: EmailMessage) {
      let res: Response;
      try {
        res = await fetchWithTimeout(
          url,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              idempotencyKey: message.idempotencyKey ?? randomUUID(),
              purpose: message.purpose ?? 'ops_test',
              to: message.to,
              subject: message.subject,
              text: message.text,
              ...(message.html ? { html: message.html } : {}),
            }),
          },
          CLOUDFLARE_EMAIL_TIMEOUT_MS,
        );
      } catch {
        // Zaman aşımı, DNS (eposta.internal'ı henüz yakalamayan eski Worker) ya da bağlantı hatası
        throw new EmailSendError('network', 'E-posta ucuna ulaşılamadı', true);
      }
      const body = (await res.json().catch(() => null)) as { ok?: unknown; messageId?: unknown; code?: unknown; sinif?: unknown } | null;
      if (res.ok && body?.ok === true) {
        if (typeof body.messageId === 'string' && body.messageId) return { id: body.messageId };
        throw new EmailSendError('no_id', 'E-posta ucu mesaj kimliği döndürmedi', true);
      }
      const known = (EMAIL_ERROR_CLASSES as readonly unknown[]).includes(body?.sinif);
      // Sözleşme dışı yanıt (ara katman hatası, eski Worker): geçici sayılır, e-posta kaybolmaz
      const errorClass: EmailErrorClass = known ? (body!.sinif as EmailErrorClass) : 'transient';
      const code = safeCode(body?.code, `http_${res.status}`);
      throw new EmailSendError(code, `E-posta gönderilemedi (${code})`, RETRYABLE[errorClass], errorClass);
    },
  };
}
