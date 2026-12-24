// Netgsm SMS API v3 istemcisi: kimlikli istek (401'de tek yenileme + tek tekrar), gönderim uçları, hata eşlemesi,
// iletim raporu, başlıklar ve bakiye. Belge: https://api-docs.netgsm.com.tr/sms/… (docs/18 §2).

import { chooseSmsEncoding, smsOtpText, smsSafeText, SMS_OTP_MAX_LENGTH, SMS_ALPHANUMERIC_SENDER_COST, type SmsEncoding } from '@siparis/core';
import { SmsSendError, type SmsAccountProblem } from '../errors';
import { NETGSM_SMS_BASE_URL, NetgsmNetworkError, netgsmRequest, str, type NetgsmHttpResponse } from './http';
import type { NetgsmTokenManager } from './token';

const APP_NAME = 'yemekgelsin';
const TR_MOBILE = /^\+905\d{9}$/;
/** Yalnız abone numarası (rakam) başlık; değilse alfanümeriktir ve 5 karakter yer. */
const isAlphanumeric = (sender: string) => !/^\d+$/.test(sender);

/** 403 `message` (belge: send-sms / send-otp tabloları). */
const FORBIDDEN: Record<string, { code: string; text: string }> = {
  'account is not activated for this operation': { code: 'not_activated', text: 'Netgsm hesabında SMS gönderimi etkin değil.' },
  'sub user may not use the sms api': { code: 'sub_user', text: 'API alt kullanıcısının SMS API\'sini kullanma izni yok.' },
  'account operator is not served for this operation': { code: 'operator_not_served', text: 'Netgsm hesabı bu gönderim hizmetine tanımlı değil.' },
};
const OPERATOR_NOT_SERVED = 'account operator is not served for this operation';

/** 422 REJECTED_HEADER `message` (abone numaralı başlıkta sonuna açıklama eklenebilir). */
const HEADER_REJECTIONS: Record<string, string> = {
  NO_HEADERS_REGISTERED: 'Netgsm hesabında kayıtlı gönderici başlığı yok.',
  NOT_REGISTERED: 'NETGSM_HEADER Netgsm hesabına kayıtlı değil.',
  CASE_MISMATCH: 'NETGSM_HEADER kayıtlı ama büyük/küçük harfi farklı yazılmış; Netgsm\'deki yazımla birebir aynı olmalı.',
  ROUTING_CODE_MISSING: 'Alfanümerik başlık için Netgsm hesabında yönlendirme kodu tanımlı değil (Netgsm desteği açar).',
  SUBSCRIBER_NUMBER_RESTRICTED: 'Netgsm hesabında abone numarasından gönderim kısıtlı.',
};
export function senderReasonText(reason: string): string {
  return HEADER_REJECTIONS[reason] ?? 'Netgsm bu gönderici başlığını kabul etmiyor.';
}

/** otp: POST /send/otp · bulk: POST /send · read: sorgu uçları */
type Channel = 'otp' | 'bulk' | 'read';

