// Kontrol paneli (05 A-02): "şu an ne bozuk" ve "iş nasıl gidiyor". Test siparişleri hariç (05 §A.5).

import type { AdminOverview } from '@siparis/core/admin/contracts';
import { LIFECYCLE_STAGES, type BillingPeriod, type LifecycleStage, type PlanCode } from '@siparis/core';
import type { Database } from '@siparis/db';
import type { Config } from '../../config';
import { emailChannelSummary } from '../account-email/index';
import { sql } from 'drizzle-orm';
import { iso, isoOrNull, rows } from './util';
import { loadWaHealth } from './wa-health';

/** Geç onay eşiği (05 §A.5 "Geç onay oranı": new'de 2 dk'dan uzun). */
const LATE_NEW_SECONDS = 120;

/** Saklama işi bu süreden uzun koşmadıysa alarm (08 §2.8 kabul kriteri: 48 saat). */
export const RETENTION_STALE_HOURS = 48;

export async function loadOverview(
  db: Database,
  config: Pick<Config, 'NODE_ENV' | 'DEPLOY_ENV' | 'EMAIL_PROVIDER' | 'TENANT_DELETION_ENABLED'>,
  now: Date = new Date(),
): Promise<AdminOverview> {
  const nowIso = now.toISOString();

  const stageRows = await rows<{ stage: LifecycleStage; n: number }>(
    db,
    sql`select lifecycle_stage as stage, count(*)::int as n from tenants group by lifecycle_stage`,
  );
  const tenantsByStage = Object.fromEntries(LIFECYCLE_STAGES.map((s) => [s, 0])) as Record<LifecycleStage, number>;
  for (const r of stageRows) tenantsByStage[r.stage] = Number(r.n);
  const tenantsTotal = Object.values(tenantsByStage).reduce((a, b) => a + b, 0);

  // Bugün = Europe/Istanbul yerel günü
  const [orderStats] = await rows<{ orders_today: number; revenue_today: number; open_new: number; late_new: number; missed_24h: number }>(
    db,
    sql`with day as (
          select (date_trunc('day', ${nowIso}::timestamptz at time zone 'Europe/Istanbul') at time zone 'Europe/Istanbul') as start
        )
        select
          count(*) filter (where o.placed_at >= day.start and o.status <> 'awaiting_customer')::int as orders_today,
          coalesce(sum(o.total_kurus) filter (
            where o.placed_at >= day.start and o.status not in ('awaiting_customer', 'rejected', 'cancelled')), 0)::bigint as revenue_today,
          count(*) filter (where o.status = 'new' and o.rejection_scheduled_at is null)::int as open_new,
          count(*) filter (where o.status = 'new' and o.rejection_scheduled_at is null
                             and o.placed_at < ${nowIso}::timestamptz - make_interval(secs => ${LATE_NEW_SECONDS}))::int as late_new,
          count(*) filter (where o.status = 'cancelled' and o.cancel_reason = 'tenant_no_response'
                             and coalesce(o.cancelled_at, o.updated_at) >= ${nowIso}::timestamptz - interval '24 hours')::int as missed_24h
          from orders o, day
         where o.test_kind is null
           and (o.placed_at >= day.start or o.status = 'new'
                or (o.status = 'cancelled' and coalesce(o.cancelled_at, o.updated_at) >= ${nowIso}::timestamptz - interval '24 hours'))`,
  );

  const [jobStats] = await rows<{ failed: number; pending: number; oldest_pending: string | null }>(
    db,
    sql`select count(*) filter (where status = 'failed')::int as failed,
               count(*) filter (where status = 'pending' and run_at <= ${nowIso}::timestamptz)::int as pending,
               min(run_at) filter (where status = 'pending' and run_at <= ${nowIso}::timestamptz) as oldest_pending
          from jobs where status in ('failed', 'pending')`,
  );

  const [tenantStats] = await rows<{ new_7d: number }>(
    db,
    sql`select count(*)::int as new_7d from tenants where created_at >= ${nowIso}::timestamptz - interval '7 days'`,
  );
  const [leadStats] = await rows<{ total: number; fresh: number }>(
    db,
    sql`select count(*)::int as total, count(*) filter (where status = 'new')::int as fresh from leads`,
  );

  const missed = await rows<{ id: string; tenant_id: string; tenant_name: string; number: number; cancelled_at: string | null }>(
    db,
    sql`select o.id, o.tenant_id, t.name as tenant_name, o.number, o.cancelled_at
          from orders o join tenants t on t.id = o.tenant_id
         where o.test_kind is null and o.status = 'cancelled' and o.cancel_reason = 'tenant_no_response'
           and coalesce(o.cancelled_at, o.updated_at) >= ${nowIso}::timestamptz - interval '24 hours'
         order by coalesce(o.cancelled_at, o.updated_at) desc
         limit 10`,
  );

  const failedJobs = await rows<{
    id: string;
    queue: string;
    type: string;
    last_error: string | null;
    tenant_id: string | null;
    tenant_name: string | null;
    updated_at: string;
  }>(
    db,
    sql`select j.id, j.queue, j.type, j.last_error, j.tenant_id, t.name as tenant_name, j.updated_at
          from jobs j left join tenants t on t.id = j.tenant_id
         where j.status = 'failed'
         order by j.updated_at desc
         limit 5`,
  );

  const newLeads = await rows<{ id: string; name: string | null; business_name: string | null; city: string | null; source: string; created_at: string }>(
    db,
    sql`select id, name, business_name, city, source, created_at from leads where status = 'new' order by created_at desc limit 5`,
  );

  // Son saklama koşusunun özeti (jobs/system cron.retention → retention_runs)
  const [lastRetention] = await rows<{ finished_at: string; error: string | null }>(
    db,
    sql`select finished_at, error from retention_runs where job_name = 'cron.retention' order by started_at desc limit 1`,
  );
  const retentionLastRunAt = lastRetention ? new Date(lastRetention.finished_at) : null;
  const retentionStale = !retentionLastRunAt || now.getTime() - retentionLastRunAt.getTime() > RETENTION_STALE_HOURS * 3600_000;
  const retentionError = lastRetention?.error ? lastRetention.error.slice(0, 300) : null;

  const wa = await loadWaHealth(db, { now });
  const waProblems = wa.filter((a) => a.status === 'error' || a.silent);

  const oldest = jobStats?.oldest_pending ? new Date(jobStats.oldest_pending) : null;

  return {
    generatedAt: nowIso,
    tenantsTotal,
    tenantsByStage,
    newTenants7d: Number(tenantStats?.new_7d ?? 0),
    ordersToday: Number(orderStats?.orders_today ?? 0),
    revenueTodayKurus: Number(orderStats?.revenue_today ?? 0),
    openNewOrders: Number(orderStats?.open_new ?? 0),
    lateNewOrders: Number(orderStats?.late_new ?? 0),
    missedOrders24h: Number(orderStats?.missed_24h ?? 0),
    failedJobs: Number(jobStats?.failed ?? 0),
    pendingJobs: Number(jobStats?.pending ?? 0),
    oldestPendingJobAgeSec: oldest ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 1000)) : null,
    waErrorAccounts: wa.filter((a) => a.status === 'error').length,
    waSilentAccounts: wa.filter((a) => a.silent).length,
    leadsTotal: Number(leadStats?.total ?? 0),
    leadsNew: Number(leadStats?.fresh ?? 0),
    retention: {
      lastRunAt: retentionLastRunAt ? retentionLastRunAt.toISOString() : null,
      error: retentionError,
      stale: retentionStale,
      alert: retentionStale || retentionError !== null,
    },
    email: await emailChannelSummary(db, config, now),
    billing: await loadBillingWork(db, config.TENANT_DELETION_ENABLED, nowIso),
    alerts: {
      missedOrders: missed.map((m) => ({
        orderId: m.id,
        tenantId: m.tenant_id,
        tenantName: m.tenant_name,
        number: Number(m.number),
        cancelledAt: isoOrNull(m.cancelled_at),
      })),
      waProblems: waProblems.slice(0, 10).map((a) => ({
        waAccountId: a.id,
        tenantId: a.tenantId,
        tenantName: a.tenantName,
        status: a.status,
        lastError: a.lastError,
        lastWebhookAt: a.lastWebhookAt,
        silent: a.silent,
      })),
      failedJobs: failedJobs.map((j) => ({
        id: j.id,
        queue: j.queue,
        type: j.type,
        lastError: j.last_error ? j.last_error.slice(0, 300) : null,
        tenantId: j.tenant_id,
        tenantName: j.tenant_name,
        updatedAt: iso(j.updated_at),
      })),
      newLeads: newLeads.map((l) => ({
        id: l.id,
        name: l.name,
        businessName: l.business_name,
        city: l.city,
        source: l.source,
        createdAt: iso(l.created_at),
      })),
    },
  };
}

