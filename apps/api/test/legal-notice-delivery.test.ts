// Yasal değişiklik bildiriminin GERÇEKTEN ulaşması (00 §9 madde 7; 08 §7.5): 30 gün, bildirim satırının yazıldığı değil,
// e-postanın gittiği ya da bandın sahibe gösterildiği andan sayılır. E-posta kanalı kapalıyken (alan adı gönderime
// alınmadan) günler geçebilir; `cloudflare` sağlayıcısı gerçek Worker ucuyla konuşur, yalnız Cloudflare'in kendisi sahtedir.

import { LEGAL_DOCUMENT_VERSION, LEGAL_VERSIONS, type LegalVersion } from '@siparis/core';
import { emailMessages, legalAcceptances, legalChangeNotices, tenants } from '@siparis/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { epostaGonder } from '../../../deploy/cloudflare/src/eposta';
import { dateTR } from '../src/email/templates/common';
import { sendOutboxEmail } from '../src/services/account-email/index';
import { runAccountEmails } from '../src/services/account-email/schedule';
import { acceptDpa, loadDpaStatus } from '../src/services/legal/acceptances';
import { enqueueLegalChangeNotices, pendingLegalChange, upcomingLegalChange, type LegalCalendar } from '../src/services/legal/notices';
import { setHttpFetch } from '../src/wa/http';
import { createTestContext, type TestContext, type TestTenant } from './helpers';
import { silentLog } from './wa-helpers';

const DAY = 86_400_000;
/** Yayın günü, 12:00 (İstanbul) */
const T0 = new Date('2026-12-24T09:00:00Z');
const day = (d: number) => new Date(T0.getTime() + d * DAY);
/** Yürürlükteki takvimde 2026-12-14'ü kabul etmiş işletmeye duyurulacak sürüm */
const CHANGE = pendingLegalChange('2026-12-14')!;

let ctx: TestContext;
let a: TestTenant;
let b: TestTenant;
let sent: { to: string; subject: string; text: string }[];
let channelOpen: boolean;

const deps = () => ({ db: ctx.db, config: { ...ctx.config, NODE_ENV: 'production', DEPLOY_ENV: 'production', EMAIL_PROVIDER: 'cloudflare' } as typeof ctx.config, log: silentLog });
const cron = (d: number) => runAccountEmails(deps(), day(d));
const mails = async (t: TestTenant) =>
  ctx.db.select().from(emailMessages).where(and(eq(emailMessages.tenantId, t.tenantId), eq(emailMessages.purpose, 'legal_change'))).orderBy(emailMessages.createdAt);
const notices = (t: TestTenant) => ctx.db.select().from(legalChangeNotices).where(eq(legalChangeNotices.tenantId, t.tenantId));
const notice = async (t: TestTenant, version = CHANGE.version) => (await notices(t)).find((n) => n.version === version)!;
const accept = (t: TestTenant, version = '2026-12-14') =>
  ctx.db.insert(legalAcceptances).values({ tenantId: t.tenantId, userId: t.owner.id, document: 'dpa', version, acceptedAt: day(-5) });
const send = async (t: TestTenant, d: number) => sendOutboxEmail(deps(), (await mails(t)).at(-1)!.id, day(d));
/** O gün panelde ne görünür; `shown` sahibin kendi oturumunda açması */
const panel = async (t: TestTenant, d: number, shown = true, calendar?: LegalCalendar) =>
  upcomingLegalChange(ctx.db, t.tenantId, await loadDpaStatus(ctx.db, t.tenantId, calendar?.current), { now: day(d), shown, calendar });

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await ctx.sql`truncate email_messages cascade`;
  await ctx.db.delete(tenants);
  a = await ctx.createTenantWithOwner();
  b = await ctx.createTenantWithOwner();
  sent = [];
  channelOpen = false;
  const marks = new Map<string, string>();
  setHttpFetch((url, init) =>
    epostaGonder(new Request(url, init), {
      baglama: {
        send: async (m) => {
          if (!channelOpen) throw Object.assign(new Error('kapalı'), { code: 'E_SENDER_DOMAIN_NOT_AVAILABLE' });
          sent.push({ to: m.to, subject: m.subject, text: m.text ?? '' });
          return { messageId: `cf-${sent.length}` };
        },
      },
      gonderimAcik: true,
      kova: { get: async (k) => (marks.has(k) ? { text: async () => marks.get(k)! } : null), put: async (k, v) => void marks.set(k, v) },
      donemOneki: 'e3/',
      gonderen: { email: 'bilgi@yemekgelsin.net', name: 'Yemek Gelsin' },
      simdi: () => Date.now(),
      gunluk: () => undefined,
    }),
  );
});
afterEach(() => setHttpFetch(null));

