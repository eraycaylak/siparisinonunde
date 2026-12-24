// Dilim 2 (sipariş yaşam döngüsü) sözleşmeleri: panel kartı/detayı, takip sayfası genişletmesi, fiş, kurye,
// telefon siparişi. 14 §6.2/§6.3 çekirdek şemalarının geriye uyumlu genişletmeleridir; web ve API aynı şemayı kullanır.
// İçe aktarma: `@siparis/core/orders/contracts`.

import { z } from 'zod';
import { idSchema, kurusSchema, nonNegativeKurusSchema } from '../contracts/common';
import { cancelOrderRequestSchema, orderDetailSchema, orderSummarySchema, rejectOrderRequestSchema, assignCourierRequestSchema } from '../contracts/orders';
import { cartItemSchema, storeLegalSchema, trackResponseSchema } from '../contracts/store';
import { TENANT_CANCEL_REASONS, courierCollectedPaymentMethodSchema, deliveryZoneKindSchema, itemReductionReasonSchema, mealCardBrandSchema, paymentMethodSchema } from '../enums';
import { DELIVERY_FAILURE_NOTE_MAX, deliveryFailureReasonSchema } from './delivery';
import { MAX_CART_LINES, MAX_ITEM_QUANTITY } from '../pricing';
import { itemsChangeSchema } from './item-reduction';

const isoNullable = z.string().nullable();

// ---------------------------------------------------------------------------
// Kademeli alarm adımları (00 §10; orderAlarmPayloadSchema.step)

export const ALARM_STEP = {
  /** t0: order.created / order.updated → new (ayrı iş yok) */
  START: 1,
  /** 60 sn: ses tekrarı (yükselen) */
  REPEAT: 2,
  /** 2 dk: platform WhatsApp uyarısı (sahibine bildirildi) */
  PLATFORM_WA: 3,
  /** 5 dk: SMS */
  SMS: 4,
  /** 10 dk (varsayılan): müşteriye "henüz onaylanmadı" bilgisi */
  CUSTOMER_NOTICE: 5,
  /** 15 dk (varsayılan): otomatik iptal (tenant_no_response) */
  AUTO_CANCEL: 6,
} as const;

// ---------------------------------------------------------------------------
// Panel kartı ve detay (04 §4.4, §4.11)

export const cardItemSchema = z.object({
  name: z.string(),
  quantity: z.number().int(),
  options: z.array(z.string()),
  note: z.string().nullable(),
  lineTotalKurus: z.number().int().optional(),
});
export type CardItem = z.infer<typeof cardItemSchema>;