/** 2xx dışındaki yanıtı hataya çevirir. Mesajlara Netgsm'in serbest metni ya da telefon YAZILMAZ; yalnız bilinen kodlar. */
function toSendError(channel: Channel, res: NetgsmHttpResponse): SmsSendError {
  const code = str(res.json?.code) ?? `http_${res.status}`;
  const message = str(res.json?.message) ?? '';
  const rid = str(res.json?.requestId);
  const ref = rid && /^[0-9a-f]{32}$/i.test(rid) ? ` (istek ${rid})` : '';
  const fail = (c: string, text: string, problem: SmsAccountProblem | null = null) => new SmsSendError(c, `${text}${ref}`, 'permanent', { accountProblem: problem });

  if (res.status === 403) {
    const f = FORBIDDEN[message];
    if (channel === 'otp' && f?.code === 'not_activated') {
      return fail('forbidden.not_activated', 'Netgsm hesabında OTP hizmeti etkin değil. NETGSM_OTP_CHANNEL=sms yapın (kod normal SMS olarak gider) ya da hizmeti açtırın.', 'service');
    }
    return fail(`forbidden.${f?.code ?? 'other'}`, f?.text ?? 'Netgsm hesabı bu gönderimi yapamıyor.', 'service');
  }
  if (res.status === 422) {
    if (code === 'REJECTED_HEADER') {
      const reason = message.split(' ')[0] ?? '';
      return fail(`header.${reason in HEADER_REJECTIONS ? reason : 'other'}`, senderReasonText(reason), 'sender');
    }
    if (code === 'INSUFFICIENT_CREDIT') return fail('insufficient_credit', 'Netgsm hesabında bu SMS\'i karşılayacak kredi, paket ya da kampanya yok.', 'credit');
    if (code === 'REJECTED_IYS') return fail('rejected_iys', 'Netgsm İYS filtresi gönderimi reddetti; bilgilendirme SMS\'inde filtre istenmez, hesabın ticari gönderim tipini kontrol edin.', 'service');
    if (code === 'NO_DELIVERABLE_MESSAGES') {
      const items = Array.isArray(res.json?.rejectedItems) ? (res.json.rejectedItems as { reason?: unknown }[]) : [];
      return fail(`rejected.${str(items[0]?.reason) ?? 'other'}`, 'Netgsm alıcıyı ya da metni reddetti.');
    }
    return fail(`rejected.${code}`, 'Netgsm gönderimi reddetti.');
  }
  if (res.status === 429) {
    // Askıya alınmış hesapta Retry-After yoktur; beklemek işe yaramaz
    if (message === 'sending is suspended for this account') return fail('suspended', 'Netgsm hesabının gönderimi askıya alınmış; Netgsm desteğiyle görüşün.', 'suspended');
    return new SmsSendError('rate_limited', `Netgsm istek sınırı aşıldı${ref}`, 'retryable', { retryAfterSec: res.retryAfterSec ?? 60 });
  }
  if (res.status === 503 && channel !== 'bulk') return new SmsSendError('service_unavailable', `Netgsm geçici olarak hizmet veremiyor${ref}`, 'retryable');
  // Toplu gönderimde 503 "çoğunlukla" kuyruğa alınmadı demektir; 500 ve ağ geçidi hataları hiçbir şey söylemez → belirsiz
  if (res.status >= 500) return new SmsSendError(`http_${res.status}`, `Netgsm hata döndü (${res.status}); SMS gitmiş olabilir${ref}`, 'unknown');
  return fail(`http_${res.status}`, `Netgsm isteği reddetti (${res.status})`);
}

export interface NetgsmSendResult {
  /** Netgsm görev numarası; 202 gövdesi okunamadıysa null (gönderim yine de kabul edilmiştir) */
  id: string | null;
}

export type NetgsmReportStatus = 'PENDING' | 'DELIVERED' | 'NOT_DELIVERED';
export interface NetgsmReport {
  jobId: string | null;
  referenceId: string | null;
  status: NetgsmReportStatus | null;
  deliveredAt: Date | null;
  failReason: string | null;
}

export interface NetgsmSender {
  name: string;
  type: string;
  usable: boolean;
  reason: string | null;
}

export interface NetgsmBalance {
  /** Kalan bilgilendirme SMS'i (adet; paket yoksa 0) */
  smsCount: number;
  /** Kalan OTP SMS'i (adet; paket yoksa 0); null: OTP hizmeti kullanılmıyor, sorulmadı */
  otpCount: number | null;
  /** TL kredi (faturalı hesapta anlamsız) */
  creditTl: number;
  /** Faturalı hesap: bakiye izlenmez */
  postpaid: boolean;
}

export class NetgsmClient {
  /** Hesap kurumsal OTP hizmetine tanımlıysa `x-client: enterprise` gerekir; ilk 403'te öğrenilir ve hatırlanır. */
  private enterpriseOtp = false;

  constructor(
    readonly tokens: NetgsmTokenManager,
    readonly sender: string,
  ) {}

  private async token(opts?: { rejected?: string }): Promise<string> {
    try {
      return await this.tokens.getToken(opts);
    } catch (err) {
      if (err instanceof SmsSendError) throw err;
      // Veritabanı/kilit hatası: istek hiç yapılmadı
      throw new SmsSendError('token_store', 'Netgsm token\'ı okunamadı', 'retryable');
    }
  }

