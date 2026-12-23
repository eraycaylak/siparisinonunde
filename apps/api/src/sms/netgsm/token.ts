// Netgsm access token yöneticisi (POST /auth/v3/token/refresh).
//
// NEDEN BU KADAR DİKKATLİ: her yenileme ÖNCEKİ access token'ı geçersiz kılar. API ve worker ayrı süreçlerdir; ikisi
// ayrı ayrı yenilerse birbirlerinin token'ını sürekli düşürür. Bu yüzden:
//   - Token veritabanındadır (sms_provider_accounts, ENCRYPTION_KEY ile şifreli) ve iki süreç de oradan okur.
//   - Yenileme bir PostgreSQL danışma kilidi altındadır; kilidi alan önce satırı yeniden okur (öteki süreç yenilediyse
//     onu kullanır). Süreç içinde de tek uçuş (single-flight) vardır: bekleyen çağrılar bağlantı havuzunu tüketmez.
//   - 401 alan çağrı reddedilen token'ı bildirir; veritabanındaki token farklıysa yenileme YAPILMAZ, yenisi kullanılır.
//   - Ortamdaki API anahtarının parmak izi saklanır. Anahtar değişirse eski token atılır; veritabanı yedekten dönüp
//     bayat bir değer getirirse saklanan değer reddedilince ortamdaki anahtarla baştan alınır.
//   - Kalıcı hata (`invalid_refresh_token`, IP/ülke izni …) kaydedilir ve bir süre yeniden denenmez (sel yok).
//   - Geçici hatanın beklemesi yalnız elde geçerli token varken uygulanır: yenileme isteğinin yanıtı kaybolduysa Netgsm
//     eski token'ı düşürmüş olabilir; ilk 401'de beklemeden yenilenir.

import type { Database, SmsAuthErrorKind } from '@siparis/db';
import { smsProviderAccounts } from '@siparis/db';
import { eq, sql } from 'drizzle-orm';
import { createEncryptor } from '../../lib/encryption';
import { hmacSha256Hex } from '../../lib/tokens';
import { SmsSendError } from '../errors';
import { NETGSM_AUTH_REFRESH_URL, NetgsmNetworkError, netgsmRequest, str } from './http';

/** Danışma kilidi anahtarı (tek; migrate.ts'in anahtarından farklı). */
const TOKEN_LOCK_KEY = 727274920;
/** Token bu kadar kala erkenden yenilenir (ömrü 24 saat). */
export const TOKEN_RENEW_BEFORE_MS = 2 * 60 * 60_000;
/** Bitmesine bundan az kalan token kullanılmaz. */
const TOKEN_MIN_LIFE_MS = 60_000;
/** Anahtar geçersiz: yeni anahtar gelene kadar düzelmez (parmak izi değişince bu bekleme hükümsüzdür). */
const RETRY_INVALID_KEY_MS = 60 * 60_000;
/** Portaldan düzeltilebilen hesap sorunu (IP izni, API erişimi …). */
const RETRY_ACCOUNT_MS = 10 * 60_000;
/** Geçici hata + elde hâlâ geçerli token varken erken yenileme bu kadar ertelenir. */
const RETRY_TRANSIENT_MS = 5 * 60_000;
const INVALIDATED_WINDOW_MS = 60 * 60_000;
/** Pencerede bu kadar beklenmedik 401: aynı anahtarı başka bir sistem de kullanıyor olabilir. */
export const TOKEN_CONTENTION_THRESHOLD = 3;

type AccountRow = typeof smsProviderAccounts.$inferSelect;