/** Canlı ekran kartı: özet + kalemler + kart rozetleri. Mutfak projeksiyonunda fiyat ve kişisel alanlar yoktur/null. */
export const orderCardSchema = orderSummarySchema.extend({
  items: z.array(cardItemSchema),
  note: z.string().nullable(),
  zoneName: z.string().nullable(),
  changeForKurus: z.number().int().nullable().optional(),
  /** Müşterinin toplam sipariş sayısı ("5. sipariş" / "Yeni müşteri"). */
  customerOrderCount: z.number().int().nullable(),
  customerBlocked: z.boolean(),
  /**
   * false: bu siparişin müşterisine hiç mesaj gitmez (`status_notify_channel = none`; ör. bildirim onayı olmayan telefon
   * siparişi). Ret ve iptal pencereleri "telefonla arayın" der (04 §4.7, §4.9).
   */
  customerNotifiable: z.boolean().optional(),
  courierName: z.string().nullable(),
  /** Bekleyen müşteri iptal talebi. */
  cancelRequestId: z.string().nullable(),
  /** Ulaşılan en yüksek alarm adımı (ALARM_STEP). */
  alarmStep: z.number().int().nullable(),
  /**
   * Alarm zincirinde gerçekten GİDEN en yüksek bildirim: owner_wa (sahibe platform WhatsApp uyarısı), owner_sms (sahibe
   * SMS), customer (müşteriye gecikme bilgisi). Kapalı ya da kullanılamayan kanal (ör. canlı ortamda taklit sağlayıcı)
   * sayılmaz; hiçbiri gitmediyse null. Kart "bildirildi" yazısını buna göre gösterir.
   */
  alarmNotice: z.enum(['owner_wa', 'owner_sms', 'customer']).nullable().optional(),
  outOfZoneOverride: z.boolean(),
  /** Bölge konum/mahalle ile doğrulanmadı; müşteri listeden seçti (personel adresi kontrol etmeli). */
  zoneDeclared: z.boolean().optional(),
  verifiedAt: isoNullable,
  preparingAt: isoNullable,
  readyAt: isoNullable,
  onTheWayAt: isoNullable,
  deliveredAt: isoNullable,
  rejectedAt: isoNullable,
  cancelledAt: isoNullable,
  /** Kuryenin son "teslim edilemedi" bildirimi ve bildirim sayısı (04 §9.2). Serbest açıklama kartta yoktur (mutfak görmez). */
  lastDeliveryFailure: z.object({ reason: deliveryFailureReasonSchema, at: z.string() }).nullable().optional(),
  deliveryAttempts: z.number().int().optional(),
  delayNoticeCount: z.number().int(),
  /** Onaydan sonra çıkarılan kalemler (04 §4.12); mutfak projeksiyonunda tutar yoktur. */
  itemsChange: itemsChangeSchema.nullable().optional(),
  /** "Onayla · N dk" varsayılanı (04 §4.6): paket = bölge + hazırlık (+ yoğunluk), gel-al = hazırlık (+ yoğunluk); 5'e yuvarlı. */
  suggestedEtaMinutes: z.number().int().nullable(),
});
export type OrderCard = z.infer<typeof orderCardSchema>;

export const orderDetailExtSchema = orderDetailSchema.extend({
  /** Mutfak projeksiyonunda fiyat alanları yoktur. */
  changeForKurus: z.number().int().nullable().optional(),
  card: orderCardSchema,
  customer: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
      orderCount: z.number().int(),
      lastOrderAt: isoNullable,
      notes: z.string().nullable(),
      isBlocked: z.boolean(),
      recent: z.array(
        z.object({
          id: z.string(),
          number: z.number().int(),
          status: z.string(),
          placedAt: z.string(),
          totalKurus: z.number().int().optional(),
          itemsText: z.string(),
        }),
      ),
    })
    .nullable(),
  cancellationRequest: z
    .object({ id: z.string(), reason: z.string().nullable(), status: z.string(), requestedAt: z.string() })
    .nullable(),
  review: z.object({ rating: z.string(), comment: z.string().nullable() }).nullable(),
  acks: z.array(z.object({ userName: z.string().nullable(), deviceLabel: z.string().nullable(), ackedAt: z.string() })),
  printedCount: z.number().int(),
  /** İşletmenin iç notu (04 §4.12): müşteriye gitmez, fişe basılmaz, mutfak görmez. */
  internalNote: z.string().nullable().optional(),
  /** Takip sayfası yolu (/t/<token>) — personel müşteriyle paylaşabilir. */
  trackingPath: z.string().nullable(),
  /** Şubenin ili ve ilçesi: "Haritada aç" doğru şehirde arasın. */
  branchCity: z.string(),
  branchDistrict: z.string(),
});
export type OrderDetailExt = z.infer<typeof orderDetailExtSchema>;

export const activeOrdersResponseSchema = z.object({
  branch: z.object({
    id: z.string(),
    name: z.string(),
    usePreparingStep: z.boolean(),
    defaultPrepMinutes: z.number().int(),
    busyExtraMinutes: z.number().int(),
    acceptsDelivery: z.boolean(),
    /** Fiş ayarından onayda otomatik baskı (branches.receipt_settings: auto_print, print_kitchen, print_delivery). */
    receipt: z.object({ autoPrint: z.boolean(), printKitchen: z.boolean(), printDelivery: z.boolean() }),
  }),
  items: z.array(orderCardSchema),
  /**
   * Bugün tamamlananlar (delivered/rejected/cancelled), en yeni üstte. Mutfak rolünde yalnız son dakikalarda iptal edilen,
   * onaylanmış siparişler gelir: "yapmayın" uyarısı buradan çizilir (04 §6.5).
   */
  completed: z.array(orderCardSchema),
  /** Açık kalmış sipariş sayısı sınırı aştı; en eskiler listede yok (yeni siparişler her zaman eksiksiz gelir). */
  truncated: z.boolean().optional(),
  serverTime: z.string(),
});
export type ActiveOrdersResponse = z.infer<typeof activeOrdersResponseSchema>;

