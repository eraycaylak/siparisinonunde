// Storefront sipariş, doğrulama ve takip (14 §6.2) — dilim 2.
// POST /store/:slug/quote · POST /store/:slug/orders · POST /store/orders/:orderId/sms-otp|sms-verify ·
// GET /store/track/:token · POST /store/track/:token/cancel · POST /store/track/:token/review

import {
  LEGAL_DOCUMENT_VERSION,
  acceptsOrders,
  createOrderRequestSchema,
  createOrderResponseSchema,
  maskPhone,
  nonNegativeKurusSchema,
  normalizeTrMobile,
  okResponseSchema,
  quoteRequestSchema,
  quoteResponseSchema,
  reviewRequestSchema,
  sms01Otp,
  smsOtpRequestSchema,
  smsVerifyRequestSchema,
  trackCancelRequestSchema,
  type CreateOrderResponse,
} from '@siparis/core';
import {
  branches,
  cancellationRequests,
  customers,
  legalAcceptances,
  orderEvents,
  orders,
  otpVerifications,
  reviews,
  tenants,
  type Database,
} from '@siparis/db';
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { smsOtpResponseSchema, smsVerifyResponseSchema, trackCancelResponseSchema } from '@siparis/core/orders/contracts';
import { orderContractResponseSchema } from '@siparis/core/legal/order-contract';
import type { Config } from '../../config';
import { alert } from '../../lib/alert';
import { AppError, conflict, notFound } from '../../lib/errors';
import { enqueueJob } from '../../lib/jobs';
import { RATE_LIMITS, clientIp, createRateLimiter, enforceRateLimit, rateLimitIp } from '../../lib/rate-limit';
import { generateNumericCode, hmacSha256Hex, safeEqual } from '../../lib/tokens';
import { parseTrackingToken, trackingUrl } from '../../lib/tracking';
import {
  attachCustomerFromLink,
  attachVerifiedCustomer,
  insertOrderWithItems,
  isPhoneBlocked,
  orderingUnavailable,
  rememberOrderAddress,
} from '../../services/orders/create-order';
import { loadOrderContract, saveOrderContract } from '../../services/orders/contract-snapshot';
import { expectedTotalProblem, expectedTotalRequired } from '../../services/orders/expected-total';
import { legalGateAlertMessage, legalOrderingBlocked, legalOrderingGate } from '../../services/orders/legal-gate';
import { alertOtpHourlyCap, OTP_LOCK_KEY, OTP_MAX_ATTEMPTS, OTP_RESEND_MS, OTP_TTL_MS, otpHourlyCap } from '../../services/orders/otp-limits';
import { fieldError, validatePayment } from '../../services/orders/payment';
import { quoteForBranch, toQuoteResponse } from '../../services/orders/pricing-context';
import { orderRequestDigest, sameOrderRequest } from '../../services/orders/request-digest';
import {
  activationState,
  computeBranchOrderingState,
  loadStoreBySlug,
  tenantOrderingBlocked,
  type TenantRow,
} from '../../services/orders/store-context';
import { setCustomerCookie } from '../../services/storefront/cookies';
import { readLinkToken, rememberVerifiedDevice, type LinkTokenRow } from '../../services/orders/storefront-cookies';
import { emitOrderUpdated, type OrderRow } from '../../services/orders/summary';
import { buildTrackView, isTrackingExpired, trackResponseExtSchema } from '../../services/orders/tracking-view';
import { transitionOrder } from '../../services/orders/transition';
import {
  buildWaLink,
  createVerificationCode,
  findVerificationCode,
  loadVerificationChannels,
} from '../../services/orders/verification';

const slugParams = z.object({ slug: z.string().min(2).max(60) });
const orderIdParams = z.object({ orderId: z.uuid() });
const tokenParams = z.object({ token: z.string().min(10).max(64) });

/** Akış A: token başına saatte en çok 3 sipariş (03 §3.1). */
const LINK_TOKEN_ORDERS_PER_HOUR = 3;

/**
 * Sipariş gövdesi = sözleşme şeması (packages/core) + `expectedTotalKurus`: müşterinin EKRANDA GÖRDÜĞÜ toplam
 * (denetim B11). Fiyat değil ONAY KANITIDIR — hesaba girmez, sunucu yalnız kendi toplamıyla karşılaştırır
 * (services/orders/expected-total.ts). Şemada isteğe bağlıdır, zorunluluğu üretim derlemesinde rota uygular;
 * böylece doğrudan API'ye istek atan testler ve yerel araçlar bozulmaz.
 */