  /** Token 401 alırsa HİÇBİR ŞEY işlenmemiştir (belge: "Token her şeyden önce kontrol edilir"): yenile ve bir kez tekrarla. */
  private async authorized(path: string, init: { method: string; body?: unknown; headers?: Record<string, string> }): Promise<NetgsmHttpResponse> {
    const call = async (token: string) => {
      try {
        return await netgsmRequest(`${NETGSM_SMS_BASE_URL}${path}`, {
          method: init.method,
          headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        });
      } catch (err) {
        if (!(err instanceof NetgsmNetworkError)) throw err;
        throw err.reached
          ? new SmsSendError('no_response', `${err.message}; SMS gitmiş olabilir`, 'unknown')
          : new SmsSendError('network', err.message, 'retryable');
      }
    };
    const token = await this.token();
    let res = await call(token);
    if (res.status === 401) {
      res = await call(await this.token({ rejected: token }));
      if (res.status === 401) throw new SmsSendError('token_rejected', 'Netgsm yenilenen token\'ı da reddetti', 'retryable');
    }
    return res;
  }

  /** Doğrulama kodunun metni (iki kanalda da aynı): ASCII, tek satır, tek SMS. */
  private codeText(to: string, body: string): string {
    const text = this.guard(to, smsOtpText(body));
    const max = isAlphanumeric(this.sender) ? SMS_OTP_MAX_LENGTH : SMS_OTP_MAX_LENGTH + SMS_ALPHANUMERIC_SENDER_COST;
    if (text.length > max) throw new SmsSendError('text_too_long', `Doğrulama kodu metni tek SMS'e sığmıyor (${text.length}/${max})`, 'permanent');
    return text;
  }

  /** POST /send: doğrulama kodu normal SMS olarak (varsayılan). İletim raporu okunur. */
  async sendCode(to: string, body: string, referenceId?: string): Promise<NetgsmSendResult> {
    return this.sendBulk(to, this.codeText(to, body), 'DEFAULT', referenceId);
  }

  /** POST /send/otp: ayrı OTP hizmeti (NETGSM_OTP_CHANNEL=otp). Raporu sorgulanamaz. */
  async sendOtp(to: string, body: string): Promise<NetgsmSendResult> {
    const text = this.codeText(to, body);
    const send = (enterprise: boolean) =>
      this.authorized('/send/otp', {
        method: 'POST',
        body: { sender: this.sender, text, recipient: to, appName: APP_NAME },
        ...(enterprise ? { headers: { 'x-client': 'enterprise' } } : {}),
      });
    // Kip yerelde tutulur: eşzamanlı gönderimler birbirinin öğrendiğini geri çevirmesin; yalnız kabul edilen kip hatırlanır
    const mode = this.enterpriseOtp;
    let res = await send(mode);
    // Belge: bu 403, başlık (x-client) ile hesap türü uyuşmadığında döner ve hiçbir şey gönderilmez → diğer kiple bir kez dene
    if (res.status === 403 && str(res.json?.message) === OPERATOR_NOT_SERVED) {
      res = await send(!mode);
      if (res.status === 202) this.enterpriseOtp = !mode;
    }
    if (res.status !== 202) throw toSendError('otp', res);
    return { id: str(res.json?.jobId) };
  }

  /** POST /send: bilgilendirme SMS'i; Türkçe harfler ek SMS harcatmıyorsa korunur. */
  async sendInfo(to: string, body: string, referenceId?: string): Promise<NetgsmSendResult> {
    const text = this.guard(to, smsSafeText(body));
    return this.sendBulk(to, text, chooseSmsEncoding(text, isAlphanumeric(this.sender)), referenceId);
  }

  /** Ticari ileti değildir → iysFilter NONE. `referenceId` raporda aynen döner. */
  private async sendBulk(to: string, text: string, encoding: SmsEncoding, referenceId?: string): Promise<NetgsmSendResult> {
    const res = await this.authorized('/send', {
      method: 'POST',
      body: {
        sender: this.sender,
        messages: [{ text, recipient: to }],
        encoding,
        iysFilter: 'NONE',
        appName: APP_NAME,
        ...(referenceId ? { referenceId } : {}),
      },
    });
    if (res.status !== 202) throw toSendError('bulk', res);
    if (res.json?.accepted === 0) {
      const items = Array.isArray(res.json.rejectedItems) ? (res.json.rejectedItems as { reason?: unknown }[]) : [];
      throw new SmsSendError(`rejected.${str(items[0]?.reason) ?? 'other'}`, 'Netgsm alıcıyı ya da metni reddetti.', 'permanent');
    }
    return { id: str(res.json?.jobId) };
  }