describe('yürürlük bildirimin ulaştığı andan sayılır', () => {
  it('kanal 40 gün kapalı kalırsa e-posta gönderimden 30 gün sonrasını yazar; satır ve panel aynı günü söyler', async () => {
    await accept(a);
    await cron(0);
    expect(await send(a, 0)).toMatchObject({ status: 'pending' });
    expect((await notice(a)).emailSentAt).toBeNull();
    channelOpen = true;
    expect(await send(a, 40)).toMatchObject({ status: 'sent' });
    const n = await notice(a);
    expect(n).toMatchObject({ effectiveAt: day(70), emailSentAt: day(40), panelShownAt: null });
    expect(sent[0]!.text).toContain(dateTR(day(70)));
    expect(await panel(a, 41)).toMatchObject({ effectiveAt: day(70).toISOString() });
    expect(await panel(a, 71)).toBeNull();
  });

  it('bekleyen ve başarısız denemeler tarihi oynatmaz', async () => {
    await accept(a);
    await cron(0);
    const before = (await notice(a)).effectiveAt;
    for (const d of [0, 10, 20]) await send(a, d);
    expect((await notice(a)).effectiveAt).toEqual(before);
  });

  it('kanal hiç açılmaz ve sahip panele girmezse yürürlüğe girmez; ilk gösterimden 30 gün sonra girer', async () => {
    await accept(a);
    await cron(0);
    // Destek görünümü sahibe gösterim sayılmaz ve hiçbir şey yazmaz
    expect(await panel(a, 60, false)).toMatchObject({ effectiveAt: day(90).toISOString() });
    expect((await notice(a)).panelShownAt).toBeNull();
    expect(await panel(a, 65)).toMatchObject({ effectiveAt: day(95).toISOString(), summary: CHANGE.summary });
    // Sonraki açılışlar tarihi kaydırmaz
    expect(await panel(a, 80)).toMatchObject({ effectiveAt: day(95).toISOString() });
    expect(await notice(a)).toMatchObject({ panelShownAt: day(65), effectiveAt: day(95) });
    expect(await panel(a, 96)).toBeNull();
    expect(await notices(b)).toHaveLength(0);
  });

  it('e-posta zamanında gittiyse paneli geç açan işletmede süre yeniden başlamaz', async () => {
    await accept(a);
    await cron(0);
    channelOpen = true;
    await send(a, 0);
    const { effectiveAt } = await notice(a);
    expect(await panel(a, 60)).toBeNull();
    expect((await notice(a)).effectiveAt).toEqual(effectiveAt);
  });

  it('panel ucu: sahibin kendi oturumu gösterim sayılır, destek oturumu sayılmaz', async () => {
    const get = async (cookie: string) => (await ctx.request({ method: 'GET', url: '/api/v1/panel/legal/dpa', cookie })).json();
    await accept(a);
    await cron(0);
    await ctx.db.update(legalChangeNotices).set({ effectiveAt: new Date(Date.now() - DAY) }).where(eq(legalChangeNotices.tenantId, a.tenantId));
    const support = await ctx.sessionCookie(a.owner.id, { tenantId: a.tenantId, kind: 'impersonation', readOnly: true });
    expect((await get(support)).upcoming).not.toBeNull();
    expect((await notice(a)).panelShownAt).toBeNull();
    const res = await get(a.ownerCookie);
    expect(new Date(res.upcoming.effectiveAt).getTime()).toBeGreaterThanOrEqual(Date.now() + 30 * DAY - 60_000);
    expect((await notice(a)).panelShownAt).not.toBeNull();
  });

  it('vazgeçme süresi dolan e-posta kaybolmaz: kanal açılınca yenisi gider', async () => {
    await accept(a);
    await cron(0);
    await cron(1);
    expect(await mails(a)).toHaveLength(1);
    expect(await send(a, 46)).toMatchObject({ status: 'failed', code: 'gave_up' });
    await cron(47);
    await cron(48);
    expect((await mails(a)).map((m) => m.status)).toEqual(['failed', 'pending']);
    channelOpen = true;
    await send(a, 50);
    expect(await notice(a)).toMatchObject({ emailSentAt: day(50), effectiveAt: day(80) });
    await cron(51);
    expect(sent).toHaveLength(1);
    expect(await mails(a)).toHaveLength(2);
  });
});

