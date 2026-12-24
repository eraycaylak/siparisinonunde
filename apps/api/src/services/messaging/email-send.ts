// E-posta kanalı — TEK gönderim sözleşmesi (`sendEmail`). Denetim 2026-10-04 madde 4.5: üründe e-posta kanalı
// HİÇ yoktu; lead bildirimi, KVKK başvurusu, fatura ve parola sıfırlama e-postasız kalıyordu.
//
// İki kat vardır:
//   - `deliverEmail`: TAŞIMA. Doğrular, sağlayıcıyı çağırır, maskeli günlük yazar; kayıt ve uyarı ÜRETMEZ. Hesap
//     e-postalarının giden kutusu (`services/account-email`) bunu kullanır: kaydı `email_messages`'tır, kanal günlerce
//     hazır olmayabilir ve bu bir iş hatası değildir (14 §12.6).
//   - `sendEmail`: tek seferlik e-posta (kutusuz akışlar): `deliverEmail` + `notifications` kaydı + uyarı.
//
// Üç değişmez kural:
//   1. **Sessizce yutmaz.** Kanal yapılandırılmamışsa (EMAIL_PROVIDER=mock, canlı ortam) çağrı `skipped` döner,
//      `log.error` yazar ve uyarı kanalına `email_not_configured` gider. SMS tarafında bu kuralın yokluğu
//      müşteriye "kod gönderildi" yalanını söyletiyordu (madde 4.4); e-posta o dersle kuruldu.
//   2. **"Gönderildi" yalnız sağlayıcı kimlik döndürdüğünde söylenir.** Kimliksiz 200 bile başarı sayılmaz
//      (`providers/resend.ts` ve `providers/cloudflare.ts` → `no_id`).
//   3. **Adres loglanmaz.** Günlüğe ve uyarı kanalına yalnız maskeli adres (`maskEmail`) yazılır
//      (CLAUDE.md değişmez kural 7).
//
// `notifications` kaydı YALNIZ `tenantId` verildiğinde yazılır: tablo `tenant_id` NOT NULL'dur ve ziyaretçiden
// gelen KVKK başvurusu ile bize gelen lead bildirimi hiçbir işletmeye ait değildir. Onlar için kayıt yeri
// günlüktür; uydurma bir tenant'a yazmak denetim izini kirletir.

import { notifications, type Database } from '@siparis/db';
import type { FastifyBaseLogger } from 'fastify';
import { channelDelivers, type Config } from '../../config';
import { getEmailProvider } from '../../email/index';
import { cleanSubject } from '../../email/text';
import { EmailSendError, isEmailAddress, maskEmail, type EmailErrorClass, type EmailMessage, type EmailPurpose } from '../../email/types';
import { alert } from '../../lib/alert';

export interface EmailSendPayload extends EmailMessage {
  /** Hangi akış (docs/18 §3). Teşhis ve `notifications.payload.purpose` içindir. */
  purpose: EmailPurpose;
  /** Varsa işletme: `notifications` kaydı bununla yazılır. Platform/ziyaretçi e-postalarında null. */
  tenantId?: string | null;
  orderId?: string | null;
}

export interface EmailDeps {
  db: Database;
  config: Pick<Config, 'NODE_ENV' | 'DEPLOY_ENV' | 'EMAIL_PROVIDER' | 'RESEND_API_KEY' | 'EMAIL_FROM' | 'EMAIL_REPLY_TO'> &
    Partial<Pick<Config, 'EMAIL_GATEWAY_URL' | 'ALERT_WEBHOOK_URL' | 'ALERT_MIN_SEVERITY'>>;
  log: FastifyBaseLogger;
  /** Kuyruktan çağrılıyorsa son deneme mi: geçici hatada true değilken hata yukarı atılır (sms-send ile aynı). */
  lastAttempt?: boolean;
}

