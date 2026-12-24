// Takip sayfası (03 §7.2): işletme onaydan sonra ürün çıkardıysa müşteri bunu, yeni tutarı ve itiraz yolunu açıkça görür.

import type { ItemsChange } from '@siparis/core/orders/item-reduction';
import { removedItemsText } from '@siparis/core/orders/item-reduction';
import { Alert } from '@/components/ui';
import { formatMoney } from '@/lib/format';

export function ItemsChangeNotice({ change, canRequestCancel }: { change: ItemsChange; canRequestCancel: boolean }) {
  return (
    <Alert variant="warning" title={`İşletme siparişinizden şunu çıkardı: ${removedItemsText(change.removed)}`}>
      {change.reason === 'item_unavailable' ? <p>Neden: ürün kalmadı.</p> : change.reason === 'customer_request' ? <p>Neden: sizin isteğinizle.</p> : null}
      {change.totalKurus != null ? (
        <p className="text-base">
          Yeni tutar <strong>{formatMoney(change.totalKurus)}</strong>
          {change.previousTotalKurus != null ? ` (önceki tutar ${formatMoney(change.previousTotalKurus)})` : ''}
        </p>
      ) : null}
      {canRequestCancel ? <p>Bu değişikliği istemiyorsanız işletmeyi arayın ya da aşağıdan iptal talebi gönderin.</p> : null}
    </Alert>
  );
}
