// Abonelik işlemleri (05 A-08): elle ödeme kaydı ve geri alma, paket talebini kapatma, dönem sonunda iptal, veri silme tarihini erteleme.
// Her uç gerekçe ister, denetime yazar ve işletmenin güncel detayını döner.

import {
  adminCancellationSchema,
  adminDeletionPostponeSchema,
  adminPaymentCreateSchema,
  adminPaymentVoidSchema,
  adminPlanRequestCloseSchema,
  adminTenantDetailSchema,
} from '@siparis/core/admin/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError, notFound } from '../../lib/errors';
import { recordPayment, voidPayment } from '../../services/admin/billing';
import { postponeDataDeletion } from '../../services/admin/offboarding';
import { loadTenantDetail } from '../../services/admin/tenants';
import { adminActor, requireAdmin, type AdminActor } from '../../services/admin/util';
import { scheduleCancellation, undoCancellation, withdrawPlanRequest } from '../../services/subscription/index';

const params = z.object({ id: z.uuid() });
const ok = { 200: adminTenantDetailSchema };

const routes: FastifyPluginAsyncZod = async (app) => {
  const detail = async (tenantId: string, actor: AdminActor) => {
    const d = await loadTenantDetail(app.db, tenantId, actor.role, app.config);
    if (!d) throw notFound('İşletme bulunamadı.');
    return d;
  };

  app.post(
    '/tenants/:id/payments',
    { preHandler: requireAdmin('tenants:subscription'), schema: { params, body: adminPaymentCreateSchema, response: ok } },
    async (request) => {
      const actor = adminActor(request);
      await recordPayment(app.db, actor, request.params.id, request.body);
      return detail(request.params.id, actor);
    },
  );

  app.post(
    '/tenants/:id/payments/:paymentId/void',
    {
      preHandler: requireAdmin('tenants:subscription'),
      schema: { params: params.extend({ paymentId: z.uuid() }), body: adminPaymentVoidSchema, response: ok },
    },
    async (request) => {
      const actor = adminActor(request);
      await voidPayment(app.db, actor, request.params.id, request.params.paymentId, request.body.reason);
      return detail(request.params.id, actor);
    },
  );

  app.post(
    '/tenants/:id/plan-request/close',
    { preHandler: requireAdmin('tenants:subscription'), schema: { params, body: adminPlanRequestCloseSchema, response: ok } },
    async (request) => {
      const actor = adminActor(request);
      const tenantId = request.params.id;
      await withdrawPlanRequest(app.db, { tenantId, actorUserId: actor.userId, ip: actor.ip, via: 'admin', reason: request.body.reason });
      return detail(tenantId, actor);
    },
  );

  app.post(
    '/tenants/:id/cancellation',
    { preHandler: requireAdmin('tenants:subscription'), schema: { params, body: adminCancellationSchema, response: ok } },
    async (request) => {
      const actor = adminActor(request);
      const { body } = request;
      const tenantId = request.params.id;
      const by = { actorUserId: actor.userId, ip: actor.ip };
      await app.db.transaction(async (tx) => {
        if (body.action === 'undo') return undoCancellation(tx, { tenantId, actor: by, via: 'admin', reason: body.reason });
        const cancelAt = body.cancelAt ? new Date(body.cancelAt) : undefined;
        if (cancelAt && cancelAt <= new Date()) {
          const message = 'İptal tarihi ileri bir gün olmalı.';
          throw new AppError(400, 'invalid_cancel_at', message, { issues: [{ path: '/cancelAt', message }] });
        }
        await scheduleCancellation(tx, { tenantId, actor: by, via: 'admin', reason: body.reason, cancelAt });
      });
      return detail(tenantId, actor);
    },
  );

  app.post(
    '/tenants/:id/data-deletion/postpone',
    { preHandler: requireAdmin('tenants:lifecycle'), schema: { params, body: adminDeletionPostponeSchema, response: ok } },
    async (request) => {
      const actor = adminActor(request);
      await postponeDataDeletion(app.db, actor, request.params.id, new Date(request.body.until), request.body.reason);
      return detail(request.params.id, actor);
    },
  );
};

export default routes;
