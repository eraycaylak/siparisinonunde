// Giden e-posta kutusu (14 §12.6) — `cloudflare` sağlayıcısı GERÇEK Worker ucuyla (deploy/cloudflare/src/eposta.ts)
// konuşur; yalnız Cloudflare'in kendisi (send_email bağlaması ve R2) sahtedir. Kanıtlananlar:
//   1. Alan adı hazır değilken e-posta KAYBOLMAZ, "gönderildi" denmez, iş kuyruğunda hata birikmez; hazır olunca
//      bekleyen karşılama e-postaları kendiliğinden gider.
//   2. Yanıtı kaybolan gönderim yeniden denenir ama e-posta İKİ KEZ gitmez.
//   3. Alıcı yalnız o kullanıcı ya da O İŞLETMENİN sahibidir (tenant yalıtımı).
//   4. Tabloda, iş yükünde ve günlükte adres/konu/gövde yoktur.

import type { EmailPurpose } from '@siparis/core';
import { emailMessages, jobs, memberships, notifications, users, type EmailMessageRow } from '@siparis/db';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { epostaGonder, type EpostaBagimliliklari } from '../../../deploy/cloudflare/src/eposta';
import type { Config } from '../src/config';
import { processDueJobs } from '../src/lib/jobs';
import {
  EMAIL_DAILY_CAP,
  EMAIL_LINK_PLATFORM_DAILY_CAP,
  EMAIL_RECIPIENT_DAILY_CAP,
  EMAIL_TENANT_LINK_DAILY_CAP,
  PASSWORD_CHANGED_DAILY_CAP,
  PASSWORD_RESET_FREE_PER_DAY,
  emailRecipientHash,
  EMAIL_LEASE_MS,
  EMAIL_OUTBOX_BATCH,
  emailBackoffMs,
  emailChannelState,
  emailChannelSummary,
  enqueueEmail,
  registerEmailRenderer,
  runEmailOutbox,
  sendOutboxEmail,
} from '../src/services/account-email/index';
import { setHttpFetch } from '../src/wa/http';
import { createTestContext, type TestContext, type TestTenant } from './helpers';
import { silentLog } from './wa-helpers';

let ctx: TestContext;
let config: Config;
let a: TestTenant;
let b: TestTenant;

const MIN = 60_000;
const later = (ms: number, from = new Date()) => new Date(from.getTime() + ms);

/** Sahte Cloudflare: `code` doluysa her gönderim o kodla düşer. */
let cf: { code: string | null; sent: { to: string; subject: string }[]; marks: Map<string, string>; logs: string[]; loseReply: boolean };

const deps = (over: Partial<Config> = {}) => ({ db: ctx.db, config: { ...config, ...over }, log: silentLog });
const rowOf = async (id: string): Promise<EmailMessageRow> => (await ctx.db.select().from(emailMessages).where(eq(emailMessages.id, id)))[0]!;

const welcome = async (tenant = a, dedupeKey = `welcome:${randomUUID()}`, now?: Date) =>
  (await enqueueEmail(ctx.db, { purpose: 'account_welcome', tenantId: tenant.tenantId, userId: tenant.owner.id, dedupeKey }, now))!;

