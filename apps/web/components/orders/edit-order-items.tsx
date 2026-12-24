'use client';

// "Düzelt" sayfasının ürün bölümü (04 §4.12): adet yalnız azalır, en az bir ürün kalır. Yeni tutar önizlemedir; kesin
// tutarı sunucu hesaplar. Müşteriyi arayıp onay almadan kaydedilmez; otomatik mesaj gitmez.

import { Minus, Phone, Undo2 } from 'lucide-react';
import type { OrderDetailExt } from '@siparis/core/orders/contracts';
import { ITEM_REDUCTION_REASONS, ITEM_REDUCTION_REASON_LABELS } from '@siparis/core/enums';
import { Alert, Button, Checkbox, IconButton, RadioGroup } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatMoney, formatPhone } from '@/lib/format';
import { itemsLockedText, previewItems, type EditForm } from './edit-order-form';
import { telHref } from './labels';

export function EditOrderItems({
  order: o,
  form,
  errors,
  onChange,
  onCancelOrder,
}: {
  order: OrderDetailExt;
  form: EditForm;
  errors: Record<string, string>;
  onChange: (patch: Partial<EditForm>) => void;
  onCancelOrder: () => void;
}) {
  const locked = itemsLockedText(o.status);
  const preview = previewItems(o, form.quantities);
  const allGone = preview.kind === 'error' && preview.code === 'last_item';
  const setQuantity = (id: string, quantity: number, original: number) => {
    const { [id]: _old, ...rest } = form.quantities;
    // Eklenen her azaltma yeni bir tutardır: önceki onay kutusu geçerli kalmaz
    onChange({ quantities: quantity === original ? rest : { ...rest, [id]: quantity }, customerAgreed: false });
  };

  return (
    <fieldset className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-base font-semibold">Ürünler</legend>
      {locked ? <p className="text-sm text-fg-muted">{locked}</p> : <p className="text-sm text-fg-muted">Ürün çıkarabilir ya da adet azaltabilirsiniz. Ürün eklenemez.</p>}
      <ul className="flex flex-col divide-y divide-border">
        {o.items.map((i) => {
          const q = form.quantities[i.id] ?? i.quantity;
          const options = i.options.map((x) => x.optionName).join(', ');
          return (
            <li key={i.id} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1 break-words">
                <span className={cn('font-semibold', q === 0 && 'text-fg-muted line-through')}>
                  {q || i.quantity}× {i.name}
                </span>
                {options ? <span className="block text-sm text-fg-muted">{options}</span> : null}
                {q === 0 ? <span className="block text-sm font-bold text-destructive">Çıkarılacak</span> : q < i.quantity ? <span className="block text-sm font-bold text-destructive">{i.quantity} yerine {q}</span> : null}
              </span>
              {locked ? null : (
                <span className="flex shrink-0 items-center gap-1">
                  {q < i.quantity ? <IconButton label={`${i.name}: geri al`} icon={<Undo2 />} onClick={() => setQuantity(i.id, i.quantity, i.quantity)} /> : null}
                  {q > 1 ? <IconButton variant="secondary" label={`${i.name}: bir azalt`} icon={<Minus />} onClick={() => setQuantity(i.id, q - 1, i.quantity)} /> : null}
                  {q > 0 ? (
                    <Button variant="ghost" size="md" className="px-3 text-destructive" aria-label={`${i.name}: çıkar`} onClick={() => setQuantity(i.id, 0, i.quantity)}>
                      Çıkar
                    </Button>
                  ) : null}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      {allGone ? (
        <Alert
          variant="warning"
          title="En az bir ürün kalmalı"
          action={
            <Button variant="danger" onClick={onCancelOrder}>
              Siparişi iptal et
            </Button>
          }
        >
          Hepsi çıkacaksa siparişi iptal edin.
        </Alert>
      ) : null}

      {preview.kind === 'ok' ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <p className="text-lg font-bold" aria-live="polite">
            Yeni tutar: {formatMoney(preview.amounts.totalKurus)}
            <span className="block text-sm font-normal text-fg-muted">
              Eski tutar {formatMoney(o.totalKurus ?? 0)}
              {preview.amounts.deliveryFeeKurus ? ` · Teslimat ücreti ${formatMoney(preview.amounts.deliveryFeeKurus)}, değişmez` : ''}
            </span>
          </p>
          {o.paymentMethod === 'online_card' || o.paymentStatus === 'paid' ? (
            <Alert variant="warning">
              Bu sipariş önceden ödendi. {formatMoney((o.totalKurus ?? 0) - preview.amounts.totalKurus)} farkı müşteriye siz iade edersiniz. Yemek Gelsin para tutmaz.
            </Alert>
          ) : null}
          <RadioGroup
            legend="Neden?"
            variant="chips"
            value={form.itemsReason}
            onValueChange={(v) => onChange({ itemsReason: v })}
            error={errors.itemsReason}
            options={ITEM_REDUCTION_REASONS.map((r) => ({ value: r, label: ITEM_REDUCTION_REASON_LABELS[r] }))}
          />
          {telHref(o.customerPhone) ? (
            <a href={telHref(o.customerPhone)} className="inline-flex min-h-hit items-center justify-center gap-2 rounded-md border-2 border-primary px-4 font-bold">
              <Phone aria-hidden className="size-5 shrink-0" /> Müşteriyi ara · {formatPhone(o.customerPhone!)}
            </a>
          ) : null}
          <Checkbox
            label="Müşteriyi aradım, yeni tutarı söyledim, onayını aldım."
            description="Müşteriye otomatik mesaj gitmez."
            checked={form.customerAgreed}
            onChange={(e) => onChange({ customerAgreed: e.target.checked })}
            error={errors.customerAgreed}
          />
          <p className="text-sm font-semibold">Kaydettikten sonra fişi yeniden yazdırın.</p>
        </div>
      ) : null}
      {errors.items && !allGone ? <p className="text-sm font-medium text-destructive">{errors.items}</p> : null}
    </fieldset>
  );
}