const createOrderBodySchema = createOrderRequestSchema.extend({
  expectedTotalKurus: nonNegativeKurusSchema.optional(),
});

function orderingClosed(details?: Record<string, unknown>): AppError {
  return conflict('ordering_closed', 'İşletme şu an sipariş almıyor. Sepetiniz saklandı.', details);
}

/** Aynı anahtar, farklı içerik: ikinci sipariş AÇILMAZ, değişiklik uygulanmış gibi de gösterilmez (request-digest.ts). */
function orderAlreadyCreated(config: Config, order: OrderRow): AppError {
  return conflict('order_already_created', `Önceki siparişiniz #${order.number} alınmış. Son değişiklikleriniz bu siparişe eklenmedi.`, {
    number: order.number,
    totalKurus: order.totalKurus,
    status: order.status,
    trackingUrl: trackingUrl(config.APP_BASE_URL, order.id, config.TRACKING_SECRET),
  });
}

/** Sipariş yanıtını (ilk istek ve idempotent tekrar) mevcut durumdan kurar. */
async function buildCreateResponse(db: Database, config: Config, tenant: TenantRow, order: OrderRow): Promise<CreateOrderResponse> {
  const url = trackingUrl(config.APP_BASE_URL, order.id, config.TRACKING_SECRET);
  if (order.status !== 'awaiting_customer') {
    return { orderId: order.id, number: order.number, status: order.status, trackingUrl: url, verification: { required: false, smsAvailable: false } };
  }
  const channels = await loadVerificationChannels(db, tenant, order.branchId, config);
  const code = channels.waConnected ? await findVerificationCode(db, tenant.id, order.id) : undefined;
  if (code && channels.waDisplayPhone) {
    return {
      orderId: order.id,
      number: order.number,
      status: order.status,
      trackingUrl: url,
      verification: {
        required: true,
        method: 'wa_code',
        waLink: buildWaLink(channels.waDisplayPhone, code.code),
        code: code.code,
        smsAvailable: channels.smsAvailable,
      },
    };
  }
  return {
    orderId: order.id,
    number: order.number,
    status: order.status,
    trackingUrl: url,
    verification: channels.smsAvailable
      ? { required: true, method: 'sms_otp', smsAvailable: true }
      : { required: true, smsAvailable: false },
  };
}

async function findByIdempotencyKey(db: Database, tenantId: string, key: string): Promise<OrderRow | undefined> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.idempotencyKey, key)));
  return row;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}

async function linkTokenUsable(db: Database, token: LinkTokenRow | null): Promise<LinkTokenRow | null> {
  if (!token) return null;
  const rows = (await db.execute(sql`
    select count(*)::int as n from orders
     where link_token_id = ${token.id} and placed_at > now() - interval '1 hour'`)) as unknown as { n: number }[];
  return Number(rows[0]?.n ?? 0) >= LINK_TOKEN_ORDERS_PER_HOUR ? null : token;
}

/** Takip token'ı → sipariş + işletme; geçersiz 404, süresi dolmuş 410 (kişisel veri yok). */
async function loadTracked(db: Database, config: Config, token: string, opts: { allowExpired?: boolean } = {}) {
  const orderId = parseTrackingToken(token, config.TRACKING_SECRET);
  if (!orderId) throw notFound('Takip bağlantısı geçersiz.');
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) throw notFound('Takip bağlantısı geçersiz.');
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, order.tenantId));
  if (!tenant) throw notFound('Takip bağlantısı geçersiz.');
  if (!opts.allowExpired && isTrackingExpired(order)) {
    throw new AppError(410, 'tracking_link_expired', 'Bu takip bağlantısının süresi doldu.', {
      business: { name: tenant.name, phone: tenant.phone, slug: tenant.slug },
    });
  }
  return { order, tenant };
}

function noStore(reply: { header: (k: string, v: string) => unknown }) {
  reply.header('cache-control', 'no-store');
  reply.header('x-robots-tag', 'noindex, nofollow');
  reply.header('referrer-policy', 'no-referrer');
}

