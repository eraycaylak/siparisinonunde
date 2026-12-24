// Hesap e-postalarının giden kutusu (14 §12.6; 00 §12a madde 12).
//
//   enqueueEmail(tx, …)   iş olayıyla AYNI transaction'da satır + `email.send` işi (outbox)
//   sendOutboxEmail(…)    tek satırı gönderir (`email.send` işleyicisi; ayrı worker şeridi)
//   runEmailOutbox(…)     `cron.email_outbox`: bekleyenleri yeniden dener, süresi geçenleri kapatır
//   emailChannelState(…)  kanal GERÇEKTEN gönderiyor mu (yapılandırmaya değil son denemeye bakar)
//
// Neden `jobs` yetmiyor: Cloudflare Email Service alan adı gönderime alınana kadar her isteği reddeder. Bu GÜNLER
// sürebilir ve kimsenin hatası değildir; 5 denemelik kuyruk DLQ'yu doldurur, karşılama e-postası kaybolurdu. Bu yüzden
// kanal/sağlayıcı hatası İŞ HATASI SAYILMAZ: iş `done` biter, satır `pending` kalır, `give_up_at`'e kadar denenir ve
// kanal açılınca bekleyenler kendiliğinden gider.
//
// Şablonlar burada DEĞİLDİR: her amaç kendi oluşturucusunu `registerEmailRenderer` ile bağlar. Adres, konu, gövde ve
// belirteç hiçbir tabloya ya da iş yüküne yazılmaz; her denemede yeniden kurulur.

import type { EmailChannelState, EmailErrorClass, EmailPurpose } from '@siparis/core';
import { emailMessages, memberships, tenants, users, type Database, type EmailMessageRow } from '@siparis/db';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, max, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { createHmac } from 'node:crypto';
import { channelDelivers, type Config } from '../../config';
import { alert } from '../../lib/alert';
import { enqueueJob } from '../../lib/jobs';
import { deliverEmail, type EmailDeps } from '../messaging/email-send';

export const EMAIL_SEND_JOB = 'email.send';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Amaç başına vazgeçme süresi (14 §12.6): bundan sonra e-posta bayattır, gönderilmez. */
export const EMAIL_GIVE_UP_MS: Record<EmailPurpose, number> = {
  account_welcome: 14 * DAY,
  email_verify: 14 * DAY,
  password_reset: 60 * MIN,
  password_changed: 3 * DAY,
  setup_reminder: 24 * HOUR,
  store_published: 7 * DAY,
  trial_ending: 48 * HOUR,
  trial_ended: 48 * HOUR,
  trial_paused: 48 * HOUR,
  plan_request: 3 * DAY,
  // Hukuki sonuç doğuran bildirimler: kanal kapalıysa açılana kadar beklesin
  subscription_cancel: 14 * DAY,
  payment_overdue: 7 * DAY,
  data_deletion: 45 * DAY,
  legal_change: 45 * DAY,
  lead_notice: 3 * DAY,
  kvkk_request: 3 * DAY,
  invoice: 7 * DAY,
  ops_test: HOUR,
};

/** Alıcısı KULLANICI değil İŞLETME olan e-postalar: en eski etkin, e-postası dolu sahibe gider. */
const TENANT_OWNED: ReadonlySet<EmailPurpose> = new Set([
  'setup_reminder',
  'store_published',
  'trial_ending',
  'trial_ended',
  'trial_paused',
  'plan_request',
  'subscription_cancel',
  'payment_overdue',
  'data_deletion',
  'legal_change',
  'invoice',
]);

// --- Sınırlar (14 §12.6 "Sınırlar"). Hepsi 24 saatliktir ve tablodan sayılır (yeniden başlatmada sıfırlanmaz).
/** Doğrulama bağlantısı taşıyan e-postalar: adresi henüz doğrulanmamış, belki ÜÇÜNCÜ bir kişiye gider. */
export const LINK_EMAIL_PURPOSES = ['account_welcome', 'email_verify'] as const satisfies readonly EmailPurpose[];
const isLinkEmail = (p: EmailPurpose): boolean => (LINK_EMAIL_PURPOSES as readonly EmailPurpose[]).includes(p);
/**
 * Kendi sayacı olan amaçlar; ötekilerin tavanından düşülmez. "Parolamı unuttum" HERKESE AÇIKTIR: ortak sayaçta olsaydı
 * yabancı biri isteklerle tavanı doldurup hesap kurtarmayı ve karşılama e-postasını kapatabilirdi.
 */
