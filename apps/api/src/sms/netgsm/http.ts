// Netgsm API v3 HTTP katmanı: adresler, tek zaman aşımı (gövde okuması dahil) ve "istek karşıya ulaştı mı" ayrımı.
// Kaynak: https://api-docs.netgsm.com.tr (auth-v3, sms-v3). Gizli değer yalnız gövdede (yenileme) ve Authorization
// başlığında gider; adreste (URL) hiçbir gizli değer, telefon ya da metin taşınmaz. Test: setHttpFetch.

import { httpFetch } from '../../wa/http';

export const NETGSM_AUTH_REFRESH_URL = 'https://ext-api.netgsm.com.tr/auth/v3/token/refresh';
export const NETGSM_SMS_BASE_URL = 'https://ext-api.netgsm.com.tr/sms/v3';
/** İstek + yanıt gövdesi için toplam süre. Zaman aşımından sonra SMS yeniden GÖNDERİLMEZ (sonuç belirsiz). */
export const NETGSM_TIMEOUT_MS = 15_000;

export interface NetgsmHttpResponse {
  status: number;
  /** Ayrıştırılmış JSON; gövde JSON değilse ya da okunamadıysa null */
  json: Record<string, unknown> | null;
  retryAfterSec: number | null;
}

/** Yanıt alınamadı. `reached=false`: bağlantı hiç kurulamadı, karşı taraf isteği kesinlikle görmedi. */
export class NetgsmNetworkError extends Error {
  constructor(
    readonly reached: boolean,
    readonly reason: string,
  ) {
    super(reached ? `Netgsm yanıt vermedi (${reason})` : `Netgsm'e bağlanılamadı (${reason})`);
    this.name = 'NetgsmNetworkError';
  }
}

/** Bağlantı kurulmadan önceki hatalar (DNS, TCP, TLS sertifikası): istek gönderilmemiştir. */
const NOT_SENT_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function errorCode(err: unknown): string {
  for (let e = err as { code?: unknown; cause?: unknown; name?: unknown } | undefined, i = 0; e && i < 4; e = e.cause as typeof e, i++) {
    if (typeof e.code === 'string') return e.code;
  }
  return err instanceof Error ? err.name : 'unknown';
}

export async function netgsmRequest(url: string, init: RequestInit, timeoutMs = NETGSM_TIMEOUT_MS): Promise<NetgsmHttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await httpFetch()(url, {
        ...init,
        headers: { accept: 'application/json', ...(init.headers as Record<string, string> | undefined) },
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      const code = errorCode(err);
      throw new NetgsmNetworkError(!NOT_SENT_CODES.has(code), controller.signal.aborted ? 'zaman aşımı' : code);
    }
    // Durum kodu alındıysa sonuç bellidir; gövde okunamasa da (kesilen bağlantı) kod geçerlidir
    const text = await res.text().catch(() => '');
    let json: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
    } catch {
      json = null;
    }
    const ra = Number(res.headers.get('retry-after') ?? NaN);
    return { status: res.status, json, retryAfterSec: Number.isFinite(ra) && ra >= 0 ? ra : null };
  } finally {
    clearTimeout(timer);
  }
}

export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
