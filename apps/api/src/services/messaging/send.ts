// `wa.send` işi: kuyruktaki giden mesajı sağlayıcıya gönderir ve messages.status'u günceller (02 §7.5, §10.1).
// Hata eşlemesi: 131047 → şablona düş; 131026 → teslim edilemez; 190 / 131042 → hesap 'error' + platform uyarısı;
// geçici hatalar → yeniden dene; tükenince 'failed'. Kalıcı her hatada kritik durum mesajının SMS yedeği gider. Ortak numara satırı
// ('shared') platform sağlayıcısıyla gönderir (wa/registry.ts providerForAccount).

import type { OrderStatus } from '@siparis/core';
import { customers, conversations, messages, orders, waAccounts, type Database } from '@siparis/db';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../../config';
import { enqueueJob } from '../../lib/jobs';
import { interactiveBody, templateBody, textBody } from '../../wa/cloud-body';
import { WaSendError, isMessagingLimitCode, isWaSendError, waErrorSummary } from '../../wa/errors';
import { numberSlotKey, providerForAccount, toAccountRef } from '../../wa/registry';
import { acquireNumberSlot } from '../../wa/throttle';
import type { WaAccountRef, WaRecipient, WhatsAppProvider } from '../../wa/types';
import { releaseStatusBudget } from './budget';
import { windowOpen } from './customers';
import { isSuperseded } from './order-notify';
import type { OutboundPayload, OutboundSpec } from './outbound';
import { rememberSharedTenant } from './shared-router';
import { renderTemplateBody } from './template-bodies';
import {
  alertWabaMessagingLimit,
  getQuotaGauge,
  isCriticalOutbound,
  recipientAlreadyBilled,
  resolveQuotaConfig,
  shouldShedNonCritical,
} from './waba-quota';

export interface SendContext {
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
  /** Bu deneme son deneme mi (geçici hatada 'failed' yazılır) */
  lastAttempt?: boolean;
}

export type SendOutcome = 'sent' | 'failed' | 'skipped';

export function recipientOf(c: { waBsuid: string | null; phoneE164: string | null }): WaRecipient | null {
  if (!c.phoneE164 && !c.waBsuid) return null;
  return { ...(c.phoneE164 ? { phone: c.phoneE164 } : {}), ...(c.waBsuid ? { bsuid: c.waBsuid } : {}) };
}

export function specRequestBody(to: WaRecipient, spec: OutboundSpec) {
  switch (spec.type) {
    case 'text':
      return textBody(to, spec.text);
    case 'interactive':
      return interactiveBody(to, spec.interactive);
    case 'template':
      return templateBody(to, spec.name, 'tr', spec.params, spec.buttons);
  }
}

export async function sendSpec(provider: WhatsAppProvider, acc: WaAccountRef, to: WaRecipient, spec: OutboundSpec): Promise<{ wamid: string }> {
  switch (spec.type) {
    case 'text':
      return provider.sendText(acc, to, spec.text);
    case 'interactive':
      return provider.sendInteractive(acc, to, spec.interactive);
    case 'template':
      return provider.sendTemplate(acc, to, spec.name, 'tr', spec.params, spec.buttons);
  }
}