export const ordersListResponseSchema = z.object({ items: z.array(orderCardSchema), nextCursor: z.string().optional() });
export type OrdersListResponse = z.infer<typeof ordersListResponseSchema>;

export const orderCardResponseSchema = z.object({ order: orderCardSchema });
export type OrderCardResponse = z.infer<typeof orderCardResponseSchema>;

/** Gecikme bildirimi: `customerNotified` false ise mesaj gidemedi, işletme müşteriyi arar. */
export const delayOrderResponseSchema = orderCardResponseSchema.extend({ customerNotified: z.boolean() });
export type DelayOrderResponse = z.infer<typeof delayOrderResponseSchema>;

/** Açık kalan siparişleri toplu kapatma (order-fsm `isStaleOpenOrder`). */
export const closeStaleOrdersRequestSchema = z.object({ ids: z.array(idSchema).min(1).max(100), to: z.enum(['delivered', 'cancelled']) });
export const closeStaleOrdersResponseSchema = z.object({ closed: z.number().int(), skipped: z.number().int() });
export type CloseStaleOrdersResponse = z.infer<typeof closeStaleOrdersResponseSchema>;

export const rejectOrderResponseSchema = orderCardResponseSchema.extend({ undoDeadline: z.string() });
export type RejectOrderResponse = z.infer<typeof rejectOrderResponseSchema>;

/** Panel ret isteği: çekirdek + "Bugün tükendi yap" ve "kara listeye al" (04 §4.7). */
export const panelRejectRequestSchema = rejectOrderRequestSchema.extend({
  soldOutProductIds: z.array(idSchema).max(50).optional(),
  blockCustomer: z.boolean().optional(),
});
export type PanelRejectRequest = z.infer<typeof panelRejectRequestSchema>;

/** 04 §4.9 çipleri: "Müşteri istedi" (customer_request → cancelled_by customer) + işletme sebepleri. */
export const PANEL_CANCEL_REASONS = ['customer_request', ...TENANT_CANCEL_REASONS] as const;
export const panelCancelRequestSchema = cancelOrderRequestSchema.extend({ reason: z.enum(PANEL_CANCEL_REASONS) });
export type PanelCancelRequest = z.infer<typeof panelCancelRequestSchema>;

export const panelAssignCourierRequestSchema = assignCourierRequestSchema.extend({ onTheWay: z.boolean().optional() });
export type PanelAssignCourierRequest = z.infer<typeof panelAssignCourierRequestSchema>;

/** İç not en çok bu kadar karakter. */
export const INTERNAL_NOTE_MAX = 300;

/**
 * Verilmiş siparişi düzeltme (04 §4.12). Yalnız gönderilen alanlar değişir; mahalle, bölge ve teslimat ücreti bu uçtan
 * değişmez. `null` alanı boşaltır. `items`: yalnız azalan kalemler ve YENİ adetleri (0 = çıkar). Fiyat gönderilmez,
 * yeni toplamı sunucu sipariş anındaki fiyatlardan hesaplar; sebep ve müşteri onayı zorunludur.
 */
