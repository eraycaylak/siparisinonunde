// Kurye Web Push aboneliği (04 §9.1 "Yeni teslimat" bildirimi). Yalnız kuryenin kendi oturumu ve kendi cihazı; panel
// uçlarından ayrıdır çünkü "Yeni sipariş" alarmı kuryeye gitmez (services/push/subscriptions.ts PUSH_RECIPIENT_ROLES).
// GET  /courier/push/public-key  → { enabled, publicKey }
// POST /courier/push/subscribe   → cihazı bu kuryeye ve bu işletmeye bağlar
// POST /courier/push/unsubscribe → yalnız çağıranın bu işletmedeki aboneliği

import {
  pushEndpointRequestSchema,
  pushPublicKeyResponseSchema,
  pushSubscribeRequestSchema,
  pushSubscribeResponseSchema,
  pushUnsubscribeResponseSchema,
} from '@siparis/core/notifications/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { requireTenantRole, tenantAuth } from '../../plugins/auth';
import { removePushSubscription, upsertPushSubscription } from '../../services/push/subscriptions';

const routes: FastifyPluginAsyncZod = async (app) => {
  // Destek görünümü `owner` rolüyle gelir; kurye rolü istendiği için buraya hiç giremez
  const guard = { preHandler: requireTenantRole(['courier']) };

  app.get('/push/public-key', { ...guard, schema: { response: { 200: pushPublicKeyResponseSchema } } }, async () => ({
    enabled: app.config.pushEnabled,
    publicKey: app.config.pushEnabled ? (app.config.VAPID_PUBLIC_KEY ?? null) : null,
  }));

  app.post('/push/subscribe', { ...guard, schema: { body: pushSubscribeRequestSchema, response: { 200: pushSubscribeResponseSchema } } }, async (request) => {
    const auth = tenantAuth(request);
    const ua = request.headers['user-agent'];
    const row = await upsertPushSubscription(app.db, {
      tenantId: auth.tenantId,
      branchId: auth.branchId,
      userId: auth.userId,
      sessionId: auth.session.id,
      endpoint: request.body.endpoint,
      p256dh: request.body.keys.p256dh,
      auth: request.body.keys.auth,
      userAgent: typeof ua === 'string' ? ua : null,
    });
    return { ok: true as const, subscriptionId: row.id, branchId: row.branchId };
  });

  app.post('/push/unsubscribe', { ...guard, schema: { body: pushEndpointRequestSchema, response: { 200: pushUnsubscribeResponseSchema } } }, async (request) => {
    const auth = tenantAuth(request);
    const removed = await removePushSubscription(app.db, { tenantId: auth.tenantId, userId: auth.userId, endpoint: request.body.endpoint });
    return { ok: true as const, removed };
  });
};

export default routes;
