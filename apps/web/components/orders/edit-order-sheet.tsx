'use client';

// "Düzelt" ve "Farklı yöntemle ödendi" alt sayfası (04 §4.12). Bölge ve teslimat ücreti değişmez; ürün yalnız çıkarılır.

import { useEffect, useRef, useState } from 'react';
import type { OrderCard, OrderDetailExt } from '@siparis/core/orders/contracts';
import { MEAL_CARD_BRAND_LABELS, type MealCardBrand } from '@siparis/core/enums';
import { useBranchSettings } from '@/components/settings/api';
import { Alert, Button, Field, Input, RadioGroup, Select, Sheet, Spinner, Textarea } from '@/components/ui';
import { errorMessage, fieldErrorsOf, useApiQuery } from '@/lib/api';
import { orderDetailKey } from './api';
import { editFormOf, editRequest, paymentOptions, type EditForm } from './edit-order-form';
import { EditOrderItems } from './edit-order-items';
import { paymentShort } from './labels';
import type { OrderActions } from './use-order-actions';

export function EditOrderSheet({
  order: current,
  scope,
  open,
  onOpenChange,
  onSubmit,
  onCancelOrder,
}: {
  order: OrderCard | null;
  scope: 'all' | 'payment';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: OrderActions['edit'];
  onCancelOrder: () => void;
}) {
  const detail = useApiQuery<OrderDetailExt>(orderDetailKey(current?.id ?? '-'), open && current ? `/panel/orders/${current.id}` : null);
  const branch = useBranchSettings(open && current ? current.branchId : null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const d = open && detail.data?.id === current?.id ? detail.data : undefined;

  useEffect(() => {
    setForm(null);
    setErrors({});
  }, [open, current?.id, scope]);
  const seenVersion = useRef<number | null>(null);
  useEffect(() => {
    if (!d) {
      seenVersion.current = null;
      return;
    }
    const changed = seenVersion.current != null && seenVersion.current !== d.version;
    seenVersion.current = d.version;
    // Form bir kez dolar: açıkken gelen tazeleme kasiyerin yazdığını silmez. Sipariş bu sırada değiştiyse ürün seçimi ve
    // müşteri onayı eski tutara aittir, yeniden yapılır.
    if (changed && form && Object.keys(form.quantities).length) {
      setForm({ ...form, quantities: {}, customerAgreed: false });
      setErrors({ items: 'Sipariş bu sırada değişti. Ürün seçiminizi yeniden yapın.' });
    } else if (!form) setForm(editFormOf(d));
  }, [d, form]);

  const set = (patch: Partial<EditForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const submit = async () => {
    if (!d || !form) return;
    const req = editRequest(d, form, scope);
    if (req.kind === 'unchanged') return onOpenChange(false);
    setErrors(req.kind === 'invalid' ? req.errors : {});
    if (req.kind === 'invalid') return;
    setBusy(true);
    try {
      await onSubmit(d.id, { ...req.body, version: d.version });
      onOpenChange(false);
    } catch (err) {
      setErrors(fieldErrorsOf(err));
    } finally {
      setBusy(false);
    }
  };

  const methods = d && branch.data ? paymentOptions(branch.data.paymentMethods, d.fulfillmentType) : [];
  // Siparişteki yöntem sonradan kapatılmış olabilir: seçili görünsün diye listede kalır
  const options = d && !methods.includes(d.paymentMethod) ? [d.paymentMethod, ...methods] : methods;
  const locked = d?.paymentMethod === 'online_card';
  const loadError = detail.error ?? branch.error;

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={current ? `#${current.number} ${scope === 'payment' ? 'nasıl ödendi?' : 'siparişi düzelt'}` : 'Düzelt'}
      description={scope === 'payment' ? 'Gün sonu nakit ve kart toplamı buna göre hesaplanır.' : undefined}
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={() => onOpenChange(false)} disabled={busy}>
            Vazgeç
          </Button>
          <Button size="lg" onClick={() => void submit()} loading={busy} disabled={!form || !branch.data}>
            Kaydet
          </Button>
        </>
      }
    >
      {loadError ? <Alert variant="danger">{errorMessage(loadError, 'Sipariş yüklenemedi.')}</Alert> : null}
      {!loadError && (!d || !form || !branch.data) ? <Spinner label="Sipariş yükleniyor" /> : null}
      {d && form && branch.data ? (
        <div className="flex flex-col gap-4">
          {scope === 'all' ? (
            <>
              <EditOrderItems order={d} form={form} errors={errors} onChange={set} onCancelOrder={onCancelOrder} />
              {d.fulfillmentType === 'delivery' ? (
                <>
                  <Field label="Adres" required error={errors.addressLine} hint={d.neighborhood ? `Mahalle: ${d.neighborhood} (değişmez)` : undefined}>
                    <Textarea rows={2} maxLength={300} value={form.addressLine} onChange={(e) => set({ addressLine: e.target.value })} />
                  </Field>
                  <Field label="Adres tarifi" error={errors.directions}>
                    <Input maxLength={300} value={form.directions} onChange={(e) => set({ directions: e.target.value })} />
                  </Field>
                </>
              ) : null}
              <Field label="Telefon" error={errors.customerPhone}>
                <Input type="tel" inputMode="tel" autoComplete="off" value={form.customerPhone} onChange={(e) => set({ customerPhone: e.target.value })} />
              </Field>
              <Field label="İç not" hint="Müşteri görmez, fişe basılmaz." error={errors.internalNote}>
                <Textarea rows={2} maxLength={300} value={form.internalNote} onChange={(e) => set({ internalNote: e.target.value })} />
              </Field>
            </>
          ) : null}
          {locked ? (
            <p className="text-sm text-fg-muted">Kartla önceden ödendi, ödeme yöntemi değişmez.</p>
          ) : (
            <>
              <RadioGroup
                legend="Ödeme yöntemi"
                variant="chips"
                value={form.paymentMethod}
                onValueChange={(v) => set({ paymentMethod: v })}
                error={errors.paymentMethod}
                options={options.map((p) => ({ value: p, label: paymentShort(p, null, d.fulfillmentType) }))}
              />
              {form.paymentMethod === 'meal_card_on_delivery' ? (
                <Field label="Yemek kartı markası" error={errors.mealCardBrand}>
                  <Select
                    value={form.mealCardBrand}
                    placeholder="Marka seçin"
                    onChange={(e) => set({ mealCardBrand: e.target.value })}
                    options={branch.data.mealCardBrands.map((b) => ({ value: b, label: MEAL_CARD_BRAND_LABELS[b as MealCardBrand] ?? b }))}
                  />
                </Field>
              ) : null}
              {scope === 'all' && form.paymentMethod === 'cash_on_delivery' ? (
                <Field label="Kaç TL ile ödeyecek? (isteğe bağlı)" error={errors.changeForKurus}>
                  <Input inputMode="decimal" value={form.changeFor} onChange={(e) => set({ changeFor: e.target.value })} />
                </Field>
              ) : null}
            </>
          )}
          {scope === 'all' ? (
            <p className="text-sm text-fg-muted">
              {d.fulfillmentType === 'delivery' ? 'Bölge ve teslimat ücreti değişmez. ' : ''}
              {d.lat != null ? 'Haritadaki işaret eski yerinde kalır, kuryeye yeni adresi söyleyin. ' : ''}
              Fiş basıldıysa yeniden yazdırın.
            </p>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