/**
 * `reason` değerleri: `invalid_recipient`, `empty_subject`, `empty_body`,
 * `provider_not_deliverable` (kanal yapılandırılmamış — hiçbir e-posta gitmedi) ve sağlayıcı hata kodları.
 */
export type EmailOutcome = { status: 'sent' | 'failed' | 'skipped'; providerMessageId?: string; reason?: string };

/** Aynı yapılandırma hatası için uyarı kanalını boğmayacak soğuma: saatte bir yeter. */
const NOT_CONFIGURED_ALERT_COOLDOWN_MS = 60 * 60_000;

/** Gövde üst sınırı: sağlayıcı reddini beklemeden sınırda keser (konu: `email/text.ts` cleanSubject). */
const MAX_BODY = 100_000;

/** `notifications` satırı; yalnız tenant'a ait e-postalarda çağrılır. */
async function recordNotification(
  deps: EmailDeps,
  p: EmailSendPayload,
  status: 'sent' | 'failed',
  extra: { providerRef?: string | null; error?: string | null },
  now: Date,
): Promise<void> {
  if (!p.tenantId) return;
  await deps.db.insert(notifications).values({
    tenantId: p.tenantId,
    orderId: p.orderId ?? null,
    kind: `email_${p.purpose}`,
    channel: 'email',
    status,
    sentAt: status === 'sent' ? now : null,
    providerRef: extra.providerRef ?? null,
    error: extra.error ?? null,
    // Alıcı adresi MASKELİ yazılır: bu satır admin panelinde ve dışa aktarımlarda görünür
    payload: { purpose: p.purpose, to: maskEmail(p.to), subject: cleanSubject(p.subject) },
  });
}

/** `deliverEmail` sonucu. `failed` her zaman sınıf taşır: yeniden deneme kararını çağıran verir. */
export type EmailDelivery =
  | { status: 'sent'; providerMessageId: string }
  | { status: 'failed'; code: string; errorClass: EmailErrorClass; message: string };

/**
 * TAŞIMA: tek e-postayı sağlayıcıya verir. Hata ATMAZ; kayıt ve uyarı üretmez (çağıranın işi). Sağlayıcı kimlik
 * döndürmeden `sent` DENMEZ. `provider_not_deliverable`: kanal yapılandırılmamış (üretimde EMAIL_PROVIDER=mock).
 */
export async function deliverEmail(
  deps: Pick<EmailDeps, 'config' | 'log'>,
  p: EmailMessage & { purpose: EmailPurpose },
): Promise<EmailDelivery> {
  // --- Sınırda doğrulama (CLAUDE.md: validate input at system boundaries) -------------------------------
  const to = String(p.to ?? '').trim();
  const fail = (code: string, errorClass: EmailErrorClass, message: string): EmailDelivery => ({ status: 'failed', code, errorClass, message });
  if (!isEmailAddress(to)) return fail('invalid_recipient', 'recipient', 'geçersiz alıcı adresi');
  const subject = cleanSubject(String(p.subject ?? ''));
  if (!subject) return fail('empty_subject', 'permanent', 'konu boş');
  const text = String(p.text ?? '').trim().slice(0, MAX_BODY);
  if (!text) return fail('empty_body', 'permanent', 'gövde boş');

  // --- Kanal gerçekten teslim ediyor mu ----------------------------------------------------------------
  // Taklit sağlayıcı üretimde hiçbir yere göndermez. Sessizce başarı DÖNDÜRÜLMEZ: çağıran akış
  // "e-posta gitti" varsayımıyla ekrana yazı basmasın.
  if (!channelDelivers(deps.config, 'email')) {
    return fail('provider_not_deliverable', 'not_ready', 'e-posta kanalı yapılandırılmamış (EMAIL_PROVIDER=mock)');
  }
  try {
    const res = await getEmailProvider(deps.config).send({
      to,
      subject,
      text,
      purpose: p.purpose,
      ...(p.html ? { html: p.html.slice(0, MAX_BODY) } : {}),
      ...(p.replyTo ? { replyTo: p.replyTo } : {}),
      ...(p.idempotencyKey ? { idempotencyKey: p.idempotencyKey } : {}),
    });
    deps.log.info({ to: maskEmail(to), purpose: p.purpose, providerMessageId: res.id }, 'e-posta gönderildi');
    // Yalnız yerel geliştirme: posta kutusu olmadığından bağlantı (belirteç) buradan alınır
    if (deps.config.NODE_ENV === 'development' && deps.config.EMAIL_PROVIDER === 'mock') deps.log.info(`mock e-posta metni:\n${subject}\n\n${text}`);
    return { status: 'sent', providerMessageId: res.id };
  } catch (err) {
    // Beklenmeyen hatanın METNİ taşınmaz (adres içerebilir): yalnız türü
    const e = err instanceof EmailSendError ? err : new EmailSendError('unknown', err instanceof Error ? err.name : 'bilinmeyen hata', true);
    return fail(e.code, e.errorClass, e.message);
  }
}