const OWN_COUNTER: readonly EmailPurpose[] = ['password_reset', 'password_changed'];
/** Kullanıcı başına (kendi sayacı olan amaçlar hariç). */
export const EMAIL_DAILY_CAP = 10;
/** `password_changed` kullanıcı başına: güvenlik bildirimi, ama panelden döngüyle üretilip kutu doldurulamasın. */
export const PASSWORD_CHANGED_DAILY_CAP = 3;
/**
 * `password_reset` kullanıcı başına: ilk 5'ten sonra saatte 1. Hiç KAPANMAZ: aralık bağlantının ömrüne (60 dk) eşittir,
 * yani istek geri çevrildiğinde kullanıcının kutusunda hâlâ geçerli bir bağlantı vardır.
 */
export const PASSWORD_RESET_FREE_PER_DAY = 5;
export const PASSWORD_RESET_MIN_GAP_MS = HOUR;
/** Bağlantı e-postası, işletme başına: sahip değiştirilerek yeni adreslere e-posta attırılamasın. */
export const EMAIL_TENANT_LINK_DAILY_CAP = 10;
/** Doğrulanmamış ALICI ADRESİ başına (adres hesaptan hesaba taşınsa da). */
export const EMAIL_RECIPIENT_DAILY_CAP = 6;
/** Bağlantı e-postası, platform geneli: aşılınca kaybolmaz, saatte bir yeniden denenir + `email_volume_spike` uyarısı. */
export const EMAIL_LINK_PLATFORM_DAILY_CAP = 300;
/** E-postanın sınır yüzünden gitmediğini söyleyen `last_error_code` değerleri (`skipped`). */
export const EMAIL_CAP_CODES: readonly string[] = ['daily_cap', 'reset_cap', 'tenant_cap', 'recipient_cap'];
/** Gönderim sürerken satır bu süre "kiralıdır": süreç ölürse sonra yeniden denenir, iki süreç aynı anda göndermez. */
export const EMAIL_LEASE_MS = 2 * MIN;
/** `cron.email_outbox` tur başına en çok bu kadar satır; kanal hazır değilken yalnız 1 (yoklama). */
export const EMAIL_OUTBOX_BATCH = 20;
export const EMAIL_OUTBOX_MINUTES = 5;
/** Aynı e-posta en çok bu kadar kez üst üste `E_DELIVERY_FAILED` alırsa bırakılır. */
const MAX_DELIVERY_FAILURES = 3;
const NOT_READY_ALERT_COOLDOWN_MS = 6 * HOUR;

const BACKOFF_MS: Record<'not_ready' | 'transient', readonly number[]> = {
  not_ready: [5 * MIN, 15 * MIN, HOUR],
  transient: [MIN, 5 * MIN, 15 * MIN, HOUR],
};

/** `streak`: aynı sınıftan kaçıncı üst üste hata (1'den başlar). Günlük kota dolduysa en az 1 saat. */
export function emailBackoffMs(errorClass: 'not_ready' | 'transient', streak: number, code = ''): number {
  const steps = BACKOFF_MS[errorClass];
  const ms = steps[Math.min(Math.max(streak, 1), steps.length) - 1]!;
  return code === 'E_DAILY_LIMIT_EXCEEDED' || code === 'platform_cap' ? Math.max(ms, HOUR) : ms;
}

// ---------------------------------------------------------------------------
// Şablon bağlama

export type EmailUser = typeof users.$inferSelect;
export type EmailTenant = typeof tenants.$inferSelect;