/** auth/v3 hata kodları (403 listesi belgeden) → yöneticinin anlayacağı açıklama. */
export const NETGSM_AUTH_MESSAGES: Record<string, string> = {
  invalid_refresh_token: 'Netgsm API anahtarı geçersiz (portaldan iptal edilmiş, alt kullanıcının şifresi değişmiş ya da alt kullanıcı silinmiş). Portaldan yeni anahtar alın.',
  login_not_permitted: 'Bu Netgsm hesabıyla giriş yapılamıyor.',
  api_access_denied: 'Netgsm hesabının API erişimi yok.',
  ip_not_allowed: 'Netgsm hesabında bu sunucunun IP adresine izin yok. API alt kullanıcısının IP kısıtını kaldırın.',
  country_not_allowed: 'Netgsm hesabının yurt dışından erişim izni yok (sunucumuz yurt dışında). Portaldan ya da Netgsm desteğinden yurt dışı erişimini açtırın.',
  account_inactive: 'Netgsm hesabı aktif değil.',
  service_not_activated: 'Netgsm hesabında SMS hizmeti aktif değil.',
  sub_user_not_permitted: 'API alt kullanıcısının SMS yetkisi yok.',
  validation_failed: 'Netgsm token isteği reddedildi (doğrulama hatası).',
  invalid_request: 'Netgsm token isteği işlenemedi.',
};

export function authMessage(code: string): string {
  return NETGSM_AUTH_MESSAGES[code] ?? 'Netgsm token isteğini reddetti.';
}

/** Ortamdaki API anahtarının özeti (`sms_provider_accounts.key_fingerprint`). */
export function netgsmKeyFingerprint(encryptionKey: string, apiKey: string): string {
  return hmacSha256Hex(encryptionKey, `netgsm-key:${apiKey}`);
}

/** Saklanan token'ın ömrü (şifresini çözmeden) gönderim için yeterli mi. */
export function hasLiveToken(row: Pick<AccountRow, 'accessTokenEnc' | 'accessExpiresAt'>, now = Date.now()): boolean {
  return !!row.accessTokenEnc && !!row.accessExpiresAt && row.accessExpiresAt.getTime() - now >= TOKEN_MIN_LIFE_MS;
}

export interface NetgsmTokenManagerOptions {
  db: Database;
  apiKey: string;
  encryptionKey: string;
  /** Ortamdaki anahtar reddedildiğinde (yeni bir kalıcı hata) bir kez çağrılır. */
  onAuthError?: (code: string, message: string) => void;
  /** Token süresi dolmadan tekrar tekrar geçersizleşiyor. */
  onContention?: (count: number) => void;
}

interface RefreshOk {
  ok: true;
  accessToken: string;
  refreshToken: string;
  expiresInSec: number;
}
interface RefreshFail {
  ok: false;
  code: string;
  kind: SmsAuthErrorKind;
  retryAfterSec: number | null;
}

export class NetgsmTokenManager {
  private inflight: Promise<string> | null = null;
  private readonly enc;
  readonly fingerprint: string;

  constructor(private readonly o: NetgsmTokenManagerOptions) {
    this.enc = createEncryptor(o.encryptionKey);
    this.fingerprint = netgsmKeyFingerprint(o.encryptionKey, o.apiKey);
  }

  /**
   * Geçerli access token. `rejected`: SMS API'nin 401 ile reddettiği token (o hariç tutulur). `ignoreBackoff`: yönetici
   * "şimdi yeniden dene" dedi (portalda düzelttiği izin beklemeden denensin).
   */
  async getToken(opts: { rejected?: string; ignoreBackoff?: boolean } = {}): Promise<string> {
    const row = await this.read(this.o.db);
    const current = this.usable(row, opts.rejected);
    const waiting = !opts.ignoreBackoff && this.waiting(row, !!current);
    if (current && (waiting || !this.renewSoon(row!))) return current;
    try {
      for (let i = 0; ; i++) {
        this.inflight ??= this.refresh(opts).finally(() => {
          this.inflight = null;
        });
        const token = await this.inflight;
        // Katıldığımız uçuş, bizim reddedilen token'ımızı döndürmüş olabilir (o çağrı 401'i bilmiyordu): bir kez daha
        if (token !== opts.rejected || i > 0) return token;
      }
    } catch (err) {
      // Erken yenileme başarısız ama eldeki token hâlâ geçerli: gönderim durmasın
      if (current) return current;
      throw err;
    }
  }

  private async read(db: Database): Promise<AccountRow | undefined> {
    const [row] = await db.select().from(smsProviderAccounts).where(eq(smsProviderAccounts.provider, 'netgsm'));
    return row?.keyFingerprint === this.fingerprint ? row : undefined;
  }

