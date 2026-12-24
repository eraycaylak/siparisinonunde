// Storefront çerezleri (dilimler arası sözleşme, DILIM-KURALLARI):
//  - sf_link_<slug>: Akış A link token'ı (ham token; HttpOnly; 2 sa) — dilim 1 yazar, sipariş oluştururken okunur.
//  - sf_cust_<slug>: imzalı müşteri kimliği (90 gün, HttpOnly); biçimin tek kaynağı services/storefront/cookies.ts.
//    Yalnız müşteri "Bu cihazda hatırla"yı işaretlediyse (03 §4.4 opt-in) VE telefonu doğrulanmışsa yazılır.

import { storefrontLinkTokens, type Database } from '@siparis/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, gt } from 'drizzle-orm';
import type { Config } from '../../config';
import { sha256Hex } from '../../lib/tokens';
import { setCustomerCookie, signCustomerCookie, verifyCustomerCookie } from '../storefront/cookies';

export { signCustomerCookie, verifyCustomerCookie };

export const linkCookieName = (slug: string) => `sf_link_${slug}`;

/**
 * "Bu cihazda hatırla" çerezi (sf_cust), sipariş OLUŞTURMADA yalnız geçerli bir menü bağlantısının (Akış A) müşterisine
 * verilir. Akış B'de formda yazılan numara kanıt değildir: seçim siparişte saklanır (`source_meta.rememberDevice`) ve
 * çerez ancak SMS kodu eşleşince, doğrulanan numaranın müşterisi için yazılır (POST …/sms-verify).
 */
export function rememberVerifiedDevice(
  reply: FastifyReply,
  config: Config,
  slug: string,
  link: Pick<LinkTokenRow, 'customerId'> | null,
  orderCustomerId: string | null,
): void {
  if (!link?.customerId || link.customerId !== orderCustomerId) return;
  setCustomerCookie(reply, config, slug, link.customerId);
}

export type LinkTokenRow = typeof storefrontLinkTokens.$inferSelect;

/** sf_link_<slug> çerezindeki token geçerliyse (tenant eşleşir, süresi dolmamış) kaydı döner. */
export async function readLinkToken(db: Database, request: FastifyRequest, slug: string, tenantId: string, now = new Date()): Promise<LinkTokenRow | null> {
  const raw = request.cookies?.[linkCookieName(slug)];
  if (!raw || raw.length < 8 || raw.length > 400) return null;
  const [row] = await db
    .select()
    .from(storefrontLinkTokens)
    .where(
      and(
        eq(storefrontLinkTokens.tokenHash, sha256Hex(raw)),
        eq(storefrontLinkTokens.tenantId, tenantId),
        gt(storefrontLinkTokens.expiresAt, now),
      ),
    );
  return row ?? null;
}
