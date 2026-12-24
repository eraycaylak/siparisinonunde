// Kritik uyarıların gittiği yer (docs/18 §5): yalnız platform_owner (izin ops_alerts:setup).
//   GET  /admin/ops-alerts               durum (adresler maskeli)
//   POST /admin/ops-alerts/verify-email  yöneticinin KENDİ adresine doğrulama bağlantısı. Bağlantı yalnız adresi doğrular;
//                                        platform hesabının parolası e-postayla hiçbir zaman belirlenemez (14 §12.4).

import { adminOpsAlertStatusSchema } from '@siparis/core/admin/ops-alerts';
import { users } from '@siparis/db';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { badRequest, conflict, tooManyRequests } from '../../lib/errors';
import { opsAlertStatus } from '../../services/admin/ops-alert';
import { adminActor, adminAudit, requireAdmin } from '../../services/admin/util';
import { requestLinkEmail, requestedLinkEmails } from '../../services/auth/account';

const HOUR = 60 * 60_000;
const REQUESTS_PER_HOUR = 3;

const routes: FastifyPluginAsyncZod = async (app) => {
  const guard = requireAdmin('ops_alerts:setup');

  app.get('/ops-alerts', { preHandler: guard, schema: { response: { 200: adminOpsAlertStatusSchema } } }, async (request) =>
    opsAlertStatus(app.db, app.config, adminActor(request).userId),
  );

  app.post('/ops-alerts/verify-email', { preHandler: guard, schema: { response: { 200: adminOpsAlertStatusSchema } } }, async (request) => {
    const actor = adminActor(request);
    await app.db.transaction(async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.id, actor.userId)).for('update');
      if (!u?.email || !u.passwordHash) throw badRequest('Hesabınızda e-posta adresi ya da parola yok.', undefined, 'email_missing');
      if (u.emailVerifiedAt) throw conflict('email_verified', 'E-posta adresiniz zaten doğrulanmış.');
      const now = new Date();
      if ((await requestedLinkEmails(tx, u.id, HOUR, now)) >= REQUESTS_PER_HOUR) throw tooManyRequests(HOUR / 1000);
      if (await requestLinkEmail(tx, u, null, now)) await adminAudit(tx, actor, { action: 'admin.ops_alert_verify_requested', entityType: 'user', entityId: u.id });
    });
    return opsAlertStatus(app.db, app.config, actor.userId);
  });
};

export default routes;
