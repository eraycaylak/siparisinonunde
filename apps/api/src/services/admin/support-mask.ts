// Destek görünümünde müşteri verisi (05 A-09; DPA "Destek erişimi"): telefon maskeli, açık adres, tarif, konum ve takip
// bağlantısı hiç yok; ad ve mahalle kalır. Kural tek yerdedir ve sipariş, müşteri ve sohbet rotalarının YANITINA uygulanır
// (preSerialization): bu dosyalara eklenen yeni uç da kendiliğinden kapsanır. Canlı akış aynı işlevi kullanır.

import { maskPhone } from '@siparis/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

const PHONE_KEYS = new Set(['phone', 'phoneE164', 'customerPhone']);
const HIDDEN_KEYS = new Set(['addressLine', 'directions', 'lat', 'lng', 'trackingPath', 'trackingUrl']);
/** Kimlik, zaman ve imleç alanları serbest metin değildir; içlerindeki rakam dizisi telefon sanılmasın. */
const OPAQUE_KEY = /(^id|Id|At|[cC]ursor)$/;
/** Metindeki Türkiye cep numarası: 0532 123 45 67, +90 (532) 123-45-67, 5321234567 … */
const PHONE_IN_TEXT = /(?<![\p{L}\d])(?:\+?90|0)?[\s.(-]*5\d{2}[\s.)-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}(?![\p{L}\d])/gu;
/** Takip bağlantısı açık adresi gösteren sayfaya götürür. */
const TRACKING_LINK = /(\/t\/)[A-Za-z0-9_.-]{8,}/g;

function maskText(s: string): string {
  return s.replace(PHONE_IN_TEXT, (m) => `${/^\s/.test(m) ? ' ' : ''}${maskPhone(m)}`).replace(TRACKING_LINK, '$1***');
}

export function maskForSupport<T>(value: T): T {
  if (Array.isArray(value)) return value.map(maskForSupport) as T;
  if (!value || typeof value !== 'object' || value instanceof Date) return (typeof value === 'string' ? maskText(value) : value) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    // Fişteki işletme telefonu ve sohbetteki konum paylaşımı: ilki müşteri verisi değildir, ikincisi tümüyle çıkar
    if (k === 'business') out[k] = v;
    else if (k === 'location') continue;
    else if (HIDDEN_KEYS.has(k)) out[k] = null;
    else if (PHONE_KEYS.has(k)) out[k] = typeof v === 'string' && v ? maskPhone(v) : v;
    else if (typeof v === 'string') out[k] = OPAQUE_KEY.test(k) ? v : maskText(v);
    else out[k] = maskForSupport(v);
  }
  return out as T;
}

export const isSupportSession = (request: FastifyRequest): boolean => request.auth?.session.kind === 'impersonation';

/** Bu rota dosyasının bütün JSON yanıtlarını destek oturumunda maskeler (HTML yanıtı rota kendisi maskeler). */
export function maskSupportResponses(app: FastifyInstance): void {
  app.addHook('preSerialization', async (request, _reply, payload) => (isSupportSession(request) ? maskForSupport(payload) : payload));
}