async function markFailed(db: Database, messageId: string, payload: OutboundPayload, code: string, message: string): Promise<void> {
  await db
    .update(messages)
    .set({
      status: 'failed',
      errorCode: code.slice(0, 40),
      payload: { ...payload, error: { code, message: message.slice(0, 300) } } as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .where(eq(messages.id, messageId));
}

/**
 * Kritik durum mesajı (onay, ret, iptal) WhatsApp'tan KALICI olarak gidemedi → mesajın yanında hazır bekleyen SMS.
 * Eşzamanlı hata (performWaSend) ve sağlayıcının sonradan bildirdiği hata (engine applyStatus) aynı yolu ve aynı tekillik
 * anahtarını kullanır: en çok bir SMS gider. Sipariş bu arada ileri bir duruma geçtiyse eskimiş bilgi gönderilmez.
 */
export async function enqueueSmsFallback(db: Database, msg: { tenantId: string; orderId: string | null }, payload: OutboundPayload): Promise<void> {
  const fb = payload.smsFallback;
  if (!fb) return;
  const event = payload.orderEvent as OrderStatus | null | undefined;
  if (msg.orderId && event) {
    const [o] = await db.select({ status: orders.status, fulfillmentType: orders.fulfillmentType }).from(orders).where(eq(orders.id, msg.orderId));
    if (o && isSuperseded(event, o.status, o.fulfillmentType === 'pickup')) return;
  }
  await enqueueJob(db, {
    queue: 'notify',
    type: 'sms.send',
    payload: { tenantId: msg.tenantId, to: fb.to, body: fb.body, purpose: 'status', countsTowardQuota: true, ...(msg.orderId ? { orderId: msg.orderId } : {}) },
    dedupeKey: msg.orderId ? `sms_fallback:${msg.orderId}:${fb.body.length}:${fb.body.slice(0, 24)}` : null,
    tenantId: msg.tenantId,
  });
}

/** 190 / 131042: hesabı 'error' yap, işletme sahibine platform uyarısı. */
async function pauseAccount(db: Database, account: typeof waAccounts.$inferSelect, err: WaSendError): Promise<void> {
  const summary = waErrorSummary(err);
  await db.transaction(async (tx) => {
    await tx.update(waAccounts).set({ status: 'error', lastError: summary, updatedAt: new Date() }).where(eq(waAccounts.id, account.id));
    await enqueueJob(tx, {
      queue: 'notify',
      type: 'platform.alert',
      payload: {
        tenantId: account.tenantId,
        branchId: account.branchId,
        kind: err.action === 'account_payment' ? 'wa_payment_missing' : 'wa_disconnected',
        text: summary,
      },
      // Aynı gün aynı sebeple tek uyarı
      dedupeKey: `wa_pause_alert:${account.id}:${err.code}:${new Date().toISOString().slice(0, 10)}`,
      tenantId: account.tenantId,
    });
  });
}

/** Mesajın düşürüldüğü kaydedilir (`messages.error_code`): panelde "gönderilemedi" rozeti ve teşhis için sabit. */
export const WABA_QUOTA_SHED_CODE = 'waba_quota_shed';

/**
 * Tavana yaklaşıldığında ÖNEMSİZ durum mesajını düşürür (denetim açık soru 2 madde 4). Yeni bir öncelik sistemi
 * kurulmaz: kritiklik `OutboundPayload.statusMessage` + `orderEvent` işaretlerinden okunur (bütçe altyapısı) ve
 * düşürülen mesajın bütçesi `releaseStatusBudget` ile GERİ VERİLİR — siparişin kalan durum mesajı hakkı yanmasın.
 *
 * Varsayılan KAPALIDIR (`WABA_SHED_NONCRITICAL`): türetilen sayaç tam tavanda düşük okuyabildiği için ölçüm bir
 * süre izlenmeden gönderim yoluna karışmaz (Eray'ın yapacağı adım: ortam değişkenini açmak).
 */
async function shedIfQuotaTight(
  ctx: SendContext,
  msg: { id: string; conversationId: string; orderId: string | null },
  payload: OutboundPayload,
  account: { provider: string },
  conv: { lastInboundAt: Date | null },
  now: Date,
): Promise<boolean> {
  const { shedEnabled } = resolveQuotaConfig(ctx.config);
  const shed = shouldShedNonCritical({
    gauge: getQuotaGauge(),
    now,
    shared: account.provider === 'shared',
    opensConversation: !windowOpen(conv.lastInboundAt, now),
    critical: isCriticalOutbound(payload),
    shedEnabled,
  });
  if (!shed) return false;
  // Tavan TEKİL ALICI sayar: bu kişiye son 24 saatte zaten mesaj gittiyse bu mesaj tavana bir şey EKLEMEZ.
  // Böyle bir mesajı düşürmek kotadan yer kazandırmaz, yalnız müşteriyi sessiz bırakır (sipariş onayı kritik
  // olduğu için her koşulda gider ve alıcıyı zaten saydırır → sonraki durum mesajları bedavadır).
  if (await recipientAlreadyBilled(ctx.db, msg.conversationId, now)) return false;
  await markFailed(ctx.db, msg.id, payload, WABA_QUOTA_SHED_CODE, 'Ortak numaranın 24 saatlik konuşma tavanı doldu: önemsiz durum mesajı gönderilmedi');
  if (payload.statusMessage && msg.orderId) await releaseStatusBudget(ctx.db, msg.orderId);
  ctx.log.warn({ messageId: msg.id, orderEvent: payload.orderEvent ?? null, code: payload.code ?? null }, 'WABA kotası: önemsiz durum mesajı düşürüldü');
  return true;
}

/** Kuyruktaki giden mesajı gönderir. Geçici hatada (son deneme değilse) hata fırlatır → iş yeniden denenir. */
export async function performWaSend(ctx: SendContext, messageId: string): Promise<SendOutcome> {
  const { db, config, log } = ctx;
  const [msg] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg || msg.direction !== 'out') return 'skipped';
  if (msg.status !== 'queued') return 'skipped'; // idempotent
  const payload = (msg.payload ?? {}) as unknown as OutboundPayload;
  if (!payload.spec) {
    await markFailed(db, msg.id, payload, 'invalid_payload', 'Gönderim bilgisi eksik');
    return 'failed';
  }
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, msg.conversationId));
  if (!conv) return 'skipped';
  const [account] = await db.select().from(waAccounts).where(eq(waAccounts.id, conv.waAccountId));
  const [customer] = await db.select().from(customers).where(eq(customers.id, conv.customerId));

  /** Yeniden denenmeyecek hata: 'failed' + varsa SMS yedeği. */
  const failPermanently = async (code: string, message: string) => {
    await markFailed(db, msg.id, payload, code, message);
    await enqueueSmsFallback(db, msg, payload);
  };

  if (!account || account.status !== 'connected') {
    await failPermanently('account_unavailable', 'WhatsApp hesabı bağlı değil ya da hatalı');
    return 'failed';
  }
  const to = customer ? recipientOf(customer) : null;
  if (!to) {
    await failPermanently('no_recipient', 'Alıcı telefonu ya da BSUID yok');
    return 'failed';
  }

  // Kota kapısı sağlayıcıya gitmeden ÖNCE: tavan dolmuşken doomed gönderim denenmez, yer kritik mesaja kalır
  if (await shedIfQuotaTight(ctx, msg, payload, account, conv, new Date())) return 'failed';

  const provider = providerForAccount(account, config);
  const ref = toAccountRef(account, config);
  const slotOk = await acquireNumberSlot(numberSlotKey(account));
  if (!slotOk) throw new Error('Numara hız sınırı: gönderim ertelendi');

  const attempt = async (spec: OutboundSpec) => {
    const { wamid } = await sendSpec(provider, ref, to, spec);
    await db
      .update(messages)
      .set({
        wamid,
        status: 'sent',
        kind: spec.type === 'template' ? 'template' : msg.kind,
        templateName: spec.type === 'template' ? spec.name : msg.templateName,
        body: spec.type === 'template' ? renderTemplateBody(spec.name, spec.params) : msg.body,
        errorCode: null,
        payload: { ...payload, spec, request: specRequestBody(to, spec), error: null } as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(eq(messages.id, msg.id));
  };

  /** Ortak numara: dükkanın mesajı gitti → kişinin güncel dükkanı yoksa bu dükkan (yanıtı doğru dükkana gider). */
  const noteShared = async () => {
    if (account.provider !== 'shared') return;
    await rememberSharedTenant(db, to, account.tenantId).catch((e: unknown) => log.warn({ err: e, messageId: msg.id }, 'ortak numara yönlendirme kaydı güncellenemedi'));
  };

  try {
    await attempt(payload.spec);
    await noteShared();
    return 'sent';
  } catch (err) {
    if (!isWaSendError(err)) throw err;
    log.warn({ code: err.code, action: err.action, messageId: msg.id }, 'WhatsApp gönderim hatası');
    // 131048: numaranın mesaj sınırı doldu ya da kısıtlandı. Türetilen sayaç tam tavanda düşük okuduğu için
    // tavanın GERÇEĞİ budur; ortak numarada tüm dükkanlar birden susar → nöbetçiye kritik uyarı (açık soru 2).
    if (isMessagingLimitCode(err.code)) {
      alertWabaMessagingLimit({ log, config }, { code: err.code, shared: account.provider === 'shared', provider: config.PLATFORM_WA_PROVIDER });
    }
    switch (err.action) {
      case 'window_closed': {
        if (payload.templateFallback && payload.spec.type !== 'template') {
          const tpl: OutboundSpec = { type: 'template', ...payload.templateFallback };
          try {
            await attempt(tpl);
            await noteShared();
            return 'sent';
          } catch (err2) {
            const e2 = isWaSendError(err2) ? err2 : new WaSendError('unknown', String(err2));
            await failPermanently(e2.code, e2.message);
            return 'failed';
          }
        }
        await failPermanently(err.code, waErrorSummary(err));
        return 'failed';
      }
      case 'account_token':
      case 'account_payment':
        // Ortak numara platformundur: işletmenin satırı duraklatılmaz, işletmeye "bağlantı sorunu" uyarısı gitmez
        if (account.provider === 'shared') log.error({ code: err.code, messageId: msg.id }, 'ortak numara hesabı hatası (platform)');
        else await pauseAccount(db, account, err);
        await failPermanently(err.code, waErrorSummary(err));
        return 'failed';
      case 'retry':
        if (ctx.lastAttempt) {
          await failPermanently(err.code, waErrorSummary(err));
          return 'failed';
        }
        throw err;
      default:
        await failPermanently(err.code, waErrorSummary(err));
        return 'failed';
    }
  }
}