export const panelEditOrderRequestSchema = z
  .object({
    /** Zorunlu: ekranda görülen sürüm. Arada başkası değiştirdiyse 409. */
    version: z.number().int().min(1),
    addressLine: z.string().trim().min(3, 'Teslimat adresini yazın.').max(300).optional(),
    directions: z.string().trim().max(300).nullable().optional(),
    customerPhone: z.string().trim().min(10).max(20).optional(),
    internalNote: z.string().trim().max(INTERNAL_NOTE_MAX).nullable().optional(),
    paymentMethod: paymentMethodSchema.optional(),
    mealCardBrand: mealCardBrandSchema.nullable().optional(),
    changeForKurus: nonNegativeKurusSchema.nullable().optional(),
    items: z
      .array(z.object({ id: idSchema, quantity: z.number().int().min(0).max(MAX_ITEM_QUANTITY) }))
      .min(1)
      .max(MAX_CART_LINES)
      .refine((l) => new Set(l.map((i) => i.id)).size === l.length, { message: 'Aynı ürün satırı iki kez gönderildi.' })
      .optional(),
    itemsReason: itemReductionReasonSchema.optional(),
    /** "Müşteriyi arayıp onayını aldım" kutusu. */
    customerAgreed: z.boolean().optional(),
  })
  .refine((b) => !b.items || b.itemsReason, { path: ['itemsReason'], message: 'Sebebi seçin.' })
  .refine((b) => !b.items || b.customerAgreed === true, { path: ['customerAgreed'], message: 'Önce müşteriyi arayıp onayını alın.' })
  .refine((b) => Object.entries(b).some(([k, v]) => !['version', 'itemsReason', 'customerAgreed'].includes(k) && v !== undefined), { message: 'Değiştirilecek bir alan gönderin.' });
export type PanelEditOrderRequest = z.infer<typeof panelEditOrderRequestSchema>;

export const courierListResponseSchema = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string(), activeCount: z.number().int(), onTheWayCount: z.number().int() })),
});
export type CourierListResponse = z.infer<typeof courierListResponseSchema>;

// ---------------------------------------------------------------------------
// Telefon siparişi (Akış E, 04 §4.13)

export const manualOrderRequestSchema = z.object({
  items: z.array(cartItemSchema).min(1).max(100),
  fulfillmentType: z.enum(['delivery', 'pickup']),
  zoneId: idSchema.optional(),
  neighborhood: z.string().trim().max(80).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  customerName: z.string().trim().min(2).max(80),
  customerPhone: z.string().trim().min(10).max(20),
  addressLine: z.string().trim().max(300).optional(),
  directions: z.string().trim().max(300).optional(),
  paymentMethod: paymentMethodSchema,
  mealCardBrand: mealCardBrandSchema.optional(),
  changeForKurus: nonNegativeKurusSchema.optional(),
  wantsCutlery: z.boolean().default(false),
  note: z.string().trim().max(140).optional(),
  /** Bölge dışı istisnası (00 §4): personel uyarıyı görerek özel ücretle kaydeder; audit'e yazılır. */
  outOfZoneFeeKurus: nonNegativeKurusSchema.optional(),
  /** true (varsayılan): aynı işlemde new → accepted (alarm çalmaz). */
  acceptNow: z.boolean().default(true),
  etaMinutes: z.number().int().min(5).max(180).optional(),
  /** "Müşteri WhatsApp'tan bilgilendirilmeyi kabul etti" (varsayılan işaretsiz). */
  notifyWhatsapp: z.boolean().default(false),
  idempotencyKey: z.string().min(8).max(100).optional(),
});
export type ManualOrderRequest = z.input<typeof manualOrderRequestSchema>;

export const manualMenuResponseSchema = z.object({
  branch: z.object({
    id: z.string(),
    name: z.string(),
    acceptsDelivery: z.boolean(),
    acceptsPickup: z.boolean(),
    paymentMethods: z.array(z.string()),
    mealCardBrands: z.array(z.string()),
    prepMinutes: z.number().int(),
    busyExtraMinutes: z.number().int(),
  }),
  zones: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: deliveryZoneKindSchema,
      neighborhoods: z.array(z.string()),
      feeKurus: kurusSchema,
      minOrderKurus: kurusSchema,
      etaMinutes: z.number().int(),
    }),
  ),
  categories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      products: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          description: z.string().nullable(),
          priceKurus: kurusSchema,
          soldOut: z.boolean(),
          optionGroups: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              minSelect: z.number().int(),
              maxSelect: z.number().int().nullable(),
              options: z.array(z.object({ id: z.string(), name: z.string(), priceDeltaKurus: kurusSchema })),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type ManualMenuResponse = z.infer<typeof manualMenuResponseSchema>;

