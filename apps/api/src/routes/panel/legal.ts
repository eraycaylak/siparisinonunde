// İşletmenin sözleşme kabulleri (00 §9 "DPA kabul kaydı"; 08 §2.2, §7.4; 14 §6.3).
// GET  /panel/legal/dpa         → işletmenin DPA durumu + bu oturum kabul edebilir mi (yalnız owner)
// POST /panel/legal/dpa/accept  → yürürlükteki sürümü kabul (yalnız owner, kişisel oturum; denetim kaydı).
//   `acceptTerms: true` ise kullanım koşulları (`abonelik`) satırı da yazılır (ekran iki belgeyi birlikte gösterir)
//
// Tenant yalıtımı: işletme kimliği yalnız oturumdan (`request.auth.tenantId`) gelir; gövdede tenant alanı yoktur
// (bilinmeyen alanlar atılır). Başka işletmede owner olmayan kullanıcı o işletmeye geçse bile 403 alır.
// Destek görünümü (impersonation) kabul EDEMEZ: sözleşme işletme yetkilisinin kendi iradesiyle kurulur.

import { LEGAL_DOCUMENT_VERSION, dpaAcceptRequestSchema, panelDpaStatusResponseSchema } from '@siparis/core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { conflict, forbidden } from '../../lib/errors';
import { clientIp } from '../../lib/rate-limit';
import { requireTenantRole, tenantAuth } from '../../plugins/auth';
import { acceptDpa, loadDpaStatus } from '../../services/legal/acceptances';
import { upcomingLegalChange } from '../../services/legal/notices';

const OWNER_ONLY = ['owner'] as const;

const panelLegalRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/legal/dpa',
    { preHandler: requireTenantRole(OWNER_ONLY), schema: { response: { 200: panelDpaStatusResponseSchema } } },
    async (request) => {
      const auth = tenantAuth(request);
      const status = await loadDpaStatus(app.db, auth.tenantId);
      return { ...status, canAccept: auth.session.kind === 'user' && !auth.readOnly, upcoming: await upcomingLegalChange(app.db, auth.tenantId, status) };
    },
  );

  app.post(
    '/legal/dpa/accept',
    {
      preHandler: requireTenantRole(OWNER_ONLY),
      schema: { body: dpaAcceptRequestSchema, response: { 200: panelDpaStatusResponseSchema } },
    },
    async (request) => {
      const auth = tenantAuth(request);
      if (auth.session.kind !== 'user') {
        throw forbidden('Sözleşmeyi yalnız işletme sahibi kendi hesabıyla kabul edebilir.', 'impersonation_not_allowed');
      }
      if (request.body.version !== LEGAL_DOCUMENT_VERSION) {
        throw conflict('legal_version_changed', 'Sözleşmenin yeni sürümü yayımlandı. Sayfayı yenileyip güncel metni okuyun.');
      }
      const ua = request.headers['user-agent'];
      const { status } = await acceptDpa(app.db, {
        tenantId: auth.tenantId,
        userId: auth.userId,
        impersonatorUserId: auth.session.impersonatorUserId ?? null,
        ip: clientIp(request),
        userAgent: typeof ua === 'string' ? ua : null,
        version: LEGAL_DOCUMENT_VERSION,
        alsoTerms: request.body.acceptTerms === true,
      });
      return { ...status, canAccept: true, upcoming: null };
    },
  );
};

export default panelLegalRoutes;
