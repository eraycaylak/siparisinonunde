'use client';

// Telefon siparişi (Akış E, P-06, 04 §4.13): telefonla müşteri bul/oluştur, "Aynısını ekle", menüden ürün,
// mahalle ya da bölge (bölge dışı istisna uyarıyla), ödeme, not, süre ve "Onaylı olarak kaydet". Toplamı sunucu hesaplar;
// ekrandaki tutar POST /store/:slug/quote önizlemesidir.

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Minus, Plus, Search, Trash2 } from 'lucide-react';
import type { QuoteResponse } from '@siparis/core/contracts/store';
import type { ActiveOrdersResponse, CustomerLookupItem, ManualMenuResponse, OrderCardResponse } from '@siparis/core/orders/contracts';
import { MEAL_CARD_BRAND_LABELS, paymentMethodLabel, type MealCardBrand, type PaymentMethod } from '@siparis/core/enums';
import { MAX_KURUS } from '@siparis/core/money';
import { isValidTrPhone, normalizeTrMobile } from '@siparis/core/phone';
import { Alert, Button, Checkbox, EmptyState, Field, IconButton, Input, PageHeader, RadioGroup, Select, Sheet, Spinner, Switch, Textarea } from '@/components/ui';
import { useAutoPrint } from '@/components/live/auto-print';
import { createWithAutoPrint } from '@/components/live/receipt-window';
import { apiFetch, errorMessage, fieldErrorsOf, isApiError, newIdempotencyKey, useApiQuery } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatMoney, parseTlToKurus, searchKey } from '@/lib/format';
import { useFieldErrors } from '@/lib/use-field-errors';
import { ORDERS_ACTIVE_KEY, autoPrintKinds } from './api';
import { CustomerPicker, type LastOrderItems } from './customer-picker';
import { paymentOptions } from './edit-order-form';
import { ETA_CHIPS } from './labels';
import { outOfZoneFeeError, outOfZoneFeeKurus, parseOutOfZoneFee } from './out-of-zone-fee';
import { AREA_OUT, EMPTY_CONTACT, applyAutofill, areaOptions, areaRequest, autofillOf, clearAutofill, effectiveArea, type ContactFields } from './phone-order-form';

type Product = ManualMenuResponse['categories'][number]['products'][number];

interface Line {
  key: string;
  productId: string;
  name: string;
  quantity: number;
  optionIds: string[];
  optionLabels: string[];
  unitPriceKurus: number;
}

const lineKey = (productId: string, optionIds: string[]) => `${productId}|${[...optionIds].sort().join(',')}`;