beforeAll(async () => {
  ctx = await createTestContext();
  // Canlı ortamın kipi: sağlayıcı cloudflare (mock'un "teslim ettim"i bu testte hiçbir şeyi kurtarmasın)
  config = { ...ctx.config, NODE_ENV: 'production', DEPLOY_ENV: 'production', EMAIL_PROVIDER: 'cloudflare' };
  a = await ctx.createTenantWithOwner({ name: 'A Kebap' });
  b = await ctx.createTenantWithOwner({ name: 'B Pide' });
});
afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await ctx.db.delete(emailMessages);
  await ctx.db.delete(jobs);
  cf = { code: null, sent: [], marks: new Map(), logs: [], loseReply: false };
  const worker: EpostaBagimliliklari = {
    baglama: {
      send: async (m) => {
        if (cf.code) throw Object.assign(new Error(`${m.to} reddedildi`), { code: cf.code });
        cf.sent.push({ to: m.to, subject: m.subject });
        return { messageId: `cf-${cf.sent.length}` };
      },
    },
    gonderimAcik: true,
    kova: {
      get: async (k) => (cf.marks.has(k) ? { text: async () => cf.marks.get(k)! } : null),
      put: async (k, v) => void cf.marks.set(k, v),
    },
    donemOneki: 'e3/',
    gonderen: { email: 'bilgi@yemekgelsin.net', name: 'Yemek Gelsin' },
    simdi: () => Date.now(),
    gunluk: (s) => void cf.logs.push(s),
  };
  setHttpFetch(async (url, init) => {
    const res = await epostaGonder(new Request(url, init), worker);
    if (cf.loseReply) throw new DOMException('aborted', 'AbortError');
    return res;
  });
  for (const p of ['account_welcome', 'store_published', 'password_changed'] as EmailPurpose[]) {
    registerEmailRenderer(p, ({ user, tenant }) => ({
      subject: `${tenant?.name ?? ''} ${p}`,
      text: `Kullanıcı adınız: ${user.email}`,
      html: `<p>${user.email}</p>`,
    }));
  }
});
afterEach(() => setHttpFetch(null));

describe('kuyruğa yazma', () => {
  it('satır ve iş aynı transaction\'dadır; geri alınan olayın e-postası olmaz; aynı anahtar ikinci e-posta üretmez', async () => {
    await expect(
      ctx.db.transaction(async (tx) => {
        await enqueueEmail(tx, { purpose: 'account_welcome', userId: a.owner.id, dedupeKey: 'welcome:geri' });
        throw new Error('kayıt geri alındı');
      }),
    ).rejects.toThrow('geri alındı');
    expect(await ctx.db.select().from(emailMessages)).toHaveLength(0);
    expect(await ctx.db.select().from(jobs)).toHaveLength(0);

    await welcome(a, 'welcome:tek');
    expect(await enqueueEmail(ctx.db, { purpose: 'account_welcome', userId: a.owner.id, dedupeKey: 'welcome:tek' })).toBeNull();
    expect(await ctx.db.select().from(emailMessages)).toHaveLength(1);
    expect(await ctx.db.select().from(jobs)).toHaveLength(1);
  });

  it('kullanıcı başına günlük tavan: fazlası skipped; sıfırlama ve parola değişti bildirimi ayrı sayılır', async () => {
    for (let i = 0; i < EMAIL_DAILY_CAP; i++) await welcome();
    expect(await welcome()).toMatchObject({ status: 'skipped', lastErrorCode: 'daily_cap' });
    expect(await enqueueEmail(ctx.db, { purpose: 'password_changed', userId: a.owner.id, dedupeKey: 'pw:1' })).toMatchObject({ status: 'pending' });
    expect(await enqueueEmail(ctx.db, { purpose: 'password_reset', userId: a.owner.id, dedupeKey: 'pwreset:1' })).toMatchObject({ status: 'pending' });
    // Başka kullanıcının tavanı etkilenmez
    expect((await welcome(b)).status).toBe('pending');
  });

  it('parola değişti bildirimi: kullanıcı başına günde 3 (panelden döngüyle e-posta yağdırılamaz)', async () => {
    const changed = (i: number) => enqueueEmail(ctx.db, { purpose: 'password_changed', userId: a.owner.id, dedupeKey: `pw:${i}` });
    for (let i = 0; i < PASSWORD_CHANGED_DAILY_CAP; i++) expect(await changed(i)).toMatchObject({ status: 'pending' });
    expect(await changed(99)).toMatchObject({ status: 'skipped', lastErrorCode: 'daily_cap' });
  });

  it('sıfırlama: ilk 5 serbest, sonra saatte 1; hiç kapanmaz ve öteki e-postaları tüketmez', async () => {
    const t0 = new Date();
    const reset = (i: number, now: Date) => enqueueEmail(ctx.db, { purpose: 'password_reset', userId: a.owner.id, dedupeKey: `pwreset:${i}` }, now);
    for (let i = 0; i < PASSWORD_RESET_FREE_PER_DAY; i++) expect(await reset(i, t0)).toMatchObject({ status: 'pending' });
    expect(await reset(10, later(59 * MIN, t0))).toMatchObject({ status: 'skipped', lastErrorCode: 'reset_cap' });
    expect(await reset(11, later(60 * MIN, t0))).toMatchObject({ status: 'pending' });
    expect(await reset(12, later(61 * MIN, t0))).toMatchObject({ status: 'skipped', lastErrorCode: 'reset_cap' });
    expect((await welcome()).status).toBe('pending');
  });

  it('işletme başına bağlantı e-postası tavanı sahip değişse de geçerlidir; başka işletmeyi etkilemez', async () => {
    const other = await ctx.createUser();
    for (let i = 0; i < EMAIL_TENANT_LINK_DAILY_CAP; i++) {
      await enqueueEmail(ctx.db, { purpose: 'email_verify', tenantId: a.tenantId, userId: i % 2 ? other.id : a.owner.id, dedupeKey: `verify:${i}` });
    }
    const third = await ctx.createUser();
    const verify = (tenantId: string, k: string) => enqueueEmail(ctx.db, { purpose: 'email_verify', tenantId, userId: third.id, dedupeKey: k });
    expect(await verify(a.tenantId, 'verify:son')).toMatchObject({ status: 'skipped', lastErrorCode: 'tenant_cap' });
    expect(await verify(b.tenantId, 'verify:b')).toMatchObject({ status: 'pending' });
  });

  it('şablon verisine kişisel veri/sır yazılamaz; sahibi eksik e-posta reddedilir', async () => {
    const base = { purpose: 'account_welcome' as const, userId: a.owner.id, dedupeKey: 'x' };
    for (const key of ['email', 'resetToken', 'password', 'phone']) {
      await expect(enqueueEmail(ctx.db, { ...base, data: { [key]: 'x' } })).rejects.toThrow(/yazılamaz/);
    }
    await expect(enqueueEmail(ctx.db, { purpose: 'store_published', userId: a.owner.id, dedupeKey: 'y' })).rejects.toThrow(/sahibi eksik/);
  });
});

