// Dilim uzantısı: panelden abonelik (paket talebi, elle kaydedilen ödeme) ve yasal değişiklik duyurusu (00 §9; 08 §6, §7.5).
// SQL: migrations/0953_subscription_self_service.sql, 0955_legal_change_notices.sql, 0964_legal_notice_delivery.sql. İptal kolonları schema/platform.ts'te.

import {
  PLAN_CODES,
  SUBSCRIPTION_PAYMENT_METHODS,
  SUBSCRIPTION_REQUEST_STATUSES,
  BILLING_PERIODS,
  type BillingPeriod,
  type LifecycleStage,
  type PlanCode,
  type SubscriptionPaymentMethod,
  type SubscriptionRequestStatus,
  type SubscriptionStatus,
  type SuspensionReason,
} from '@siparis/core';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, enumCheck, pk, tstz } from './_helpers';
import { tenants, users } from './platform';

/** İşletme sahibinin paket talebi: fiyat, yenileme kuralı ve belge sürümü talep anındaki KOPYADIR (sözleşme kanıtı). */
export const subscriptionRequests = pgTable(
  'subscription_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    planCode: text('plan_code').$type<PlanCode>().notNull(),
    billingPeriod: text('billing_period').$type<BillingPeriod>().notNull(),
    netKurus: integer('net_kurus').notNull(),
    vatKurus: integer('vat_kurus').notNull(),
    grossKurus: integer('gross_kurus').notNull(),
    discountBp: integer('discount_bp').notNull().default(0),
    currency: text('currency').notNull().default('TRY'),
    documentVersion: text('document_version').notNull(),
    textDigest: text('text_digest'),
    renewalRule: text('renewal_rule').notNull(),
    status: text('status').$type<SubscriptionRequestStatus>().notNull().default('pending'),
    ip: text('ip'),
    resolvedAt: tstz('resolved_at'),
    resolvedByUserId: uuid('resolved_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('subscription_requests_pending_uk').on(t.tenantId).where(sql`status = 'pending'`),
    index('subscription_requests_tenant_idx').on(t.tenantId, t.createdAt),
    enumCheck('subscription_requests_plan_code_ck', t.planCode, PLAN_CODES),
    enumCheck('subscription_requests_billing_period_ck', t.billingPeriod, BILLING_PERIODS),
    enumCheck('subscription_requests_status_ck', t.status, SUBSCRIPTION_REQUEST_STATUSES),
    check('subscription_requests_amount_ck', sql`${t.netKurus} >= 0 and ${t.grossKurus} = ${t.netKurus} + ${t.vatKurus}`),
  ],
);
export type SubscriptionRequestRow = typeof subscriptionRequests.$inferSelect;

/** Ödeme kaydından hemen önceki durum; kayıt geri alınırsa buna dönülür. `subscription` boş: abonelik satırını ödeme açtı. */
export interface PaymentPreviousState {
  lifecycleStage: LifecycleStage;
  suspensionReason: SuspensionReason | null;
  planCode: PlanCode;
  subscription: { status: SubscriptionStatus; planCode: PlanCode; billingPeriod: BillingPeriod | null } | null;
}

/** Elle alınan abonelik ödemesi. Kart bilgisi YAZILMAZ. Fatura kaydıyla birlikte 10 yıl saklanır, işletme verisiyle silinmez. */
export const subscriptionPayments = pgTable(
  'subscription_payments',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    requestId: uuid('request_id').references(() => subscriptionRequests.id, { onDelete: 'set null' }),
    planCode: text('plan_code').$type<PlanCode>().notNull(),
    billingPeriod: text('billing_period').$type<BillingPeriod>().notNull(),
    /** Alınan tutar, KDV dahil */
    amountKurus: integer('amount_kurus').notNull(),
    currency: text('currency').notNull().default('TRY'),
    method: text('method').$type<SubscriptionPaymentMethod>().notNull(),
    paidAt: tstz('paid_at').notNull(),
    periodStart: tstz('period_start').notNull(),
    periodEnd: tstz('period_end').notNull(),
    invoiceNo: text('invoice_no'),
    /** Kayıttan önceki dönem sonu: hatalı kayıt geri alınırsa buna dönülür */
    previousPeriodEnd: tstz('previous_period_end'),
    /** Kayıttan önceki aşama, paket ve abonelik durumu (0958) */
    previousState: jsonb('previous_state').$type<PaymentPreviousState>(),
    recordedByUserId: uuid('recorded_by_user_id'),
    voidedAt: tstz('voided_at'),
    voidedByUserId: uuid('voided_by_user_id'),
    voidReason: text('void_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('subscription_payments_tenant_idx').on(t.tenantId, t.createdAt),
    uniqueIndex('subscription_payments_invoice_uk').on(t.invoiceNo).where(sql`invoice_no is not null and voided_at is null`),
    enumCheck('subscription_payments_plan_code_ck', t.planCode, PLAN_CODES),
    enumCheck('subscription_payments_billing_period_ck', t.billingPeriod, BILLING_PERIODS),
    enumCheck('subscription_payments_method_ck', t.method, SUBSCRIPTION_PAYMENT_METHODS),
    check('subscription_payments_amount_ck', sql`${t.amountKurus} > 0`),
    check('subscription_payments_period_ck', sql`${t.periodEnd} > ${t.periodStart}`),
  ],
);
export type SubscriptionPaymentRow = typeof subscriptionPayments.$inferSelect;

/** Yasal metin değişikliği bu işletmeye ne zaman duyuruldu, onun için ne zaman yürürlüğe girer (core/legal/versions). */
export const legalChangeNotices = pgTable(
  'legal_change_notices',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    version: text('version').notNull(),
    /** Satırın yazıldığı an; bildirimin ulaştığını KANITLAMAZ */
    noticedAt: tstz('noticed_at').notNull(),
    /** Yürürlük. Aşağıdaki iki an da boşken geçicidir: süre bildirim ulaşınca başlar (services/legal/notices.ts) */
    effectiveAt: tstz('effective_at').notNull(),
    emailSentAt: tstz('email_sent_at'),
    /** Bandın işletme sahibine ilk gösterildiği an (destek görünümü sayılmaz) */
    panelShownAt: tstz('panel_shown_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('legal_change_notices_tenant_version_uk').on(t.tenantId, t.version)],
);
