// Paket sınırları (00 §8; core/plans PLAN_LIMITS). Yalnız YENİ ekleme ve yeniden etkinleştirme durur: paketi küçülen
// işletmenin var olan bölgesine, personeline ve kuryesine dokunulmaz, sipariş alması hiçbir koşulda etkilenmez.

import { planLimitProblem, planLimitsFor, type PlanResource } from '@siparis/core';
import { deliveryZones, memberships, tenants, type Database } from '@siparis/db';
import { and, count, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { conflict, notFound } from '../../lib/errors';

async function inUse(tx: Database, tenantId: string, resource: PlanResource): Promise<number> {
  if (resource === 'courier') return 0;
  const [r] =
    resource === 'zone'
      ? await tx
          .select({ n: count() })
          .from(deliveryZones)
          .where(and(eq(deliveryZones.tenantId, tenantId), eq(deliveryZones.isActive, true), isNull(deliveryZones.deletedAt)))
      : await tx
          .select({ n: count() })
          .from(memberships)
          .where(
            and(
              eq(memberships.tenantId, tenantId),
              ne(memberships.role, 'courier'),
              or(isNull(memberships.disabledAt), isNotNull(memberships.invitePendingAt)),
            ),
          );
  return Number(r?.n ?? 0);
}

/** Bir tane daha eklenebilir mi; değilse 409 `plan_limit`. İşletme satırı kilitlenir: eşzamanlı iki ekleme sınırı aşamaz. */
export async function assertPlanAllows(tx: Database, tenantId: string, resource: PlanResource): Promise<void> {
  const [t] = await tx
    .select({ planCode: tenants.planCode, lifecycleStage: tenants.lifecycleStage })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('no key update');
  if (!t) throw notFound('İşletme bulunamadı.');
  const problem = planLimitProblem(planLimitsFor(t), resource, await inUse(tx, tenantId, resource));
  if (problem) throw conflict('plan_limit', problem);
}