describe('doğrulanmamış alıcı ve platform sınırları (gönderim anında)', () => {
  const now = () => new Date();
  /** Gitmiş e-posta satırları (gerçek gönderim yapmadan sayacı doldurur). */
  const seedSent = (n: number, recipientHash: string) =>
    ctx.db.insert(emailMessages).values(
      Array.from({ length: n }, () => ({
        purpose: 'account_welcome' as const,
        dedupeKey: `dolu:${randomUUID()}`,
        status: 'sent' as const,
        sentAt: now(),
        giveUpAt: later(60 * MIN),
        recipientHash,
      })),
    );

  it('aynı adrese, hangi hesaptan olursa olsun, günde en çok 6 e-posta; doğrulanmış adrese uygulanmaz', async () => {
    const hash = emailRecipientHash(config, a.owner.email.toUpperCase());
    expect(hash).toBe(emailRecipientHash(config, a.owner.email));
    expect(hash).not.toContain('@');
    await seedSent(EMAIL_RECIPIENT_DAILY_CAP, hash);
    const m = await welcome();
    expect(await sendOutboxEmail(deps(), m.id)).toMatchObject({ status: 'skipped', code: 'recipient_cap' });
    expect(cf.sent).toHaveLength(0);
    // Sıfırlama ve doğrulanmış alıcı etkilenmez; gönderilen satıra yalnız özet yazılır
    await ctx.db.update(users).set({ emailVerifiedAt: now() }).where(eq(users.id, a.owner.id));
    try {
      const v = await welcome();
      expect(await sendOutboxEmail(deps(), v.id)).toMatchObject({ status: 'sent' });
      expect((await rowOf(v.id)).recipientHash).toBe(hash);
    } finally {
      await ctx.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, a.owner.id));
    }
  });

  it('platform tavanında bağlantı e-postası düşmez, en az 1 saat bekler; tavan boşalınca gider', async () => {
    await seedSent(EMAIL_LINK_PLATFORM_DAILY_CAP, 'x');
    const m = await welcome();
    expect(await sendOutboxEmail(deps(), m.id)).toMatchObject({ status: 'pending', code: 'platform_cap' });
    const row = await rowOf(m.id);
    expect(row).toMatchObject({ status: 'pending', lastErrorClass: 'transient', recipientHash: null });
    expect(row.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(59 * MIN);
    await ctx.db.delete(emailMessages).where(eq(emailMessages.recipientHash, 'x'));
    expect(await sendOutboxEmail(deps(), m.id, later(1000, row.nextAttemptAt))).toMatchObject({ status: 'sent' });
  });
});