// ---------------------------------------------------------------------------
// Telefon siparişinde müşteri arama (04 §4.13; uç `GET /panel/orders/manual/customers`)
//
// TEK `q` PARAMETRESİ (ayrı `phone`/`name` DEĞİL): ekranda iki alan var ama aynı anda yalnız biri yazılıyor;
// iki parametre kaçınılmaz olarak "AND" semantiği sorusu doğurur (`phone=5&name=ahm` ne demek?) ve sunucu
// zaten rakam/harf sınıflandırması yapmak zorundadır. CRM listesi (`GET /panel/customers?q=`) ve sipariş
// listesi (`GET /panel/orders?q=`) de tek `q` kullanıyor — ikinci bir desen icat edilmedi.
//
// EN AZ KARAKTER YOK: ilk tuşta sonuç gelir (Eray'ın isteği, 04 §4.13). Anlamsız sorgu hata değildir:
// normalize edilmiş ulusal telefon kısmı boşsa ("0", "+90", "90") süzgeç uygulanmaz ve "en son sipariş
// verenler" döner — Türkiye'de her cep numarası `0` ile başladığı için `0` sıfır seçicilik taşır.

export const customerLookupQuerySchema = z.object({
  /** Telefon rakamları ya da ad; istemci normalize eder (`foldSearch`), sunucu yine savunmacı normalize eder. */
  q: z.string().trim().max(40).optional(),
  /**
   * DEPRECATED — yalnız `q` yokken okunur. Eski istemciler ve `apps/api/test/order-panel.test.ts` için duruyor;
   * `q` geldiğinde tamamen yok sayılır. Kaldırılması için bkz. 07 §6.3 notu.
   */
  phone: z.string().trim().max(20).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(8),
  /**
   * `'1'` (VARSAYILAN, geriye dönük uyum): ağır gövde — `addresses` + `lastOrders` dolu gelir.
   * `'0'`: liste gövdesi — tek sorgu, maskeli telefon, ham telefon ve not YOK. Tuş başına arama bunu kullanır.
   * Ağır gövde için tercih edilen yol artık `GET /panel/orders/manual/customers/:id`.
   */
  detail: z.enum(['0', '1']).default('1'),
});
export type CustomerLookupQuery = z.infer<typeof customerLookupQuerySchema>;

export const customerLookupItemSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  /** Her zaman dolu (maskeli, yalnız son 4 hane). */
  phoneMasked: z.string().nullable(),
  /** Yalnız ayrıntı gövdesinde (`detail=1` ya da `/:id`): formu doldurmak için ham numara gerekir. */
  phoneE164: z.string().nullable().optional(),
  orderCount: z.number().int(),
  isBlocked: z.boolean(),
  /** Listede notun VARLIĞI gösterilir; içeriği yalnız ayrıntı gövdesinde. */
  hasNotes: z.boolean(),
  notes: z.string().nullable().optional(),
  lastOrderAt: isoNullable,
  addressCount: z.number().int(),
  /** Yalnız ayrıntı gövdesinde. */
  addresses: z
    .array(
      z.object({
        id: z.string(),
        label: z.string().nullable(),
        neighborhood: z.string().nullable(),
        addressLine: z.string().nullable(),
        directions: z.string().nullable(),
      }),
    )
    .optional(),
  /** Yalnız ayrıntı gövdesinde; en yeni 3 sipariş ("Aynısını ekle"). */
  lastOrders: z
    .array(
      z.object({
        id: z.string(),
        number: z.number().int(),
        placedAt: z.string(),
        totalKurus: kurusSchema,
        items: z.array(
          z.object({
            productId: z.string().nullable(),
            name: z.string(),
            quantity: z.number().int(),
            note: z.string().nullable(),
            optionIds: z.array(z.string()),
          }),
        ),
      }),
    )
    .optional(),
});
export type CustomerLookupItem = z.infer<typeof customerLookupItemSchema>;