const routes: FastifyPluginAsyncZod = async (app) => {
  // Taslak sözleşme kapısı (denetim B2, 08 §7.5): durum AÇILIŞTA BİR KEZ hesaplanır — sürüm ve künye ortam
  // değişkenleri süreç ömrü boyunca değişmez. Gerekçeler önce düz log'a (maskesiz, sebep görünsün), sonra uyarı
  // kanalına yazılır; `alert()` ateşle-ve-unut olduğu için açılışı bekletmez ve hata atmaz.
  const legalGate = legalOrderingGate(app.config);
  if (legalGate.reasons.length) {
    app.log.error(
      { legalVersion: legalGate.version, legalBlocked: legalGate.blocked, live: legalGate.live, reasons: legalGate.reasons },
      legalGateAlertMessage(legalGate),
    );
    alert(
      { log: app.log, config: app.config },
      {
        kind: 'legal_texts_not_published',
        severity: legalGate.blocked ? 'critical' : 'warning',
        message: legalGateAlertMessage(legalGate),
        data: { reasonCount: legalGate.reasons.length, blocked: legalGate.blocked, live: legalGate.live, reasons: legalGate.reasons },
        cooldownMs: 0,
      },
    );
  }

  const ipLimiter = createRateLimiter(RATE_LIMITS.storeOrderPerIp);
  const phoneLimiter = createRateLimiter(RATE_LIMITS.storeOrderPerPhone);
  const otpPhoneLimiter = createRateLimiter(RATE_LIMITS.otpPerPhone);
  const otpPhoneDayLimiter = createRateLimiter({ limit: 5, windowMs: 24 * 60 * 60_000 });
  const otpIpLimiter = createRateLimiter({ limit: 10, windowMs: 60 * 60_000 });
  const quoteLimiter = createRateLimiter({ limit: 120, windowMs: 60_000 });
  const verifyIpLimiter = createRateLimiter({ limit: 30, windowMs: 10 * 60_000 });

  /** Bekleyen sipariş müşteri doğrulamasıyla şimdi açılabilir mi; değilse 409 (kod tüketilmez, sipariş 30 dk'da kapanır). */
  const assertActivatable = async (tenant: TenantRow, branchId: string): Promise<void> => {
    const [branch] = await app.db.select().from(branches).where(and(eq(branches.id, branchId), eq(branches.tenantId, tenant.id)));
    const { ok, state } = await activationState(app.db, tenant, branch!);
    if (ok) return;
    throw conflict('ordering_closed', 'İşletme şu an sipariş almıyor. Siparişiniz işletmeye iletilmedi.', {
      orderingState: state.state,
      nextOpenAt: state.nextOpenAt?.toISOString() ?? null,
    });
  };

  // -------------------------------------------------------------------------
  // POST /store/:slug/quote — sepet doğrulama ve fiyat (sunucuda)
  app.post(
    '/:slug/quote',
    { schema: { params: slugParams, body: quoteRequestSchema, response: { 200: quoteResponseSchema } } },
    async (request) => {
      enforceRateLimit(quoteLimiter, rateLimitIp(request));
      const store = await loadStoreBySlug(app.db, request.params.slug);
      if (!store) throw notFound('İşletme bulunamadı.');
      const { quote } = await quoteForBranch(app.db, { tenantId: store.tenant.id, branch: store.branch, request: request.body });
      return toQuoteResponse(quote);
    },
  );

  // -------------------------------------------------------------------------
  // POST /store/:slug/orders — sipariş oluşturma (Akış A çerezli / Akış B doğrulamalı)
  app.post(
    '/:slug/orders',
    { schema: { params: slugParams, body: createOrderBodySchema, response: { 200: createOrderResponseSchema } } },
    async (request, reply) => {
      const body = request.body;
      const store = await loadStoreBySlug(app.db, request.params.slug);
      if (!store) throw notFound('İşletme bulunamadı.');
      const { tenant, branch } = store;

      // Aynı anahtar + aynı içerik → aynı yanıt (çift dokunuş / ağ tekrarı, 03 K13); içerik değiştiyse 409
      const requestDigest = orderRequestDigest(app.config.SESSION_SECRET, body);
      const existing = await findByIdempotencyKey(app.db, tenant.id, body.idempotencyKey);
      if (existing) {
        if (!sameOrderRequest(existing, requestDigest)) throw orderAlreadyCreated(app.config, existing);
        // Hatırla çerezi yalnız BU menü bağlantısıyla (WhatsApp'tan doğrulanmış müşteri) verilmiş siparişin tekrarında
        if (existing.linkTokenId && body.rememberDevice === true) {
          const link = await readLinkToken(app.db, request, tenant.slug, tenant.id);
          rememberVerifiedDevice(reply, app.config, tenant.slug, link?.id === existing.linkTokenId ? link : null, existing.customerId);
        }
        return buildCreateResponse(app.db, app.config, tenant, existing);
      }

      // Taslak sözleşme kapısı (denetim B2): yasal metin yayına hazır değilse CANLI ortamda yeni sipariş alınmaz.
      // Sıra önemli: idempotent tekrar YUKARIDA yanıtlandı, yani dağıtım sırasında kapı kapanırsa daha önce
      // oluşmuş bir siparişin tekrar denemesi hâlâ kendi yanıtını alır (sipariş kaçmaz, CLAUDE.md kural 4).
      if (legalGate.blocked) {
        request.log.error({ legalVersion: legalGate.version, reasons: legalGate.reasons }, 'sipariş reddedildi: yasal metin yayına hazır değil');
        throw legalOrderingBlocked();
      }

      const now = new Date();
      const token = await linkTokenUsable(app.db, await readLinkToken(app.db, request, tenant.slug, tenant.id, now));
      // Akış A: telefon boşsa WhatsApp bağlantısındaki müşterinin numarası (03 §4.4); Akış B'de zorunlu
      let rawPhone = body.customerPhone;
      if (!rawPhone && token?.customerId) {
        const [known] = await app.db
          .select({ phone: customers.phoneE164 })
          .from(customers)
          .where(and(eq(customers.id, token.customerId), eq(customers.tenantId, tenant.id)));
        rawPhone = known?.phone ?? undefined;
      }
      // ⚠️ TR CEP ZORUNLU: hata metni zaten "10 haneli olmalı (5xx xxx xx xx)" diyordu ama `normalizePhone`
      // seçeneksiz çağrıldığı için her ülkeyi geçiriyordu (mesaj ile davranış uyuşmuyordu). Yabancı numarayla
      // açılan sipariş doğrulanamıyor (SMS OTP ucu TR-only) ve durum SMS'i yurt dışına çıkmaya çalışıyordu;
      // `sms.send` alt katmanı artık bunu reddeder, burası da kullanıcıya ucu açık söz vermeyi bırakıyor.
      const phone = normalizeTrMobile(rawPhone);
      if (!phone) throw fieldError('customerPhone', 'Telefon numarası 10 haneli olmalı (5xx xxx xx xx).');
      enforceRateLimit(ipLimiter, rateLimitIp(request));
      enforceRateLimit(phoneLimiter, phone);

      if (tenantOrderingBlocked(tenant)) throw orderingClosed({ orderingState: 'paused' });
      const state = await computeBranchOrderingState(app.db, branch, now);
      if (!acceptsOrders(state.state)) {
        throw orderingClosed({ orderingState: state.state, nextOpenAt: state.nextOpenAt?.toISOString() ?? null });
      }

      if (body.fulfillmentType === 'delivery' && (!body.addressLine || body.addressLine.trim().length < 5)) {
        throw fieldError('addressLine', 'Teslimat adresini yazın (sokak, bina no, daire).');
      }

      const { quote, zoneMatch } = await quoteForBranch(app.db, { tenantId: tenant.id, branch, request: body, now });
      if (!quote.ok) {
        throw new AppError(422, 'cart_invalid', quote.problems[0]?.message ?? 'Sepetinizi kontrol edin.', { problems: quote.problems });
      }
      // Tutar bağı (denetim B11): müşteri ekranda ne gördüyse siparişi o tutara onaylamış olmalı.
      const totalProblem = expectedTotalProblem(body.expectedTotalKurus, quote, { required: expectedTotalRequired(app.config) });
      if (totalProblem) throw totalProblem;
      validatePayment(branch, body, quote.totalKurus);

      const channels = token ? null : await loadVerificationChannels(app.db, tenant, branch.id, app.config);
      const flowA = Boolean(token);
      const waCode = !flowA && Boolean(channels?.waConnected);
      const statusNotifyChannel = flowA || waCode ? 'whatsapp' : channels?.smsAvailable ? 'sms' : 'none';

      let order: OrderRow;
      try {
        order = await app.db.transaction(async (tx) => {
          // Kimlik yalnız DOĞRULANMIŞ kaynaktan gelir: Akış A'da bağlantının (WhatsApp) müşterisi. Akış B'de sipariş
          // müşterisiz doğar; kayıt, ad ve adres doğrulamada bağlanır (attachVerifiedCustomer). Kara liste yalnız okunur.
          const customer = token?.customerId ? await attachCustomerFromLink(tx, tenant.id, token.customerId, body.customerName) : undefined;
          if (customer?.isBlocked || (await isPhoneBlocked(tx, tenant.id, phone))) throw orderingUnavailable();
          const neighborhood = zoneMatch?.neighborhood ?? body.neighborhood?.trim() ?? null;
          const cash = body.paymentMethod === 'cash_on_delivery';
          const created = await insertOrderWithItems(
            tx,
            {
              tenantId: tenant.id,
              branchId: branch.id,
              status: flowA ? 'new' : 'awaiting_customer',
              channel: flowA ? 'wa_link' : 'web',
              fulfillmentType: body.fulfillmentType,
              quote,
              zone: zoneMatch ? { id: zoneMatch.zone.id, name: zoneMatch.zone.name } : null,
              neighborhood: body.fulfillmentType === 'delivery' ? neighborhood : null,
              addressLine: body.fulfillmentType === 'delivery' ? (body.addressLine?.trim() ?? null) : null,
              directions: body.fulfillmentType === 'delivery' ? body.directions?.trim() || null : null,
              lat: body.fulfillmentType === 'delivery' ? (body.lat ?? null) : null,
              lng: body.fulfillmentType === 'delivery' ? (body.lng ?? null) : null,
              customerId: customer?.id ?? null,
              customerName: body.customerName.trim(),
              customerPhone: phone,
              paymentMethod: body.paymentMethod,
              mealCardBrand: body.paymentMethod === 'meal_card_on_delivery' ? (body.mealCardBrand ?? null) : null,
              changeForKurus: cash && body.changeForKurus ? body.changeForKurus : null,
              wantsCutlery: body.wantsCutlery,
              note: body.note?.trim() || null,
              verificationMethod: flowA ? 'wa_link' : null,
              verifiedAt: flowA ? now : null,
              conversationId: token?.conversationId ?? null,
              linkTokenId: token?.id ?? null,
              idempotencyKey: body.idempotencyKey,
              confirmationIp: clientIp(request),
              confirmationUserAgent: request.headers['user-agent'] ?? null,
              statusNotifyChannel,
              sourceMeta: {
                // Konumsuz seçilen poligon/yarıçap bölgesi: ücret/minimum müşteri beyanına dayanır (kartta işaretli)
                ...(body.fulfillmentType === 'delivery' && zoneMatch?.declared ? { zoneDeclared: true } : {}),
                // Hangi metni onayladı (08 §7.5): sürüm + metin içerik özeti. Özet 0906'dan beri kabul satırında da
                // (`legal_acceptances.text_digest`); siparişteki kopya geriye uyumluluk için kalır.
                legal: { version: LEGAL_DOCUMENT_VERSION, textDigest: legalGate.textDigest },
                requestDigest,
                // Akış B: seçim saklanır, çerez ancak SMS kodu eşleşince yazılır (sms-verify)
                ...(!flowA && body.rememberDevice === true ? { rememberDevice: true } : {}),
              },
            },
            { type: 'customer' },
          );
          await tx.insert(legalAcceptances).values(
            (['on_bilgilendirme', 'mesafeli_satis'] as const).map((document) => ({
              tenantId: tenant.id,
              orderId: created.id,
              document,
              version: LEGAL_DOCUMENT_VERSION,
              textDigest: legalGate.textDigest,
              ip: clientIp(request),
              userAgent: request.headers['user-agent']?.slice(0, 300) ?? null,
            })),
          );
          await saveOrderContract(tx, { tenant, branch, order: created, quote, version: LEGAL_DOCUMENT_VERSION, busyExtraMinutes: state.state === 'busy' ? state.busyExtraMinutes : 0 });
          if (customer) await rememberOrderAddress(tx, created, customer.id);
          if (waCode) await createVerificationCode(tx, tenant.id, created.id, now);
          return created;
        });
      } catch (err) {
        // Eşzamanlı aynı anahtar: ilk kaydın yanıtını döndür
        if (isUniqueViolation(err)) {
          const dup = await findByIdempotencyKey(app.db, tenant.id, body.idempotencyKey);
          if (dup) {
            if (!sameOrderRequest(dup, requestDigest)) throw orderAlreadyCreated(app.config, dup);
            return buildCreateResponse(app.db, app.config, tenant, dup);
          }
        }
        throw err;
      }

      // "Bu cihazda hatırla" yalnız açık seçimle (03 §4.4 opt-in) ve yalnız Akış A'da: Akış B'de telefon bu noktada
      // DOĞRULANMAMIŞTIR; çerez verilirse numarayı bilen herkes o müşterinin adını ve adresini okuyabilir.
      if (body.rememberDevice === true) rememberVerifiedDevice(reply, app.config, tenant.slug, token, order.customerId);
      request.log.info({ orderId: order.id, number: order.number, flow: flowA ? 'A' : 'B', status: order.status }, 'storefront siparişi');
      return buildCreateResponse(app.db, app.config, tenant, order);
    },
  );

  // -------------------------------------------------------------------------
  // POST /store/orders/:orderId/sms-otp — WhatsApp'sız mod doğrulama kodu (03 §3.2.1)
  app.post(
    '/orders/:orderId/sms-otp',
    { schema: { params: orderIdParams, body: smsOtpRequestSchema, response: { 200: smsOtpResponseSchema } } },
    async (request) => {
      const [order] = await app.db.select().from(orders).where(eq(orders.id, request.params.orderId));
      if (!order) throw notFound('Sipariş bulunamadı.');
      if (order.status !== 'awaiting_customer') throw conflict('not_awaiting_verification', 'Bu sipariş doğrulama beklemiyor.');
      const [tenant] = await app.db.select().from(tenants).where(eq(tenants.id, order.tenantId));
      const channels = await loadVerificationChannels(app.db, tenant!, order.branchId, app.config);
      if (!channels.smsAvailable) throw conflict('sms_unavailable', 'SMS ile doğrulama şu an kullanılamıyor. Lütfen işletmeyi arayın.');

      const raw = request.body.phone ?? order.customerPhone ?? '';
      const phone = normalizeTrMobile(raw);
      if (!phone) {
        const foreign = raw.startsWith('+') && !raw.replace(/\s/g, '').startsWith('+90');
        throw fieldError(
          'phone',
          foreign
            ? 'Yabancı numaralara SMS gönderemiyoruz. WhatsApp ile doğrulayabilir ya da işletmeyi arayabilirsiniz.'
            : 'Cep telefonu numarası 10 haneli olmalı (5xx xxx xx xx).',
          foreign ? 'foreign_phone' : 'validation_error',
        );
      }

      await assertActivatable(tenant!, order.branchId);
      if (await isPhoneBlocked(app.db, order.tenantId, phone)) throw orderingUnavailable();

      const code = generateNumericCode(6);
      const expiresAt = new Date(Date.now() + OTP_TTL_MS);
      const capped = await app.db.transaction(async (tx) => {
        // Sayım + ekleme tek sırada: eşzamanlı istekler sınırı birlikte aşamasın
        await tx.execute(sql`select pg_advisory_xact_lock(${OTP_LOCK_KEY})`);
        const [last] = await tx
          .select()
          .from(otpVerifications)
          .where(eq(otpVerifications.orderId, order.id))
          .orderBy(desc(otpVerifications.createdAt))
          .limit(1);
        if (last && Date.now() - last.createdAt.getTime() < OTP_RESEND_MS) {
          const wait = Math.ceil((OTP_RESEND_MS - (Date.now() - last.createdAt.getTime())) / 1000);
          throw new AppError(429, 'rate_limited', `Yeni kod için ${wait} sn bekleyin.`, { retryAfterSec: wait });
        }
        enforceRateLimit(otpIpLimiter, rateLimitIp(request));
        enforceRateLimit(otpPhoneLimiter, phone);
        enforceRateLimit(otpPhoneDayLimiter, phone);
        const cap = await otpHourlyCap(tx, order.tenantId);
        if (cap) return cap;

        const [otp] = await tx
          .insert(otpVerifications)
          .values({
            tenantId: order.tenantId,
            orderId: order.id,
            phoneE164: phone,
            codeHash: hmacSha256Hex(app.config.SESSION_SECRET, `otp:${order.id}:${code}`),
            expiresAt,
          })
          .returning({ id: otpVerifications.id });
        await enqueueJob(tx, {
          queue: 'notify',
          type: 'sms.send',
          tenantId: order.tenantId,
          payload: {
            tenantId: order.tenantId,
            orderId: order.id,
            to: phone,
            body: sms01Otp({ isletme: tenant!.name, kod: code }),
            purpose: 'otp',
            countsTowardQuota: true,
            notAfter: expiresAt.toISOString(),
            otpId: otp!.id,
          },
        });
        return null;
      });
      if (capped) {
        alertOtpHourlyCap({ log: request.log, config: app.config }, capped, order.tenantId);
        throw new AppError(429, 'rate_limited', 'Şu an çok fazla doğrulama kodu isteniyor. Lütfen işletmeyi arayın.');
      }
      return { ok: true as const, phoneMasked: maskPhone(phone), expiresAt: expiresAt.toISOString(), resendAfterSec: 60 };
    },
  );

  // POST /store/orders/:orderId/sms-verify — kod doğruysa awaiting_customer → new (verification_method sms_otp)
  app.post(
    '/orders/:orderId/sms-verify',
    { schema: { params: orderIdParams, body: smsVerifyRequestSchema, response: { 200: smsVerifyResponseSchema } } },
    async (request, reply) => {
      enforceRateLimit(verifyIpLimiter, rateLimitIp(request));
      const [order] = await app.db.select().from(orders).where(eq(orders.id, request.params.orderId));
      if (!order) throw notFound('Sipariş bulunamadı.');
      const url = trackingUrl(app.config.APP_BASE_URL, order.id, app.config.TRACKING_SECRET);
      if (order.status !== 'awaiting_customer') {
        if (order.verificationMethod === 'sms_otp') return { ok: true as const, status: order.status, trackingUrl: url };
        throw conflict('not_awaiting_verification', 'Bu sipariş doğrulama beklemiyor.');
      }
      const [tenant] = await app.db.select().from(tenants).where(eq(tenants.id, order.tenantId));
      // Kod tüketilmeden önce: dükkan kapandıysa ya da durdurduysa sipariş açılmaz (müşteri boşuna beklemesin)
      await assertActivatable(tenant!, order.branchId);
      const [otp] = await app.db
        .select()
        .from(otpVerifications)
        .where(and(eq(otpVerifications.orderId, order.id), sql`${otpVerifications.verifiedAt} is null`))
        .orderBy(desc(otpVerifications.createdAt))
        .limit(1);
      if (!otp || otp.expiresAt.getTime() <= Date.now()) {
        throw new AppError(410, 'code_expired', 'Kodun süresi doldu. Yeni kod isteyin.');
      }
      const locked = () => new AppError(422, 'code_locked', 'Çok fazla hatalı deneme yapıldı. Yeni kod isteyin.');
      // Hak KARŞILAŞTIRMADAN ÖNCE ve koşullu düşülür: aynı anda gelen istekler 5 denemeyi birlikte aşamaz
      const [taken] = await app.db
        .update(otpVerifications)
        .set({ attempts: sql`${otpVerifications.attempts} + 1` })
        .where(and(eq(otpVerifications.id, otp.id), lt(otpVerifications.attempts, OTP_MAX_ATTEMPTS), isNull(otpVerifications.verifiedAt)))
        .returning({ attempts: otpVerifications.attempts });
      if (!taken) throw locked();
      const expected = hmacSha256Hex(app.config.SESSION_SECRET, `otp:${order.id}:${request.body.code}`);
      if (!safeEqual(expected, otp.codeHash)) {
        const left = Math.max(0, OTP_MAX_ATTEMPTS - taken.attempts);
        if (left === 0) throw locked();
        throw new AppError(422, 'invalid_code', `Kod hatalı. ${left} deneme hakkınız kaldı.`, { remainingAttempts: left });
      }
      const { result, customerId } = await app.db.transaction(async (tx) => {
        await tx.update(otpVerifications).set({ verifiedAt: new Date() }).where(eq(otpVerifications.id, otp.id));
        // Sipariş, formda yazılan numaraya değil KODUN GİTTİĞİ numaranın müşterisine bağlanır
        const customer = await attachVerifiedCustomer(tx, order, otp.phoneE164);
        if (customer.isBlocked) throw orderingUnavailable();
        const moved = await transitionOrder(tx, {
          orderId: order.id,
          tenantId: order.tenantId,
          to: 'new',
          actor: { type: 'customer' },
          extra: {
            verificationMethod: 'sms_otp',
            verifiedAt: new Date(),
            customerId: customer.id,
            customerPhone: otp.phoneE164,
            statusNotifyChannel: 'sms',
          },
        });
        return { result: moved, customerId: customer.id };
      });
      // "Bu cihazda hatırla": yalnız kod GERÇEKTEN bu istekte eşleştiyse ve doğrulanan numaranın müşterisi için
      if (result.changed && (order.sourceMeta as { rememberDevice?: unknown } | null)?.rememberDevice === true) {
        setCustomerCookie(reply, app.config, tenant!.slug, customerId);
      }
      return { ok: true as const, status: result.order.status, trackingUrl: url };
    },
  );

  // -------------------------------------------------------------------------
  // GET /store/track/:token — takip sayfası (03 §7)
  app.get('/track/:token', { schema: { params: tokenParams, response: { 200: trackResponseExtSchema } } }, async (request, reply) => {
    noStore(reply);
    const { order, tenant } = await loadTracked(app.db, app.config, request.params.token);
    return buildTrackView(app.db, { order, tenant, config: app.config });
  });

  // GET /store/track/:token/contract — "Onayladığınız sözleşme" (03 §7.6): sipariş anında saklanan örnek
  app.get('/track/:token/contract', { schema: { params: tokenParams, response: { 200: orderContractResponseSchema } } }, async (request, reply) => {
    noStore(reply);
    const { order } = await loadTracked(app.db, app.config, request.params.token);
    return loadOrderContract(app.db, order, { masked: true });
  });

  // POST /store/track/:token/cancel — new/awaiting → doğrudan iptal; accepted+ → iptal talebi (03 §7.4)
  app.post(
    '/track/:token/cancel',
    { schema: { params: tokenParams, body: trackCancelRequestSchema.optional(), response: { 200: trackCancelResponseSchema } } },
    async (request, reply) => {
      noStore(reply);
      const { order } = await loadTracked(app.db, app.config, request.params.token);
      const note = request.body?.reason?.trim() || null;
      // Karar satır kilidi altında verilir: işletme aynı anda onayladıysa doğrudan iptal değil iptal talebi olur
      // (00 §7: accepted ve sonrasında müşteri yalnız iptal talebi gönderir).
      return app.db.transaction(async (tx) => {
        const [locked] = await tx.select().from(orders).where(eq(orders.id, order.id)).for('update');
        if (!locked) throw notFound('Sipariş bulunamadı.');
        if (locked.status === 'awaiting_customer' || locked.status === 'new') {
          const r = await transitionOrder(tx, {
            orderId: locked.id,
            tenantId: locked.tenantId,
            to: 'cancelled',
            actor: { type: 'customer' },
            cancelledBy: 'customer',
            reason: 'customer_request',
            note,
            expectedVersion: locked.version,
          });
          return { result: 'cancelled' as const, status: r.order.status };
        }
        if (locked.status === 'accepted' || locked.status === 'preparing' || locked.status === 'ready' || locked.status === 'on_the_way') {
          const inserted = await tx
            .insert(cancellationRequests)
            .values({ tenantId: locked.tenantId, orderId: locked.id, reason: note })
            .onConflictDoNothing()
            .returning({ id: cancellationRequests.id });
          if (!inserted.length) throw conflict('cancel_request_exists', 'İptal talebiniz zaten iletildi.');
          const [updated] = await tx
            .update(orders)
            .set({ cancelRequestedAt: new Date(), version: locked.version + 1 })
            .where(eq(orders.id, locked.id))
            .returning();
          await tx.insert(orderEvents).values({
            tenantId: locked.tenantId,
            orderId: locked.id,
            type: 'cancel_requested',
            actorType: 'customer',
            note,
            data: { requestId: inserted[0]!.id },
          });
          await emitOrderUpdated(tx, { order: updated!, change: 'cancel_request' });
          return { result: 'requested' as const, status: locked.status };
        }
        throw conflict('invalid_transition', 'Bu sipariş artık iptal edilemez.');
      });
    },
  );

  // POST /store/track/:token/review — yalnız delivered, tek sefer (03 §7.5)
  app.post(
    '/track/:token/review',
    { schema: { params: tokenParams, body: reviewRequestSchema, response: { 200: okResponseSchema } } },
    async (request, reply) => {
      noStore(reply);
      const { order } = await loadTracked(app.db, app.config, request.params.token);
      if (order.status !== 'delivered') throw conflict('review_not_allowed', 'Teslim edilmemiş sipariş değerlendirilemez.');
      await app.db.transaction(async (tx) => {
        const rows = await tx
          .insert(reviews)
          .values({
            tenantId: order.tenantId,
            orderId: order.id,
            customerId: order.customerId,
            rating: request.body.rating,
            comment: request.body.comment?.trim() || null,
          })
          .onConflictDoNothing()
          .returning({ id: reviews.id });
        if (!rows.length) throw conflict('review_exists', 'Bu sipariş zaten değerlendirildi. Teşekkür ederiz.');
        await tx.insert(orderEvents).values({
          tenantId: order.tenantId,
          orderId: order.id,
          type: 'reviewed',
          actorType: 'customer',
          reason: request.body.rating,
        });
        if (request.body.rating === 'bad') await emitOrderUpdated(tx, { order, change: 'review_bad' });
      });
      return { ok: true as const };
    },
  );
};

export default routes;