/**
 * Tek seferlik e-posta gönderir. Hesap e-postaları (karşılama, parola…) buradan DEĞİL giden kutusundan gider
 * (`services/account-email` enqueueEmail): kanal kapalıyken bekler ve yeniden dener.
 */
export async function sendEmail(deps: EmailDeps, p: EmailSendPayload, now: Date = new Date()): Promise<EmailOutcome> {
  const to = String(p.to ?? '').trim();
  const r = await deliverEmail(deps, p);
  if (r.status === 'sent') {
    await recordNotification(deps, p, 'sent', { providerRef: r.providerMessageId }, now);
    return { status: 'sent', providerMessageId: r.providerMessageId };
  }

  if (r.code === 'invalid_recipient' || r.code === 'empty_subject' || r.code === 'empty_body') {
    deps.log.warn({ purpose: p.purpose, code: r.code }, 'e-posta atlandı: geçersiz ileti');
    return { status: 'skipped', reason: r.code };
  }

  if (r.code === 'provider_not_deliverable') {
    deps.log.error(
      { to: maskEmail(to), purpose: p.purpose, provider: deps.config.EMAIL_PROVIDER },
      'E-POSTA GÖNDERİLMEDİ: e-posta kanalı yapılandırılmamış (EMAIL_PROVIDER=mock). Gerçek sağlayıcı gerekir (docs/18 §3)',
    );
    alert(
      { log: deps.log, config: deps.config },
      {
        kind: 'email_not_configured',
        severity: 'critical',
        message: 'E-posta kanalı yapılandırılmamış: hiçbir e-posta gönderilmiyor (docs/18 §3).',
        data: { purpose: p.purpose, provider: deps.config.EMAIL_PROVIDER },
        cooldownMs: NOT_CONFIGURED_ALERT_COOLDOWN_MS,
      },
    );
    await recordNotification(deps, p, 'failed', { error: r.message }, now);
    return { status: 'skipped', reason: r.code };
  }

  // Geçici hata ve son deneme değil: kayıt yazmadan hatayı yukarı at (kuyruk yeniden dener, çift kayıt olmaz)
  const retryable = r.errorClass === 'transient' || r.errorClass === 'not_ready';
  if (retryable && !deps.lastAttempt) throw new EmailSendError(r.code, r.message, true, r.errorClass);
  await recordNotification(deps, p, 'failed', { error: `${r.code}: ${r.message}`.slice(0, 300) }, now);
  deps.log.error({ to: maskEmail(to), purpose: p.purpose, code: r.code }, 'e-posta gönderilemedi');
  alert(
    { log: deps.log, config: deps.config },
    {
      kind: 'email_send_failed',
      severity: 'warning',
      message: `E-posta gönderilemedi (${r.code}): ${p.purpose}.`,
      data: { purpose: p.purpose, code: r.code },
      dedupeKey: `email_send_failed:${r.code}`,
    },
  );
  return { status: 'failed', reason: r.code };
}