export interface EmailRenderContext {
  /** Transaction DEĞİLDİR: oluşturucu belirteç üretiyorsa kendi transaction'ında, dönmeden önce commit eder. */
  db: Database;
  config: Config;
  log: FastifyBaseLogger;
  now: Date;
  row: EmailMessageRow;
  /** Alıcı (adres `user.email`) */
  user: EmailUser;
  tenant: EmailTenant | null;
}

/**
 * `skip`: durma koşulu GÖNDERİM ANINDA tuttu (ör. kurulum bitti), e-posta gitmez (`skipped`).
 * `tokenId`: e-postadaki bağlantının belirteç satırı. Tekilleştirme anahtarına girer: yeni belirteç = yeni e-posta,
 * aynı belirteçle yeniden deneme = aynı e-posta (Worker ikinci kez göndermez).
 * `onSent`: yalnız e-posta GERÇEKTEN gidince, "gitti" kaydıyla aynı transaction'da çalışır.
 */
export type EmailRenderResult =
  | { skip: string }
  | { subject: string; text: string; html: string; tokenId?: string | null; onSent?: (tx: Database) => Promise<void> };
export type EmailRenderer = (ctx: EmailRenderContext) => Promise<EmailRenderResult> | EmailRenderResult;

const renderers = new Map<EmailPurpose, EmailRenderer>();

/** Amacın içerik oluşturucusunu bağlar (API ve worker açılışında; aynı amaç yeniden bağlanırsa üzerine yazar). */
export function registerEmailRenderer(purpose: EmailPurpose, renderer: EmailRenderer): void {
  renderers.set(purpose, renderer);
}

export function registeredEmailRenderers(): EmailPurpose[] {
  return [...renderers.keys()];
}

// ---------------------------------------------------------------------------
// Kuyruğa yazma

export interface EnqueueEmailInput {
  purpose: EmailPurpose;
  tenantId?: string | null;
  /** İşletmeye ait e-postalarda (hatırlatma, yayın, deneme) boş bırakılır: alıcı gönderim anında sahip olarak bulunur. */
  userId?: string | null;
  /** Olayın anahtarı (14 §12.8): aynı anahtarla ikinci e-posta üretilmez. Adres ya da belirteç İÇERMEZ. */
  dedupeKey: string;
  /** Yalnız şablon değişkeni. */
  data?: Record<string, unknown>;
  /** Bağlantısı ÖNCEDEN üretilmiş e-postada (parola sıfırlama) belirteç satırının kimliği; ham belirteç değil. */
  tokenId?: string | null;
}

const FORBIDDEN_DATA_KEY = /e-?mail|phone|token|password|address|secret/i;

