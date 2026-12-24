// Hesap uçları (14 §12.5; 00 §12a madde 12): ekranda ilk parola, "Parolamı unuttum", tek kullanımlık bağlantı ve e-posta
// doğrulama. `/auth` altında kayıtlıdır (app.ts).
//
// Belirteç hiçbir yolda (URL) yer almaz, yalnız gövdededir; bağlantıyı açmak (GET /panel/parola) buraya hiç gelmez.
// Günlüğe adres maskeli yazılır, belirteç hiç yazılmaz.

import {
  accountResponseSchema,
  emailChangeRequestSchema,
  emailVerifyRequestSchema,
  maskPhone,
  normalizeTrMobile,
  okResponseSchema,
  passwordCompleteRequestSchema,
  passwordCompleteResponseSchema,
  passwordFirstRequestSchema,
  passwordForgotRequestSchema,
  passwordForgotResponseSchema,
  phoneVerificationConfirmSchema,
  phoneVerificationStartedSchema,
  phoneVerificationStatusSchema,
  tokenInspectRequestSchema,
  tokenInspectResponseSchema,
} from '@siparis/core';
import { auditLog, memberships, phoneVerifications, tenants, users, type Database } from '@siparis/db';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { maskEmail } from '../email/types';
import { audit, auditActor } from '../lib/audit';
import { badRequest, conflict, forbidden, tooManyRequests, unauthorized } from '../lib/errors';
import { hashPassword } from '../lib/password';
import { RATE_LIMITS, clientIp, createRateLimiter, enforceRateLimit, rateLimitIp } from '../lib/rate-limit';
import { sha256Hex } from '../lib/tokens';
import { requireAuth, requireTenantRole } from '../plugins/auth';
import { emailChannelState, enqueueEmail } from '../services/account-email/index';
import { dropPendingInvitesOfOwned, loadAccountStatus, otherMembersOfOwned, removeMembersAccess, requestLinkEmail, requestedLinkEmails } from '../services/auth/account';
import {
  accountTokensAllowed,
  afterPasswordChange,
  consumeAccountToken,
  dropUserSessions,
  findUsableToken,
  issueAccountToken,
  revokeAccountTokens,
} from '../services/auth/account-tokens';
import { listMemberships } from '../services/auth/dto';
import { confirmPhoneVerification, consumePhoneVerification, isPhoneVerificationAvailable, startPhoneVerification } from '../services/auth/phone-verification';
import { SESSION_COOKIE, SESSION_TTL, createSession, destroySessionByToken, setSessionCookie } from '../services/auth/sessions';
import { isTotpEnabled } from '../services/auth/totp';
import { isUniqueViolation } from '../services/settings/common';
import { invitationNeedsPassword } from '../services/staff/invitations';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Yanıt süresinden hesap varlığı okunmasın (14 §12.5). */
export const FORGOT_MIN_MS = 400;
const RESEND_PER_HOUR = 3;
const RESEND_PER_DAY = 6;
const EMAIL_CHANGE_PER_DAY = 3;
/** Hesap başına günlük doğrulama SMS'i (numara, IP ve platform sınırlarına ek; services/auth/phone-verification.ts) */
const PHONE_CODES_PER_DAY = 3;

const tokenInvalid = () => badRequest('Bağlantı geçersiz ya da süresi dolmuş. Yeni bir bağlantı isteyin.', undefined, 'token_invalid');

/** İşletmenin panel üyeliği (kurye dışı, etkin): oturumun ve denetim kaydının işletmesi. */
async function panelTenantId(db: Database, userId: string): Promise<string | null> {
  return (await listMemberships(db, userId)).find((m) => m.role !== 'courier')?.tenantId ?? null;
}

