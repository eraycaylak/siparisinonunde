// Onboarding sihirbazı (04 §3): adım durumları, "WhatsApp'sız başla", test siparişi, yayın onayı ve canlıya geçiş
// (Kapı 1/2). Yayın KENDİLİĞİNDENDİR (00 §12a madde 12; 14 §12.5): sahip bir kez onay verir, son eksik tamamlanınca
// `runOnboardingPublish` (cron, 1 dk) yayına alır; platform ekibinin onayı diye bir adım yoktur.

import { formatPhone, weeklyHoursSummaryTR, type OrderSummary } from '@siparis/core';
import { publishReadiness } from '@siparis/core/onboarding/publish';
import { ORDERING_BLOCKED_STAGES } from '@siparis/core/admin/lifecycle';
import { ONBOARDING_STEP_LABELS, type OnboardingStatus, type OnboardingStep, type OnboardingStepCode } from '@siparis/core/settings/contracts';
import {
  branches,
  categories,
  deliveryZones,
  openingHours,
  orderItems,
  orders,
  products,
  subscriptions,
  tenantOnboarding,
  tenants,
  waAccounts,
  type Database,
} from '@siparis/db';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { alert, type AlertContext } from '../../lib/alert';
import { audit, type AuditEntry } from '../../lib/audit';
import { conflict, notFound } from '../../lib/errors';
import { enqueueEmail } from '../account-email/index';
import { firstLinkSentAt, loadAccountStatus, primaryOwner } from '../auth/account';
import { createOrderNumber, recordOrderCreated } from '../orders/transition';
import { loadOrderSummary } from '../orders/summary';
import { isoOrNull } from '../settings/common';
import { imprintMissing } from '../settings/tenant';

const OPEN_STATUSES = ['awaiting_customer', 'new', 'accepted', 'preparing', 'ready', 'on_the_way'] as const;

const STEP_HREF: Record<OnboardingStepCode, string> = {
  business_info: '/panel/ayarlar/isletme',
  menu: '/panel/menu',
  hours: '/panel/ayarlar/saatler',
  zones: '/panel/ayarlar/bolgeler',
  whatsapp: '/panel/ayarlar/whatsapp',
  test_order: '/panel/kurulum',
  go_live: '/panel/kurulum',
};

async function firstBranch(db: Database, tenantId: string) {
  const [b] = await db.select().from(branches).where(eq(branches.tenantId, tenantId)).orderBy(desc(branches.isDefault), asc(branches.createdAt)).limit(1);
  return b ?? null;
}

async function activeProductQuery(db: Database, tenantId: string) {
  return db
    .select({ id: products.id, name: products.name, priceKurus: products.priceKurus, categoryName: categories.name })
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(
      and(
        eq(products.tenantId, tenantId),
        eq(products.isActive, true),
        isNull(products.deletedAt),
        eq(categories.isActive, true),
        isNull(categories.deletedAt),
        eq(products.waRestricted, false),
      ),
    )
    .orderBy(asc(categories.sort), asc(products.sort), asc(products.createdAt));
}

/** 05 §A.2.2 onboarding_step kodu (admin hunisi). */
function stepCode(s: { profile: boolean; menu: boolean; ops: boolean; wa: boolean; test: boolean; webLive: boolean; live: boolean }): string {
  if (s.live) return 'live';
  if (s.webLive) return 'web_live';
  if (s.test) return 'wa_test_done';
  if (s.wa) return 'wa_connected';
  if (s.ops) return 'ops_done';
  if (s.menu) return 'menu_done';
  if (s.profile) return 'profile_done';
  return 'account_created';
}