export function PhoneOrder() {
  const router = useRouter();
  const me = useMe();
  const slug = me.data?.tenant?.slug ?? '';
  const menu = useApiQuery<ManualMenuResponse>(['panel', 'orders', 'manual-menu'], '/panel/orders/manual/menu', { staleTime: 60_000 });

  // Fiş ayarı sipariş listesinin önbelleğinden okunur (listeyi panel kabuğu her sayfada yükler)
  const active = useQueryClient().getQueryData<ActiveOrdersResponse>(ORDERS_ACTIVE_KEY);
  const [autoPrint] = useAutoPrint(active?.branch.receipt?.autoPrint);

  const [contact, setContact] = useState<ContactFields>(EMPTY_CONTACT);
  const setField = (patch: Partial<ContactFields>) => setContact((c) => ({ ...c, ...patch }));
  const { phone, name, neighborhood, addressLine, directions } = contact;
  /** Son müşteriden doldurulan değerler: müşteri değişince hâlâ aynı duranlar silinir. */
  const autofilled = useRef<ContactFields | null>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [fulfillment, setFulfillment] = useState<'delivery' | 'pickup'>('delivery');
  const [lines, setLines] = useState<Line[]>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('');
  const [picking, setPicking] = useState<Product | null>(null);
  const [override, setOverride] = useState(false);
  const [overrideFee, setOverrideFee] = useState('');
  const [payment, setPayment] = useState<PaymentMethod | null>(null);
  const [mealBrand, setMealBrand] = useState('');
  const [changeFor, setChangeFor] = useState('');
  const [note, setNote] = useState('');
  const [acceptNow, setAcceptNow] = useState(true);
  const [eta, setEta] = useState<number | null>(null);
  const [notifyWa, setNotifyWa] = useState(false);
  const [quoted, setQuoted] = useState<{ quote: QuoteResponse; placeKey: string } | null>(null);
  const quote = quoted?.quote ?? null;
  const [saving, setSaving] = useState(false);
  const itemsKey = JSON.stringify(lines.map((l) => [l.productId, l.quantity, l.optionIds]));
  const [errors, setErrors] = useFieldErrors({
    customerPhone: phone,
    customerName: name,
    items: itemsKey,
    addressLine: `${fulfillment}|${addressLine}`,
    area: `${fulfillment}|${contact.area}`,
    override: `${fulfillment}|${contact.area}|${neighborhood}|${override}`,
    outOfZoneFeeKurus: `${fulfillment}|${contact.area}|${override}|${overrideFee}`,
    paymentMethod: `${fulfillment}|${payment}`,
    mealCardBrand: `${payment}|${mealBrand}`,
    changeFor: `${payment}|${changeFor}`,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const idem = useRef(newIdempotencyKey());

  // Müşteri arama (ilk karakterden itibaren, telefon + ad, tuş başına) `CustomerPicker` içindedir.
  /** Sabit hatta WhatsApp mesajı gitmez: bildirim onayı sorulmaz. */
  const landline = isValidTrPhone(phone) && normalizeTrMobile(phone) === null;

  const m = menu.data;
  const zones = m?.zones;
  const area = effectiveArea(contact.area, zones ?? []);
  const place = fulfillment === 'delivery' && area ? areaRequest(area, neighborhood) : {};
  /** Bölge seçimi + teslim türü: önizlemedeki bölge bilgisi yalnız bu seçim için geçerlidir. */
  const placeKey = JSON.stringify([fulfillment, area, place]);
  useEffect(() => {
    if (m && !m.branch.acceptsDelivery) setFulfillment('pickup');
  }, [m]);

  const products = useMemo(() => {
    if (!m) return [];
    const all = m.categories.flatMap((c) => c.products.map((p) => ({ ...p, categoryId: c.id })));
    const key = searchKey(search);
    return all.filter((p) => (key ? searchKey(p.name).includes(key) : !category || p.categoryId === category));
  }, [m, search, category]);

  // Önizleme fiyatı (sunucu)
  useEffect(() => {
    if (!slug || !lines.length) {
      setQuoted(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      apiFetch<QuoteResponse>(`/store/${encodeURIComponent(slug)}/quote`, {
        method: 'POST',
        signal: ctrl.signal,
        body: {
          items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, optionIds: l.optionIds })),
          fulfillmentType: fulfillment,
          ...place,
        },
      })
        .then((q) => setQuoted({ quote: q, placeKey }))
        .catch(() => undefined);
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, itemsKey, placeKey]);

  const placeQuote = quoted?.placeKey === placeKey ? quoted.quote : null;
  // Bölge seçilmeden "bölge dışı" denmez: kasiyer uyarıya alışıp gerçek ücret yerine istisna kaydediyordu
  const outOfZone =
    fulfillment === 'delivery' && Boolean(area) && (placeQuote ? placeQuote.problems.some((p) => p.code === 'out_of_delivery_area') : area === AREA_OUT);
  // Türkçe yazım: "1.000" bin liradır. Kendi ayrıştırmamız yok; tek kaynak parseOutOfZoneFee.
  const overrideResult = parseOutOfZoneFee(overrideFee);
  const overrideKurus = outOfZoneFeeKurus(overrideResult);
  const deliveryPreviewKurus =
    fulfillment === 'pickup' ? 0 : outOfZone ? (override ? overrideKurus : null) : placeQuote?.zone ? placeQuote.deliveryFeeKurus : null;
  const previewTotal =
    deliveryPreviewKurus == null ? null : (quote?.subtotalKurus ?? lines.reduce((n, l) => n + l.unitPriceKurus * l.quantity, 0)) + deliveryPreviewKurus;
  const suggestedEta = m ? Math.max(5, Math.ceil(((fulfillment === 'delivery' ? (placeQuote?.zone?.etaMinutes ?? 0) : 0) + m.branch.prepMinutes + m.branch.busyExtraMinutes) / 5) * 5) : 20;
  const payOptions = m ? paymentOptions(m.branch.paymentMethods, fulfillment) : [];

  const addLine = (p: Product, optionIds: string[], optionLabels: string[], unit: number) => {
    const key = lineKey(p.id, optionIds);
    setLines((ls) => {
      const ex = ls.find((l) => l.key === key);
      if (ex) return ls.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, l.quantity + 1) } : l));
      return [...ls, { key, productId: p.id, name: p.name, quantity: 1, optionIds, optionLabels, unitPriceKurus: unit }];
    });
  };

  const pickProduct = (p: Product) => {
    if (p.soldOut) return;
    if (p.optionGroups.length) setPicking(p);
    else addLine(p, [], [], p.priceKurus);
  };

  /**
   * Seçilen müşterinin ayrıntısı geldiğinde formu doldurur (bugünkü otomatik doldurma davranışı korunur).
   * Seçim durumunu `CustomerPicker` yönetir; burada yalnız alanlar yazılır — bu yüzden `setCustomerId` YOK
   * (çağrılsa alan yazımı "yazmaya başladı, seçimi temizle" kuralını tetikleyip seçimi anında bozardı).
   */
  const fillFromCustomer = useCallback(
    (c: CustomerLookupItem) => {
      const auto = autofillOf(c, zones ?? []);
      autofilled.current = auto;
      setContact((form) => applyAutofill(form, auto));
    },
    [zones],
  );

  /** Müşteri değişti: öncekinden gelen ad ve adres formda kalırsa sipariş yanlış adrese gider. */
  const dropAutofill = (patch: Partial<ContactFields> = {}) => {
    const auto = autofilled.current;
    autofilled.current = null;
    setContact((form) => ({ ...clearAutofill(form, auto), ...patch }));
  };

  const addSame = (items: LastOrderItems) => {
    if (!m) return;
    const byId = new Map(m.categories.flatMap((c) => c.products).map((p) => [p.id, p]));
    let skipped = 0;
    for (const it of items) {
      const p = it.productId ? byId.get(it.productId) : undefined;
      if (!p || p.soldOut) {
        skipped++;
        continue;
      }
      const opts = p.optionGroups.flatMap((g) => g.options).filter((o) => it.optionIds.includes(o.id));
      const unit = p.priceKurus + opts.reduce((n, o) => n + o.priceDeltaKurus, 0);
      const key = lineKey(p.id, opts.map((o) => o.id));
      setLines((ls) => {
        const ex = ls.find((l) => l.key === key);
        if (ex) return ls.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, l.quantity + it.quantity) } : l));
        return [...ls, { key, productId: p.id, name: p.name, quantity: it.quantity, optionIds: opts.map((o) => o.id), optionLabels: opts.map((o) => o.name), unitPriceKurus: unit }];
      });
    }
    if (skipped) toast.warning(`${skipped} ürün artık satışta değil, eklenmedi.`);
  };

  const save = async () => {
    const e: Record<string, string> = {};
    if (!isValidTrPhone(phone)) e.customerPhone = 'Türkiye telefon numarası yazın (cep ya da sabit hat, 10 hane).';
    if (name.trim().length < 2) e.customerName = 'Müşterinin adını yazın.';
    if (!lines.length) e.items = 'En az bir ürün ekleyin.';
    if (fulfillment === 'delivery' && addressLine.trim().length < 3) e.addressLine = 'Adresi yazın.';
    if (fulfillment === 'delivery' && !area) e.area = 'Mahalle ya da bölge seçin.';
    if (outOfZone && !override) e.override = 'Bölge dışı: "Yine de kaydet" kutusunu işaretleyin ya da gel-al seçin.';
    if (outOfZone && override) {
      const feeError = outOfZoneFeeError(overrideResult);
      if (feeError) e.outOfZoneFeeKurus = feeError;
    }
    // Kasada öde yalnız gel-al'dadır: pakete dönülünce seçim listede kalmaz
    if (!payment || !payOptions.includes(payment)) e.paymentMethod = 'Ödeme yöntemini seçin.';
    if (payment === 'meal_card_on_delivery' && !mealBrand) e.mealCardBrand = 'Markayı seçin.';
    // Türkçe yazım: "1.000" bin liradır (parseTlToKurus)
    const changeKurus = payment === 'cash_on_delivery' && changeFor.trim() ? parseTlToKurus(changeFor) : undefined;
    if (changeKurus === null) e.changeFor = 'Tutarı rakamla yazın (ör. 1.000 ya da 250,50).';
    else if (changeKurus !== undefined && changeKurus > MAX_KURUS) e.changeFor = 'Tutar çok yüksek. Rakamı kontrol edin.';
    setErrors(e);
    setFormError(null);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      // Fiş penceresi bu tıklama içinde, istekten önce açılır; kayıt başarısızsa kapanır
      const kinds = acceptNow && autoPrint ? autoPrintKinds(active?.branch.receipt, fulfillment) : [];
      const send = () =>
        apiFetch<OrderCardResponse>('/panel/orders/manual', {
          method: 'POST',
          body: {
            items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, optionIds: l.optionIds })),
            fulfillmentType: fulfillment,
            ...(fulfillment === 'delivery' ? { ...place, addressLine: addressLine.trim(), directions: directions.trim() || undefined } : {}),
            ...(outOfZone && override && overrideKurus != null ? { outOfZoneFeeKurus: overrideKurus } : {}),
            customerName: name.trim(),
            customerPhone: phone,
            paymentMethod: payment,
            ...(payment === 'meal_card_on_delivery' ? { mealCardBrand: mealBrand } : {}),
            ...(changeKurus ? { changeForKurus: changeKurus } : {}),
            note: note.trim() || undefined,
            acceptNow,
            ...(acceptNow ? { etaMinutes: eta ?? suggestedEta } : {}),
            notifyWhatsapp: notifyWa && !landline,
            idempotencyKey: idem.current,
          },
        });
      const res = await createWithAutoPrint(send, idem.current, kinds);
      toast.success(`#${res.order.number} kaydedildi${acceptNow ? ' ve onaylandı' : ''}.`);
      router.push('/panel');
    } catch (err) {
      if (isApiError(err) && err.status >= 400 && err.status < 500) idem.current = newIdempotencyKey();
      setErrors(fieldErrorsOf(err));
      const problems = isApiError(err) ? ((err.details as { problems?: { message: string }[] })?.problems ?? []) : [];
      setFormError(problems.length ? problems.map((p) => p.message).join(' ') : errorMessage(err, 'Sipariş kaydedilemedi.'));
    } finally {
      setSaving(false);
    }
  };

  if (menu.isPending) return <Spinner label="Menü yükleniyor" />;
  if (menu.isError || !m) return <Alert variant="danger">{errorMessage(menu.error, 'Menü yüklenemedi.')}</Alert>;

  return (
    <div className="flex flex-col gap-4 pb-8">
      <PageHeader title="Telefon siparişi" description="Telefonla gelen siparişi kaydedin. Toplamı sistem hesaplar." />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] [&>*]:min-w-0">
        <div className="flex min-w-0 flex-col gap-4">
          {/* 1 Müşteri — arama, klavye gezinmesi ve ayrıntı yüklemesi CustomerPicker'da (04 §4.13) */}
          <CustomerPicker
            phone={phone}
            name={name}
            onPhoneChange={(v) => {
              dropAutofill({ phone: v });
              setCustomerId(null);
            }}
            onNameChange={(v) => {
              setField({ name: v });
              setCustomerId(null);
            }}
            selectedId={customerId}
            onSelect={(id) => {
              dropAutofill();
              setCustomerId(id);
            }}
            onFill={fillFromCustomer}
            onAddSame={addSame}
            phoneError={errors.customerPhone}
            nameError={errors.customerName}
          />

          {/* 2 Ürünler */}
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
            <h2 className="text-base font-bold">2 · Ürünler</h2>
            <Field label="Ürün ara" hideLabel>
              <div className="relative">
                <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2 text-fg-muted" />
                <Input className="ps-10" placeholder="Ürün ara (lahmacun, pide…)" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </Field>
            {!search ? (
              <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Kategoriler">
                <Button size="sm" variant={category === '' ? 'primary' : 'secondary'} onClick={() => setCategory('')}>
                  Tümü
                </Button>
                {m.categories.map((c) => (
                  <Button key={c.id} size="sm" variant={category === c.id ? 'primary' : 'secondary'} onClick={() => setCategory(c.id)}>
                    {c.name}
                  </Button>
                ))}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {products.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={p.soldOut}
                  onClick={() => pickProduct(p)}
                  className="flex min-h-hit-primary flex-col items-start justify-center rounded-md border border-border bg-surface px-3 py-2 text-start disabled:opacity-50"
                >
                  <span className="font-semibold leading-tight">{p.name}</span>
                  <span className="text-sm text-fg-muted">{p.soldOut ? 'Tükendi' : formatMoney(p.priceKurus)}</span>
                </button>
              ))}
            </div>
            {products.length === 0 ? <EmptyState title="Ürün bulunamadı" /> : null}
          </section>

          {/* 3 Teslimat */}
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
            <h2 className="text-base font-bold">3 · Teslimat</h2>
            <RadioGroup
              legend="Teslim türü"
              hideLegend
              variant="chips"
              value={fulfillment}
              onValueChange={(v) => setFulfillment(v)}
              options={[
                { value: 'delivery', label: 'Paket', disabled: !m.branch.acceptsDelivery },
                { value: 'pickup', label: 'Gel-al', disabled: !m.branch.acceptsPickup },
              ]}
            />
            {fulfillment === 'delivery' ? (
              <>
                {m.zones.length ? (
                  <Field label="Mahalle ya da bölge" required error={errors.area}>
                    <Select value={area} placeholder="Seçin" onChange={(e) => setField({ area: e.target.value })} options={areaOptions(m.zones)} />
                  </Field>
                ) : null}
                {area && !area.startsWith('n:') ? (
                  <Field label="Mahalle adı">
                    <Input maxLength={80} value={neighborhood} onChange={(e) => setField({ neighborhood: e.target.value })} />
                  </Field>
                ) : null}
                <Field label="Adres" required error={errors.addressLine}>
                  <Textarea rows={2} value={addressLine} onChange={(e) => setField({ addressLine: e.target.value })} />
                </Field>
                <Field label="Adres tarifi">
                  <Input value={directions} onChange={(e) => setField({ directions: e.target.value })} />
                </Field>
                {placeQuote?.zone ? (
                  <p className="text-sm font-semibold text-status-ready-fg">
                    Bölge: {placeQuote.zone.name} · {formatMoney(placeQuote.zone.feeKurus)} · Min. {formatMoney(placeQuote.zone.minOrderKurus)}
                  </p>
                ) : null}
                {outOfZone ? (
                  <Alert variant="warning" title="Bu adres teslimat bölgesi dışında">
                    <Checkbox label="Yine de kaydet (özel ücret)" checked={override} onChange={(e) => setOverride(e.target.checked)} error={errors.override} />
                    {override ? (
                      <Field label="Özel teslimat ücreti (TL)" hint="Boş bırakırsanız ücretsiz kaydedilir." error={errors.outOfZoneFeeKurus}>
                        <Input
                          inputMode="decimal"
                          value={overrideFee}
                          onChange={(e) => setOverrideFee(e.target.value.replace(/[^\d,.]/g, ''))}
                          aria-invalid={outOfZoneFeeError(overrideResult) ? true : undefined}
                        />
                      </Field>
                    ) : null}
                    <p className="mt-1 text-xs">İstisna denetim kaydına yazılır.</p>
                  </Alert>
                ) : null}
              </>
            ) : null}
          </section>

          {/* 4 Ödeme ve not */}
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
            <h2 className="text-base font-bold">4 · Ödeme</h2>
            <RadioGroup
              legend="Ödeme yöntemi"
              hideLegend
              variant="chips"
              value={payment}
              onValueChange={(v) => setPayment(v)}
              error={errors.paymentMethod}
              options={payOptions.map((p) => ({ value: p, label: paymentMethodLabel(p, fulfillment) }))}
            />
            {payment === 'meal_card_on_delivery' ? (
              <Field label="Yemek kartı markası" error={errors.mealCardBrand}>
                <Select
                  value={mealBrand}
                  placeholder="Marka seçin"
                  onChange={(e) => setMealBrand(e.target.value)}
                  options={m.branch.mealCardBrands.map((b) => ({ value: b, label: MEAL_CARD_BRAND_LABELS[b as MealCardBrand] ?? b }))}
                />
              </Field>
            ) : null}
            {payment === 'cash_on_delivery' ? (
              <Field label="Kaç TL ile ödeyecek? (isteğe bağlı)" error={errors.changeFor}>
                <Input inputMode="decimal" value={changeFor} onChange={(e) => setChangeFor(e.target.value)} />
              </Field>
            ) : null}
            <Field label="Sipariş notu" hint={`${note.length}/140`}>
              <Textarea rows={2} maxLength={140} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </section>
        </div>

        {/* Sepet ve kaydet */}
        <aside className="flex flex-col gap-3 self-start rounded-lg border border-border bg-surface-raised p-4 lg:sticky lg:top-24">
          <h2 className="text-base font-bold">Sipariş</h2>
          {errors.items ? <Alert variant="warning">{errors.items}</Alert> : null}
          {lines.length === 0 ? <p className="text-sm text-fg-muted">Henüz ürün eklenmedi.</p> : null}
          <ul className="flex flex-col gap-2">
            {lines.map((l) => (
              <li key={l.key} className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{l.name}</span>
                  {l.optionLabels.length ? <span className="block text-sm text-fg-muted">{l.optionLabels.join(', ')}</span> : null}
                </span>
                <IconButton label="Azalt" size="sm" icon={l.quantity > 1 ? <Minus /> : <Trash2 />} onClick={() => setLines((ls) => ls.flatMap((x) => (x.key === l.key ? (x.quantity > 1 ? [{ ...x, quantity: x.quantity - 1 }] : []) : [x])))} />
                <span className="w-6 text-center font-bold tabular-nums">{l.quantity}</span>
                <IconButton label="Artır" size="sm" icon={<Plus />} onClick={() => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, quantity: Math.min(50, x.quantity + 1) } : x)))} />
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-2 text-base">
            <dt className="text-fg-muted">Ara toplam</dt>
            <dd className="text-end tabular-nums">{formatMoney(quote?.subtotalKurus ?? 0)}</dd>
            {fulfillment === 'delivery' ? (
              <>
                <dt className="text-fg-muted">Teslimat</dt>
                <dd className="text-end tabular-nums">{deliveryPreviewKurus == null ? '—' : formatMoney(deliveryPreviewKurus)}</dd>
              </>
            ) : null}
            <dt className="font-bold">Toplam (önizleme)</dt>
            <dd className="text-end font-bold tabular-nums">{previewTotal == null ? '—' : formatMoney(previewTotal)}</dd>
          </dl>
          {quote?.problems.filter((p) => p.code !== 'out_of_delivery_area').map((p, i) => (
            <p key={i} className="text-sm text-warning">
              {p.message}
            </p>
          ))}
          <Switch checked={acceptNow} onCheckedChange={setAcceptNow} label="Onaylı olarak kaydet" description="Sipariş doğrudan hazırlığa düşer, alarm çalmaz." />
          {acceptNow ? (
            <RadioGroup
              legend="Hazırlık süresi"
              variant="chips"
              value={String(eta ?? suggestedEta)}
              onValueChange={(v) => setEta(Number(v))}
              options={[...new Set([suggestedEta, ...ETA_CHIPS])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} dk` }))}
            />
          ) : null}
          <Checkbox
            label="Müşteri WhatsApp'tan bilgilendirilmeyi kabul etti"
            description={landline ? 'Sabit hatta WhatsApp mesajı gitmez.' : 'Sorun: "Siparişinizin durumunu WhatsApp\'tan bildirelim mi?"'}
            disabled={landline}
            checked={notifyWa && !landline}
            onChange={(e) => setNotifyWa(e.target.checked)}
          />
          {formError ? <Alert variant="danger">{formError}</Alert> : null}
          {/*
            Tutar hesaplanamıyorsa (bölge seçilmedi ya da bölge dışı ücreti geçersiz) düğmede UYDURMA bir toplam yazmayız. Düğme pasif de
            değil: basınca ücret alanı hatasını gösterir ve sipariş oluşmaz — kasiyer çıkışsız kalmaz (B11 ilkesi).
          */}
          <Button size="xl" block onClick={save} loading={saving}>
            Siparişi kaydet{previewTotal == null ? '' : ` · ${formatMoney(previewTotal)}`}
          </Button>
        </aside>
      </div>

      <OptionSheet
        product={picking}
        onClose={() => setPicking(null)}
        onAdd={(p, ids, labels, unit) => {
          addLine(p, ids, labels, unit);
          setPicking(null);
        }}
      />
    </div>
  );
}

function OptionSheet({ product: current, onClose, onAdd }: { product: Product | null; onClose: () => void; onAdd: (p: Product, ids: string[], labels: string[], unit: number) => void }) {
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const [last, setLast] = useState<Product | null>(current);
  if (current && current !== last) setLast(current);
  const product = current ?? last;
  useEffect(() => setSel({}), [current?.id]);
  const groups = product?.optionGroups ?? [];
  const errors = groups.filter((g) => (sel[g.id]?.length ?? 0) < g.minSelect);
  const chosen = groups.flatMap((g) => g.options.filter((o) => sel[g.id]?.includes(o.id)));
  const unit = (product?.priceKurus ?? 0) + chosen.reduce((n, o) => n + o.priceDeltaKurus, 0);
  return (
    <Sheet
      open={Boolean(current)}
      onOpenChange={(o) => !o && onClose()}
      title={product?.name ?? 'Ürün'}
      footer={
        <Button size="lg" block disabled={!product || errors.length > 0} onClick={() => product && onAdd(product, chosen.map((o) => o.id), chosen.map((o) => o.name), unit)}>
          Ekle · {formatMoney(unit)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {groups.map((g) => {
          const single = g.maxSelect === 1;
          const current = sel[g.id] ?? [];
          return (
            <fieldset key={g.id} className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">
                {g.name} {g.minSelect > 0 ? <span className="text-destructive">(zorunlu)</span> : null}
                {g.maxSelect && g.maxSelect > 1 ? <span className="text-fg-muted"> · en çok {g.maxSelect}</span> : null}
              </legend>
              <div className="flex flex-wrap gap-2">
                {g.options.map((o) => {
                  const on = current.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setSel((s) => {
                          const cur = s[g.id] ?? [];
                          if (single) return { ...s, [g.id]: on ? [] : [o.id] };
                          if (on) return { ...s, [g.id]: cur.filter((x) => x !== o.id) };
                          if (g.maxSelect != null && cur.length >= g.maxSelect) return s;
                          return { ...s, [g.id]: [...cur, o.id] };
                        })
                      }
                      className={cn('min-h-hit rounded-full border px-3 text-sm font-semibold', on ? 'border-primary bg-accent' : 'border-border')}
                    >
                      {o.name}
                      {o.priceDeltaKurus ? ` +${formatMoney(o.priceDeltaKurus)}` : ''}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
      </div>
    </Sheet>
  );
}