describe('kanal açıkken', () => {
  it('worker işi işler: gider, sent olur; adres/konu/gövde tabloda, iş yükünde ve Worker günlüğünde yok', async () => {
    const m = await welcome();
    expect(await processDueJobs({ ...deps(), log: silentLog })).toBe(1);
    expect(cf.sent).toEqual([{ to: a.owner.email, subject: 'A Kebap account_welcome' }]);
    const row = await rowOf(m.id);
    expect(row).toMatchObject({ status: 'sent', providerMessageId: 'cf-1', attempts: 1, lastErrorCode: null });
    expect(row.sentAt).not.toBeNull();
    const everything = JSON.stringify([row, await ctx.db.select().from(jobs), cf.logs, [...cf.marks]]);
    expect(everything).not.toContain(a.owner.email);
    expect(everything).not.toContain('A Kebap');
    // Kutudan giden e-postanın kaydı email_messages'tır: ikinci bir notifications satırı yazılmaz
    expect(await ctx.db.select().from(notifications).where(eq(notifications.channel, 'email'))).toHaveLength(0);
    // İş yeniden koşarsa hiçbir şey olmaz
    expect(await sendOutboxEmail(deps(), m.id)).toEqual({ status: 'noop' });
    expect(cf.sent).toHaveLength(1);
  });

  it('durma koşulu gönderim ANINDA denetlenir: gerek kalmadıysa skipped, e-posta gitmez', async () => {
    registerEmailRenderer('account_welcome', () => ({ skip: 'not_needed' }));
    const m = await welcome();
    expect(await sendOutboxEmail(deps(), m.id)).toEqual({ status: 'skipped', code: 'not_needed' });
    expect(cf.sent).toHaveLength(0);
  });

  it('yanıtı kaybolan gönderim: yeniden denenir ama e-posta İKİ KEZ gitmez; yeni belirteç yeni e-postadır', async () => {
    const m = await welcome();
    const now = new Date();
    cf.loseReply = true;
    expect(await sendOutboxEmail(deps(), m.id, now)).toEqual({ status: 'pending', code: 'network' });
    expect(cf.sent).toHaveLength(1);
    cf.loseReply = false;
    expect(await sendOutboxEmail(deps(), m.id, later(2 * MIN, now))).toEqual({ status: 'sent' });
    expect(cf.sent).toHaveLength(1);

    // Belirteç satırı değiştiyse (ör. süresi dolmaya yakın) anahtar da değişir: yeni bağlantı gerçekten gider
    const tokenId = randomUUID();
    registerEmailRenderer('account_welcome', () => ({ subject: 'x', text: 'x', html: 'x', tokenId }));
    const m2 = await welcome();
    await sendOutboxEmail(deps(), m2.id);
    expect((await rowOf(m2.id)).tokenId).toBe(tokenId);
    expect([...cf.marks.keys()]).toContain(`e3/eposta/${m2.id}_${tokenId}.json`);
  });

  it('aynı satırı iki süreç aynı anda göndermez (kira); gönderim sırasında ölen süreçten sonra kira dolunca denenir', async () => {
    const m = await welcome();
    const now = new Date();
    const results = await Promise.all([sendOutboxEmail(deps(), m.id, now), sendOutboxEmail(deps(), m.id, now)]);
    expect(results.map((r) => r.status).sort()).toEqual(['noop', 'sent']);

    // Süreç kiraladıktan sonra öldü: satır pending, iş bitmiş görünüyor. Cron kira dolunca yeniden kurar
    const dead = await welcome();
    await ctx.db.delete(jobs);
    await ctx.db
      .update(emailMessages)
      .set({ attempts: 1, lastAttemptAt: now, nextAttemptAt: later(EMAIL_LEASE_MS, now) })
      .where(eq(emailMessages.id, dead.id));
    expect((await runEmailOutbox(deps(), later(MIN, now))).queued).toBe(0);
    expect((await runEmailOutbox(deps(), later(3 * MIN, now))).queued).toBe(1);
  });
});