/** `accountUserId`: `account` alanı bu kullanıcının hesabıdır (panelde oturumdaki kişi; destek görünümünde ve cron'da null). */
export async function onboardingStatus(
  db: Database,
  tenantId: string,
  opts: { accountUserId?: string | null; now?: Date } = {},
): Promise<OnboardingStatus> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant) throw notFound('İşletme bulunamadı.');
  const branch = await firstBranch(db, tenantId);
  const [ob] = await db.select().from(tenantOnboarding).where(eq(tenantOnboarding.tenantId, tenantId));
  const productRows = await activeProductQuery(db, tenantId);
  const hours = branch
    ? await db.select({ weekday: openingHours.weekday, opensAt: openingHours.opensAt, closesAt: openingHours.closesAt }).from(openingHours).where(eq(openingHours.branchId, branch.id))
    : [];
  const [zoneCount] = branch
    ? await db
        .select({ n: count() })
        .from(deliveryZones)
        .where(and(eq(deliveryZones.branchId, branch.id), eq(deliveryZones.isActive, true), isNull(deliveryZones.deletedAt)))
    : [{ n: 0 }];
  const wa = await db.select().from(waAccounts).where(eq(waAccounts.tenantId, tenantId));
  const connected = wa.find((a) => a.status === 'connected') ?? null;
  const [testOrder] = await db
    .select({ id: orders.id, number: orders.number, status: orders.status, testKind: orders.testKind })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.testKind, 'onboarding_test')))
    .orderBy(desc(orders.createdAt))
    .limit(1);

  const steps: OnboardingStep[] = [];
  const push = (code: OnboardingStepCode, done: boolean, requiredForWeb: boolean, missing: string[], detail: string | null) =>
    steps.push({ code, label: ONBOARDING_STEP_LABELS[code], done, requiredForWeb, missing: done ? [] : missing, detail, href: STEP_HREF[code] });

  const infoMissing = imprintMissing(tenant, branch?.addressLine ?? null);
  if (branch && !branch.addressLine && !infoMissing.includes('Adres')) infoMissing.push('Şube adresi');
  push('business_info', infoMissing.length === 0, true, infoMissing, infoMissing.length ? `Eksik: ${infoMissing.join(', ')}` : 'Künye tamam');

  const productCount = productRows.length;
  push('menu', productCount >= 1, true, ['En az 1 aktif ürün'], productCount ? `${productCount} aktif ürün` : 'Henüz ürün yok');

  // Saatin KENDİSİ yazılır: hazır gelen "her gün 10.00–22.00" işletmenin saati olmayabilir, "Tamam" damgası bunu gizlemesin
  push('hours', hours.length >= 1, true, ['Haftalık çalışma saatleri'], hours.length ? weeklyHoursSummaryTR(hours) : 'Saat girilmemiş');

  const zones = Number(zoneCount?.n ?? 0);
  const zoneMissing: string[] = [];
  if (!branch) zoneMissing.push('Şube');
  else {
    if (branch.acceptsDelivery && zones === 0 && !branch.acceptsPickup) zoneMissing.push('En az 1 teslimat bölgesi ya da gel-al');
    if (branch.acceptsDelivery && zones === 0 && branch.acceptsPickup) zoneMissing.push('En az 1 teslimat bölgesi (ya da paket servisi kapatın)');
    if (!branch.paymentMethods.length) zoneMissing.push('En az 1 ödeme yöntemi');
  }
  push(
    'zones',
    zoneMissing.length === 0,
    true,
    zoneMissing,
    branch ? `${zones} bölge · ${branch.acceptsPickup ? 'gel-al açık' : 'gel-al kapalı'} · ${branch.paymentMethods.length} ödeme yöntemi` : null,
  );

  const whatsappless = Boolean(ob?.whatsapplessAt);
  push(
    'whatsapp',
    Boolean(connected) || whatsappless,
    false,
    ['WhatsApp bağlantısı ya da "WhatsApp\'sız başla"'],
    connected
      ? connected.provider === 'shared'
        ? `Ortak numara${connected.displayPhone ? `: ${formatPhone(connected.displayPhone)}` : ''}${tenant.waCode ? ` · Dükkan kodu ${tenant.waCode}` : ''}`
        : `Bağlı: ${connected.displayPhone ?? ''}`.trim()
      : whatsappless
        ? 'WhatsApp\'sız mod: siparişler web ve SMS ile'
        : null,
  );

  push('test_order', Boolean(testOrder), false, ['Test siparişi'], testOrder ? `#${testOrder.number}` : null);

  const webLive = tenant.webLiveAt != null;
  const live = tenant.liveAt != null;
  push('go_live', webLive || live, false, ['Yayın onayı'], live ? 'Canlı' : webLive ? 'Web siparişine açık' : null);

  const missingForWeb = steps.filter((s) => s.requiredForWeb && !s.done).flatMap((s) => s.missing.map((m) => `${s.label}: ${m}`));
  const missingForFull = [...missingForWeb];
  if (!connected) missingForFull.push('WhatsApp: bağlantı sağlıklı değil (WhatsApp\'sız modda yalnız web siparişi açılır)');
  if (!testOrder) missingForFull.push('Test siparişi: henüz verilmedi');

  const code = stepCode({
    profile: steps[0]!.done,
    menu: steps[1]!.done,
    ops: steps[3]!.done,
    wa: Boolean(connected),
    test: Boolean(testOrder),
    webLive,
    live,
  });
  if (!ob || ob.step !== code) {
    await db
      .insert(tenantOnboarding)
      .values({ tenantId, step: code })
      .onConflictDoUpdate({ target: tenantOnboarding.tenantId, set: { step: code } });
  }

  // E-posta ölçütü işletmenin e-posta alan SAHİBİNE bakar (ekranı açan yöneticiye değil)
  const owner = await primaryOwner(db, tenantId);
  const now = opts.now ?? new Date();
  const publish = publishReadiness({
    missingForWeb,
    approvedAt: ob?.publishApprovedAt ?? null,
    emailVerifiedAt: owner?.emailVerifiedAt ?? null,
    firstLinkSentAt: owner && !owner.emailVerifiedAt ? await firstLinkSentAt(db, owner.id) : null,
    lifecycleStage: tenant.lifecycleStage,
    now,
  });

  return {
    steps,
    doneCount: steps.filter((s) => s.done).length,
    totalCount: steps.length,
    whatsapp: { connected: Boolean(connected), whatsappless, displayPhone: connected?.displayPhone ?? null, mode: tenant.waMode, code: tenant.waCode ?? null },
    testOrder: testOrder && testOrder.testKind ? { id: testOrder.id, number: testOrder.number, status: testOrder.status, testKind: testOrder.testKind } : null,
    canGoLiveWeb: missingForWeb.length === 0,
    canGoLiveFull: missingForFull.length === 0,
    missingForWeb,
    missingForFull,
    liveAt: isoOrNull(tenant.liveAt),
    webLiveAt: isoOrNull(tenant.webLiveAt),
    lifecycleStage: tenant.lifecycleStage,
    slug: tenant.slug,
    branchId: branch?.id ?? null,
    publish: { approvedAt: isoOrNull(ob?.publishApprovedAt ?? null), ready: publish.ready, missing: publish.missing },
    account: opts.accountUserId ? await loadAccountStatus(db, opts.accountUserId, now) : null,
  };
}

