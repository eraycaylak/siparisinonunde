// SMS katmanı: sağlayıcı seçimi (SMS_PROVIDER: mock | netgsm).
import type { Database } from '@siparis/db';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';
import { SmsSendError } from './errors';
import { alertSmsAuth, alertSmsContention } from './alerts';
import { NetgsmClient } from './netgsm/client';
import { NetgsmTokenManager } from './netgsm/token';
import { createMockSmsProvider } from './providers/mock';
import { createNetgsmProvider } from './providers/netgsm';
import type { SmsProvider } from './types';
export type * from './types';

export { createMockSmsProvider, createNetgsmProvider, NetgsmClient, NetgsmTokenManager, SmsSendError };
export { SMS_PLAN_QUOTAS, smsQuotaForTenant, smsUsageThisMonth } from './quota';

export interface SmsProviderDeps {
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
}

/** Süreç başına tek istemci (token tek uçuşu ve öğrenilen OTP kipi paylaşılsın): veritabanı + anahtar + başlık başına. */
const clients = new WeakMap<Database, Map<string, NetgsmClient>>();

/** Netgsm istemcisi; NETGSM_API_KEY ya da NETGSM_HEADER boşsa kalıcı hata fırlatır. */
export function getNetgsmClient({ db, config, log }: SmsProviderDeps): NetgsmClient {
  const { NETGSM_API_KEY: apiKey, NETGSM_HEADER: header } = config;
  if (!apiKey || !header) {
    throw new SmsSendError('config_missing', 'Netgsm bilgileri eksik (NETGSM_API_KEY / NETGSM_HEADER).', 'permanent', { accountProblem: 'auth' });
  }
  let byKey = clients.get(db);
  if (!byKey) clients.set(db, (byKey = new Map()));
  const cacheKey = `${apiKey}|${header}|${config.ENCRYPTION_KEY}`;
  let client = byKey.get(cacheKey);
  if (!client) {
    const ctx = { log, config };
    client = new NetgsmClient(
      new NetgsmTokenManager({
        db,
        apiKey,
        encryptionKey: config.ENCRYPTION_KEY,
        onAuthError: (code, message) => alertSmsAuth(ctx, code, message),
        onContention: (count) => alertSmsContention(ctx, count),
      }),
      header,
    );
    byKey.set(cacheKey, client);
  }
  return client;
}

/** Yapılandırmaya göre SMS sağlayıcısı. */
export function getSmsProvider(deps: SmsProviderDeps): SmsProvider {
  return deps.config.SMS_PROVIDER === 'netgsm' ? createNetgsmProvider(getNetgsmClient(deps), deps.config.NETGSM_OTP_CHANNEL) : createMockSmsProvider();
}