export const customerLookupResponseSchema = z.object({
  items: z.array(customerLookupItemSchema),
  /**
   * Hangi dal çalıştı: `latest` (süzgeçsiz, en son sipariş verenler), `phone`, `name`.
   * Ekranda boş durum metnini doğru yazmak için gerekir ("eşleşme yok" ≠ "en son müşteriler").
   */
  mode: z.enum(['latest', 'phone', 'name']),
});
export type CustomerLookupResponse = z.infer<typeof customerLookupResponseSchema>;

export const customerLookupDetailResponseSchema = z.object({ item: customerLookupItemSchema });
export type CustomerLookupDetailResponse = z.infer<typeof customerLookupDetailResponseSchema>;

// ---------------------------------------------------------------------------
// Fiş (04 §4.14)

export const RECEIPT_TYPES = ['kitchen', 'delivery'] as const;
export type ReceiptType = (typeof RECEIPT_TYPES)[number];

export const receiptSchema = z.object({
  type: z.enum(RECEIPT_TYPES),
  /** Yeniden baskı: "KOPYA". Kalem çıkarıldıktan sonraki ilk baskı kopya sayılmaz. */
  copy: z.boolean(),
  /** Kalem çıkarılmış sipariş: "DÜZELTİLDİ" (04 §4.12). */
  corrected: z.boolean().optional(),
  business: z.object({ name: z.string(), branchName: z.string().nullable(), phone: z.string().nullable() }),
  number: z.number().int(),
  /** "20.35" */
  placedAt: z.string(),
  printedAt: z.string(),
  fulfillmentType: z.string(),
  fulfillmentLabel: z.string(),
  estimatedReadyAt: z.string().nullable(),
  items: z.array(
    z.object({
      quantity: z.number().int(),
      name: z.string(),
      /** removal: "Soğansız" gibi çıkarılacaklar (BÜYÜK HARF, kalın basılır). */
      options: z.array(z.object({ text: z.string(), removal: z.boolean() })),
      note: z.string().nullable(),
      lineTotalKurus: z.number().int().optional(),
    }),
  ),
  note: z.string().nullable(),
  wantsCutlery: z.boolean(),
  /** Mutfak fişinde null (kişisel veri yok). */
  customer: z
    .object({
      name: z.string().nullable(),
      phoneMasked: z.string().nullable(),
      neighborhood: z.string().nullable(),
      addressLine: z.string().nullable(),
      directions: z.string().nullable(),
      zoneName: z.string().nullable(),
    })
    .nullable(),
  totals: z.object({ subtotalKurus: z.number().int(), deliveryFeeKurus: z.number().int(), totalKurus: z.number().int() }).nullable(),
  payment: z
    .object({ method: z.string(), label: z.string(), changeForKurus: z.number().int().nullable(), changeKurus: z.number().int().nullable() })
    .nullable(),
  trackingUrl: z.string().nullable(),
  footer: z.string(),
  /** Şube fiş ayarları (branches.receipt_settings, 04 §4.14 / §7.10): baskı düzeni. */
  layout: z.object({
    widthMm: z.union([z.literal(58), z.literal(80)]),
    fontSize: z.enum(['normal', 'large']),
    copies: z.number().int().min(1).max(3),
    /** true: işletme adı büyük basılır */
    showLogo: z.boolean(),
  }),
  /** "Bir sonraki siparişinizi WhatsApp'tan verin: 0555 …" (show_wa_line; yalnız kasa/kurye fişi ve bağlı numara varsa). */
  waLine: z.string().nullable(),
  /** İşletmenin alt bilgi metni (footer_text; yalnız kasa/kurye fişi). */
  footerText: z.string().nullable(),
  /** Onayda otomatik baskı planı (auto_print, print_kitchen, print_delivery). */
  printPlan: z.object({ auto: z.boolean(), kitchen: z.boolean(), delivery: z.boolean() }),
});
export type Receipt = z.infer<typeof receiptSchema>;

// ---------------------------------------------------------------------------
// Kurye (04 §9)