describe('alan adı henüz hazır değilken', () => {
  it('e-posta bekler: "sent" denmez, iş kuyruğunda HATA BİRİKMEZ, kanal durumu not_ready', async () => {
    cf.code = 'E_SENDER_DOMAIN_NOT_AVAILABLE';
    const m = await welcome();
    await processDueJobs({ ...deps(), log: silentLog });
    expect(await rowOf(m.id)).toMatchObject({
      status: 'pending',
      sentAt: null,
      attempts: 1,
      lastErrorCode: 'E_SENDER_DOMAIN_NOT_AVAILABLE',
      lastErrorClass: 'not_ready',
    });
    expect((await ctx.db.select().from(jobs)).map((j) => j.status)).toEqual(['done']);
    expect(await emailChannelState(ctx.db, config)).toBe('not_ready');
    expect(await emailChannelSummary(ctx.db, config)).toMatchObject({
      provider: 'cloudflare',
      state: 'not_ready',
      pending: 1,
      sent24h: 0,
      lastErrorCode: 'E_SENDER_DOMAIN_NOT_AVAILABLE',
    });
  });

  it('cron yalnız EN ESKİ satırı yoklar; kanal açılınca bekleyen karşılama e-postalarının TAMAMI kendiliğinden gider', async () => {
    cf.code = 'E_EMAIL_SENDING_NOT_READY';
    const t0 = new Date();
    const total = EMAIL_OUTBOX_BATCH + 3;
    const people = await Promise.all(Array.from({ length: total }, () => ctx.createUser()));
    const rows: EmailMessageRow[] = [];
    for (const [i, u] of people.entries()) {
      rows.push((await enqueueEmail(ctx.db, { purpose: 'account_welcome', userId: u.id, dedupeKey: `w:${u.id}` }, later(i, t0)))!);
    }
    for (const r of rows) await sendOutboxEmail(deps(), r.id, later(1_000, t0));
    await ctx.db.delete(jobs);

    // Bir saat sonra hepsinin vadesi geldi, ama kapalı kanal tek e-postayla yoklanır
    const t1 = later(60 * MIN, t0);
    expect(await runEmailOutbox(deps(), t1)).toEqual({ queued: 1, gaveUp: 0 });
    const [probe] = await ctx.db.select().from(jobs);
    expect(probe!.payload).toEqual({ emailId: rows[0]!.id });

    // İki gün sonra alan adı açıldı
    cf.code = null;
    const t2 = later(48 * 60 * MIN, t0);
    expect(await sendOutboxEmail(deps(), rows[0]!.id, t2)).toEqual({ status: 'sent' });
    expect(await emailChannelState(ctx.db, config)).toBe('ready');
    // Yoklama gidince kalanlar cron'u beklemeden kuyruğa girdi (ilk parti)
    expect(await ctx.db.select().from(jobs)).toHaveLength(1 + EMAIL_OUTBOX_BATCH);
    for (let i = 0; i < 3; i++) {
      const now = later((i + 1) * 5 * MIN, t2);
      for (const j of await ctx.db.select().from(jobs)) await sendOutboxEmail(deps(), String(j.payload.emailId), now);
      await runEmailOutbox(deps(), now);
    }
    expect(new Set(cf.sent.map((s) => s.to))).toEqual(new Set(people.map((p) => p.email)));
    expect(cf.sent).toHaveLength(total);
  });

  it('canlıda sağlayıcı seçilmemişse (mock) de aynı: bekler, gönderildi denmez', async () => {
    const m = await welcome();
    expect(await sendOutboxEmail(deps({ EMAIL_PROVIDER: 'mock' }), m.id)).toEqual({ status: 'pending', code: 'provider_not_deliverable' });
    expect(await emailChannelState(ctx.db, { ...config, EMAIL_PROVIDER: 'mock' })).toBe('not_ready');
  });

  it('vazgeçme süresi geçen e-posta bayattır: bırakılır ve bir daha denenmez', async () => {
    cf.code = 'E_SENDER_DOMAIN_NOT_AVAILABLE';
    const t0 = new Date();
    const m = await welcome(a, 'w:eski', t0);
    await sendOutboxEmail(deps(), m.id, t0);
    cf.code = null;
    const t = later(14 * 24 * 60 * MIN + MIN, t0);
    expect((await runEmailOutbox(deps(), t)).gaveUp).toBe(1);
    expect(await rowOf(m.id)).toMatchObject({ status: 'failed', lastErrorCode: 'gave_up' });
    expect(await sendOutboxEmail(deps(), m.id, t)).toEqual({ status: 'noop' });
    expect(cf.sent).toHaveLength(0);
  });
});