const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  const forgotIpLimiter = createRateLimiter(RATE_LIMITS.passwordForgotPerIp);
  const forgotAddressLimiter = createRateLimiter(RATE_LIMITS.passwordForgotPerAddress);
  const tokenLimiter = createRateLimiter(RATE_LIMITS.accountTokenPerIp);
  const emailChangeUserLimiter = createRateLimiter(RATE_LIMITS.accountEmailChangePerUser);
  const emailChangeIpLimiter = createRateLimiter(RATE_LIMITS.accountEmailChangePerIp);

  /** Kişisel oturumun (destek görünümü, kurye ya da platform yöneticisi değil) güncel kullanıcı satırı, kilitli. */
  async function lockSelf(tx: Database, request: FastifyRequest) {
    const auth = request.auth;
    if (!auth) throw unauthorized();
    if (auth.session.kind !== 'user') throw forbidden('Bu işlem yalnız kendi hesabınızla girişte yapılabilir.');
    const [u] = await tx.select().from(users).where(eq(users.id, auth.user.id)).for('update');
    if (!u || u.disabledAt) throw unauthorized();
    if (u.isPlatformAdmin) throw forbidden('Platform yönetim hesabında bu işlem kullanılamaz.');
    return u;
  }

  // POST /auth/password/first — kayıttan sonra parolayı ekranda belirleme (e-posta kanalından bağımsız)
  app.post(
    '/password/first',
    { preHandler: requireAuth(), schema: { body: passwordFirstRequestSchema, response: { 200: accountResponseSchema } } },
    async (request) => {
      const taken = () => conflict('password_already_set', 'Bu hesabın parolası zaten var. Değiştirmek için "Parolamı unuttum" bağlantısını kullanın.');
      const [cur] = await app.db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, request.auth!.user.id));
      if (cur?.hash) throw taken();
      const passwordHash = await hashPassword(request.body.password);
      await app.db.transaction(async (tx) => {
        const u = await lockSelf(tx, request);
        if (u.passwordHash) throw taken();
        const now = new Date();
        await tx.update(users).set({ passwordHash }).where(eq(users.id, u.id));
        // Gönderilmiş karşılama e-postasındaki bağlantı ölmez; artık yalnız adresi doğrular
        await afterPasswordChange(tx, u.id, { now });
        await audit(tx, { ...auditActor(request), action: 'auth.password_set', entityType: 'user', entityId: u.id, data: { via: 'screen' } });
      });
      return { account: await loadAccountStatus(app.db, request.auth!.user.id) };
    },
  );

  // POST /auth/password/forgot — HER ZAMAN aynı yanıt ve süre: hesabın var olup olmadığı anlaşılmaz
  app.post(
    '/password/forgot',
    { schema: { body: passwordForgotRequestSchema, response: { 200: passwordForgotResponseSchema } } },
    async (request) => {
      enforceRateLimit(forgotIpLimiter, `forgot:${rateLimitIp(request)}`);
      const started = Date.now();
      const email = request.body.email.toLowerCase();
      try {
        const emailChannel = await emailChannelState(app.db, app.config);
        // Adres sınırı hesap olsun olmasın aynı sayılır; aşımda yanıt DEĞİŞMEZ, yalnız e-posta gitmez
        if (forgotAddressLimiter.take(`forgot:${sha256Hex(email)}`).ok) {
          await sendResetLink(request, email).catch((err: unknown) => {
            // Hata yanıta yansırsa yalnız kayıtlı adreste görünürdü (varlık sızar)
            // Hatanın kendisi günlüğe yazılmaz: veritabanı hatası iletisi sorgu değerlerini (açık adresi) taşır.
            const e = err as { name?: string; code?: string; cause?: { code?: string } };
            request.log.error({ to: maskEmail(email), error: e.name, code: e.code ?? e.cause?.code }, 'parola sıfırlama bağlantısı kuyruğa yazılamadı');
          });
        }
        return { ok: true as const, emailChannel };
      } finally {
        await delay(Math.max(0, FORGOT_MIN_MS - (Date.now() - started)));
      }
    },
  );

  async function sendResetLink(request: FastifyRequest, email: string): Promise<void> {
    const [u] = await app.db.select().from(users).where(eq(users.email, email));
    if (!u || !accountTokensAllowed(u)) return;
    const tenantId = await panelTenantId(app.db, u.id);
    // Yalnız kurye olan (ya da hiçbir işletmeye üye olmayan) hesap parola kullanmaz. Bekleyen daveti olan ise kullanır:
    // eski iş yerinin verdiği parolayı bilmiyorsa daveti başka türlü kabul edemez
    if (!tenantId && !(await invitationNeedsPassword(app.db, u))) return;
    const now = new Date();
    await app.db.transaction(async (tx) => {
      const tokenId = randomUUID();
      const row = await enqueueEmail(tx, { purpose: 'password_reset', userId: u.id, dedupeKey: `pwreset:${tokenId}`, tokenId }, now);
      // Sıfırlama sınırı aşıldı: e-posta gitmeyecek, eldeki geçerli bağlantı da öldürülmesin
      if (row?.status !== 'pending') return;
      await issueAccountToken(tx, app.config, { userId: u.id, purpose: 'reset_password', now, tokenId });
      await audit(tx, { tenantId, action: 'auth.password_reset_requested', entityType: 'user', entityId: u.id, ip: clientIp(request) });
    });
  }

  // POST /auth/token/inspect — bağlantı sayfası neyi göstereceğini sorar; belirteç TÜKETİLMEZ
  app.post(
    '/token/inspect',
    { schema: { body: tokenInspectRequestSchema, response: { 200: tokenInspectResponseSchema } } },
    async (request) => {
      enforceRateLimit(tokenLimiter, `token:${rateLimitIp(request)}`);
      const t = await findUsableToken(app.db, request.body.token);
      if (!t) return { valid: false, mode: null, emailMasked: null, expiresAt: null, otherMembers: [] };
      const review = t.mode !== 'verify_email' && !t.user.emailVerifiedAt ? await otherMembersOfOwned(app.db, t.user.id) : [];
      return {
        valid: true,
        mode: t.mode,
        emailMasked: maskEmail(t.user.email),
        expiresAt: t.token.expiresAt.toISOString(),
        otherMembers: review.map((m) => ({ name: m.name, role: m.role })),
      };
    },
  );

  // POST /auth/password/complete — bağlantıyla parola belirleme ya da sıfırlama
  app.post(
    '/password/complete',
    { schema: { body: passwordCompleteRequestSchema, response: { 200: passwordCompleteResponseSchema } } },
    async (request, reply) => {
      enforceRateLimit(tokenLimiter, `token:${rateLimitIp(request)}`);
      const { token, password } = request.body;
      const seen = await findUsableToken(app.db, token);
      if (!seen || seen.mode === 'verify_email') throw tokenInvalid();
      const passwordHash = await hashPassword(password);
      const ip = clientIp(request);

      const done = await app.db.transaction(async (tx) => {
        const now = new Date();
        // Kullanıcı satırı kilitlenir ve bağlantı kilit altında yeniden çözülür: iki istekten yalnız biri kazanır, bu
        // arada parola ekranda belirlendiyse ya da adres değiştiyse bağlantı artık parola yazamaz
        await tx.select({ id: users.id }).from(users).where(eq(users.id, seen.user.id)).for('update');
        const t = await findUsableToken(tx, token, now);
        if (!t || t.mode === 'verify_email' || !(await consumeAccountToken(tx, t.token.id, now))) throw tokenInvalid();
        const u = t.user;
        // Adres ilk kez şimdi kanıtlanıyor: hesabı bir başkası açmışsa eklediği kişiler sessizce içeride kalmasın
        const others = u.emailVerifiedAt ? [] : await otherMembersOfOwned(tx, u.id);
        if (others.length && !request.body.otherMembers) {
          throw conflict('access_review_required', 'Bu hesabın işletmesinde başka kişiler de var. Erişimlerinin kalıp kalmayacağını seçin.');
        }
        const removed = request.body.otherMembers === 'remove' ? others : [];
        await removeMembersAccess(tx, removed, now);
        if (!u.emailVerifiedAt) await dropPendingInvitesOfOwned(tx, u.id);
        const hadPassword = u.passwordHash !== null;
        await tx
          .update(users)
          .set({ passwordHash, emailVerifiedAt: u.emailVerifiedAt ?? now, passwordSetByOtherAt: null, passwordSetByTenantId: null })
          .where(eq(users.id, u.id));
        await afterPasswordChange(tx, u.id, { now, verified: true });
        const sessionsEnded = await dropUserSessions(tx, u.id);
        const tenantId = await panelTenantId(tx, u.id);
        await audit(tx, {
          tenantId,
          actorUserId: u.id,
          action: t.mode === 'set_password' ? 'auth.password_set' : 'auth.password_reset',
          entityType: 'user',
          entityId: u.id,
          data: { via: 'email_link', sessionsEnded, ...(others.length ? { otherMembers: request.body.otherMembers } : {}) },
          ip,
        });
        for (const m of removed) {
          await audit(tx, { tenantId: m.tenantId, actorUserId: u.id, action: 'staff.update', entityType: 'user', entityId: m.userId, data: { changes: ['disabled'], via: 'access_review' }, ip });
        }
        if (t.mode === 'reset_password' && hadPassword) {
          await enqueueEmail(
            tx,
            { purpose: 'password_changed', userId: u.id, dedupeKey: `pwchanged:${t.token.id}`, data: { via: 'reset', sessionsClosed: true, changedAt: now.toISOString() } },
            now,
          );
        }
        // Sıfırlama ikinci adımı ATLATMAZ: TOTP açıksa kullanıcı giriş ekranından kodla girer
        if (isTotpEnabled(u) || !tenantId) return null;
        await tx.update(users).set({ lastLoginAt: now }).where(eq(users.id, u.id));
        return createSession(tx, { userId: u.id, kind: 'user', tenantId, ttlMs: SESSION_TTL.user, ip, userAgent: request.headers['user-agent'] ?? null });
      });

      if (!done) return { ok: true as const, signedIn: false };
      // Bu tarayıcıda başka hesabın oturumu açıksa kapanır (girişteki kuralla aynı)
      const old = request.cookies?.[SESSION_COOKIE];
      if (old) await destroySessionByToken(app.db, old);
      setSessionCookie(reply, app.config, done.token, done.session.expiresAt);
      return { ok: true as const, signedIn: true };
    },
  );

  // POST /auth/email/verify — oturum gerekmez ve açmaz (bağlantı başka cihazda açılabilir)
  app.post('/email/verify', { schema: { body: emailVerifyRequestSchema, response: { 200: okResponseSchema } } }, async (request) => {
    enforceRateLimit(tokenLimiter, `token:${rateLimitIp(request)}`);
    const seen = await findUsableToken(app.db, request.body.token);
    if (!seen || seen.mode !== 'verify_email') throw tokenInvalid();
    await app.db.transaction(async (tx) => {
      const now = new Date();
      await tx.select({ id: users.id }).from(users).where(eq(users.id, seen.user.id)).for('update');
      const t = await findUsableToken(tx, request.body.token, now);
      if (!t || t.mode !== 'verify_email' || !(await consumeAccountToken(tx, t.token.id, now))) throw tokenInvalid();
      await tx.update(users).set({ emailVerifiedAt: t.user.emailVerifiedAt ?? now }).where(eq(users.id, t.user.id));
      await revokeAccountTokens(tx, t.user.id, ['set_password', 'verify_email'], now);
      await audit(tx, {
        tenantId: await panelTenantId(tx, t.user.id),
        actorUserId: t.user.id,
        action: 'auth.email_verified',
        entityType: 'user',
        entityId: t.user.id,
        ip: clientIp(request),
      });
    });
    return { ok: true as const };
  });

  // POST /auth/email/resend — doğrulama (parolasızsa karşılama) e-postasını yeniden ister. Yalnız işletme SAHİBİ: personel
  // hesapları üzerinden başkalarının adreslerine e-posta attırılmasın
  app.post('/email/resend', { preHandler: requireTenantRole(['owner']), schema: { response: { 200: accountResponseSchema } } }, async (request) => {
    await app.db.transaction(async (tx) => {
      const u = await lockSelf(tx, request);
      if (u.emailVerifiedAt) throw conflict('email_verified', 'E-posta adresiniz zaten doğrulanmış.');
      if (!u.email) throw badRequest('Hesabınızda e-posta adresi yok.', undefined, 'email_missing');
      const now = new Date();
      if ((await requestedLinkEmails(tx, u.id, HOUR, now)) >= RESEND_PER_HOUR) throw tooManyRequests(HOUR / 1000);
      if ((await requestedLinkEmails(tx, u.id, DAY, now)) >= RESEND_PER_DAY) throw tooManyRequests(DAY / 1000);
      if (await requestLinkEmail(tx, u, request.auth!.tenantId, now)) {
        await audit(tx, { ...auditActor(request), action: 'auth.email_resend', entityType: 'user', entityId: u.id });
      }
    });
    return { account: await loadAccountStatus(app.db, request.auth!.user.id) };
  });

  // PATCH /auth/email — yalnız işletme sahibi ve adres henüz doğrulanmamışken (kayıtta yanlış yazılan adresi düzeltme)
  app.patch(
    '/email',
    { preHandler: requireTenantRole(['owner']), schema: { body: emailChangeRequestSchema, response: { 200: accountResponseSchema } } },
    async (request) => {
      // Başarısız denemeler de sayılır: "bu e-posta kayıtlı" yanıtı adres yoklamaya yaramasın
      enforceRateLimit(emailChangeUserLimiter, `email_change:${request.auth!.user.id}`);
      enforceRateLimit(emailChangeIpLimiter, `email_change:${rateLimitIp(request)}`);
      const email = request.body.email.toLowerCase();
      const taken = () => conflict('email_taken', 'Bu e-posta ile kayıtlı bir hesap var.');
      try {
        await app.db.transaction(async (tx) => {
          const u = await lockSelf(tx, request);
          if (u.emailVerifiedAt) {
            throw conflict('email_verified', 'Doğrulanmış e-posta adresi buradan değiştirilemez. destek@yemekgelsin.net adresine yazın.');
          }
          // Bu oturumu parolayı veren işletme de açmış olabilir: adresi kendi kutusuna çevirip bağlantıyı oraya alamasın
          if (u.passwordSetByOtherAt) {
            throw conflict(
              'own_password_required',
              'Parolanızı siz belirlemediniz; e-postanız bu oturumdan değiştirilemez. destek@yemekgelsin.net adresine yazın.',
            );
          }
          if (email === u.email) return;
          const now = new Date();
          const [n] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(auditLog)
            .where(and(eq(auditLog.action, 'auth.email_changed'), eq(auditLog.entityId, u.id), gt(auditLog.createdAt, new Date(now.getTime() - DAY))));
          if (Number(n?.n ?? 0) >= EMAIL_CHANGE_PER_DAY) throw tooManyRequests(DAY / 1000);
          const [hit] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
          if (hit) throw taken();

          await tx.update(users).set({ email }).where(eq(users.id, u.id));
          // Künyedeki adres kayıttan kopyalanmıştır: işletme onu ayrıca değiştirmediyse birlikte düzelir. Yalnız SAHİBİ
          // olduğu işletmelerde (personelin adres değişikliği işletme künyesine dokunmaz)
          if (u.email) {
            const owned = tx
              .select({ id: memberships.tenantId })
              .from(memberships)
              .where(and(eq(memberships.userId, u.id), eq(memberships.role, 'owner'), isNull(memberships.disabledAt)));
            await tx
              .update(tenants)
              .set({ email, version: sql`${tenants.version} + 1` })
              .where(and(inArray(tenants.id, owned), eq(tenants.email, u.email)));
          }
          await revokeAccountTokens(tx, u.id, undefined, now);
          await requestLinkEmail(tx, u, request.auth!.tenantId, now);
          await audit(tx, {
            ...auditActor(request),
            action: 'auth.email_changed',
            entityType: 'user',
            entityId: u.id,
            data: { from: maskEmail(u.email), to: maskEmail(email) },
          });
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw taken();
        throw err;
      }
      return { account: await loadAccountStatus(app.db, request.auth!.user.id) };
    },
  );

  // -------------------------------------------------------------------------
  // Telefon doğrulaması (docs/18 §2): kayıttan SONRA ve isteğe bağlı. SMS yalnız oturum açmış işletme sahibinin hesabında
  // KAYITLI numarasına gider; numara istekten alınmaz, bu yüzden uç başkasına ücretsiz SMS attırmaya yaramaz. SMS kanalı
  // kapalıysa `available: false` döner ve ekran adımı hiç göstermez; kayıt ve kullanım bundan etkilenmez.

  const ownPhone = async (request: FastifyRequest) => {
    const u = await lockSelf(app.db, request);
    return { u, phone: u.phone ? normalizeTrMobile(u.phone) : null };
  };

  app.get(
    '/phone/verification',
    { preHandler: requireTenantRole(['owner']), schema: { response: { 200: phoneVerificationStatusSchema } } },
    async (request) => {
      if (request.auth!.session.kind !== 'user') return { available: false, verified: false, phoneMasked: null };
      const [u] = await app.db.select({ phone: users.phone, at: users.phoneVerifiedAt }).from(users).where(eq(users.id, request.auth!.user.id));
      const phone = u?.phone ? normalizeTrMobile(u.phone) : null;
      const verified = u?.at != null;
      return { available: phone !== null && !verified && (await isPhoneVerificationAvailable(app)), verified, phoneMasked: phone ? maskPhone(phone) : null };
    },
  );

  app.post(
    '/phone/verification/start',
    { preHandler: requireTenantRole(['owner']), schema: { response: { 200: phoneVerificationStartedSchema } } },
    async (request) => {
      const { u, phone } = await ownPhone(request);
      if (!phone) throw badRequest('Hesabınızda Türkiye cep telefonu numarası yok.', undefined, 'phone_missing');
      if (u.phoneVerifiedAt) throw conflict('phone_verified', 'Telefon numaranız zaten doğrulanmış.');
      const [n] = await app.db
        .select({ n: sql<number>`count(*)::int` })
        .from(phoneVerifications)
        .where(and(eq(phoneVerifications.userId, u.id), gt(phoneVerifications.createdAt, new Date(Date.now() - DAY))));
      if (Number(n?.n ?? 0) >= PHONE_CODES_PER_DAY) throw tooManyRequests(DAY / 1000);
      const { verificationId, phoneMasked, resendAfterSec, confirmed } = await startPhoneVerification(
        { db: app.db, config: app.config, log: request.log },
        { purpose: 'signup', phone, ip: rateLimitIp(request), userId: u.id, tenantId: request.auth!.tenantId },
      );
      return { verificationId, phoneMasked, resendAfterSec, confirmed };
    },
  );

  app.post(
    '/phone/verification/confirm',
    { preHandler: requireTenantRole(['owner']), schema: { body: phoneVerificationConfirmSchema, response: { 200: phoneVerificationStatusSchema } } },
    async (request) => {
      const { u } = await ownPhone(request);
      const { phone } = await confirmPhoneVerification(app, { purpose: 'signup', userId: u.id, ...request.body });
      await app.db.transaction(async (tx) => {
        const me = await lockSelf(tx, request);
        const current = me.phone ? normalizeTrMobile(me.phone) : null;
        // Kod gönderildikten sonra hesaptaki numara değiştiyse doğrulama o numaraya yazılmaz
        if (current !== phone || !(await consumePhoneVerification(tx, { purpose: 'signup', verificationId: request.body.verificationId, phone }))) {
          throw conflict('phone_changed', 'Telefon numaranız değişmiş. Yeni kod isteyin.');
        }
        await tx.update(users).set({ phoneVerifiedAt: new Date() }).where(eq(users.id, me.id));
        await audit(tx, { ...auditActor(request), action: 'auth.phone_verified', entityType: 'user', entityId: me.id, data: { phone: maskPhone(phone) } });
      });
      return { available: false, verified: true, phoneMasked: maskPhone(phone) };
    },
  );
};

export default accountRoutes;