export const courierOrderSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  status: z.string(),
  fulfillmentType: z.string(),
  customerName: z.string().nullable(),
  /** Tam numara (yalnız atanmış kuryeye). */
  customerPhone: z.string().nullable(),
  neighborhood: z.string().nullable(),
  addressLine: z.string().nullable(),
  directions: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  zoneName: z.string().nullable(),
  /** Şubenin ili ve ilçesi: harita araması teslimat adresini doğru şehirde arasın. */
  branchCity: z.string(),
  branchDistrict: z.string(),
  paymentMethod: z.string(),
  mealCardBrand: z.string().nullable(),
  /** İşletmenin kabul ettiği yemek kartları; boş liste = marka kısıtı tanımlanmamış. */
  acceptedMealCardBrands: z.array(z.string()),
  /**
   * Kuryenin teslimde seçebileceği yöntemler: şubede AÇIK + kapıda tahsil edilebilen (04 §9.2).
   * Boş liste = ödeme yöntemi kapıda değiştirilemez (online kart, kasada ödeme, gel-al).
   */
  allowedPaymentMethods: z.array(z.string()),
  totalKurus: z.number().int(),
  changeForKurus: z.number().int().nullable(),
  changeKurus: z.number().int().nullable(),
  note: z.string().nullable(),
  items: z.array(z.object({ name: z.string(), quantity: z.number().int(), options: z.array(z.string()), note: z.string().nullable() })),
  /** İşletmenin sonradan çıkardığı kalemler: kurye eski tutarı istemesin (04 §9.2). */
  itemsChange: itemsChangeSchema.nullable().optional(),
  estimatedReadyAt: z.string().nullable(),
  readyAt: z.string().nullable(),
  onTheWayAt: z.string().nullable(),
  /** Kaç kez "teslim edilemedi" bildirildi (04 §9.2; sipariş durumu değişmez). */
  deliveryAttempts: z.number().int(),
  /** En son teslim edilemedi bildirimi (yoksa null). */
  lastDeliveryFailure: z
    .object({ reason: z.string(), note: z.string().nullable(), at: z.string() })
    .nullable(),
  version: z.number().int(),
});
export type CourierOrder = z.infer<typeof courierOrderSchema>;

export const courierOrdersResponseSchema = z.object({
  items: z.array(courierOrderSchema),
  deliveredToday: z.number().int(),
  serverTime: z.string(),
});
export type CourierOrdersResponse = z.infer<typeof courierOrdersResponseSchema>;

/** Kuryenin düğmeye bastığı an; bağlantı yokken biriken bildirimde gönderim anından eskidir (sunucu sınırlar). */
const occurredAtSchema = z.iso.datetime({ offset: true }).optional();

/** POST /courier/orders/:id/on-the-way (gövde isteğe bağlı). */
export const courierOnTheWayRequestSchema = z.object({ occurredAt: occurredAtSchema }).nullish();

export const courierDeliveredRequestSchema = z
  .object({
    occurredAt: occurredAtSchema,
    /**
     * "Farklı yöntemle ödendi" — verilmezse siparişteki yöntemle ödendi sayılır. Yalnız kapıda tahsil edilen üç
     * yöntem gelebilir (denetim H11): `online_card` önceden ödenir, `pay_at_counter` kasada ödenir; ikisi de
     * kurye tarafından seçilemez. Sunucu ayrıca yöntemin ŞUBEDE AÇIK olduğunu doğrular.
     */
    paidWith: courierCollectedPaymentMethodSchema.optional(),
    mealCardBrand: mealCardBrandSchema.optional(),
  })
  .optional();

/** "Teslim edilemedi" bildirimi (04 §9.2): sebep zorunlu, `other` sebebinde açıklama da zorunlu. */
export const courierUndeliverableRequestSchema = z.object({
  reason: deliveryFailureReasonSchema,
  note: z.string().trim().max(DELIVERY_FAILURE_NOTE_MAX).optional(),
  occurredAt: occurredAtSchema,
});
export type CourierUndeliverableRequest = z.infer<typeof courierUndeliverableRequestSchema>;