/** Son 24 saatte (atlananlar hariç) üretilen e-posta sayısı ve en yenisinin anı. */
async function producedSince(tx: Database, now: Date, where: SQL | undefined): Promise<{ n: number; last: Date | null }> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int`, last: max(emailMessages.createdAt) })
    .from(emailMessages)
    .where(and(where, ne(emailMessages.status, 'skipped'), gt(emailMessages.createdAt, new Date(now.getTime() - DAY))));
  return { n: Number(r?.n ?? 0), last: r?.last ?? null };
}

/** Kuyruğa yazma anındaki sınırlar; aşılmışsa `skipped` satırının kodu. */
async function capExceeded(tx: Database, input: EnqueueEmailInput, now: Date): Promise<string | null> {
  if (input.userId) {
    const mine = eq(emailMessages.userId, input.userId);
    if (input.purpose === 'password_reset') {
      const r = await producedSince(tx, now, and(mine, eq(emailMessages.purpose, input.purpose)));
      const tooSoon = r.last !== null && now.getTime() - r.last.getTime() < PASSWORD_RESET_MIN_GAP_MS;
      return r.n >= PASSWORD_RESET_FREE_PER_DAY && tooSoon ? 'reset_cap' : null;
    }
    if (input.purpose === 'password_changed') {
      const r = await producedSince(tx, now, and(mine, eq(emailMessages.purpose, input.purpose)));
      return r.n >= PASSWORD_CHANGED_DAILY_CAP ? 'daily_cap' : null;
    }
    const r = await producedSince(tx, now, and(mine, notInArray(emailMessages.purpose, [...OWN_COUNTER])));
    if (r.n >= EMAIL_DAILY_CAP) return 'daily_cap';
  }
  if (input.tenantId && isLinkEmail(input.purpose)) {
    const r = await producedSince(tx, now, and(eq(emailMessages.tenantId, input.tenantId), inArray(emailMessages.purpose, [...LINK_EMAIL_PURPOSES])));
    if (r.n >= EMAIL_TENANT_LINK_DAILY_CAP) return 'tenant_cap';
  }
  return null;
}

/**
 * E-postayı iş olayıyla AYNI transaction'da kutuya yazar (outbox: olay geri alınırsa e-posta da yoktur). Aynı
 * `dedupeKey` varsa null döner. Sınır aşılırsa satır `skipped` (EMAIL_CAP_CODES) yazılır ve gönderilmez.
 */
export async function enqueueEmail(tx: Database, input: EnqueueEmailInput, now: Date = new Date()): Promise<EmailMessageRow | null> {
  const tenantOwned = TENANT_OWNED.has(input.purpose);
  if (tenantOwned ? !input.tenantId : !input.userId) throw new Error(`E-posta sahibi eksik: ${input.purpose}`);
  const badKey = Object.keys(input.data ?? {}).find((k) => FORBIDDEN_DATA_KEY.test(k));
  if (badKey) throw new Error(`E-posta verisine kişisel veri/sır yazılamaz: ${badKey}`);

  const capCode = await capExceeded(tx, input, now);
  const [row] = await tx
    .insert(emailMessages)
    .values({
      purpose: input.purpose,
      tenantId: input.tenantId ?? null,
      userId: input.userId ?? null,
      dedupeKey: input.dedupeKey,
      data: input.data ?? {},
      tokenId: input.tokenId ?? null,
      status: capCode ? 'skipped' : 'pending',
      lastErrorCode: capCode,
      createdAt: now,
      nextAttemptAt: now,
      giveUpAt: new Date(now.getTime() + EMAIL_GIVE_UP_MS[input.purpose]),
    })
    .onConflictDoNothing({ target: emailMessages.dedupeKey })
    .returning();
  if (!row) return null;
  if (row.status === 'pending') await enqueueAttempt(tx, row, `a${row.attempts}`);
  return row;
}

async function enqueueAttempt(tx: Database, row: Pick<EmailMessageRow, 'id' | 'tenantId'>, attempt: string, runAt?: Date): Promise<boolean> {
  const id = await enqueueJob(tx, {
    queue: 'notify',
    type: EMAIL_SEND_JOB,
    payload: { emailId: row.id },
    dedupeKey: `email:${row.id}#${attempt}`,
    tenantId: row.tenantId,
    ...(runAt ? { runAt } : {}),
  });
  return id !== null;
}

// ---------------------------------------------------------------------------
// Gönderim

export type OutboxDeps = { db: Database; config: Config; log: FastifyBaseLogger };
export type OutboxSendResult = { status: 'noop' | 'sent' | 'pending' | 'failed' | 'skipped'; code?: string };

/** Alıcı: kullanıcıya ait e-postada o kullanıcı; işletmeye ait olanda O İŞLETMENİN en eski etkin, e-postalı sahibi. */
async function loadRecipient(db: Database, row: EmailMessageRow): Promise<EmailUser | null> {
  if (!TENANT_OWNED.has(row.purpose)) {
    if (!row.userId) return null;
    const [u] = await db.select().from(users).where(and(eq(users.id, row.userId), isNull(users.disabledAt), isNotNull(users.email)));
    return u ?? null;
  }
  if (!row.tenantId) return null;
  const [r] = await db
    .select({ user: users })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.tenantId, row.tenantId),
        eq(memberships.role, 'owner'),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
        isNotNull(users.email),
      ),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.id))
    .limit(1);
  return r?.user ?? null;
}

/** Alıcı adresinin özeti: anahtarlıdır, tabloyu ele geçiren adresleri deneyerek bulamaz. */
export function emailRecipientHash(config: Pick<Config, 'SESSION_SECRET'>, email: string): string {
  return createHmac('sha256', config.SESSION_SECRET).update(`email_recipient:v1:${email.trim().toLowerCase()}`).digest('hex');
}