describe('bildirim satırı ile e-posta birlikte yazılır', () => {
  it('bir işletmenin e-postası yazılamazsa satırı da yazılmaz, ötekiler sürer ve sonraki tur tamamlar', async () => {
    await accept(a);
    await accept(b);
    await ctx.sql.unsafe(`create or replace function test_legal_fail() returns trigger language plpgsql as $$ begin
      if new.purpose = 'legal_change' and new.tenant_id = '${a.tenantId}' then raise exception 'kesinti'; end if; return new; end $$`);
    await ctx.sql.unsafe('create trigger test_legal_fail before insert on email_messages for each row execute function test_legal_fail()');
    try {
      expect((await cron(0)).legalChange).toBe(1);
    } finally {
      await ctx.sql.unsafe('drop trigger test_legal_fail on email_messages');
      await ctx.sql.unsafe('drop function test_legal_fail()');
    }
    expect(await notices(a)).toHaveLength(0);
    expect(await mails(b)).toHaveLength(1);
    expect((await cron(1)).legalChange).toBe(1);
    expect(await notices(a)).toHaveLength(1);
    expect(await mails(a)).toHaveLength(1);
  });

  it('satırı olup e-postası olmayan işletme (eski sürümde yarıda kalan tur) tamamlanır', async () => {
    await accept(a);
    await ctx.db.insert(legalChangeNotices).values({ tenantId: a.tenantId, version: CHANGE.version, noticedAt: day(0), effectiveAt: day(32) });
    expect((await cron(1)).legalChange).toBe(1);
    expect((await cron(2)).legalChange).toBe(0);
    expect(await notices(a)).toHaveLength(1);
  });
});

describe('2026-12-26: 25\'inin duyurusu sürerken yayımlanan, koşulları değiştirmeyen sürüm', () => {
  const V25 = LEGAL_VERSIONS.find((v) => v.version === '2026-12-25')!;

  it('eski koşullardaki işletmeye 25\'indeki esaslı değişiklik kendi günüyle duyurulmaya devam eder', () => {
    expect(LEGAL_DOCUMENT_VERSION).toBe('2026-12-26');
    for (const accepted of ['2026-12-14', '2026-12-24']) expect(pendingLegalChange(accepted)).toEqual(V25);
    expect(pendingLegalChange('2026-12-25')).toBeNull();
  });

  it('25\'inde ulaşmış bildirimin 30 günü baştan başlamaz, ikinci e-posta gitmez', async () => {
    await accept(a);
    const on25: LegalCalendar = { current: V25.version, versions: LEGAL_VERSIONS.filter((v) => v.version <= V25.version) };
    expect(await enqueueLegalChangeNotices(deps(), day(0), on25)).toBe(1);
    channelOpen = true;
    await send(a, 0);
    const { effectiveAt } = await notice(a, V25.version);
    // 26'sının dağıtımından sonraki tur
    expect(await enqueueLegalChangeNotices(deps(), day(1))).toBe(0);
    expect(sent).toHaveLength(1);
    expect(await panel(a, 2)).toEqual({ effectiveAt: effectiveAt.toISOString(), summary: V25.summary });
  });
});

