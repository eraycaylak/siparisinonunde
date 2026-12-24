'use client';

// Checkout (S-04/S-05, 03 §4.4): tek kaydırılan sayfa — teslimat, iletişim, ödeme, özet + ön bilgilendirme onayı,
// "Siparişi onayla · N TL" ve altında ödeme yükümlülüğü/cayma istisnası metni. Tutarı sunucu hesaplar (POST /quote).
// Gönderim idempotency anahtarıyla; ağ kopmasında aynı anahtarla tekrar denenir (03 K13, K23).
//
// TUTAR BAĞI (denetim B11): ekranda gösterilen toplam YALNIZ taze bir sunucu quote'undan gelir — yerel sepet
// ara toplamına düşme (teslimat ücretsiz görünmesi) KALDIRILDI. Girdi değişince quote bayatlar, tutar "—" olur ve
// onay butonu pasifleşir. Gönderimde ekranda görülen toplam `expectedTotalKurus` ile yollanır; sunucu kendi
// hesabıyla karşılaştırır ve tutmazsa 409 `cart_changed` döner (yeni tutar gösterilir, onay yeniden istenir).

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Bike, CircleAlert, FileText, MapPin, MessageCircle, Phone, RotateCcw, ShoppingBag, Store } from 'lucide-react';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import type { CreateOrderResponse, QuoteResponse } from '@siparis/core/contracts/store';
import { MEAL_CARD_BRAND_LABELS, paymentMethodLabel, type MealCardBrand, type PaymentMethod } from '@siparis/core/enums';
import { allNeighborhoods } from '@siparis/core/zones';
import { MAX_KURUS } from '@siparis/core/money';
import { etaRange } from '@siparis/core/pricing';
import { Alert, Button, Checkbox, Dialog, EmptyState, Field, Input, RadioGroup, Select, Spinner, Textarea } from '@/components/ui';
import { ApiError, apiFetch, errorMessage, fieldErrorsOf, isApiError } from '@/lib/api';
import { toast } from 'sonner';
import { useCart } from '@/lib/cart';
import { cn } from '@/lib/cn';
import { formatMoney, formatPhone, parseTlToKurus } from '@/lib/format';
import { storefrontHref } from '@/lib/storefront-url';
import { brandButtonClass } from '@/components/storefront/brand';
import { STORE_LEGAL_IS_DRAFT, WITHDRAWAL_EXCEPTION_TEXT, storeLegalHref } from '@/components/storefront/legal/store-legal';
import { orderingStatus } from '@/components/storefront/format';
import { lineStatus, productIndex } from '@/components/storefront/menu-logic';
import { useBackToClose } from '@/components/storefront/use-back-to-close';
import { useStore } from '@/components/storefront/use-store';
import { FORGOTTEN_TEXT, useStoreSession } from '@/components/storefront/use-store-session';
import { DeviceMemoryNotice } from '@/components/storefront/customer-context';
import { checkoutDraft, clearCheckoutDraft, saveCheckoutDraft } from './draft';
import { checkoutIdempotencyKey, clearCheckoutIdempotencyKey, rejectsAttempt } from './idempotency';
import { VerificationScreen } from './verification-screen';

/** 03 §4.4 kilitli metin. */
const REMEMBER_DEVICE_TEXT = 'Adımı, telefonumu ve adresimi bu cihazda sonraki siparişlerim için hatırla.';
const OBLIGATION_TEXT = `"Siparişi onayla"ya bastığınızda siparişiniz kesinleşir ve ödeme yükümlülüğü doğar. ${WITHDRAWAL_EXCEPTION_TEXT}`;

type Fulfillment = 'delivery' | 'pickup';
type QuoteProblem = QuoteResponse['problems'][number];

/** Ürünü sepetten çıkarınca çözülen sorunlar: satırın yanında [Sepetten çıkar] gösterilir (MK-06). */
const REMOVABLE_PROBLEMS = new Set(['item_unavailable', 'product_not_found', 'restricted_item', 'option_unavailable', 'option_not_found', 'option_rule_violation', 'duplicate_option']);

/** Asılı kalan istek kesilir: müşteri "gönderiliyor" ekranında kilitlenmez. Aynı anahtarla yinelenir, ikinci sipariş doğmaz. */
const ORDER_TIMEOUT_MS = 15_000;
const QUOTE_TIMEOUT_MS = 10_000;
const SLOW_AFTER_MS = 5_000;
/** Vitrin yanıtı 15 sn önbellekten gelebilir: "açık" bilgisi ancak bundan sonra kapanış hatasını siler. */
const STORE_CACHE_MS = 16_000;

/**
 * Onay düğmesinin üstündeki hata ve ne zaman kalkacağı: `closed` dükkan yeniden açılınca, `cart` sepet, teslim türü ya da
 * bölge değişince (müşteriden yeni tutarı onaylaması istendiği için tutar tazelenince DEĞİL), `form` formda herhangi bir
 * şey değişince. `problems` = `cart` gibi; ayrıca taze tutar sorunsuz gelince (ürün yeniden satışta).
 */
type FormError = { text: string; clears: 'closed' | 'cart' | 'problems' | 'form'; at: number };

function paymentOptions(store: StorefrontView, f: Fulfillment): PaymentMethod[] {
  const list = store.branch.paymentMethods.filter((m) => m !== 'online_card' && m !== 'pay_at_counter');
  return f === 'pickup' ? ['pay_at_counter', ...list] : list;
}

const PAYMENT_HINTS: Partial<Record<PaymentMethod, string>> = {
  card_on_delivery: 'Kurye POS cihazı getirecek.',
  meal_card_on_delivery: 'Kurye doğru cihazı getirsin diye markayı soruyoruz.',
  pay_at_counter: 'Siparişinizi alırken kasada ödersiniz.',
};
/** Gel-al'da kurye yoktur: kurye ipuçları yalnız pakette yazılır (03 §6). */
const paymentHint = (m: PaymentMethod, f: Fulfillment): string | undefined => (f === 'pickup' && m !== 'pay_at_counter' ? undefined : PAYMENT_HINTS[m]);