describe('hata sınıfları', () => {
  it('alıcı ve kod hatası kalıcıdır; alıcı hatası kanalın AÇIK olduğunu gösterir', async () => {
    cf.code = 'E_RECIPIENT_SUPPRESSED';
    const m = await welcome();
    expect(await sendOutboxEmail(deps(), m.id)).toEqual({ status: 'failed', code: 'E_RECIPIENT_SUPPRESSED' });
    expect(await emailChannelState(ctx.db, config)).toBe('ready');
    cf.code = 'E_SENDER_NOT_VERIFIED';
    const m2 = await welcome();
    expect(await sendOutboxEmail(deps(), m2.id)).toEqual({ status: 'failed', code: 'E_SENDER_NOT_VERIFIED' });
  });

  it('geçici hata: sonraki deneme işi vadesiyle kurulur; ağ hatası kanal hakkında hüküm vermez', async () => {
    cf.code = 'E_RATE_LIMIT_EXCEEDED';
    const m = await welcome();
    const now = new Date();
    await sendOutboxEmail(deps(), m.id, now);
    const row = await rowOf(m.id);
    expect(row.nextAttemptAt.getTime() - now.getTime()).toBe(MIN);
    const [retry] = await ctx.db.select().from(jobs).where(eq(jobs.dedupeKey, `email:${m.id}#a1`));
    expect(retry!.runAt.getTime()).toBe(row.nextAttemptAt.getTime());
    expect(await emailChannelState(ctx.db, config)).toBe('unknown');
  });

  it('E_DELIVERY_FAILED en çok 3 kez; araya giren kota hatası hakkı tüketmez', async () => {
    const m = await welcome();
    let now = new Date();
    const attempt = async (code: string) => {
      cf.code = code;
      now = later(61 * MIN, now);
      return (await sendOutboxEmail(deps(), m.id, now)).status;
    };
    expect(await attempt('E_DELIVERY_FAILED')).toBe('pending');
    expect(await attempt('E_DAILY_LIMIT_EXCEEDED')).toBe('pending');
    expect(await attempt('E_DELIVERY_FAILED')).toBe('pending');
    expect(await attempt('E_DELIVERY_FAILED')).toBe('pending');
    expect(await attempt('E_DELIVERY_FAILED')).toBe('failed');
  });

  it('bekleme basamakları', () => {
    expect([1, 2, 3, 9].map((n) => emailBackoffMs('not_ready', n) / MIN)).toEqual([5, 15, 60, 60]);
    expect([1, 2, 3, 4, 9].map((n) => emailBackoffMs('transient', n) / MIN)).toEqual([1, 5, 15, 60, 60]);
    expect(emailBackoffMs('transient', 1, 'E_DAILY_LIMIT_EXCEEDED') / MIN).toBe(60);
  });

  it('şablon hatası ve bağlanmamış amaç e-postayı kaybettirmez (düzelen sürümle gider)', async () => {
    registerEmailRenderer('account_welcome', () => {
      throw new Error('şablon bozuk');
    });
    const m = await welcome();
    expect(await sendOutboxEmail(deps(), m.id)).toEqual({ status: 'pending', code: 'render_error' });
    const v = (await enqueueEmail(ctx.db, { purpose: 'ops_test', userId: a.owner.id, dedupeKey: 'ops' }))!;
    expect(await sendOutboxEmail(deps(), v.id)).toEqual({ status: 'pending', code: 'no_renderer' });
  });
});