describe('üst üste yeni sürüm', () => {
  const v = (version: string, material: boolean): LegalVersion => ({ version, publishedAt: '2026-12-30', effectiveAt: '2027-01-30', summary: `özet ${version}`, material });
  const publish = (...added: LegalVersion[]): LegalCalendar => ({ current: added[0]!.version, versions: [...added, ...LEGAL_VERSIONS] });
  const run = (d: number, calendar?: LegalCalendar) => enqueueLegalChangeNotices(deps(), day(d), calendar);

  it('duyurulacak değişiklik kabul edilen sürümden sonraki en yeni ESASLI sürümdür; özet birikmiş değişikliği söyler', () => {
    const next = publish(v('2027-x', true));
    expect(pendingLegalChange('2026-12-14', next)).toMatchObject({ version: '2027-x', summary: `özet 2027-x; ${CHANGE.summary}` });
    expect(pendingLegalChange(CHANGE.version, next)).toMatchObject({ version: '2027-x' });
    expect(pendingLegalChange('2027-x', next)).toBeNull();
    expect(pendingLegalChange(null, next)).toBeNull();
    // Üstüne esaslı olmayan bir sürüm gelince esaslı değişikliğin 30 günü düşmez
    const minor = publish(v('2027-y', false));
    expect(pendingLegalChange('2026-12-14', minor)).toMatchObject({ version: CHANGE.version });
    expect(pendingLegalChange(LEGAL_DOCUMENT_VERSION, minor)).toBeNull();
  });

  it('gönderilmemiş eski bildirimin yerine yenisi geçer: tek e-posta bekler, eskisi hiç gitmez', async () => {
    await accept(a);
    expect(await run(0)).toBe(1);
    const next = publish(v('2027-x', true));
    expect(await run(6, next)).toBe(1);
    expect(await run(7, next)).toBe(0);
    expect((await mails(a)).map((m) => [m.data.version, m.status, m.lastErrorCode])).toEqual([
      [CHANGE.version, 'skipped', 'superseded'],
      ['2027-x', 'pending', null],
    ]);
    expect(await panel(a, 8, true, next)).toMatchObject({ summary: `özet 2027-x; ${CHANGE.summary}` });
    expect(await notice(a, '2027-x')).toMatchObject({ panelShownAt: day(8), effectiveAt: day(38) });
  });

  it('gitmiş bildirimin üstüne esaslı olmayan sürüm gelirse yeni e-posta yazılmaz ve söylenen gün değişmez', async () => {
    await accept(a);
    await run(0);
    channelOpen = true;
    await send(a, 0);
    const { effectiveAt } = await notice(a);
    const minor = publish(v('2027-y', false));
    expect(await run(6, minor)).toBe(0);
    expect(await panel(a, 7, true, minor)).toMatchObject({ effectiveAt: effectiveAt.toISOString() });
  });

  it('dağıtımla cron arasında kuyrukta kalmış eski sürüm e-postası gönderim anında düşer', async () => {
    await accept(a);
    await cron(0);
    await ctx.db.update(emailMessages).set({ data: sql`'{"version":"2026-12-24"}'::jsonb` }).where(eq(emailMessages.tenantId, a.tenantId));
    await ctx.db.insert(legalChangeNotices).values({ tenantId: a.tenantId, version: '2026-12-24', noticedAt: day(0), effectiveAt: day(32) });
    channelOpen = true;
    expect(await send(a, 1)).toMatchObject({ status: 'skipped', code: 'superseded' });
    expect(sent).toHaveLength(0);
  });

  it('yeni metni kabul etmiş işletmeye gitmez', async () => {
    await accept(a);
    await cron(0);
    await acceptDpa(ctx.db, { tenantId: a.tenantId, userId: a.owner.id, ip: null, userAgent: null });
    channelOpen = true;
    expect(await send(a, 1)).toMatchObject({ status: 'skipped', code: 'not_needed' });
    expect((await cron(2)).legalChange).toBe(0);
  });
});