export async function setWhatsappless(tx: Database, tenantId: string, enabled: boolean): Promise<void> {
  const value = enabled ? new Date() : null;
  await tx
    .insert(tenantOnboarding)
    .values({ tenantId, whatsapplessAt: value })
    .onConflictDoUpdate({ target: tenantOnboarding.tenantId, set: { whatsapplessAt: value } });
}

/**
 * Test siparişi (04 §3.4.3): test_kind 'onboarding_test', ilk aktif ürün × 1, durum 'new', gel-al.
 * Açık bir test siparişi varsa onu döner (created=false). Alarm/bildirim davranışı sipariş ve WhatsApp dilimlerindedir.
 */
export async function createTestOrder(
  tx: Database,
  tenantId: string,
  actor: { userId: string; name: string; phone: string | null },
): Promise<{ summary: OrderSummary; created: boolean }> {
  const [open] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.testKind, 'onboarding_test'), inArray(orders.status, [...OPEN_STATUSES]), ne(orders.status, 'awaiting_customer')))
    .orderBy(desc(orders.createdAt))
    .limit(1);
  if (open) return { summary: await loadOrderSummary(tx, open), created: false };

  const branch = await firstBranch(tx, tenantId);
  if (!branch) throw notFound('Şube bulunamadı.');
  const [product] = await activeProductQuery(tx, tenantId);
  if (!product) throw conflict('menu_empty', 'Test siparişi için önce menüye en az bir aktif ürün ekleyin.');

  const now = new Date();
  const number = await createOrderNumber(tx, tenantId);
  const [order] = await tx
    .insert(orders)
    .values({
      tenantId,
      branchId: branch.id,
      number,
      status: 'new',
      channel: 'web',
      fulfillmentType: 'pickup',
      testKind: 'onboarding_test',
      verificationMethod: 'staff',
      verifiedAt: now,
      statusNotifyChannel: actor.phone ? 'whatsapp' : 'none',
      customerName: actor.name ? `${actor.name} (TEST)` : 'Test müşterisi',
      customerPhone: actor.phone,
      subtotalKurus: product.priceKurus,
      totalKurus: product.priceKurus,
      paymentMethod: 'pay_at_counter',
      placedAt: now,
      createdByUserId: actor.userId,
      note: 'Kurulum test siparişi',
      sourceMeta: { src: 'onboarding' },
    })
    .returning();
  await tx.insert(orderItems).values({
    tenantId,
    orderId: order!.id,
    productId: product.id,
    name: product.name,
    categoryName: product.categoryName,
    unitPriceKurus: product.priceKurus,
    quantity: 1,
    lineTotalKurus: product.priceKurus,
  });
  const { summary } = await recordOrderCreated(tx, { order: order!, actor: { type: 'user', userId: actor.userId }, now });
  await tx
    .insert(tenantOnboarding)
    .values({ tenantId, testOrderId: order!.id })
    .onConflictDoUpdate({ target: tenantOnboarding.tenantId, set: { testOrderId: order!.id } });
  return { summary, created: true };
}

