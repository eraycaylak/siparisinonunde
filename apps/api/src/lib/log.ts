// Günlük süzgeçleri. İstek logu: URL'deki kişisel veri ve yetki belirteçleri maskelenir (CLAUDE.md kural 7, KVKK log asgarisi).
// Sorgu dizesi değerleri (ör. ?phone=, ?q=) ve yolda taşınan belirteçler (takip linki, webhook adresi) loga girmez.

import pino from 'pino';

const MASK = '***';

/**
 * Yolda belirteç taşıyan uçlar: /store/track/<token>…, /webhooks/wa/<token>…, ortak numara /webhooks/wa/shared/<token>…
 * (ortak numaranın belirteci platformun tek girişidir; 360dialog'da imza olmadığından tek kimlik doğrulamadır) ve
 * WhatsApp'taki kısa menü bağlantısı /public/menu-link/<token> (müşterinin menü oturumunu açar). Worker'ın erişim kaydı
 * aynı uçları maskeler (deploy/cloudflare/src/erisim-kaydi.ts MASKELI_YOLLAR); lib.test.ts iki listeyi karşılaştırır.
 */
const TOKEN_PATHS = [/(\/store\/track\/)[^/?#]+/, /(\/webhooks\/wa\/(?:shared\/)?)[^/?#]+/, /(\/public\/menu-link\/)[^/?#]+/];

/** Log için URL: sorgu değerleri ve yol belirteçleri maskeli ("?phone=***"). */
export function redactUrlForLog(url: string | undefined): string | undefined {
  if (!url) return url;
  const q = url.indexOf('?');
  let path = q === -1 ? url : url.slice(0, q);
  for (const re of TOKEN_PATHS) path = path.replace(re, `$1${MASK}`);
  if (q === -1) return path;
  const keys = url
    .slice(q + 1)
    .split('&')
    .filter(Boolean)
    .map((pair) => `${pair.split('=')[0]}=${MASK}`);
  return keys.length ? `${path}?${keys.join('&')}` : path;
}

interface LoggableRequest {
  method?: string;
  url?: string;
  hostname?: string;
  ip?: string;
  socket?: { remotePort?: number } | null;
}

interface DbErrorLike {
  code?: unknown;
  constraint_name?: unknown;
  table_name?: unknown;
  column_name?: unknown;
  query?: unknown;
}

/**
 * Hata bir veritabanı hatasıysa sorgu DEĞERLERİ içermeyen özeti; değilse null. Drizzle hatasının iletisi "params: …" ile
 * bütün değerleri (e-posta, telefon, parola özeti), PostgreSQL'in `detail` ve `message`'ı satırın kendisini taşır. Sorgu
 * metni kalır: değerler orada yalnız $1, $2 yer tutucusudur.
 */
function dbErrorSummary(err: unknown): { code: string | null; constraint?: string; table?: string; column?: string; query?: string } | null {
  let found = false;
  let code: string | null = null;
  const out: { constraint?: string; table?: string; column?: string; query?: string } = {};
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  let e = err;
  for (let depth = 0; depth < 6 && e && typeof e === 'object'; depth++) {
    const d = e as DbErrorLike & { name?: unknown; severity?: unknown; params?: unknown; cause?: unknown };
    const drizzle = str(d.query) !== undefined && 'params' in d;
    const postgres = d.name === 'PostgresError' || (str(d.severity) !== undefined && str(d.code) !== undefined);
    if (drizzle || postgres) found = true;
    if (drizzle) out.query ??= str(d.query)!.slice(0, 300);
    if (found) {
      code ??= str(d.code) ?? null;
      out.constraint ??= str(d.constraint_name);
      out.table ??= str(d.table_name);
      out.column ??= str(d.column_name);
    }
    e = d.cause;
  }
  return found ? { code, ...out } : null;
}

/** Hatanın kayda (iş tablosu, uyarı, günlük) yazılabilir metni: veritabanı hatasında sorgu değerleri yoktur. */
export function safeErrorText(err: unknown): string {
  const db = dbErrorSummary(err);
  if (db) return `Veritabanı hatası (${[db.code ?? 'kod yok', db.constraint, db.table, db.column].filter(Boolean).join(', ')})`;
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** Yalnız çağrı satırları: `stack`ın başı iletinin kendisidir. */
const stackFrames = (err: unknown): string =>
  ((err as Error | null)?.stack ?? '')
    .split('\n')
    .filter((l) => /^\s+at /.test(l))
    .join('\n');

/** Fastify `req` ve `err` log serileştiricileri (varsayılanların maskeli karşılığı; API ve worker). */
export const logSerializers = {
  err(err: unknown): { [key: string]: unknown; type: string; message: string; stack: string } {
    const db = dbErrorSummary(err);
    if (!db) return pino.stdSerializers.err(err as Error) as { [key: string]: unknown; type: string; message: string; stack: string };
    return { type: (err as Error).name ?? 'Error', message: safeErrorText(err), ...db, stack: stackFrames(err) };
  },
  req(req: LoggableRequest) {
    return {
      method: req.method,
      url: redactUrlForLog(req.url),
      hostname: req.hostname,
      remoteAddress: req.ip,
      remotePort: req.socket?.remotePort,
    };
  },
};