export const courierActionResponseSchema = z.object({ order: courierOrderSchema.nullable(), status: z.string() });

// ---------------------------------------------------------------------------
// Storefront doğrulama ve takip genişletmeleri (03 §3.2, §7)

export const smsOtpResponseSchema = z.object({
  ok: z.literal(true),
  phoneMasked: z.string(),
  expiresAt: z.string(),
  resendAfterSec: z.number().int(),
});
export type SmsOtpResponse = z.infer<typeof smsOtpResponseSchema>;

export const smsVerifyResponseSchema = z.object({ ok: z.literal(true), status: z.string(), trackingUrl: z.string() });
export type SmsVerifyResponse = z.infer<typeof smsVerifyResponseSchema>;

export const trackCancelResponseSchema = z.object({ result: z.enum(['cancelled', 'requested']), status: z.string() });
export type TrackCancelResponse = z.infer<typeof trackCancelResponseSchema>;

const baseTrackOrder = trackResponseSchema.shape.order;
const baseTrackBusiness = trackResponseSchema.shape.business;

/** 14 §6.2 takip yanıtı + storefront ekranlarının ek alanları (kişisel veri maskeli). */
export const trackResponseExtSchema = trackResponseSchema.extend({
  order: baseTrackOrder.extend({
    id: z.string(),
    channel: z.string(),
    placedAt: z.string(),
    reasonText: z.string().nullable(),
    courierName: z.string().nullable(),
    neighborhood: z.string().nullable(),
    addressMasked: z.string().nullable(),
    phoneMasked: z.string().nullable(),
    mealCardBrand: z.string().nullable(),
    changeForKurus: z.number().int().nullable(),
    note: z.string().nullable(),
    readyAt: z.string().nullable(),
    cancelRequestStatus: z.enum(['pending', 'approved', 'rejected']).nullable(),
    /** İşletmenin onaydan sonra çıkardığı kalemler ve onaylanan ilk tutar (03 §7.2). */
    itemsChange: itemsChangeSchema.nullable().optional(),
    /** `new` iken onay gecikmesi satırı (03 §7.3): noticeAt'ten sonra gösterilir. */
    approvalDelay: z.object({ noticeAt: z.string(), autoCancelAt: z.string() }).nullable(),
    /** `awaiting_customer` iken doğrulama ekranı (S-06B/C). */
    verification: z
      .object({
        method: z.enum(['wa_code', 'sms_otp']).nullable(),
        code: z.string().nullable(),
        waLink: z.string().nullable(),
        smsAvailable: z.boolean(),
        expiresAt: z.string(),
        /** Gönderilmiş ve hâlâ girilebilir SMS kodu (maskeli numara): sayfa yenilenince kod alanı doğrudan açılır. */
        smsCode: z.object({ phoneMasked: z.string(), expiresAt: z.string(), resendAfterSec: z.number().int() }).nullable().optional(),
      })
      .nullable(),
  }),
  business: baseTrackBusiness.extend({
    slug: z.string(),
    /** İşletmenin WhatsApp numarası (bağlıysa; "WhatsApp'tan yaz"). Ortak numarada platform numarası. */
    waPhone: z.string().nullable(),
    /** "WhatsApp'tan yaz" bağlantısı: ortak numarada dükkan kodlu ön-dolu metin (#KOD), kendi numarada wa.me. */
    waLink: z.string().nullable().optional(),
    /**
     * Satıcı künyesi (6563 s. K. m.3; 03 §4.4 S-10): takip sayfasındaki ön bilgilendirme ve mesafeli satış
     * belgeleri sipariş verisiyle birlikte bununla doldurulur.
     */
    legal: storeLegalSchema.omit({ phone: true }).optional(),
  }),
});
export type TrackResponseExt = z.infer<typeof trackResponseExtSchema>;

/** Süresi dolmuş takip linki (410 tracking_link_expired) hata ayrıntısı: kişisel veri yok. */
export interface TrackExpiredDetails {
  business: { name: string; phone: string | null; slug: string };
}