/** Abonelik işleri (A-08): elle yürüyen tahsilatın iş listesi. Demo işletmeler sayılmaz. */
async function loadBillingWork(db: Database, deletionEnabled: boolean, nowIso: string): Promise<AdminOverview['billing']> {
  type Row = { id: string; name: string; stage: LifecycleStage; at: string };
  const requests = await rows<{ id: string; name: string; plan_code: PlanCode; billing_period: BillingPeriod; gross_kurus: number; at: string }>(
    db,
    sql`select t.id, t.name, r.plan_code, r.billing_period, r.gross_kurus, r.created_at as at
          from subscription_requests r join tenants t on t.id = r.tenant_id
         where r.status = 'pending' order by r.created_at limit 20`,
  );
  const trials = await rows<Row>(
    db,
    sql`select t.id, t.name, t.lifecycle_stage as stage, t.trial_ends_at as at
          from tenants t
         where not t.is_demo and t.data_deleted_at is null
           and t.trial_ends_at <= ${nowIso}::timestamptz + interval '7 days'
           and t.lifecycle_stage in ('onboarding', 'trial', 'read_only')
           and not exists (select 1 from subscriptions s where s.tenant_id = t.id
                             and (s.current_period_end is not null or s.cancel_at is not null or s.status = 'active'))
         order by t.trial_ends_at desc limit 20`,
  );
  const periods = await rows<Row>(
    db,
    sql`select t.id, t.name, t.lifecycle_stage as stage, s.current_period_end as at
          from subscriptions s join tenants t on t.id = s.tenant_id
         where not t.is_demo and s.status <> 'cancelled' and s.cancel_at is null
           and s.current_period_end <= ${nowIso}::timestamptz + interval '7 days'
         order by s.current_period_end limit 20`,
  );
  const cancels = await rows<Row>(
    db,
    sql`select t.id, t.name, t.lifecycle_stage as stage, s.cancel_at as at
          from subscriptions s join tenants t on t.id = s.tenant_id
         where s.cancel_at is not null and t.lifecycle_stage <> 'churned'
         order by s.cancel_at limit 20`,
  );
  const deletions = await rows<Row>(
    db,
    sql`select id, name, lifecycle_stage as stage, data_deletion_at as at
          from tenants
         where data_deleted_at is null and data_deletion_at <= ${nowIso}::timestamptz + interval '30 days'
         order by data_deletion_at limit 20`,
  );
  const ends = (r: Row) => ({ tenantId: r.id, tenantName: r.name, stage: r.stage, endsAt: iso(r.at) });
  return {
    planRequests: requests.map((r) => ({
      tenantId: r.id,
      tenantName: r.name,
      planCode: r.plan_code,
      billingPeriod: r.billing_period,
      grossKurus: Number(r.gross_kurus),
      createdAt: iso(r.at),
    })),
    trialsEnding: trials.map(ends),
    periodsEnding: periods.map(ends),
    cancellations: cancels.map((r) => ({ tenantId: r.id, tenantName: r.name, cancelAt: iso(r.at) })),
    dataDeletions: deletions.map((r) => ({ tenantId: r.id, tenantName: r.name, deletionAt: iso(r.at) })),
    deletionEnabled,
  };
}