/** Canlıya geçiş: Kapı 1 (web_live_at) zorunlu adımlarla; Kapı 2 (live_at) WhatsApp bağlı + test siparişi ile. */
export async function goLive(tx: Database, tenantId: string, status: OnboardingStatus, now = new Date()) {
  if (!status.canGoLiveWeb) {
    throw conflict('onboarding_incomplete', 'Canlıya geçmek için eksik adımları tamamlayın.', { missing: status.missingForWeb });
  }
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
  if (!t) throw notFound('İşletme bulunamadı.');
  const patch: Partial<typeof tenants.$inferInsert> = {};
  if (!t.webLiveAt) patch.webLiveAt = now;
  if (status.canGoLiveFull && !t.liveAt) patch.liveAt = now;
  if (t.lifecycleStage === 'lead' || t.lifecycleStage === 'onboarding') {
    const [sub] = await tx
      .select({ status: subscriptions.status })
      .from(subscriptions)
      .where(and(eq(subscriptions.tenantId, tenantId), ne(subscriptions.status, 'cancelled')))
      .limit(1);
    patch.lifecycleStage = sub?.status === 'active' ? 'active' : 'trial';
  }
  const [row] = Object.keys(patch).length
    ? await tx
        .update(tenants)
        .set({ ...patch, version: t.version + 1 })
        .where(eq(tenants.id, tenantId))
        .returning()
    : [t];
  // İlk yayın: "Sipariş sayfanız yayında" e-postası aynı transaction'da (işletme başına bir kez)
  if (patch.webLiveAt) await enqueueEmail(tx, { purpose: 'store_published', tenantId, dedupeKey: `published:${tenantId}` }, now);
  const live = row!.liveAt != null;
  await tx
    .insert(tenantOnboarding)
    .values({ tenantId, step: live ? 'live' : 'web_live', completedAt: now })
    .onConflictDoUpdate({ target: tenantOnboarding.tenantId, set: { step: live ? 'live' : 'web_live', completedAt: now } });
  return {
    webLive: row!.webLiveAt != null,
    live,
    liveAt: isoOrNull(row!.liveAt),
    webLiveAt: isoOrNull(row!.webLiveAt),
    lifecycleStage: row!.lifecycleStage,
    missingForFull: live ? [] : status.missingForFull,
    changed: Object.keys(patch),
  };
}

// ---------------------------------------------------------------------------
// Yayın onayı ve kendiliğinden yayın (14 §12.5, §12.6)

export async function setPublishApproval(tx: Database, tenantId: string, approval: { userId: string; at: Date } | null): Promise<void> {
  const set = { publishApprovedAt: approval?.at ?? null, publishApprovedByUserId: approval?.userId ?? null };
  await tx.insert(tenantOnboarding).values({ tenantId, ...set }).onConflictDoUpdate({ target: tenantOnboarding.tenantId, set });
}

/** goLive + denetim kaydı (panel düğmesi, yayın onayı ve cron aynı yoldan). */
export async function goLiveAudited(tx: Database, tenantId: string, status: OnboardingStatus, actor: Partial<AuditEntry> & { trigger: 'owner' | 'approval' | 'auto' }, now = new Date()) {
  const { trigger, ...who } = actor;
  const r = await goLive(tx, tenantId, status, now);
  await audit(tx, {
    ...who,
    tenantId,
    action: 'onboarding.go_live',
    entityType: 'tenant',
    entityId: tenantId,
    data: { webLive: r.webLive, live: r.live, changed: r.changed, missingForFull: r.missingForFull, trigger, ...(trigger === 'auto' ? { actorType: 'system' } : {}) },
  });
  return r;
}

/**
 * Sahibin yayın onayı. Ölçütler tamamsa AYNI transaction'da yayına alır; değilse onay bekler ve cron tamamlar.
 * İşletme satırı kilitlenir: aynı anda koşan cron ile çift `store_published` / çift denetim kaydı oluşmaz.
 */
