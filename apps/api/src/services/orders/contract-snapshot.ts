// Sözleşme örneği (08 §4.4, §7.5; denetim H19): sipariş transaction'ında yazılır, takip sayfasından ve panelden okunur.

import { createHash } from 'node:crypto';
import { maskPhone } from '@siparis/core';
import type { MealCardBrand } from '@siparis/core/enums';
import { buildOrderContract, orderContractPlainText } from '@siparis/core/legal/order-contract';
import type { OrderContractView } from '@siparis/core/orders/order-contract-view';
import type { QuoteResult } from '@siparis/core/pricing';
import { legalAcceptances, orderContractSnapshots, tenants, type Database } from '@siparis/db';
import { and, eq } from 'drizzle-orm';
import { formatPhone } from '@siparis/core/phone';
import { notFound } from '../../lib/errors';
import { loadLegalStore, type BranchRow, type TenantRow } from '../storefront/load';
import { loadItemsChanges } from './items-change';
import type { OrderRow } from './summary';

export async function saveOrderContract(
  tx: Database,
  i: { tenant: TenantRow; branch: BranchRow; order: OrderRow; quote: QuoteResult; version: string; busyExtraMinutes: number },
): Promise<void> {
  const body = buildOrderContract({
    store: await loadLegalStore(tx, i.tenant, i.branch, i.busyExtraMinutes),
    number: i.order.number,
    placedAt: i.order.placedAt,
    timezone: i.branch.timezone,
    fulfillmentType: i.order.fulfillmentType,
    paymentMethod: i.order.paymentMethod,
    mealCardBrand: i.order.mealCardBrand as MealCardBrand | null,
    quote: i.quote,
  });
  const sha256 = createHash('sha256').update(orderContractPlainText(i.version, body)).digest('hex');
  await tx.insert(orderContractSnapshots).values({ tenantId: i.tenant.id, orderId: i.order.id, version: i.version, body, sha256 });
}

/** `masked`: takip sayfası (bağlantıyı gören herkes açar) alıcının açık telefonunu ve adresini göstermez. */
export async function loadOrderContract(db: Database, order: OrderRow, opts: { masked: boolean }): Promise<OrderContractView> {
  const [[tenant], [row], [accepted], changes] = await Promise.all([
    db.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, order.tenantId)),
    db
      .select()
      .from(orderContractSnapshots)
      .where(and(eq(orderContractSnapshots.tenantId, order.tenantId), eq(orderContractSnapshots.orderId, order.id))),
    db
      .select({ version: legalAcceptances.version, acceptedAt: legalAcceptances.acceptedAt })
      .from(legalAcceptances)
      .where(
        and(eq(legalAcceptances.tenantId, order.tenantId), eq(legalAcceptances.orderId, order.id), eq(legalAcceptances.document, 'mesafeli_satis')),
      ),
    loadItemsChanges(db, order.tenantId, [order.id]),
  ]);
  if (!tenant) throw notFound('Sipariş bulunamadı.');
  const area = order.neighborhood ? `${order.neighborhood} Mah.` : null;
  const address =
    order.fulfillmentType !== 'delivery' ? null : opts.masked ? area : [area, order.addressLine, order.directions].filter(Boolean).join(', ') || null;
  const phone = order.customerPhone ? (opts.masked ? maskPhone(order.customerPhone) : formatPhone(order.customerPhone)) : null;
  const buyer: [string, string | null][] = [
    ['Ad-soyad', opts.masked ? null : order.customerName],
    ['Telefon', phone],
    ['Teslimat adresi', address],
  ];
  return {
    number: order.number,
    business: tenant,
    buyer: buyer.filter((b): b is [string, string] => Boolean(b[1])).map(([label, value]) => ({ label, value })),
    acceptance: accepted ? { version: accepted.version, acceptedAt: accepted.acceptedAt.toISOString() } : null,
    contract: row ? { version: row.version, sha256: row.sha256, createdAt: row.createdAt.toISOString(), documents: row.body.documents } : null,
    itemsChange: changes.get(order.id) ?? null,
  };
}