describe('alıcı ve tenant yalıtımı', () => {
  const published = async (t: TestTenant) =>
    (await enqueueEmail(ctx.db, { purpose: 'store_published', tenantId: t.tenantId, dedupeKey: `published:${t.tenantId}` }))!;

  it('işletme e-postası yalnız O işletmenin en eski etkin sahibine gider; başka işletmeye ve personele gitmez', async () => {
    await ctx.createStaff(b.tenantId, 'manager');
    const second = await ctx.createUser();
    await ctx.addMember(b.tenantId, second.id, 'owner');
    const m = await published(b);
    await sendOutboxEmail(deps(), m.id);
    expect(cf.sent).toEqual([{ to: b.owner.email, subject: 'B Pide store_published' }]);
  });

  it('sahibi kalmayan işletmede atlanır: başka işletmenin sahibine DÜŞMEZ', async () => {
    const c = await ctx.createTenantWithOwner({ name: 'C Lokanta' });
    await ctx.createStaff(c.tenantId, 'manager');
    await ctx.db.update(memberships).set({ disabledAt: new Date() }).where(eq(memberships.userId, c.owner.id));
    const m = await published(c);
    expect(await sendOutboxEmail(deps(), m.id)).toEqual({ status: 'skipped', code: 'no_recipient' });
    expect(cf.sent).toHaveLength(0);
  });

  it('kapatılmış kullanıcıya gitmez; adres gönderim anında okunur (değişen adrese gider)', async () => {
    const u = await ctx.createUser();
    const m = (await enqueueEmail(ctx.db, { purpose: 'account_welcome', userId: u.id, dedupeKey: 'w:u' }))!;
    await ctx.db.update(users).set({ email: 'yeni-adres@ornek.com' }).where(eq(users.id, u.id));
    await sendOutboxEmail(deps(), m.id);
    expect(cf.sent.map((s) => s.to)).toEqual(['yeni-adres@ornek.com']);
    const m2 = (await enqueueEmail(ctx.db, { purpose: 'account_welcome', userId: u.id, dedupeKey: 'w:u2' }))!;
    await ctx.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, u.id));
    expect(await sendOutboxEmail(deps(), m2.id)).toEqual({ status: 'skipped', code: 'no_recipient' });
  });

  it('işletme silinince kutusu da silinir; diğer işletmeninki kalır', async () => {
    const c = await ctx.createTenantWithOwner({ name: 'D Döner' });
    await published(c);
    const kept = await published(a);
    await ctx.sql`delete from tenants where id = ${c.tenantId}`;
    expect((await ctx.db.select().from(emailMessages)).map((r) => r.id)).toEqual([kept.id]);
  });
});