/**
 * Doğrulanmamış adrese gönderimden hemen önceki sınırlar. Kuyruğa yazarken DEĞİL burada: adres gönderim anında okunur,
 * kullanıcı arada değiştirmiş olabilir. Sıfırlama ve güvenlik bildirimi kapsam dışıdır (kendi sayaçları var).
 */
async function sendCap(db: Database, purpose: EmailPurpose, user: EmailUser, recipientHash: string, now: Date): Promise<'recipient_cap' | 'platform_cap' | null> {
  if (user.emailVerifiedAt || OWN_COUNTER.includes(purpose)) return null;
  const sentSince = async (where: SQL | undefined) => {
    const [r] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(emailMessages)
      .where(and(where, eq(emailMessages.status, 'sent'), gt(emailMessages.sentAt, new Date(now.getTime() - DAY))));
    return Number(r?.n ?? 0);
  };
  const toAddress = await sentSince(and(eq(emailMessages.recipientHash, recipientHash), notInArray(emailMessages.purpose, [...OWN_COUNTER])));
  if (toAddress >= EMAIL_RECIPIENT_DAILY_CAP) return 'recipient_cap';
  if (isLinkEmail(purpose) && (await sentSince(inArray(emailMessages.purpose, [...LINK_EMAIL_PURPOSES]))) >= EMAIL_LINK_PLATFORM_DAILY_CAP) return 'platform_cap';
  return null;
}

/**
 * Kutudaki tek satırı gönderir. Kanal ve sağlayıcı hatasında ATMAZ (satır `pending` kalır ya da `failed` olur); yalnız
 * veritabanı hatası iş hatasıdır. Satır koşullu UPDATE ile kiralanır: ağ çağrısı transaction DIŞINDADIR.
 */
