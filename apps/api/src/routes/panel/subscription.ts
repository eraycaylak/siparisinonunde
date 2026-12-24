// Panelden abonelik (04 §7.13; 00 §9; 08 §6; sözleşmeler: core/contracts/subscription.ts). Yalnız işletme sahibi.
//
// Salt-okunur ve askıdaki işletmede de çalışır (ödemek isteyen işletme tam o aşamadadır), bu yüzden panel yazma kapısından
// (menu-guards) GEÇMEZ. Destek oturumu yalnız okur: paket seçimi ve iptal işletmenin kendi iradesidir. İşletme kimliği
// oturumdan gelir; gövdede işletme, fiyat ya da kart alanı yoktur.

import { BILLING_PERIOD_LABELS, PLAN_CODE_LABELS, panelSubscriptionSchema, planRequestSchema, subscriptionCancelSchema } from '@siparis/core';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { alert } from '../../lib/alert';
import { forbidden } from '../../lib/errors';
import { clientIp, createRateLimiter, enforceRateLimit } from '../../lib/rate-limit';
import { requireTenantRole, tenantAuth } from '../../plugins/auth';
import { loadPanelSubscription, requestPlan, scheduleCancellation, undoCancellation, withdrawPlanRequest } from '../../services/subscription/index';

const OWNER_ONLY = ['owner'] as const;

const routes: FastifyPluginAsyncZod = async (app) => {
  // Her talep ve iptal bir e-posta ve bir yönetici uyarısı doğurur
  const limiter = createRateLimiter({ limit: 20, windowMs: 60 * 60_000 });

  const owner = (request: FastifyRequest) => {
    const auth = tenantAuth(request);
    if (auth.session.kind !== 'user') throw forbidden('Aboneliği yalnız işletme sahibi kendi hesabıyla değiştirebilir.', 'impersonation_not_allowed');
    enforceRateLimit(limiter, `subscription:${auth.tenantId}`);
    return { tenantId: auth.tenantId, userId: auth.userId, actorUserId: auth.userId, ip: clientIp(request) };
  };
  const view = (tenantId: string, canAct = true) => loadPanelSubscription(app.db, app.config, tenantId, { canAct });
  const ok = { 200: panelSubscriptionSchema };

  app.get('/subscription', { preHandler: requireTenantRole(OWNER_ONLY), schema: { response: ok } }, async (request) => {
    const auth = tenantAuth(request);
    return view(auth.tenantId, auth.session.kind === 'user');
  });

  app.post(
    '/subscription/plan-request',
    { preHandler: requireTenantRole(OWNER_ONLY), schema: { body: planRequestSchema, response: ok } },
    async (request) => {
      const ctx = owner(request);
      const res = await requestPlan(app.db, ctx, request.body);
      if (res.created) {
        const { planCode, billingPeriod } = request.body;
        // Uyarı kanalına işletme adı ya da kişisel veri gitmez; ayrıntı yönetim panelindedir
        alert(
          { log: request.log, config: app.config },
          {
            kind: 'plan_request',
            severity: 'warning',
            message: `Bir işletme paket seçti: ${PLAN_CODE_LABELS[planCode]}, ${BILLING_PERIOD_LABELS[billingPeriod]}. Ödeme bilgisini yazılı gönderin (Admin > Kontrol paneli).`,
            data: { tenantId: ctx.tenantId, requestId: res.requestId },
            dedupeKey: `plan_request:${res.requestId}`,
          },
        );
      }
      return view(ctx.tenantId);
    },
  );

  app.post('/subscription/plan-request/withdraw', { preHandler: requireTenantRole(OWNER_ONLY), schema: { response: ok } }, async (request) => {
    const ctx = owner(request);
    await withdrawPlanRequest(app.db, { ...ctx, via: 'panel' });
    return view(ctx.tenantId);
  });

  app.post(
    '/subscription/cancel',
    { preHandler: requireTenantRole(OWNER_ONLY), schema: { body: subscriptionCancelSchema, response: ok } },
    async (request) => {
      const ctx = owner(request);
      await app.db.transaction((tx) => scheduleCancellation(tx, { tenantId: ctx.tenantId, actor: ctx, reason: request.body.reason, via: 'panel' }));
      alert(
        { log: request.log, config: app.config },
        {
          kind: 'subscription_cancel',
          severity: 'warning',
          message: 'Bir işletme aboneliğini iptal etti (Admin > Kontrol paneli).',
          data: { tenantId: ctx.tenantId },
          dedupeKey: `subscription_cancel:${ctx.tenantId}`,
        },
      );
      return view(ctx.tenantId);
    },
  );

  app.post('/subscription/cancel/undo', { preHandler: requireTenantRole(OWNER_ONLY), schema: { response: ok } }, async (request) => {
    const ctx = owner(request);
    await app.db.transaction((tx) => undoCancellation(tx, { tenantId: ctx.tenantId, actor: ctx, via: 'panel' }));
    return view(ctx.tenantId);
  });
};

export default routes;
