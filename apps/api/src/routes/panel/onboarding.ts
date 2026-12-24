// Panel onboarding (14 §6.3 Onboarding, 04 §3) — dilim 4. Durum ve adımlar owner/manager; yayın onayı ve canlıya geçiş owner (14 §12.5).

import { normalizeTrMobile, orderSummarySchema } from '@siparis/core';
import { isOrderingBlockedStage } from '@siparis/core/admin/lifecycle';
import { PUBLISH_MISSING_LABELS } from '@siparis/core/onboarding/publish';
import { approvePublishRequestSchema, goLiveResponseSchema, onboardingStatusSchema, whatsapplessRequestSchema } from '@siparis/core/settings/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { audit, auditActor } from '../../lib/audit';
import { conflict, forbidden } from '../../lib/errors';
import { requireTenantRole, tenantAuth, type TenantAuth } from '../../plugins/auth';
import {
  approvePublish,
  createTestOrder,
  goLiveAudited,
  onboardingStatus,
  setPublishApproval,
  setWhatsappless,
  withdrawPublishApproval,
} from '../../services/onboarding/index';

/**
 * `account` yalnız işletme sahibinin kişisel oturumunda: destek görünümünde oturumdaki kişi platform çalışanıdır; yöneticinin
 * ise kendi adresi yayın ölçütü değildir ve "yeniden gönder" yetkisi yoktur (14 §12.5).
 */
const accountUserId = (auth: TenantAuth) => (auth.session.kind === 'user' && auth.role === 'owner' ? auth.userId : null);

const onboardingRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/onboarding',
    { preValidation: requireTenantRole(['owner', 'manager']), schema: { response: { 200: onboardingStatusSchema } } },
    async (request) => {
      const auth = tenantAuth(request);
      return onboardingStatus(app.db, auth.tenantId, { accountUserId: accountUserId(auth) });
    },
  );

  app.post(
    '/onboarding/whatsappless',
    { preValidation: requireTenantRole(['owner', 'manager']), schema: { body: whatsapplessRequestSchema, response: { 200: onboardingStatusSchema } } },
    async (request) => {
      const auth = tenantAuth(request);
      await app.db.transaction(async (tx) => {
        await setWhatsappless(tx, auth.tenantId, request.body.enabled);
        await audit(tx, { ...auditActor(request), action: 'onboarding.whatsappless', entityType: 'tenant', entityId: auth.tenantId, data: { enabled: request.body.enabled } });
      });
      return onboardingStatus(app.db, auth.tenantId, { accountUserId: accountUserId(auth) });
    },
  );

  // POST /panel/onboarding/approve-publish {approve} — sahibin tek seferlik yayın onayı (platform onayı değildir). Ölçütler
  // tamamsa hemen yayınlanır; değilse son eksik tamamlanınca `cron.onboarding_publish` yayınlar.
  app.post(
    '/onboarding/approve-publish',
    { preValidation: requireTenantRole(['owner']), schema: { body: approvePublishRequestSchema, response: { 200: onboardingStatusSchema } } },
    async (request) => {
      const auth = tenantAuth(request);
      if (auth.session.kind !== 'user') throw forbidden('Yayın onayını yalnız işletme sahibi kendi hesabıyla verebilir.');
      await app.db.transaction((tx) =>
        request.body.approve
          ? approvePublish(tx, auth.tenantId, { ...auditActor(request), actorUserId: auth.userId })
          : withdrawPublishApproval(tx, auth.tenantId, auditActor(request)),
      );
      return onboardingStatus(app.db, auth.tenantId, { accountUserId: auth.userId });
    },
  );

  app.post(
    '/onboarding/test-order',
    {
      preValidation: requireTenantRole(['owner', 'manager']),
      schema: { response: { 200: z.object({ order: orderSummarySchema, created: z.boolean() }), 201: z.object({ order: orderSummarySchema, created: z.boolean() }) } },
    },
    async (request, reply) => {
      const auth = tenantAuth(request);
      const result = await app.db.transaction(async (tx) => {
        const r = await createTestOrder(tx, auth.tenantId, {
          userId: auth.userId,
          name: auth.user.name,
          phone: normalizeTrMobile(auth.user.phone),
        });
        if (r.created) {
          await audit(tx, { ...auditActor(request), action: 'onboarding.test_order', entityType: 'order', entityId: r.summary.id, data: { number: r.summary.number } });
        }
        return r;
      });
      reply.status(result.created ? 201 : 200);
      return { order: result.summary, created: result.created };
    },
  );

  app.post(
    '/onboarding/go-live',
    { preValidation: requireTenantRole(['owner']), schema: { response: { 200: goLiveResponseSchema } } },
    async (request) => {
      const auth = tenantAuth(request);
      const now = new Date();
      const result = await app.db.transaction(async (tx) => {
        const status = await onboardingStatus(tx, auth.tenantId, { now });
        if (!status.webLiveAt && isOrderingBlockedStage(status.lifecycleStage)) throw conflict('ordering_blocked', PUBLISH_MISSING_LABELS.stage);
        // Düğmeye basmak yayın onayıdır (geriye uyum); e-posta ölçütü onay ucuyla aynıdır
        if (status.canGoLiveWeb && !status.webLiveAt && status.publish.missing.includes(PUBLISH_MISSING_LABELS.email)) {
          throw conflict('email_verification_required', 'Yayına geçmeden önce e-posta adresinizi doğrulayın: size gönderdiğimiz bağlantıyı açın.');
        }
        const r = await goLiveAudited(tx, auth.tenantId, status, { ...auditActor(request), trigger: 'owner' }, now);
        if (!status.publish.approvedAt) await setPublishApproval(tx, auth.tenantId, { userId: auth.userId, at: now });
        return r;
      });
      const { changed: _changed, ...body } = result;
      return body;
    },
  );
};

export default onboardingRoutes;