export async function sendOutboxEmail(deps: OutboxDeps, emailId: string, now: Date = new Date()): Promise<OutboxSendResult> {
  const { db, config, log } = deps;
  const [row] = await db
    .update(emailMessages)
    .set({ attempts: sql`${emailMessages.attempts} + 1`, lastAttemptAt: now, nextAttemptAt: new Date(now.getTime() + EMAIL_LEASE_MS) })
    .where(
      and(
        eq(emailMessages.id, emailId),
        eq(emailMessages.status, 'pending'),
        // 5 sn pay: işin `run_at`'i ile bu sürecin saati milisaniye düzeyinde ayrışabilir
        lte(emailMessages.nextAttemptAt, new Date(now.getTime() + 5_000)),
      ),
    )
    .returning();
  if (!row) return { status: 'noop' };

  const finish = async (status: 'failed' | 'skipped', code: string, errorClass: EmailErrorClass | null = null): Promise<OutboxSendResult> => {
    await db.update(emailMessages).set({ status, lastErrorCode: code, lastErrorClass: errorClass }).where(eq(emailMessages.id, row.id));
    log.info({ emailId: row.id, purpose: row.purpose, code }, status === 'failed' ? 'e-posta bırakıldı' : 'e-posta atlandı');
    return { status, code };
  };

  if (now >= row.giveUpAt) return finish('failed', 'gave_up', row.lastErrorClass);
  const user = await loadRecipient(db, row);
  if (!user?.email) return finish('skipped', 'no_recipient');
  const recipientHash = emailRecipientHash(config, user.email);
  const cap = await sendCap(db, row.purpose, user, recipientHash, now);
  if (cap === 'recipient_cap') return finish('skipped', cap);
  if (cap === 'platform_cap') {
    alert(
      { log, config },
      {
        kind: 'email_volume_spike',
        severity: 'warning',
        message: `Son 24 saatte doğrulanmamış adreslere ${EMAIL_LINK_PLATFORM_DAILY_CAP} bağlantı e-postası gitti; yenileri bekletiliyor. Sahte kayıt dalgasıysa /admin/bayraklar'dan signup_open'ı kapatın.`,
        data: { cap: EMAIL_LINK_PLATFORM_DAILY_CAP },
        cooldownMs: 6 * HOUR,
      },
    );
    return retryLater(deps, row, 'transient', cap, now);
  }
  const renderer = renderers.get(row.purpose);
  if (!renderer) {
    // Kod hatası (amaç bağlanmamış): e-posta kaybolmaz, düzeltilen sürüm dağıtılınca gider
    alertSendFailed(deps, row.purpose, 'no_renderer');
    return retryLater(deps, row, 'transient', 'no_renderer', now);
  }

  const tenant = row.tenantId ? ((await db.select().from(tenants).where(eq(tenants.id, row.tenantId)))[0] ?? null) : null;
  let content: EmailRenderResult;
  try {
    content = await renderer({ db, config, log, now, row, user, tenant });
  } catch (err) {
    // Şablon hatası e-postayı kaybettirmez: düzeltilen sürüm dağıtılınca bekleyen satır gider
    log.error({ err, emailId: row.id, purpose: row.purpose }, 'e-posta içeriği kurulamadı');
    alertSendFailed(deps, row.purpose, 'render_error');
    return retryLater(deps, row, 'transient', 'render_error', now);
  }
  if ('skip' in content) return finish('skipped', content.skip);
  const tokenId = content.tokenId ?? null;
  if (tokenId !== row.tokenId) await db.update(emailMessages).set({ tokenId }).where(eq(emailMessages.id, row.id));

  const r = await deliverEmail({ config, log } satisfies Pick<EmailDeps, 'config' | 'log'>, {
    to: user.email,
    purpose: row.purpose,
    subject: content.subject,
    text: content.text,
    html: content.html,
    idempotencyKey: tokenId ? `${row.id}_${tokenId}` : row.id,
  });

  if (r.status === 'sent') {
    const { onSent } = content;
    await db.transaction(async (tx) => {
      // Koşulsuz yazılır: "gitti" gerçektir, bu arada satıra ne olduğuna bakılmaz
      await tx
        .update(emailMessages)
        .set({ status: 'sent', sentAt: now, providerMessageId: r.providerMessageId, recipientHash, lastErrorCode: null, lastErrorClass: null, errorStreak: 0 })
        .where(eq(emailMessages.id, row.id));
      await onSent?.(tx);
    });
    await pullForwardWaiting(deps, now);
    return { status: 'sent' };
  }

  switch (r.errorClass) {
    case 'recipient':
      return finish('failed', r.code, 'recipient');
    case 'permanent':
      alertSendFailed(deps, row.purpose, r.code);
      return finish('failed', r.code, 'permanent');
    case 'not_ready':
      log.warn({ emailId: row.id, purpose: row.purpose, code: r.code }, 'e-posta kanalı hazır değil; e-posta bekliyor');
      alert(
        { log, config },
        {
          kind: 'email_channel_not_ready',
          severity: 'warning',
          message:
            'E-posta gönderimi hazır değil: karşılama ve parola e-postaları bekliyor (kayıt çalışıyor). Cloudflare > Email Service > Email Sending\'de alan adını açın (docs/18 §3).',
          data: { code: r.code, purpose: row.purpose },
          cooldownMs: NOT_READY_ALERT_COOLDOWN_MS,
        },
      );
      return retryLater(deps, row, 'not_ready', r.code, now);
    case 'transient':
      return retryLater(deps, row, 'transient', r.code, now);
  }
}