  /** Son savunma: yalnız Türkiye cep numarası (SMS pompalama; services/messaging/sms-send.ts). */
  private guard(to: string, text: string): string {
    if (!TR_MOBILE.test(to)) throw new SmsSendError('invalid_phone', 'Yalnız Türkiye cep numarasına SMS gönderilir', 'permanent');
    if (!text) throw new SmsSendError('empty_body', 'SMS metni boş', 'permanent');
    return text;
  }

  private async read(path: string): Promise<Record<string, unknown>> {
    const res = await this.authorized(path, { method: 'GET' });
    if (res.status !== 200 || !res.json) throw toSendError('read', res);
    return res.json;
  }

  /**
   * GET /report (sayfa başına 100). Aynı görev numarası dakikada bir sorulabilir, hesap başına dakikada 60 istek; `/send/otp`
   * ile gidenlerin raporu burada YOKTUR. `startAt`/`stopAt` birlikte verilir (en çok 1 ay).
   */
  async report(q: { jobIds?: string[]; startAt: Date; stopAt: Date; page?: number }): Promise<{ count: number; reports: NetgsmReport[] }> {
    const params = new URLSearchParams({ startAt: isoTurkey(q.startAt), stopAt: isoTurkey(q.stopAt), page: String(q.page ?? 0) });
    if (q.jobIds?.length) params.set('jobIds', q.jobIds.join(','));
    const json = await this.read(`/report?${params.toString()}`);
    const rows = Array.isArray(json.reports) ? (json.reports as Record<string, unknown>[]) : [];
    return {
      count: Number(json.count ?? rows.length),
      reports: rows.map((r) => {
        const at = str(r.deliveredAt);
        const date = at ? new Date(at) : null;
        return {
          jobId: str(r.jobId),
          referenceId: str(r.referenceId),
          status: (str(r.status) as NetgsmReportStatus | null) ?? null,
          deliveredAt: date && !Number.isNaN(date.getTime()) ? date : null,
          failReason: str(r.failReason),
        };
      }),
    };
  }

  /** GET /senders: kayıtlı gönderici başlıkları. */
  async senders(): Promise<NetgsmSender[]> {
    const json = await this.read('/senders');
    return (Array.isArray(json.senders) ? (json.senders as Record<string, unknown>[]) : [])
      .filter((s) => typeof s.name === 'string')
      .map((s) => ({ name: String(s.name), type: str(s.type) ?? 'UNKNOWN', usable: s.usable === true, reason: str(s.reason) }));
  }

  /** GET /balance: SMS paketi + kredi, istenirse OTP paketi. Faturalı hesapta stip=2 her zaman "0" döner (type yok). */
  async balance(opts: { otp: boolean }): Promise<NetgsmBalance> {
    const summary = await this.read('/balance?stip=2');
    const sms = await this.read('/balance?stip=3&service=sms');
    const otp = opts.otp ? await this.read('/balance?stip=1&service=otp') : null;
    const items = (json: Record<string, unknown>) =>
      (Array.isArray(json.balance) ? (json.balance as Record<string, unknown>[]) : []).map((b) => ({ name: String(b.balance_name ?? ''), amount: parseAmount(b.amount) }));
    const smsItems = items(sms);
    const sum = (list: { name: string; amount: number }[], pattern: RegExp) => list.filter((i) => pattern.test(i.name)).reduce((n, i) => n + i.amount, 0);
    return {
      smsCount: sum(smsItems, /sms/i),
      otpCount: otp ? sum(items(otp), /sms|otp/i) : null,
      creditTl: smsItems.find((i) => i.name === 'Kredi Bakiye')?.amount ?? 0,
      postpaid: summary.balance === '0' && !('type' in summary),
    };
  }
}

/** Belgedeki biçim: 2026-08-01T00:00:00+03:00 (Türkiye saati, sabit UTC+3). */
function isoTurkey(d: Date): string {
  return `${new Date(d.getTime() + 3 * 60 * 60_000).toISOString().slice(0, 19)}+03:00`;
}

/** "767" | 277 | "92,150" (TL, virgüllü) → sayı. */
function parseAmount(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}