  private decrypt(v: string | null | undefined): string | null {
    if (!v) return null;
    try {
      return this.enc.decrypt(v);
    } catch {
      return null;
    }
  }

  private usable(row: AccountRow | undefined, rejected?: string): string | null {
    if (!row || !hasLiveToken(row)) return null;
    const token = this.decrypt(row.accessTokenEnc);
    return token && token !== rejected ? token : null;
  }

  private renewSoon(row: AccountRow): boolean {
    return row.accessExpiresAt!.getTime() - Date.now() < TOKEN_RENEW_BEFORE_MS;
  }

  /** Bekleme sürüyor mu. Geçici hatanın beklemesi elde kullanılabilir token yoksa (süresi bitti ya da 401 aldı) yok sayılır. */
  private waiting(row: AccountRow | undefined, hasToken: boolean): boolean {
    return !!row?.authRetryAt && row.authRetryAt.getTime() > Date.now() && (hasToken || row.authErrorKind !== 'transient');
  }

  private async refresh(opts: { rejected?: string; ignoreBackoff?: boolean }): Promise<string> {
    // Hata durumu da KAYDEDİLMELİDİR: işlem (transaction) içinde fırlatılırsa kayıt geri alınırdı; sonuç dışarı taşınır
    const result = await this.o.db.transaction(async (tx): Promise<{ token: string; invalidated?: number } | { error: SmsSendError; fresh: boolean; authCode?: string }> => {
      await tx.execute(sql`set local lock_timeout = '40s'`);
      await tx.execute(sql`select pg_advisory_xact_lock(${TOKEN_LOCK_KEY})`);
      const row = await this.read(tx);
      const current = this.usable(row, opts.rejected);
      if (current && !this.renewSoon(row!)) return { token: current };
      if (!opts.ignoreBackoff && this.waiting(row, !!current)) {
        if (current) return { token: current };
        // Kalıcı ret beklerken eldeki token da 401 aldı: artık gönderim yolu yok, kayıt bunu söylesin
        if (opts.rejected && row!.authErrorKind === 'permanent' && this.usable(row) === opts.rejected) await this.save(tx, { accessTokenEnc: null, accessExpiresAt: null });
        return { error: this.backoffError(row!), fresh: false };
      }

      const stored = this.decrypt(row?.refreshTokenEnc);
      let r = await this.request(stored ?? this.o.apiKey);
      // Saklanan değer reddedildi (yedekten dönmüş bayat kayıt): ortamdaki anahtarla baştan
      if (!r.ok && r.code === 'invalid_refresh_token' && stored && stored !== this.o.apiKey) r = await this.request(this.o.apiKey);

      const now = new Date();
      if (r.ok) {
        // Bizim kaydımıza göre geçerli olan token 401 aldıysa onu biri dışarıda düşürmüştür (yanıtı kaybolan kendi
        // yenileme isteğimiz değilse)
        const unexpected = !!opts.rejected && row?.authErrorKind !== 'transient' && this.usable(row) === opts.rejected;
        const windowOpen = !!row?.invalidatedWindowAt && now.getTime() - row.invalidatedWindowAt.getTime() < INVALIDATED_WINDOW_MS;
        const invalidatedCount = unexpected ? (windowOpen ? row.invalidatedCount : 0) + 1 : windowOpen ? row.invalidatedCount : 0;
        await this.save(tx, {
          accessTokenEnc: this.enc.encrypt(r.accessToken),
          refreshTokenEnc: this.enc.encrypt(r.refreshToken),
          accessExpiresAt: new Date(now.getTime() + r.expiresInSec * 1000),
          refreshedAt: now,
          authErrorCode: null,
          authErrorKind: null,
          authErrorAt: null,
          authRetryAt: null,
          invalidatedCount,
          invalidatedWindowAt: unexpected && !windowOpen ? now : (row?.invalidatedWindowAt ?? null),
        });
        return unexpected ? { token: r.accessToken, invalidated: invalidatedCount } : { token: r.accessToken };
      }

      const permanent = r.kind === 'permanent';
      const waitMs = permanent
        ? r.code === 'invalid_refresh_token' ? RETRY_INVALID_KEY_MS : RETRY_ACCOUNT_MS
        : Math.max((r.retryAfterSec ?? 0) * 1000, current ? RETRY_TRANSIENT_MS : 0);
      await this.save(tx, {
        // Satır başka bir anahtara aitse (parmak izi değişti) eski token da burada silinir
        ...(row ? {} : { accessTokenEnc: null, refreshTokenEnc: null, accessExpiresAt: null, refreshedAt: null, invalidatedCount: 0, invalidatedWindowAt: null }),
        // Kalıcı ret + kullanılabilir token yok: Netgsm'in reddettiği token da silinir (hasLiveToken onu canlı saymasın)
        ...(permanent && !current ? { accessTokenEnc: null, accessExpiresAt: null } : {}),
        authErrorCode: r.code,
        authErrorKind: r.kind,
        authErrorAt: now,
        authRetryAt: waitMs > 0 ? new Date(now.getTime() + waitMs) : null,
      });
      return {
        error: permanent
          ? new SmsSendError(`auth.${r.code}`, authMessage(r.code), 'permanent', { accountProblem: 'auth' })
          : new SmsSendError(`auth.${r.code}`, 'Netgsm oturumu şu an açılamıyor.', 'retryable', { retryAfterSec: r.retryAfterSec }),
        fresh: true,
        ...(permanent ? { authCode: r.code } : {}),
      };
    });
    if ('token' in result) {
      if (result.invalidated && result.invalidated >= TOKEN_CONTENTION_THRESHOLD) this.o.onContention?.(result.invalidated);
      return result.token;
    }
    if (result.fresh && result.authCode) this.o.onAuthError?.(result.authCode, result.error.message);
    throw result.error;
  }