async function retryLater(
  deps: OutboxDeps,
  row: EmailMessageRow,
  errorClass: 'not_ready' | 'transient',
  code: string,
  now: Date,
): Promise<OutboxSendResult> {
  const delivery = (c: string | null) => c === 'E_DELIVERY_FAILED';
  // Teslim hatası kendi başına sayılır: araya giren kota/ağ hatası 3 hakkı tüketmesin
  const streak = row.lastErrorClass === errorClass && delivery(row.lastErrorCode) === delivery(code) ? row.errorStreak + 1 : 1;
  if (delivery(code) && streak >= MAX_DELIVERY_FAILURES) {
    await deps.db
      .update(emailMessages)
      .set({ status: 'failed', lastErrorCode: code, lastErrorClass: 'recipient', errorStreak: streak })
      .where(eq(emailMessages.id, row.id));
    return { status: 'failed', code };
  }
  const nextAttemptAt = new Date(now.getTime() + emailBackoffMs(errorClass, streak, code));
  await deps.db.transaction(async (tx) => {
    await tx
      .update(emailMessages)
      .set({ lastErrorCode: code, lastErrorClass: errorClass, errorStreak: streak, nextAttemptAt })
      .where(and(eq(emailMessages.id, row.id), eq(emailMessages.status, 'pending')));
    // Kanal kapalıyken satır başına iş kurulmaz: yoklamayı cron yapar (yüzlerce bekleyen boşuna denenmesin)
    if (errorClass === 'transient') await enqueueAttempt(tx, row, `a${row.attempts}`, nextAttemptAt);
  });
  return { status: 'pending', code };
}

/** Bir e-posta gitti → kanal açık: "kanal hazır değil" diye bekleyenler öne çekilir (ilk parti hemen, kalanı cron'da). */
async function pullForwardWaiting({ db, log }: OutboxDeps, now: Date): Promise<void> {
  const waiting = await db
    .update(emailMessages)
    // Sınıf silinir: sonraki gönderimler aynı satırları yeniden öne çekip iş yığmasın
    .set({ nextAttemptAt: now, errorStreak: 0, lastErrorClass: null })
    .where(
      and(
        eq(emailMessages.status, 'pending'),
        eq(emailMessages.lastErrorClass, 'not_ready'),
        // Şu an başka bir süreçte gönderilen (kiralı) satıra dokunulmaz
        or(lt(emailMessages.lastAttemptAt, new Date(now.getTime() - EMAIL_LEASE_MS)), gt(emailMessages.nextAttemptAt, new Date(now.getTime() + EMAIL_LEASE_MS))),
      ),
    )
    .returning({ id: emailMessages.id, tenantId: emailMessages.tenantId, createdAt: emailMessages.createdAt });
  if (!waiting.length) return;
  log.info({ waiting: waiting.length }, 'e-posta kanalı açıldı: bekleyen e-postalar gönderiliyor');
  waiting.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const w of waiting.slice(0, EMAIL_OUTBOX_BATCH)) await enqueueAttempt(db, w, `open${now.getTime()}`);
}

function alertSendFailed({ log, config }: OutboxDeps, purpose: EmailPurpose, code: string): void {
  alert(
    { log, config },
    {
      kind: 'email_send_failed',
      severity: 'warning',
      message: `E-posta gönderilemedi (${code}): ${purpose}.`,
      data: { purpose, code },
      dedupeKey: `email_send_failed:${code}`,
    },
  );
}

// ---------------------------------------------------------------------------
// Cron

export interface EmailOutboxResult {
  /** Kuyruğa atılan satır */
  queued: number;
  /** `give_up_at` geçtiği için bırakılan satır */
  gaveUp: number;
}

/**
 * `cron.email_outbox` (5 dk): süresi geçenleri kapatır, vadesi gelenler için `email.send` kurar. Kanal hazır değilken
 * yalnız EN ESKİ satır denenir; o gidince `sendOutboxEmail` kalanları öne çeker.
 */
