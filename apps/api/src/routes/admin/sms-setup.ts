// "SMS (Netgsm) kurulumu" (docs/18 §2): yalnız platform_owner (izin sms:setup). Durum dışındaki her çağrı başarılı da
// olsa başarısız da olsa denetim kaydına yazılır; kayıtta telefon, kod ya da gizli değer yoktur.
//   GET  /admin/sms/setup                  durum (anahtar yalnız var/yok)
//   POST /admin/sms/setup/check            token + GET /senders + GET /balance (SMS göndermez)
//   POST /admin/sms/setup/test-otp         yöneticinin kendi numarasına doğrulama kodu (müşteri koduyla aynı kanal)
//   POST /admin/sms/setup/test-otp/verify  gelen kodu doğrula
//   POST /admin/sms/setup/test-info        yöneticinin kendi numarasına bilgilendirme SMS'i

import { maskPhone } from '@siparis/core';
import {
  adminSmsCheckSchema,
  adminSmsSetupStatusSchema,
  adminSmsTestInfoSchema,
  adminSmsTestOtpBodySchema,
  adminSmsTestOtpSchema,
  adminSmsTestVerifyBodySchema,
  adminSmsTestVerifySchema,
} from '@siparis/core/admin/sms-setup';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '../../lib/errors';
import { clientIp, createRateLimiter, enforceRateLimit } from '../../lib/rate-limit';
import { adminOwnPhone, checkNetgsmAccount, sendTestInfo, smsSetupStatus } from '../../services/admin/sms-setup';
import { adminActor, adminAudit, requireAdmin } from '../../services/admin/util';
import { confirmPhoneVerification, startPhoneVerification } from '../../services/auth/phone-verification';

const routes: FastifyPluginAsyncZod = async (app) => {
  const guard = requireAdmin('sms:setup');
  const checkLimiter = createRateLimiter({ limit: 10, windowMs: 10 * 60_000 });
  // Kod denemesinin sınırı veritabanındadır (services/auth/phone-verification.ts); bilgilendirme için burada
  const infoLimiter = createRateLimiter({ limit: 3, windowMs: 10 * 60_000 });
  const deps = (request: FastifyRequest) => ({ db: app.db, config: app.config, log: request.log });

  async function audited<T>(request: FastifyRequest, action: string, fn: () => Promise<T>, dataOf?: (r: T) => Record<string, unknown>): Promise<T> {
    const actor = adminActor(request);
    const entry = (data: Record<string, unknown>) => adminAudit(app.db, actor, { action, entityType: 'platform_sms', data: { provider: app.config.SMS_PROVIDER, ...data } });
    let result: T;
    try {
      result = await fn();
    } catch (err) {
      const details = err instanceof AppError ? (err.details as { code?: unknown } | undefined) : undefined;
      await entry({ ok: false, error: err instanceof AppError ? err.code : 'internal_error', ...(typeof details?.code === 'string' ? { smsCode: details.code } : {}) });
      throw err;
    }
    await entry({ ok: true, ...(dataOf?.(result) ?? {}) });
    return result;
  }

  app.get('/sms/setup', { preHandler: guard, schema: { response: { 200: adminSmsSetupStatusSchema } } }, async (request) =>
    smsSetupStatus(deps(request), adminActor(request).userId),
  );

  app.post('/sms/setup/check', { preHandler: guard, schema: { response: { 200: adminSmsCheckSchema } } }, async (request) =>
    audited(
      request,
      'admin.sms_setup_check',
      async () => {
        enforceRateLimit(checkLimiter, adminActor(request).userId);
        return checkNetgsmAccount(deps(request));
      },
      (r) => ({ headerOk: r.headerOk, balanceLow: r.balance.low }),
    ),
  );

  app.post(
    '/sms/setup/test-otp',
    { preHandler: guard, schema: { body: adminSmsTestOtpBodySchema, response: { 200: adminSmsTestOtpSchema } } },
    async (request) =>
      audited(
        request,
        'admin.sms_setup_test_otp',
        async () => {
          const { userId } = adminActor(request);
          // Profilde numara varsa YALNIZ ona gider; gövdedeki numara o durumda yok sayılır
          const phone = (await adminOwnPhone(app.db, userId)) ?? request.body.phone ?? '';
          const r = await startPhoneVerification(deps(request), { purpose: 'platform_test', phone, userId, ip: clientIp(request) });
          return { ...r, expiresAt: r.expiresAt.toISOString() };
        },
        (r) => ({ confirmed: r.confirmed }),
      ),
  );

  app.post(
    '/sms/setup/test-otp/verify',
    { preHandler: guard, schema: { body: adminSmsTestVerifyBodySchema, response: { 200: adminSmsTestVerifySchema } } },
    async (request) =>
      audited(request, 'admin.sms_setup_test_verify', async () => {
        const { phone } = await confirmPhoneVerification(deps(request), { purpose: 'platform_test', userId: adminActor(request).userId, ...request.body });
        return { ok: true as const, phoneMasked: maskPhone(phone) };
      }),
  );

  app.post('/sms/setup/test-info', { preHandler: guard, schema: { response: { 200: adminSmsTestInfoSchema } } }, async (request) =>
    audited(
      request,
      'admin.sms_setup_test_info',
      async () => {
        const { userId } = adminActor(request);
        enforceRateLimit(infoLimiter, userId);
        return sendTestInfo(deps(request), userId);
      },
      (r) => ({ confirmed: r.confirmed }),
    ),
  );
};

export default routes;