  private backoffError(row: AccountRow): SmsSendError {
    const code = row.authErrorCode ?? 'unknown';
    const permanent = row.authErrorKind === 'permanent';
    return new SmsSendError(`auth.${code}`, permanent ? authMessage(code) : 'Netgsm oturumu şu an açılamıyor.', permanent ? 'permanent' : 'retryable', {
      accountProblem: permanent ? 'auth' : null,
      retryAfterSec: Math.max(1, Math.ceil((row.authRetryAt!.getTime() - Date.now()) / 1000)),
    });
  }

  private async save(tx: Database, set: Partial<typeof smsProviderAccounts.$inferInsert>): Promise<void> {
    const values = { ...set, keyFingerprint: this.fingerprint, updatedAt: new Date() };
    await tx
      .insert(smsProviderAccounts)
      .values({ provider: 'netgsm', ...values })
      .onConflictDoUpdate({ target: smsProviderAccounts.provider, set: values });
  }

  private async request(refreshToken: string): Promise<RefreshOk | RefreshFail> {
    let res;
    try {
      res = await netgsmRequest(NETGSM_AUTH_REFRESH_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    } catch (err) {
      if (err instanceof NetgsmNetworkError) return { ok: false, code: 'network', kind: 'transient', retryAfterSec: null };
      throw err;
    }
    const access = str(res.json?.access_token);
    if (res.status === 200 && access) {
      const expires = Number(res.json?.expires_in);
      return { ok: true, accessToken: access, refreshToken: str(res.json?.refresh_token) ?? refreshToken, expiresInSec: Number.isFinite(expires) && expires > 0 ? expires : 3600 };
    }
    const code = str(res.json?.code)?.slice(0, 60) ?? `http_${res.status}`;
    // 429 ve 5xx geçicidir; diğer 4xx aynı istekle yine reddedilir (belge: "İsteğinizden kaynaklanan tüm hatalar 4xx")
    const kind = res.status === 429 ? 'rate_limited' : res.status >= 400 && res.status < 500 ? 'permanent' : 'transient';
    const bodyRetry = Number(res.json?.retry_after);
    return { ok: false, code, kind, retryAfterSec: res.status === 429 ? (res.retryAfterSec ?? (Number.isFinite(bodyRetry) ? bodyRetry : 60)) : null };
  }
}
