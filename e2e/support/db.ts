// e2e veritabanı yardımcıları: veritabanını oluşturma, packages/db betikleriyle sıfırlama/migrate/seed
// ve test kurulumu için küçük SQL işlemleri. `postgres` sürücüsü packages/db'nin bağımlılığıdır; kökte
// bağımlılık eklememek için oradan yüklenir.

import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { E2E_DATABASE_URL, E2E_SECRETS, ROOT_DIR } from './env';

interface Sql {
  <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
  unsafe<T = Record<string, unknown>>(query: string, params?: unknown[]): Promise<T[]>;
  end(opts?: { timeout?: number }): Promise<void>;
}
type PostgresFactory = (url: string, opts?: Record<string, unknown>) => Sql;

const requireFromDb = createRequire(join(ROOT_DIR, 'packages/db/package.json'));
const postgres = requireFromDb('postgres') as PostgresFactory;

/** Kısa ömürlü bağlantıyla SQL çalıştırır. */
export async function withSql<T>(fn: (sql: Sql) => Promise<T>, url = E2E_DATABASE_URL): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Veritabanı yoksa oluşturur (bağlantı `postgres` bakım veritabanına yapılır). */
export async function ensureDatabase(url = E2E_DATABASE_URL): Promise<void> {
  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.replace(/^\//, ''));
  if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`Geçersiz e2e veritabanı adı: ${dbName}`);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  await withSql(async (sql) => {
    const rows = await sql`select 1 from pg_database where datname = ${dbName}`;
    if (!rows.length) await sql.unsafe(`create database ${dbName}`);
  }, admin.toString());
}

/** packages/db betiğini e2e veritabanına karşı çalıştırır (reset | migrate | seed). */
export function runDbScript(script: 'reset' | 'migrate' | 'seed'): void {
  execFileSync('pnpm', ['--silent', '--filter', '@siparis/db', script], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    // SEED_PASSWORD boş: demo hesapları e2e/support/env.ts'deki yerel parolalarla açılır (kabukta tanımlı olsa bile).
    // SEED_MODE=demo: e2e demo işletmelerle çalışır (.env'de admin kipi seçili olsa bile)
    env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, ALLOW_DB_RESET: '1', NODE_ENV: 'test', SEED_PASSWORD: '', SEED_MODE: 'demo' },
  });
}

/**
 * Demo şubesini saatten bağımsız açık tutar: her gün 00:00–23:59 (seed 10:00–23:30).
 * Duraklatma/yoğunluk ve özel günler temizlenir.
 */
export async function makeBranchAlwaysOpen(slug: string): Promise<void> {
  await withSql(async (sql) => {
    const branches = await sql<{ id: string }>`
      select b.id from branches b join tenants t on t.id = b.tenant_id where t.slug = ${slug}`;
    if (!branches.length) throw new Error(`"${slug}" şubesi bulunamadı (seed çalıştı mı?)`);
    for (const { id } of branches) {
      await sql`update opening_hours set opens_at = '00:00', closes_at = '23:59' where branch_id = ${id}`;
      await sql`delete from special_days where branch_id = ${id}`;
      await sql`update branches set paused_until = null, busy_extra_minutes = 0 where id = ${id}`;
    }
  });
}

/** Bir bayrağı (kill-switch) açar/kapatır; ör. signup_open kapalıyken kayıt sayfası (00 §12a madde 10). */
export async function setFeatureFlag(key: string, enabled: boolean): Promise<void> {
  await withSql(async (sql) => {
    await sql`
      insert into feature_flags (key, enabled, kind) values (${key}, ${enabled}, 'kill_switch')
      on conflict (key) do update set enabled = excluded.enabled, updated_at = now()`;
  });
}

/** İşletmenin WhatsApp hesaplarının durumunu değiştirir (panelde "bağlantıyı kes" uç noktası yok). */
export async function setWaAccountStatus(slug: string, status: 'connected' | 'disconnected' | 'error'): Promise<void> {
  await withSql(async (sql) => {
    await sql`
      update wa_accounts set status = ${status}, last_error = ${status === 'error' ? 'e2e: kanal devre dışı' : null}, updated_at = now()
      where tenant_id = (select id from tenants where slug = ${slug})`;
  });
}

/**
 * İşletmeyi "kendi numarası, henüz bağlanmamış" moduna alır (admin PATCH waMode 'own' ile aynı etki; 00 §12a madde 8):
 * kayıtta açılan ortak numara satırı bağlantısız mock satırına döner. WhatsApp'sız mod (SMS OTP) senaryosu için.
 */
export async function setOwnNumberNotConnected(slug: string): Promise<void> {
  await withSql(async (sql) => {
    await sql`update tenants set wa_mode = 'own' where slug = ${slug}`;
    await sql`
      update wa_accounts set provider = 'mock', status = 'disconnected', display_phone = null, last_error = null, updated_at = now()
      where tenant_id = (select id from tenants where slug = ${slug})`;
  });
}

/**
 * Ortak numara yönlendirme kaydını geriye alır ("ertesi gün"): son yönlendirme `hours` saat önceye çekilir, nötr yanıt
 * soğuması (`last_picker_at`) temizlenir. Böylece kodsuz mesaj etkin dükkana değil listesiz nötr yanıta (P09) düşer
 * (24 saat kuralı, 14 §8.1; dükkan seçici O2 ile kalktı).
 */
export async function ageSharedRoute(phoneE164: string, hours: number): Promise<void> {
  await withSql(async (sql) => {
    const rows = await sql`
      update shared_wa_routes
         set last_routed_at = now() - make_interval(hours => ${hours}), last_inbound_at = now() - make_interval(hours => ${hours}), last_picker_at = null
       where phone_e164 = ${phoneE164}
       returning id`;
    if (!rows.length) throw new Error(`Yönlendirme kaydı yok: ${phoneE164}`);
  });
}

/**
 * Hesap e-postasındaki tek kullanımlık bağlantının belirteci: e-posta GİDENE kadar bekler. Ham belirteç hiçbir yere
 * yazılmaz; sunucu gibi satır kimliğinden hesaplanır (14 §12.4, §12.11). `purposes`: hangi e-postadaki bağlantı.
 */
export async function accountEmailToken(email: string, purposes: string[] = ['account_welcome', 'email_verify'], timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [row] = await withSql(
      (sql) => sql<{ token_id: string }>`
        select m.token_id from email_messages m join users u on u.id = m.user_id
         where u.email = ${email.toLowerCase()} and m.purpose = any(${purposes}) and m.status = 'sent' and m.token_id is not null
         order by m.sent_at desc limit 1`,
    );
    if (row) return createHmac('sha256', E2E_SECRETS.SESSION_SECRET).update(`account_token:v1:${row.token_id}`).digest('base64url');
    if (Date.now() > deadline) throw new Error('Hesap e-postası gönderilmedi (email_messages)');
    await new Promise((r) => setTimeout(r, 250));
  }
}
