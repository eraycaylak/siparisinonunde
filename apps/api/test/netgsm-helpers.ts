// Sahte Netgsm (auth/v3 + sms/v3): belgedeki sözleşmenin test karşılığı. HER yenileme önceki access token'ı düşürür;
// her uç önce token'ı denetler. `on(yol, …)` ile bir uca sıradaki yanıt(lar) verilir; verilmezse uç başarılı döner.

import { setHttpFetch } from '../src/wa/http';

export const API_KEY = '11111111-2222-3333-4444-555555555555';
export const HEADER = 'YEMEKGELSIN';
export const AUTH_URL = 'https://ext-api.netgsm.com.tr/auth/v3/token/refresh';
export const SMS_URL = 'https://ext-api.netgsm.com.tr/sms/v3';

export interface FakeCall {
  path: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}
type Reply = Response | Error | ((call: FakeCall) => Response | Error | Promise<Response>);

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** sms/v3 hata gövdesi (ApiError) */
export const apiError = (status: number, code: string, message = '', extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  json(status, { code, message, requestId: '3b9e2f1a6c4d48e7a05f9d2c1b8e7a64', timestamp: '2026-12-23T10:00:00+03:00', violations: null, ...extra }, headers);
/** auth/v3 hata gövdesi (RFC 9457) */
export const authError = (status: number, code: string, headers: Record<string, string> = {}) =>
  json(status, { type: `urn:problem-type:identity:${code}`, title: code, status, detail: code, instance: '/auth/v3/token/refresh', code, request_id: 'r' }, headers);
export const netError = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

export class FakeNetgsm {
  calls: FakeCall[] = [];
  refreshes = 0;
  validKeys = new Set([API_KEY]);
  currentToken: string | null = null;
  expiresIn = 86_400;
  /** Yenileme yanıtından önceki bekleme (yarış testleri) */
  refreshDelayMs = 0;
  /** Netgsm dışındaki istekler (uyarı webhook'u) */
  other: { url: string; body: string }[] = [];
  private replies = new Map<string, Reply[]>();
  private seq = 0;

  install(): this {
    setHttpFetch((url, init) => this.fetch(url, init));
    return this;
  }
  on(path: string, ...replies: Reply[]): this {
    this.replies.set(path, [...(this.replies.get(path) ?? []), ...replies]);
    return this;
  }
  of(path: string): FakeCall[] {
    return this.calls.filter((c) => c.path === path);
  }
  /** Başka bir sistem aynı anahtarla token aldı: bizimki düşer. */
  stealToken(): void {
    this.currentToken = 'baska-sistemin-token-i';
  }

  private async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    if (!url.startsWith('https://ext-api.netgsm.com.tr/')) {
      this.other.push({ url, body: String(init.body ?? '') });
      return new Response('ok');
    }
    const path = url === AUTH_URL ? 'refresh' : new URL(url).pathname.replace('/sms/v3', '');
    const call: FakeCall = {
      path,
      method: init.method ?? 'GET',
      url,
      headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
      body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    this.calls.push(call);
    const reply = this.replies.get(path)?.shift();
    if (path === 'refresh') {
      if (this.refreshDelayMs) await new Promise((r) => setTimeout(r, this.refreshDelayMs));
      if (reply) return this.resolve(reply, call);
      if (!this.validKeys.has(String(call.body?.refresh_token))) return authError(401, 'invalid_refresh_token');
      this.refreshes++;
      this.currentToken = `jwt-${this.refreshes}`;
      return json(200, { access_token: this.currentToken, token_type: 'Bearer', expires_in: this.expiresIn, refresh_token: call.body!.refresh_token, scope: 'sms', user_id: 1, sub_user_id: 2 });
    }
    if (call.headers.authorization !== `Bearer ${this.currentToken}`) return apiError(401, 'UNAUTHENTICATED', 'invalid or expired token');
    if (reply) return this.resolve(reply, call);
    return this.success(path, call);
  }

  private async resolve(reply: Reply, call: FakeCall): Promise<Response> {
    const r = typeof reply === 'function' ? await reply(call) : reply;
    if (r instanceof Error) throw r;
    return r;
  }

  private success(path: string, call: FakeCall): Response {
    if (path === '/send/otp') return json(202, { jobId: `otp-${++this.seq}` });
    if (path === '/send') return json(202, { jobId: `job-${++this.seq}`, status: 'QUEUED', accepted: 1, rejected: 0, rejectedItems: [], rejectedItemsTruncated: false, referenceId: call.body?.referenceId ?? null });
    if (path === '/senders') return json(200, { count: 1, senders: [{ name: HEADER, type: 'ALPHANUMERIC', brandCode: 0, usable: true, reason: null }] });
    if (path === '/balance') {
      const q = new URL(call.url).searchParams;
      if (q.get('stip') === '2') return json(200, { code: '00', balance: '920,150' });
      if (q.get('service') === 'otp') return json(200, { balance: [{ amount: '767', balance_name: 'Adet OTP SMS' }] });
      return json(200, { balance: [{ amount: 1277, balance_name: 'Adet SMS' }, { amount: '920,150', balance_name: 'Kredi Bakiye' }] });
    }
    return json(200, { count: 0, page: 0, reports: [] });
  }
}