export async function approvePublish(tx: Database, tenantId: string, actor: Partial<AuditEntry> & { actorUserId: string }, now = new Date()): Promise<void> {
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
  if (!t) throw notFound('İşletme bulunamadı.');
  if (!(await activeProductQuery(tx, tenantId)).length) {
    throw conflict('menu_empty', 'Yayın onayından önce menüye en az bir aktif ürün ekleyin.');
  }
  const [ob] = await tx.select({ at: tenantOnboarding.publishApprovedAt }).from(tenantOnboarding).where(eq(tenantOnboarding.tenantId, tenantId));
  if (!ob?.at) {
    await setPublishApproval(tx, tenantId, { userId: actor.actorUserId, at: now });
    await audit(tx, { ...actor, tenantId, action: 'onboarding.publish_approved', entityType: 'tenant', entityId: tenantId });
  }
  const status = await onboardingStatus(tx, tenantId, { now });
  if (publishPending(t, status)) await goLiveAudited(tx, tenantId, status, { ...actor, trigger: 'approval' }, now);
}

/** Yayından ÖNCE onayı geri alır. */
export async function withdrawPublishApproval(tx: Database, tenantId: string, actor: Partial<AuditEntry>): Promise<void> {
  const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('update');
  if (!t) throw notFound('İşletme bulunamadı.');
  if (t.webLiveAt) throw conflict('already_published', 'Sayfanız zaten yayında. Sipariş almayı durdurmak için panelden şubeyi duraklatın.');
  const [ob] = await tx.select({ at: tenantOnboarding.publishApprovedAt }).from(tenantOnboarding).where(eq(tenantOnboarding.tenantId, tenantId));
  if (!ob?.at) return;
  await setPublishApproval(tx, tenantId, null);
  await audit(tx, { ...actor, tenantId, action: 'onboarding.publish_approval_withdrawn', entityType: 'tenant', entityId: tenantId });
}

/** Ölçütler tam VE yayının değiştireceği bir şey var mı (Kapı 1 ya da Kapı 2). */
function publishPending(t: Pick<typeof tenants.$inferSelect, 'webLiveAt' | 'liveAt'>, status: OnboardingStatus): boolean {
  return status.publish.ready && (!t.webLiveAt || (!t.liveAt && status.canGoLiveFull));
}

export interface OnboardingPublishResult {
  tenantId: string;
  webLive: boolean;
  live: boolean;
}

/**
 * `cron.onboarding_publish` (dakikada bir): sahibi onay vermiş işletmeyi son eksik tamamlanınca yayına alır. Demo işletme,
 * salt-okunur/askıda/kapanmış aşama ve onaysız işletme taranmaz. Bir işletmenin hatası ötekileri durdurmaz.
 */
export async function runOnboardingPublish(db: Database, ctx: AlertContext, now: Date = new Date()): Promise<OnboardingPublishResult[]> {
  const due = await db
    .select({ id: tenants.id })
    .from(tenants)
    .innerJoin(tenantOnboarding, eq(tenantOnboarding.tenantId, tenants.id))
    .where(
      and(
        isNotNull(tenantOnboarding.publishApprovedAt),
        eq(tenants.isDemo, false),
        notInArray(tenants.lifecycleStage, [...ORDERING_BLOCKED_STAGES]),
        or(
          isNull(tenants.webLiveAt),
          // Web'e açık işletme yalnız Kapı 2'nin ucuz ön koşulları varsa taranır (test siparişi vermeyen işletme her dakika
          // baştan hesaplanmasın); kesin karar yine onboardingStatus'tadır
          and(
            isNull(tenants.liveAt),
            sql`exists (select 1 from ${orders} where ${orders.tenantId} = ${tenants.id} and ${orders.testKind} = 'onboarding_test')`,
            sql`exists (select 1 from ${waAccounts} where ${waAccounts.tenantId} = ${tenants.id} and ${waAccounts.status} = 'connected')`,
          ),
        ),
      ),
    )
    .orderBy(asc(tenantOnboarding.publishApprovedAt));

  const published: OnboardingPublishResult[] = [];
  let failed = 0;
  for (const { id } of due) {
    try {
      const r = await db.transaction(async (tx) => {
        const [t] = await tx.select().from(tenants).where(eq(tenants.id, id)).for('update');
        if (!t) return null;
        // Kilit altında yeniden hesaplanır: onay geri alınmış, aşama değişmiş ya da ürün pasife alınmış olabilir
        const status = await onboardingStatus(tx, id, { now });
        if (!publishPending(t, status)) return null;
        return goLiveAudited(tx, id, status, { trigger: 'auto' }, now);
      });
      if (r) published.push({ tenantId: id, webLive: r.webLive, live: r.live });
    } catch (err) {
      failed++;
      ctx.log?.error({ err, tenantId: id }, 'kendiliğinden yayın başarısız');
    }
  }
  if (failed) {
    alert(ctx, {
      kind: 'onboarding_publish_failed',
      severity: 'critical',
      message: `${failed} işletme onayı ve ölçütleri tamam olduğu halde yayına alınamadı.`,
      data: { failed },
    });
  }
  return published;
}