export async function runEmailOutbox({ db, config, log }: OutboxDeps, now: Date = new Date()): Promise<EmailOutboxResult> {
  const leaseCut = new Date(now.getTime() - EMAIL_LEASE_MS);
  const expired = await db
    .update(emailMessages)
    .set({ status: 'failed', lastErrorCode: 'gave_up' })
    .where(
      and(
        eq(emailMessages.status, 'pending'),
        lte(emailMessages.giveUpAt, now),
        or(isNull(emailMessages.lastAttemptAt), lt(emailMessages.lastAttemptAt, leaseCut)),
      ),
    )
    .returning({ purpose: emailMessages.purpose });
  if (expired.length) {
    alert(
      { log, config },
      {
        kind: 'email_send_failed',
        severity: 'warning',
        message: `${expired.length} e-posta süresi içinde gönderilemedi ve bırakıldı.`,
        data: { count: expired.length, purposes: [...new Set(expired.map((e) => e.purpose))], code: 'gave_up' },
        dedupeKey: 'email_send_failed:gave_up',
      },
    );
  }
  const limit = (await emailChannelState(db, config)) === 'not_ready' ? 1 : EMAIL_OUTBOX_BATCH;
  const due = await db
    .select({ id: emailMessages.id, tenantId: emailMessages.tenantId })
    .from(emailMessages)
    .where(and(eq(emailMessages.status, 'pending'), lte(emailMessages.nextAttemptAt, now)))
    .orderBy(asc(emailMessages.createdAt), asc(emailMessages.id))
    .limit(limit);
  // Tur başına yeni anahtar: çift iş zararsızdır (satır kiralanır), ama yanmış bir anahtar satırı sonsuza kadar bekletirdi
  const slot = Math.floor(now.getTime() / (EMAIL_OUTBOX_MINUTES * MIN));
  let queued = 0;
  for (const d of due) if (await enqueueAttempt(db, d, `cron${slot}`)) queued++;
  return { queued, gaveUp: expired.length };
}

// ---------------------------------------------------------------------------
// Kanal durumu

type ChannelConfig = Pick<Config, 'NODE_ENV' | 'DEPLOY_ENV' | 'EMAIL_PROVIDER'>;

/**
 * Kanal gerçekten gönderiyor mu. `channelDelivers` yalnız yapılandırmayı bilir; `cloudflare` seçiliyken alan adının
 * gönderime alındığını KANITLAMAZ. Bu yüzden sonucu kesin olan son deneme sorulur (giden ya da alıcısı reddedilen
 * e-posta kanalın açık olduğunu, `not_ready` kapalı olduğunu gösterir; ağ/kota/kod hatası hiçbir şey kanıtlamaz).
 */
export async function emailChannelState(db: Database, config: ChannelConfig): Promise<EmailChannelState> {
  if (!channelDelivers(config, 'email')) return 'not_ready';
  const [last] = await db
    .select({ errorClass: emailMessages.lastErrorClass })
    .from(emailMessages)
    .where(
      and(
        isNotNull(emailMessages.lastAttemptAt),
        or(eq(emailMessages.status, 'sent'), inArray(emailMessages.lastErrorClass, ['not_ready', 'recipient'])),
      ),
    )
    .orderBy(desc(emailMessages.lastAttemptAt))
    .limit(1);
  if (!last) return 'unknown';
  return last.errorClass === 'not_ready' ? 'not_ready' : 'ready';
}

/** Admin özeti (GET /admin/overview): adres ve içerik yok, yalnız sayı ve kod. */
export async function emailChannelSummary(db: Database, config: ChannelConfig, now: Date = new Date()) {
  const [r] = await db
    .select({
      pending: sql<number>`count(*) filter (where ${emailMessages.status} = 'pending')::int`,
      failed24h: sql<number>`count(*) filter (where ${emailMessages.status} = 'failed')::int`,
      sent24h: sql<number>`count(*) filter (where ${emailMessages.status} = 'sent')::int`,
    })
    .from(emailMessages)
    .where(or(eq(emailMessages.status, 'pending'), gte(emailMessages.updatedAt, new Date(now.getTime() - DAY))));
  const [err] = await db
    .select({ code: emailMessages.lastErrorCode })
    .from(emailMessages)
    .where(and(isNotNull(emailMessages.lastErrorClass), isNotNull(emailMessages.lastAttemptAt)))
    .orderBy(desc(emailMessages.lastAttemptAt))
    .limit(1);
  const state = await emailChannelState(db, config);
  return {
    provider: config.EMAIL_PROVIDER,
    state,
    pending: Number(r?.pending ?? 0),
    failed24h: Number(r?.failed24h ?? 0),
    sent24h: Number(r?.sent24h ?? 0),
    lastErrorCode: state === 'ready' ? null : (err?.code ?? null),
  };
}