/** Toplamın üstündeki yuvarlak tutarlar (03 §6: "Tam para · 500 · 1.000 · Diğer"). */
function changeChips(totalKurus: number): number[] {
  const tl = totalKurus / 100;
  const out = new Set<number>();
  for (const step of [50, 100, 200, 500, 1000]) {
    const v = Math.ceil((tl + 0.001) / step) * step;
    if (v > tl) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 3);
}

export function CheckoutPage({ slug, store: initialStore }: { slug: string; store: StorefrontView }) {
  // Sayfa açıkken işletme açılıp kapanabilir: durum, bölge ve ödeme yöntemleri canlı veriden okunur (MK-14)
  const storeQuery = useStore(slug, initialStore);
  const store = storeQuery.data ?? initialStore;
  const router = useRouter();
  const cart = useCart(slug);
  const session = useStoreSession(slug);
  const zones = store.zones;
  const neighborhoods = useMemo(() => allNeighborhoods(zones.map((z) => ({ ...z, isActive: true }))), [zones]);
  const otherZones = zones.filter((z) => z.kind !== 'neighborhoods');
  const canDeliver = store.branch.acceptsDelivery && zones.length > 0;
  const canPickup = store.branch.acceptsPickup;

  // Menüye dönüp gelen müşterinin yazdıkları (yalnız bellekte; yenilenen sayfada boştur)
  const [draft] = useState(() => checkoutDraft(slug));
  const [fulfillment, setFulfillment] = useState<Fulfillment>(draft?.fulfillment ?? (canDeliver ? 'delivery' : 'pickup'));
  const [neighborhood, setNeighborhood] = useState(draft?.neighborhood ?? '');
  const [zoneId, setZoneId] = useState(draft?.zoneId ?? '');
  const [addressLine, setAddressLine] = useState(draft?.addressLine ?? '');
  const [directions, setDirections] = useState(draft?.directions ?? '');
  const [name, setName] = useState(draft?.name ?? '');
  const [phone, setPhone] = useState(draft?.phone ?? '');
  const [payment, setPayment] = useState<PaymentMethod | null>(draft?.payment ?? null);
  const [mealBrand, setMealBrand] = useState(draft?.mealBrand ?? '');
  const [changeFor, setChangeFor] = useState<'exact' | number | 'other' | null>(draft?.changeFor ?? null);
  const [changeOther, setChangeOther] = useState(draft?.changeOther ?? '');
  const [cutlery, setCutlery] = useState(draft?.cutlery ?? false);
  const [note, setNote] = useState(draft?.note ?? '');
  const [accept, setAccept] = useState(false);
  // "Bu cihazda hatırla" (03 §4.4): yalnız Akış B'de, varsayılan işaretsiz (opt-in)
  const [remember, setRemember] = useState(draft?.remember ?? false);
  const [preInfoOpen, setPreInfoOpen] = useState(false);
  useBackToClose(preInfoOpen, () => setPreInfoOpen(false));
  useEffect(() => {
    saveCheckoutDraft(slug, { fulfillment, neighborhood, zoneId, addressLine, directions, name, phone, payment, mealBrand, changeFor, changeOther, cutlery, note, remember });
  }, [slug, fulfillment, neighborhood, zoneId, addressLine, directions, name, phone, payment, mealBrand, changeFor, changeOther, cutlery, note, remember]);

  // Quote, hangi girdiler için alındıysa o anahtarla saklanır: girdi değişir değişmez `quote` null olur, yani
  // 400 ms'lik gecikme penceresinde bayat tutar ne ekranda görünür ne de onaya gider (denetim B11/H12).
  const [quoted, setQuoted] = useState<{ key: string; data: QuoteResponse } | null>(null);
  const [quoteNonce, setQuoteNonce] = useState(0);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitNote, setSubmitNote] = useState<string | null>(null);
  const [formError, setFormErrorState] = useState<FormError | null>(null);
  const setFormError = (text: string | null, clears: FormError['clears'] = 'form') => setFormErrorState(text === null ? null : { text, clears, at: Date.now() });
  /** Gönderim uzadı: müşteri sayfayı kapatmasın (aynı anahtarla yinelenir). */
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!submitting) return setSlow(false);
    const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [submitting]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /** Sunucudan gelen alan hataları: o an gönderilen değer. Alan değişince hata düşer. */
  const serverErrors = useRef<Record<string, string | undefined>>({});
  const [forgetting, setForgetting] = useState(false);
  const [result, setResult] = useState<{ res: CreateOrderResponse; token: string } | null>(null);
  /** Aynı anahtarla daha önce oluşmuş sipariş (409 order_already_created): yanıtı kaybolan ilk gönderim. */
  const [previous, setPrevious] = useState<{ number: number; trackingUrl: string } | null>(null);

  const items = cart.toItems();
  const itemsKey = JSON.stringify(items);
  /** Quote'un bağlı olduğu girdiler: sepet, teslim türü ve adres. Değişirse eldeki quote geçersizdir. */
  const quoteKey = useMemo(
    () => JSON.stringify([itemsKey, fulfillment, fulfillment === 'delivery' ? neighborhood : '', fulfillment === 'delivery' ? zoneId : '']),
    [itemsKey, fulfillment, neighborhood, zoneId],
  );
  const quote = quoted?.key === quoteKey ? quoted.data : null;
  const flowA = session.status === 'ready' && session.data?.linkStatus === 'active';
  const prefill = session.status === 'ready' ? (session.data.prefill ?? null) : null;
  // Akış A: telefon boş bırakılabilir, sunucu WhatsApp bağlantısındaki numarayı kullanır (03 §4.4)
  const phoneOptional = flowA && Boolean(prefill?.phoneKnown);

  // Tekrar gelen müşteri (03 §4.4 "tüm bölümler dolu"): oturum ön dolumu boş alanlara bir kez yazılır
  const seeded = useRef<{ name: string; phone: string; neighborhood: string; addressLine: string; directions: string } | null>(null);
  useEffect(() => {
    if (!prefill || seeded.current) return;
    const a = prefill.address;
    const values = {
      name: prefill.name ?? '',
      phone: prefill.phone ? formatPhone(prefill.phone) : '',
      neighborhood: a?.neighborhood && neighborhoods.includes(a.neighborhood) ? a.neighborhood : '',
      addressLine: a?.addressLine ?? '',
      directions: a?.directions ?? '',
    };
    seeded.current = values;
    if (values.name) setName((v) => v || values.name);
    if (values.phone) setPhone((v) => v || values.phone);
    if (values.neighborhood) setNeighborhood((v) => v || values.neighborhood);
    if (values.addressLine) setAddressLine((v) => v || values.addressLine);
    if (values.directions) setDirections((v) => v || values.directions);
  }, [prefill, neighborhoods]);

  const deviceKnown = prefill?.source === 'device';
  /** "Ben değilim" / "Bu cihazı unut": oturum silinir, ön dolumdan gelip değiştirilmemiş alanlar boşaltılır. */
  const forgetCustomer = async () => {
    setForgetting(true);
    try {
      await session.forget();
    } catch (e) {
      // Çerez duruyor: alanları boşaltıp silinmiş gibi göstermeyiz
      toast.error(errorMessage(e, 'Silinemedi. Tekrar deneyin.'));
      return;
    } finally {
      setForgetting(false);
    }
    const sv = seeded.current;
    if (sv) {
      setName((v) => (v === sv.name ? '' : v));
      setPhone((v) => (v === sv.phone ? '' : v));
      setNeighborhood((v) => (v === sv.neighborhood ? '' : v));
      setAddressLine((v) => (v === sv.addressLine ? '' : v));
      setDirections((v) => (v === sv.directions ? '' : v));
    }
    if (deviceKnown) toast.success(FORGOTTEN_TEXT);
  };
  const status = orderingStatus(store);
  const orderingOpen = status.acceptsOrders;
  const businessPhone = store.branch.phone ?? store.tenant.phone;

  // Sayfa açıkken kapanan teslim türü ya da kalkan bölge: seçim geçerli olana döner, yazılan adres durur
  useEffect(() => {
    if (fulfillment === 'delivery' && !canDeliver && canPickup) setFulfillment('pickup');
    else if (fulfillment === 'pickup' && !canPickup && canDeliver) setFulfillment('delivery');
  }, [fulfillment, canDeliver, canPickup]);
  useEffect(() => {
    if (neighborhood && !neighborhoods.includes(neighborhood)) setNeighborhood('');
    if (zoneId && !zones.some((z) => z.id === zoneId)) setZoneId('');
  }, [neighborhood, neighborhoods, zoneId, zones]);

  // Canlı fiyat: sepet, teslim türü ve adres değişince (400 ms gecikmeli)
  useEffect(() => {
    if (!items.length) {
      setQuoted(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setQuoting(true);
      setQuoteError(null);
      try {
        const q = await apiFetch<QuoteResponse>(`/store/${encodeURIComponent(slug)}/quote`, {
          method: 'POST',
          signal: ctrl.signal,
          timeoutMs: QUOTE_TIMEOUT_MS,
          body: {
            items,
            fulfillmentType: fulfillment,
            ...(fulfillment === 'delivery' && neighborhood ? { neighborhood } : {}),
            ...(fulfillment === 'delivery' && zoneId ? { zoneId } : {}),
          },
        });
        setQuoted({ key: quoteKey, data: q });
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return;
        setQuoteError(errorMessage(e, 'Tutar hesaplanamadı.'));
      } finally {
        setQuoting(false);
      }
    }, 400);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, fulfillment, neighborhood, zoneId, slug, quoteNonce]);

  // Teslim türü değişince uygun olmayan ödeme yöntemini sıfırla
  useEffect(() => {
    if (payment && !paymentOptions(store, fulfillment).includes(payment)) setPayment(null);
  }, [fulfillment, payment, store]);

  // Toplam YALNIZ sunucunun taze quote'undan; yoksa null ("—" gösterilir, onay butonu pasif) — denetim B11.
  const total = quote?.totalKurus ?? null;
  const deliveryProblems = (quote?.problems ?? []).filter((p) => p.code === 'out_of_delivery_area');
  const blocking = (quote?.problems ?? []).filter((p) => !(p.code === 'out_of_delivery_area' && fulfillment === 'delivery' && !neighborhood && !zoneId));
  /** Onay yalnız taze, sorunsuz ve sunucudan gelmiş bir tutar varken mümkün (denetim B11/H12). */
  const canConfirm = orderingOpen && !submitting && !quoting && total !== null && blocking.length === 0;
  const cartProblems = blocking.filter((p) => p.code !== 'out_of_delivery_area');
  /** Sorunlu ürünün sepetteki satırları: önce yalnız satışta olmayanlar (aynı ürünün geçerli satırı durur). */
  const problemLines = (p: QuoteProblem) => {
    if (!p.productId || !REMOVABLE_PROBLEMS.has(p.code)) return [];
    const byId = productIndex(store);
    const lines = cart.lines.filter((l) => l.productId === p.productId);
    const bad = lines.filter((l) => !lineStatus(l, byId).available);
    return bad.length ? bad : lines;
  };
  const removeProblem = (p: QuoteProblem) => {
    const lines = problemLines(p);
    for (const l of lines) cart.remove(l.key);
    setFormError(null);
    toast('Ürün sepetten çıkarıldı', {
      description: lines[0]?.name,
      duration: 5000,
      action: { label: 'Geri al', onClick: () => lines.forEach(({ key: _key, ...rest }) => cart.add(rest)) },
    });
  };
  const zoneMatched = fulfillment === 'delivery' && quote?.zone;
  const eta = zoneMatched
    ? etaRange({ zoneEtaMinutes: quote!.zone!.etaMinutes, prepMinutes: store.branch.prepMinutes, busyExtraMinutes: store.branch.busyExtraMinutes ?? 0 })
    : etaRange({ prepMinutes: store.branch.prepMinutes, busyExtraMinutes: store.branch.busyExtraMinutes ?? 0 });

  const changeForKurus =
    payment !== 'cash_on_delivery' || changeFor === null || changeFor === 'exact'
      ? undefined
      : changeFor === 'other'
        ? (parseTlToKurus(changeOther) ?? undefined)
        : changeFor * 100;

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (fulfillment === 'delivery') {
      if (!neighborhood && !zoneId) e.neighborhood = 'Mahallenizi seçin.';
      if (addressLine.trim().length < 5) e.addressLine = 'Sokak, bina no ve daire bilgisini yazın.';
    }
    if (name.trim().length < 2) e.customerName = 'Adınızı yazın.';
    const phoneDigits = phone.replace(/\D/g, '').length;
    if (!(phoneOptional && phoneDigits === 0) && phoneDigits < 10) e.customerPhone = 'Telefon numarası 10 haneli olmalı (5xx xxx xx xx).';
    if (!payment) e.paymentMethod = 'Ödeme yöntemini seçin.';
    if (payment === 'meal_card_on_delivery' && !mealBrand) e.mealCardBrand = 'Yemek kartı markasını seçin.';
    if (payment === 'cash_on_delivery' && changeFor === 'other') {
      if (!changeForKurus) e.changeForKurus = 'Tutarı rakamla yazın (ör. 1.000 ya da 250,50).';
      else if (changeForKurus > MAX_KURUS) e.changeForKurus = 'Tutar çok yüksek. Rakamı kontrol edin.';
      else if (total !== null && changeForKurus < total) e.changeForKurus = 'Tutar sipariş toplamından az olamaz.';
    }
    if (!accept) e.acceptPreInfo = 'Ön bilgilendirmeyi onaylayın.';
    return e;
  };

  /** Hatanın bağlı olduğu değerler (anahtarlar `validate` ve sunucunun alan adlarıyla aynı). */
  const fieldValues: Record<string, string> = {
    neighborhood: JSON.stringify([fulfillment, neighborhood, zoneId]),
    zoneId: JSON.stringify([fulfillment, neighborhood, zoneId]),
    addressLine: JSON.stringify([fulfillment, addressLine]),
    directions,
    customerName: name,
    customerPhone: phone,
    paymentMethod: JSON.stringify([fulfillment, payment]),
    mealCardBrand: JSON.stringify([payment, mealBrand]),
    changeForKurus: JSON.stringify([payment, changeFor, changeOther]),
    acceptPreInfo: String(accept),
    note,
  };
  const valuesKey = JSON.stringify([fieldValues, total, phoneOptional]);
  // Düzeltilen alanın uyarısı kalkar; yeni uyarı yalnız gönderimde eklenir
  useEffect(() => {
    setFieldErrors((prev) => {
      const still = validate();
      const left = Object.entries(prev).filter(([k]) => (k in serverErrors.current ? serverErrors.current[k] === fieldValues[k] : k in still));
      return left.length === Object.keys(prev).length ? prev : Object.fromEntries(left);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valuesKey]);
  const clearFormError = (...kinds: FormError['clears'][]) => setFormErrorState((e) => (e && kinds.includes(e.clears) ? null : e));
  const formKey = JSON.stringify([fieldValues, quoteKey]);
  useEffect(() => clearFormError('form'), [formKey]);
  useEffect(() => clearFormError('cart', 'problems'), [quoteKey]);
  const cartSettled = quote !== null && !quoting && blocking.length === 0;
  useEffect(() => {
    if (cartSettled) clearFormError('problems');
  }, [cartSettled]);
  // Kapanış hatası: kapalı görülüp yeniden açılınca ya da önbellek süresinden sonra gelen yanıt "açık" deyince kalkar
  const wasOpen = useRef(orderingOpen);
  useEffect(() => {
    const reopened = orderingOpen && !wasOpen.current;
    wasOpen.current = orderingOpen;
    if (!orderingOpen) return;
    setFormErrorState((e) => (e?.clears === 'closed' && (reopened || storeQuery.dataUpdatedAt - e.at > STORE_CACHE_MS) ? null : e));
  }, [orderingOpen, storeQuery.dataUpdatedAt]);

  const submit = async () => {
    // Tutar bağı (denetim B11): sunucudan gelmiş TAZE bir toplam olmadan onay gönderilmez. Buton zaten pasiftir;
    // bu, klavye/otomasyon yoluyla gelen ikinci bir kapıdır.
    if (total === null) {
      setFormError(quoteError ?? 'Sipariş tutarı hesaplanıyor. Tutar göründüğünde onaylayın.');
      return;
    }
    const errs = validate();
    serverErrors.current = {};
    setFieldErrors(errs);
    setFormError(null);
    setPrevious(null);
    if (Object.keys(errs).length) {
      const firstKey = Object.keys(errs)[0];
      document.querySelector<HTMLElement>(`[data-field="${firstKey}"] input, [data-field="${firstKey}"] select, [data-field="${firstKey}"] textarea`)?.focus();
      return;
    }
    setSubmitting(true);
    const body = {
      items,
      fulfillmentType: fulfillment,
      ...(fulfillment === 'delivery' && neighborhood ? { neighborhood } : {}),
      ...(fulfillment === 'delivery' && zoneId ? { zoneId } : {}),
      customerName: name.trim(),
      ...(phone.trim() ? { customerPhone: phone.trim() } : {}),
      ...(fulfillment === 'delivery' ? { addressLine: addressLine.trim(), ...(directions.trim() ? { directions: directions.trim() } : {}) } : {}),
      paymentMethod: payment,
      ...(payment === 'meal_card_on_delivery' ? { mealCardBrand: mealBrand } : {}),
      ...(changeForKurus ? { changeForKurus } : {}),
      wantsCutlery: cutlery,
      ...(note.trim() ? { note: note.trim() } : {}),
      acceptPreInfo: true,
      // Ekranda gösterilen toplam: sunucu kendi hesabıyla karşılaştırır, tutmazsa 409 cart_changed (denetim B11)
      expectedTotalKurus: total,
      idempotencyKey: checkoutIdempotencyKey(slug),
      ...(!flowA && remember ? { rememberDevice: true } : {}),
    };
    try {
      let res: CreateOrderResponse | null = null;
      for (let attempt = 0; attempt < 4 && !res; attempt++) {
        try {
          res = await apiFetch<CreateOrderResponse>(`/store/${encodeURIComponent(slug)}/orders`, { method: 'POST', body, timeoutMs: ORDER_TIMEOUT_MS });
        } catch (e) {
          if (isApiError(e) && e.status === 0 && attempt < 3) {
            setSubmitNote('Bağlantı koptu, tekrar deneniyor…');
            await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
            continue;
          }
          throw e;
        }
      }
      setSubmitNote(null);
      if (!res) throw new ApiError(0, 'network_error', 'Sunucuya ulaşılamadı.');
      const token = new URL(res.trackingUrl, window.location.origin).pathname.split('/t/')[1] ?? '';
      clearCheckoutIdempotencyKey(slug);
      clearCheckoutDraft(slug);
      cart.clear();
      if (res.status === 'awaiting_customer') {
        setResult({ res, token });
        window.scrollTo({ top: 0 });
      } else {
        router.push(`/t/${token}`);
      }
    } catch (e) {
      setSubmitNote(null);
      if (isApiError(e)) {
        if (rejectsAttempt(e.status, e.code)) clearCheckoutIdempotencyKey(slug);
        const prev = e.details as { number?: number; trackingUrl?: string } | undefined;
        if (e.code === 'order_already_created' && typeof prev?.number === 'number' && prev.trackingUrl) {
          setPrevious({ number: prev.number, trackingUrl: prev.trackingUrl });
        } else if (e.code === 'cart_invalid') {
          // Sorunlar özet bölümündeki uyarıda, çözüm düğmeleriyle görünür; taze quote arkadan gelir
          const found = (e.details as { problems?: QuoteProblem[] } | undefined)?.problems ?? [];
          setQuoted((q) => (q ? { ...q, data: { ...q.data, problems: found } } : q));
          setQuoteNonce((n) => n + 1);
          void storeQuery.refetch();
          setFormError('Sepetinizde değişiklik gerekiyor. Özet bölümündeki uyarıya bakın.', found.length ? 'problems' : 'cart');
        } else if (e.code === 'ordering_closed') {
          setFormError('İşletme şu an sipariş almıyor. Sepetiniz saklandı.', 'closed');
          void storeQuery.refetch();
        } else if (e.code === 'cart_changed' || e.code === 'expected_total_missing') {
          // Sunucunun toplamı ekranda görülenden farklı: sipariş OLUŞMADI. Taze quote çekilir (satırlar ve teslimat
          // ücreti de güncellenir), yeni tutar yazılır ve müşteriden onay yeniden istenir.
          const changed = e.details as { totalKurus?: number } | undefined;
          setQuoted(null);
          setQuoteNonce((n) => n + 1);
          setFormError(
            typeof changed?.totalKurus === 'number'
              ? `Sepetiniz güncellendi, yeni tutar: ${formatMoney(changed.totalKurus)}. Tutarı kontrol edip siparişi tekrar onaylayın.`
              : errorMessage(e, 'Sipariş tutarı değişti. Tutarı kontrol edip tekrar onaylayın.'),
            'cart',
          );
        } else {
          const fe = fieldErrorsOf(e);
          serverErrors.current = Object.fromEntries(Object.keys(fe).map((k) => [k, fieldValues[k]]));
          setFieldErrors(fe);
          setFormError(errorMessage(e));
        }
      } else {
        setFormError('Sipariş gönderilemedi. Tekrar deneyin.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return <VerificationScreen token={result.token} initial={result.res} phone={phone} slug={slug} businessName={store.tenant.name} businessPhone={store.branch.phone ?? store.tenant.phone} />;
  }

  if (!items.length) {
    return (
      <EmptyState
        icon={ShoppingBag}
        title="Sepetiniz boş"
        description="Menüden ürün ekleyip siparişinizi burada tamamlayabilirsiniz."
        className="mt-6"
        action={
          <Link href={storefrontHref(slug)} className={cn(brandButtonClass, 'min-h-hit')}>
            Menüye dön
          </Link>
        }
      />
    );
  }

  const payOpts = paymentOptions(store, fulfillment);
  const chipAmounts = total === null ? [] : changeChips(total);

  return (
    <div className="flex flex-col gap-5 pb-8">
      <div className="flex items-center gap-2">
        <Link href={storefrontHref(slug)} className="inline-flex min-h-hit items-center gap-1 rounded-md pe-2 font-semibold">
          <ArrowLeft aria-hidden className="size-5" /> Menü
        </Link>
        <h1 className="ms-auto text-xl font-bold">Siparişi tamamla</h1>
      </div>

      {!orderingOpen ? (
        <Alert
          variant="warning"
          title={status.band ?? 'İşletme şu an sipariş almıyor'}
          action={
            businessPhone && store.live !== false ? (
              <a href={`tel:${businessPhone}`} className="inline-flex min-h-hit items-center gap-2 font-semibold underline underline-offset-4">
                <Phone aria-hidden className="size-5" /> İşletmeyi ara
              </a>
            ) : null
          }
        >
          Sepetiniz ve yazdıklarınız duruyor. İşletme açılınca bu sayfa kendiliğinden güncellenir.
        </Alert>
      ) : null}

      {/* 1 TESLİMAT */}
      <section aria-labelledby="teslimat" className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
        <h2 id="teslimat" className="text-base font-bold">
          1 · Teslimat
        </h2>
        {canDeliver && canPickup ? (
          <RadioGroup
            legend="Teslim türü"
            hideLegend
            variant="chips"
            value={fulfillment}
            onValueChange={(v) => setFulfillment(v as Fulfillment)}
            options={[
              { value: 'delivery', label: 'Paket servis' },
              { value: 'pickup', label: 'Gel-al' },
            ]}
          />
        ) : (
          <p className="inline-flex items-center gap-2 font-semibold">
            {fulfillment === 'delivery' ? <Bike aria-hidden className="size-5" /> : <Store aria-hidden className="size-5" />}
            {fulfillment === 'delivery' ? 'Paket servis' : 'Gel-al'}
          </p>
        )}
        {fulfillment === 'delivery' ? (
          <>
            {neighborhoods.length ? (
              <div data-field="neighborhood">
                <Field label="Mahalle" required error={fieldErrors.neighborhood}>
                  <Select
                    value={neighborhood}
                    placeholder="Mahallenizi seçin"
                    onChange={(e) => {
                      setNeighborhood(e.target.value);
                      if (e.target.value) setZoneId('');
                    }}
                    options={neighborhoods.map((n) => ({ value: n, label: n }))}
                  />
                </Field>
              </div>
            ) : null}
            {otherZones.length ? (
              <Field label={neighborhoods.length ? 'Mahalleniz listede yoksa bölge' : 'Bölge'} error={!neighborhoods.length ? fieldErrors.neighborhood : undefined}>
                <Select
                  value={zoneId}
                  placeholder="Bölge seçin"
                  onChange={(e) => {
                    setZoneId(e.target.value);
                    if (e.target.value) setNeighborhood('');
                  }}
                  options={otherZones.map((z) => ({ value: z.id, label: z.name }))}
                />
              </Field>
            ) : null}
            {zoneMatched ? (
              <p className="flex items-center gap-2 text-sm font-semibold text-status-ready-fg" aria-live="polite">
                <MapPin aria-hidden className="size-4" />
                Teslimat bölgesindesiniz · {quote!.zone!.feeKurus ? formatMoney(quote!.zone!.feeKurus) : 'Ücretsiz teslimat'} · Min. {formatMoney(quote!.zone!.minOrderKurus)} · {eta.label}
              </p>
            ) : (neighborhood || zoneId) && deliveryProblems.length ? (
              <Alert variant="warning">
                Bu adrese teslimat yok.{canPickup ? ' Gel-al ile devam edebilirsiniz.' : ''}
                {canPickup ? (
                  <Button variant="secondary" size="sm" className="ms-2" onClick={() => setFulfillment('pickup')}>
                    Gel-al ile devam
                  </Button>
                ) : null}
              </Alert>
            ) : null}
            <div data-field="addressLine">
              <Field label="Adres" required hint="Sokak, bina no, kat ve daire" error={fieldErrors.addressLine}>
                <Textarea rows={2} value={addressLine} maxLength={300} autoComplete="street-address" onChange={(e) => setAddressLine(e.target.value)} />
              </Field>
            </div>
            <Field label="Adres tarifi" hint="Örn: Eczanenin üstü, zile 2 kez basın">
              <Input value={directions} maxLength={300} onChange={(e) => setDirections(e.target.value)} />
            </Field>
          </>
        ) : (
          <p className="text-base">
            {store.branch.address ? `${store.branch.address} · ` : ''}Tahminen {eta.minMinutes} dk&apos;da hazır.
          </p>
        )}
      </section>

      {/* 2 İLETİŞİM */}
      <section aria-labelledby="iletisim" className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
        <h2 id="iletisim" className="text-base font-bold">
          2 · İletişim
        </h2>
        {!flowA && deviceKnown ? <DeviceMemoryNotice onForget={() => void forgetCustomer()} forgetting={forgetting} /> : null}
        <div data-field="customerName">
          <Field label="Adınız" required error={fieldErrors.customerName}>
            <Input value={name} autoComplete="name" maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <div data-field="customerPhone">
          <Field
            label="Teslimat telefonu"
            required={!phoneOptional}
            hint={
              phoneOptional
                ? `Boş bırakırsanız WhatsApp numaranız${prefill?.phoneMasked ? ` (${prefill.phoneMasked})` : ''} kullanılır.`
                : '0 (5xx) xxx xx xx'
            }
            error={fieldErrors.customerPhone}
          >
            <Input value={phone} type="tel" inputMode="tel" autoComplete="tel" maxLength={20} onChange={(e) => setPhone(e.target.value)} />
          </Field>
        </div>
        {flowA && session.data?.customer ? (
          <p className="flex items-start gap-2 text-sm text-fg-muted">
            <MessageCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              Bu sipariş WhatsApp&apos;ta {session.data.customer.name ?? 'sizin'}
              {session.data.customer.phoneMasked ? ` (${session.data.customer.phoneMasked})` : ''} adına verilecek ·{' '}
              <button type="button" className="font-semibold underline underline-offset-4" onClick={() => void forgetCustomer()} disabled={forgetting}>
                Ben değilim
              </button>
            </span>
          </p>
        ) : store.tenant.whatsappPhone ? (
          <p className="flex items-start gap-2 text-sm text-fg-muted">
            <MessageCircle aria-hidden className="mt-0.5 size-4 shrink-0" /> Sipariş durumunu {store.tenant.name} WhatsApp&apos;tan bildirecek.
          </p>
        ) : (
          // WhatsApp'sız mod (00 §4): durum takip sayfasında, kritik durumlar SMS ile
          <p className="flex items-start gap-2 text-sm text-fg-muted">
            <MessageCircle aria-hidden className="mt-0.5 size-4 shrink-0" /> Sipariş durumunu takip sayfasından izleyebilirsiniz; onay, ret ve iptal SMS ile
            bildirilir.
          </p>
        )}
      </section>

      {/* 3 ÖDEME */}
      <section aria-labelledby="odeme" className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
        <h2 id="odeme" className="text-base font-bold">
          3 · Ödeme ({fulfillment === 'pickup' ? 'siparişinizi alırken' : 'kapıda'})
        </h2>
        <div data-field="paymentMethod">
          <RadioGroup
            legend="Ödeme yöntemi"
            hideLegend
            value={payment}
            onValueChange={(v) => setPayment(v)}
            error={fieldErrors.paymentMethod}
            options={payOpts.map((m) => ({ value: m, label: paymentMethodLabel(m, fulfillment), description: paymentHint(m, fulfillment) }))}
          />
        </div>
        {payment === 'meal_card_on_delivery' ? (
          <div data-field="mealCardBrand">
            <Field label="Yemek kartı markası" required error={fieldErrors.mealCardBrand}>
              <Select
                value={mealBrand}
                placeholder="Marka seçin"
                onChange={(e) => setMealBrand(e.target.value)}
                options={store.branch.mealCardBrands.map((b) => ({ value: b, label: MEAL_CARD_BRAND_LABELS[b as MealCardBrand] ?? b }))}
              />
            </Field>
          </div>
        ) : null}
        {payment === 'cash_on_delivery' ? (
          <div className="flex flex-col gap-2" data-field="changeForKurus">
            <RadioGroup
              legend="Kaç TL ile ödeyeceksiniz?"
              variant="chips"
              value={changeFor === null ? null : String(changeFor)}
              onValueChange={(v) => setChangeFor(v === 'exact' || v === 'other' ? v : Number(v))}
              options={[
                { value: 'exact', label: 'Tam para' },
                ...chipAmounts.map((a) => ({ value: String(a), label: `${a.toLocaleString('tr-TR')} TL` })),
                { value: 'other', label: 'Diğer' },
              ]}
              error={fieldErrors.changeForKurus}
            />
            {changeFor === 'other' ? (
              <Field label="Tutar (TL)">
                <Input inputMode="decimal" value={changeOther} onChange={(e) => setChangeOther(e.target.value)} />
              </Field>
            ) : null}
            {changeForKurus && total !== null && changeForKurus > total ? (
              <p className="text-sm text-fg-muted">
                {formatMoney(changeForKurus)}&apos;ye para üstü: {formatMoney(changeForKurus - total)}
              </p>
            ) : null}
          </div>
        ) : null}
        <Checkbox label="Çatal-bıçak istiyorum" checked={cutlery} onChange={(e) => setCutlery(e.target.checked)} />
        <Field label="Sipariş notu" hint={`${note.length}/140 · Alerji bilgisi yazmayın; alerjiniz varsa sipariş vermeden önce işletmeyi arayın.`}>
          <Textarea rows={2} maxLength={140} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </section>

      {/* 4 ÖZET VE ONAY */}
      <section aria-labelledby="ozet" className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
        <h2 id="ozet" className="flex items-center gap-2 text-base font-bold">
          {/* Tutar bayatken de (gecikme penceresi) "hesaplanıyor" görünür: ekranda eski tutar kalmaz */}
          4 · Özet {quoting || (total === null && !quoteError) ? <Spinner size="sm" label="Tutar hesaplanıyor" /> : null}
        </h2>
        <ul className="flex flex-col gap-1">
          {(quote?.lines ?? []).map((l, i) => (
            <li key={`${l.productId}-${i}`} className="flex justify-between gap-3 text-base">
              <span className="min-w-0">
                {l.quantity}× {l.name}
                {l.options.length ? <span className="block text-sm text-fg-muted">{l.options.map((o) => o.optionName).join(', ')}</span> : null}
              </span>
              <span className="shrink-0 tabular-nums">{formatMoney(l.lineTotalKurus)}</span>
            </li>
          ))}
        </ul>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-2">
          <dt className="text-fg-muted">Ara toplam</dt>
          <dd className="text-end tabular-nums">{quote ? formatMoney(quote.subtotalKurus) : '—'}</dd>
          {fulfillment === 'delivery' ? (
            <>
              <dt className="text-fg-muted">Teslimat ücreti</dt>
              <dd className="text-end tabular-nums">{quote?.zone ? (quote.deliveryFeeKurus ? formatMoney(quote.deliveryFeeKurus) : 'Ücretsiz') : '—'}</dd>
            </>
          ) : null}
          <dt className="text-lg font-bold">Toplam (KDV dahil)</dt>
          <dd className="text-end text-lg font-bold tabular-nums">{total === null ? '—' : formatMoney(total)}</dd>
        </dl>
        {quoteError ? (
          // Tutar sunucudan gelmediği sürece onay butonu pasiftir (tutar bağı); bu yüzden hesap başarısız olunca
          // müşteriye TEKRAR DENE kapısı şart — yoksa sepeti değiştirmekten başka çıkış kalmaz ve sipariş kaçar.
          <Alert
            variant="warning"
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setQuoteError(null);
                  setQuoteNonce((n) => n + 1);
                }}
              >
                <RotateCcw aria-hidden />
                Tutarı tekrar hesapla
              </Button>
            }
          >
            {quoteError}
          </Alert>
        ) : null}
        {cartProblems.length ? (
          <Alert variant="warning" title="Sepetinizi kontrol edin">
            <ul className="flex flex-col gap-2">
              {cartProblems.map((p, i) => {
                const lines = problemLines(p);
                // Aynı ürünün ikinci sorununda düğme tekrar edilmez: ilk düğme satırı zaten kaldırır
                const first = cartProblems.findIndex((x) => x.productId === p.productId && problemLines(x).length > 0) === i;
                return (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-x-3">
                    <span className="min-w-0">{p.code === 'product_not_found' && lines[0] ? `${lines[0].name} artık menüde yok.` : p.message}</span>
                    {lines.length && first ? (
                      <Button variant="secondary" aria-label={`${lines[0]!.name}: sepetten çıkar`} onClick={() => removeProblem(p)}>
                        Sepetten çıkar
                      </Button>
                    ) : null}
                    {p.code === 'min_basket_not_met' ? (
                      <Link href={storefrontHref(slug)} className={cn(brandButtonClass, 'min-h-hit')}>
                        Ürün ekle
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Alert>
        ) : null}
        <div data-field="acceptPreInfo" className="flex flex-col gap-1">
          {/* Metinler bu işletmenin (satıcı ve veri sorumlusu) belgeleridir; yeni sekmede açılır, sepet ve form korunur */}
          <Checkbox
            label={
              <>
                <a href={storeLegalHref(slug, 'on-bilgilendirme')} target="_blank" rel="noopener" className="font-semibold underline underline-offset-4">
                  Ön bilgilendirme formunu
                </a>{' '}
                ve{' '}
                <a href={storeLegalHref(slug, 'mesafeli-satis')} target="_blank" rel="noopener" className="font-semibold underline underline-offset-4">
                  mesafeli satış sözleşmesini
                </a>{' '}
                okudum, onaylıyorum.
              </>
            }
            checked={accept}
            onChange={(e) => setAccept(e.target.checked)}
            error={fieldErrors.acceptPreInfo}
          />
          <p className="flex flex-wrap gap-x-3 text-sm">
            <button type="button" className="inline-flex min-h-hit items-center gap-1 font-semibold underline underline-offset-4" onClick={() => setPreInfoOpen(true)}>
              <FileText aria-hidden className="size-4" /> Siparişinize göre ön bilgilendirme
            </button>
            <a href={storeLegalHref(slug, 'aydinlatma')} target="_blank" rel="noopener" className="inline-flex min-h-hit items-center font-semibold underline underline-offset-4">
              Aydınlatma metni
            </a>
            <a href={storeLegalHref(slug, 'islem-rehberi')} target="_blank" rel="noopener" className="inline-flex min-h-hit items-center font-semibold underline underline-offset-4">
              İşlem rehberi
            </a>
          </p>
        </div>
        {!flowA ? (
          <Checkbox
            label={REMEMBER_DEVICE_TEXT}
            description="Siparişinizi SMS koduyla doğrularsanız 90 gün hatırlanır. Menüdeki “Bu cihazı unut” ile silebilirsiniz."
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
        ) : null}
      </section>

      {formError ? (
        <Alert variant="danger" title={formError.text} />
      ) : null}
      {previous ? (
        <Alert
          variant="info"
          title={`Önceki siparişiniz #${previous.number} alınmış`}
          action={
            <div className="flex flex-wrap gap-2">
              <a href={new URL(previous.trackingUrl, window.location.origin).pathname} className={cn(brandButtonClass, 'min-h-hit')}>
                Siparişi gör
              </a>
              <Button
                variant="secondary"
                onClick={() => {
                  clearCheckoutIdempotencyKey(slug);
                  setPrevious(null);
                }}
              >
                Ayrı bir sipariş daha vereceğim
              </Button>
            </div>
          }
        >
          Bağlantı koptuğu için yanıtı görememiş olabilirsiniz. Şu anki sepetiniz gönderilmedi.
        </Alert>
      ) : null}
      {submitNote || slow ? (
        <p className="flex items-center gap-2 text-base font-semibold text-fg" role="status">
          <CircleAlert aria-hidden className="size-5 shrink-0" /> {slow ? 'Bağlantınız yavaş, sayfayı kapatmayın. Siparişiniz gönderiliyor.' : submitNote}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={!canConfirm}
          aria-busy={submitting || undefined}
          className={cn(brandButtonClass, 'min-h-hit-primary w-full text-lg disabled:opacity-50')}
        >
          {submitting ? <Spinner size="sm" /> : null}
          {total === null ? 'Siparişi onayla' : `Siparişi onayla · ${formatMoney(total)}`}
        </button>
        <p className="text-sm leading-6 text-fg-muted">{OBLIGATION_TEXT}</p>
      </div>

      <Dialog
        open={preInfoOpen}
        onOpenChange={setPreInfoOpen}
        title="Ön bilgilendirme formu"
        description={STORE_LEGAL_IS_DRAFT ? 'Taslak — hukuki inceleme bekliyor.' : undefined}
        size="lg"
      >
        <PreInfo slug={slug} store={store} quote={quote} fulfillment={fulfillment} payment={payment} />
      </Dialog>
    </div>
  );
}

/** Siparişe göre doldurulmuş ön bilgilendirme özeti (03 §4.4, 00 §9). */
function PreInfo({
  slug,
  store,
  quote,
  fulfillment,
  payment,
}: {
  slug: string;
  store: StorefrontView;
  quote: QuoteResponse | null;
  fulfillment: Fulfillment;
  payment: PaymentMethod | null;
}) {
  const l = store.legal;
  return (
    <div className="flex flex-col gap-3 text-sm leading-6">
      <p>
        <strong>Satıcı:</strong> {l.legalName ?? store.tenant.name}
        {l.taxNo ? ` · VKN ${l.taxNo}` : ''}
        {l.address ? ` · ${l.address}` : ''}
        {l.phone ? ` · ${formatPhone(l.phone)}` : ''}
        {l.email ? ` · ${l.email}` : ''}
      </p>
      <div>
        <strong>Ürünler:</strong>
        <ul className="list-disc ps-5">
          {(quote?.lines ?? []).map((line, i) => (
            <li key={i}>
              {line.quantity}× {line.name} — {formatMoney(line.lineTotalKurus)}
            </li>
          ))}
        </ul>
      </div>
      <p>
        <strong>Teslimat ücreti:</strong> {quote ? formatMoney(quote.deliveryFeeKurus) : '—'} · <strong>Toplam (KDV dahil):</strong>{' '}
        {quote ? formatMoney(quote.totalKurus) : '—'}
      </p>
      <p>
        <strong>Teslim:</strong> {fulfillment === 'delivery' ? 'Adrese teslim (paket servis)' : 'Gel-al'} ·{' '}
        <strong>Ödeme:</strong> {payment ? paymentMethodLabel(payment, fulfillment) : '—'}
      </p>
      <p>{WITHDRAWAL_EXCEPTION_TEXT}</p>
      <p className="text-fg-muted">Bu sipariş {store.tenant.name} tarafından hazırlanır ve teslim edilir. Platform yalnız altyapı sağlayıcısıdır.</p>
      <p className="flex flex-wrap gap-x-3">
        <a href={storeLegalHref(slug, 'on-bilgilendirme')} target="_blank" rel="noopener" className="inline-flex min-h-hit items-center font-semibold underline underline-offset-4">
          Ön bilgilendirme formunun tamamı
        </a>
        <a href={storeLegalHref(slug, 'mesafeli-satis')} target="_blank" rel="noopener" className="inline-flex min-h-hit items-center font-semibold underline underline-offset-4">
          Mesafeli satış sözleşmesi
        </a>
      </p>
    </div>
  );
}

