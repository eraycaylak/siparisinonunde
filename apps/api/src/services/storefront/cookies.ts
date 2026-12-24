// Storefront çerezleri (dilimler arası sözleşme):
//  - sf_link_<slug>: Akış A link token'ı (ham token; HttpOnly; SameSite=Lax; 2 sa; Path=/). POST /store/:slug/session yazar,
//    POST /store/:slug/orders (dilim 2) okur ve storefront_link_tokens'ta sha256 ile doğrular.
//  - sf_cust_<slug>: HMAC imzalı müşteri kimliği (90 gün). Doğrulanmış müşteri siparişinde yazılır; "Son siparişin" için burada okunur.
//    Kanonik biçim: `${customerId}.${hmacSha256Hex(SESSION_SECRET, 'sf_cust:v2:' + customerId)}` — signCustomerCookie().

import type { FastifyReply } from 'fastify';
import type { Config } from '../../config';
import { hmacSha256Hex, safeEqual } from '../../lib/tokens';

export const LINK_COOKIE_TTL_MS = 2 * 60 * 60 * 1000;
export const CUSTOMER_COOKIE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export const linkCookieName = (slug: string) => `sf_link_${slug}`;
export const customerCookieName = (slug: string) => `sf_cust_${slug}`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function baseCookieOptions(config: Config) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: config.cookieSecure, path: '/' };
}

/** sf_link_<slug> çerezini yazar (en çok 2 sa, token süresinden uzun olmaz). */
export function setLinkCookie(reply: FastifyReply, config: Config, slug: string, rawToken: string, tokenExpiresAt: Date, now = new Date()): void {
  const expires = new Date(Math.min(now.getTime() + LINK_COOKIE_TTL_MS, tokenExpiresAt.getTime()));
  reply.setCookie(linkCookieName(slug), rawToken, { ...baseCookieOptions(config), expires });
}

/** sf_cust_<slug> çerezini yazar (90 gün). Dilim 2 sipariş sonrası kullanabilir. */
export function setCustomerCookie(reply: FastifyReply, config: Config, slug: string, customerId: string, now = new Date()): void {
  reply.setCookie(customerCookieName(slug), signCustomerCookie(config.SESSION_SECRET, customerId), {
    ...baseCookieOptions(config),
    expires: new Date(now.getTime() + CUSTOMER_COOKIE_TTL_MS),
  });
}

/** "Ben değilim" / "Bu cihazı unut": iki çerezi de siler. */
export function clearStorefrontCookies(reply: FastifyReply, config: Config, slug: string): void {
  reply.clearCookie(linkCookieName(slug), baseCookieOptions(config));
  reply.clearCookie(customerCookieName(slug), baseCookieOptions(config));
}

/**
 * İmza öneki sürümlüdür. v2 (24.12.2026): önceki biçim doğrulanmamış telefona da çerez verebildiği için dağıtılmış
 * bütün eski çerezler geçersiz sayılır; müşteri yalnız adresini bir kez daha yazar.
 */
const customerSignature = (secret: string, customerId: string) => hmacSha256Hex(secret, `sf_cust:v2:${customerId}`);

export function signCustomerCookie(secret: string, customerId: string): string {
  return `${customerId}.${customerSignature(secret, customerId)}`;
}

/** sf_cust çerezini doğrular → müşteri kimliği ya da null. Müşterinin tenant'a ait olduğunu ÇAĞIRAN ayrıca kontrol eder. */
export function verifyCustomerCookie(secret: string, value: string | undefined | null): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const customerId = value.slice(0, dot);
  if (!UUID_RE.test(customerId)) return null;
  return safeEqual(value.slice(dot + 1), customerSignature(secret, customerId)) ? customerId : null;
}
