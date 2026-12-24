// Dilim 1 (menü + storefront vitrini) sözleşmeleri: panel menü API'si (14 §6.3 Menü) ve
// storefront yanıtlarının geriye uyumlu genişletmeleri (14 §6.2). Web ve API aynı şemaları kullanır.
// İçe aktarma: `@siparis/core/menu/contracts`.

import { z } from 'zod';
import { idSchema, isoDateTimeSchema, kurusSchema } from '../contracts/common';
import { allergenSchema } from '../enums';
import { storefrontResponseSchema, storeSessionResponseSchema, type StorefrontResponse } from '../contracts/store';

// ---------------------------------------------------------------------------
// Sınırlar (04 §6.2)

export const MENU_LIMITS = {
  categoryName: 60,
  productName: 60,
  description: 300,
  groupName: 60,
  optionName: 60,
  /** 100.000 TL */
  maxPriceKurus: 10_000_000,
  maxOptionDeltaKurus: 1_000_000,
  maxGroupsPerProduct: 20,
  maxOptionsPerGroup: 50,
  uploadMaxBytes: 5 * 1024 * 1024,
} as const;

export const UPLOAD_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

// ---------------------------------------------------------------------------
// Storefront vitrini: GET /store/:slug yanıtının tek tanımı core contracts/store.ts storefrontResponseSchema'dadır
// (whatsappPhone, closesAt, pausedUntil, phone, pickupMinOrderKurus dahil). Aşağıdakiler geriye dönük takma adlardır;
// API ve web aynı şemayı/tipi kullanır.

/** @deprecated storefrontResponseSchema ile aynı nesne. */
export const storefrontViewSchema = storefrontResponseSchema;
export type StorefrontView = StorefrontResponse;
export type StorefrontViewProduct = StorefrontView['categories'][number]['products'][number];
export type StorefrontViewCategory = StorefrontView['categories'][number];

/** Akış A bağlantısının durumu: active = geçerli token/çerez; expired = süresi dolmuş ya da geçersiz; none = yok. */
export const STORE_LINK_STATUSES = ['active', 'expired', 'none'] as const;
export type StoreLinkStatus = (typeof STORE_LINK_STATUSES)[number];

/** POST /store/:slug/session yanıtı: çekirdek şema + bağlantı durumu. */
export const storeSessionViewSchema = storeSessionResponseSchema.extend({
  linkStatus: z.enum(STORE_LINK_STATUSES),
  /** lastOrder kaynağı: WhatsApp bağlantısı ya da "bu cihazda hatırla" çerezi. */
  lastOrderSource: z.enum(['link', 'device']).nullable().optional(),
  /**
   * Checkout ön dolumu (03 §4.4: "Tekrar gelen müşteride tüm bölümler dolu"). Tam telefon yalnız "bu cihazda hatırla"
   * çerezinde döner (müşterinin açık seçimi); WhatsApp bağlantısında yalnız maskeli telefon + `phoneKnown` (kayıtlı
   * numara siparişte kullanılabilir mi: TR cep değilse false).
   */
  prefill: z
    .object({
      source: z.enum(['link', 'device']),
      name: z.string().nullable(),
      phone: z.string().nullable(),
      phoneMasked: z.string().nullable(),
      phoneKnown: z.boolean(),
      address: z
        .object({
          neighborhood: z.string().nullable(),
          addressLine: z.string().nullable(),
          directions: z.string().nullable(),
        })
        .nullable(),
    })
    .nullable()
    .optional(),
});
export type StoreSessionView = z.infer<typeof storeSessionViewSchema>;

// ---------------------------------------------------------------------------
// Panel menü ağacı (GET /panel/menu)

export const panelCategorySchema = z.object({
  id: idSchema,
  name: z.string(),
  sort: z.number().int(),
  isActive: z.boolean(),
  productCount: z.number().int(),
});
export type PanelCategory = z.infer<typeof panelCategorySchema>;

export const panelProductSchema = z.object({
  id: idSchema,
  categoryId: idSchema,
  name: z.string(),
  description: z.string().nullable(),
  /** Mutfak rolünde yok (fiyat görmez, 04 §2.4). */
  priceKurus: kurusSchema.optional(),
  imageUrl: z.string().nullable(),
  isActive: z.boolean(),
  soldOut: z.boolean(),
  soldOutUntil: isoDateTimeSchema.nullable(),
  waRestricted: z.boolean(),
  /** Bayraksız ama adı alkol/tütün kelimesine uyuyor ve işletme sebep yazmamış: sahibi denetlesin (04 §6.8). */
  restrictionSuspect: z.boolean().optional(),
  /** null = bildirilmedi, [] = "alerjen içermez" beyanı (ikisi ekranda aynı yazılmaz). */
  allergens: z.array(allergenSchema).nullable(),
  sort: z.number().int(),
  optionGroupIds: z.array(idSchema),
  version: z.number().int(),
});
export type PanelProduct = z.infer<typeof panelProductSchema>;

export const panelOptionSchema = z.object({
  id: idSchema,
  groupId: idSchema,
  name: z.string(),
  priceDeltaKurus: kurusSchema.optional(),
  isActive: z.boolean(),
  /** Alkol/tütün seçeneği: vitrinde gösterilmez, siparişe giremez. Kararı sunucu verir. */
  waRestricted: z.boolean(),
  sort: z.number().int(),
});
export type PanelOption = z.infer<typeof panelOptionSchema>;

export const panelOptionGroupSchema = z.object({
  id: idSchema,
  name: z.string(),
  internalName: z.string().nullable(),
  minSelect: z.number().int(),
  maxSelect: z.number().int().nullable(),
  sort: z.number().int(),
  options: z.array(panelOptionSchema),
  productCount: z.number().int(),
});
export type PanelOptionGroup = z.infer<typeof panelOptionGroupSchema>;

export const panelMenuResponseSchema = z.object({
  categories: z.array(panelCategorySchema),
  products: z.array(panelProductSchema),
  optionGroups: z.array(panelOptionGroupSchema),
  /** Menü düzenleme yetkisi (owner/manager ve salt-okunur olmayan oturum). Diğerleri yalnız "tükendi". */
  canEdit: z.boolean(),
  /** Fiyatlar görünür mü (mutfak rolünde false). */
  showPrices: z.boolean(),
  /** Hâlâ geri alınabilen en son toplu fiyat değişikliği (son 24 saat); yalnız menü düzenleyebilen role gelir. */
  lastPriceBatch: z.object({ id: z.string(), count: z.number().int(), appliedAt: z.string() }).nullable().optional(),
});
export type PanelMenuResponse = z.infer<typeof panelMenuResponseSchema>;

// ---------------------------------------------------------------------------
// İstekler

const nameField = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} boş olamaz.`)
    .max(max, `${label} en çok ${max} karakter olabilir.`);

const descriptionField = z
  .string()
  .trim()
  .max(MENU_LIMITS.description, `Açıklama en çok ${MENU_LIMITS.description} karakter olabilir.`)
  .nullable()
  .transform((v) => (v ? v : null));

const priceField = z
  .number()
  .int('Fiyat kuruş cinsinden tam sayı olmalı.')
  .min(0, 'Fiyat negatif olamaz.')
  .max(MENU_LIMITS.maxPriceKurus, 'Fiyat çok yüksek.');

/** Görsel adresi: yalnız kendi yüklemelerimiz ya da https. */
const imageUrlField = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v.startsWith('/api/v1/uploads/') || v.startsWith('https://'), 'Görsel adresi geçersiz.')
  .nullable();

export const categoryCreateSchema = z.object({
  name: nameField(MENU_LIMITS.categoryName, 'Kategori adı'),
  isActive: z.boolean().optional(),
});
export type CategoryCreateRequest = z.infer<typeof categoryCreateSchema>;

export const categoryUpdateSchema = z.object({
  name: nameField(MENU_LIMITS.categoryName, 'Kategori adı').optional(),
  isActive: z.boolean().optional(),
});
export type CategoryUpdateRequest = z.infer<typeof categoryUpdateSchema>;

/** Ürünün alerjenleri; tekrarlar atılır. */
const allergensField = z
  .array(allergenSchema)
  .max(20)
  .transform((v) => [...new Set(v)])
  .nullable();

export const productCreateSchema = z.object({
  categoryId: idSchema,
  name: nameField(MENU_LIMITS.productName, 'Ürün adı'),
  description: descriptionField.optional(),
  priceKurus: priceField,
  imageUrl: imageUrlField.optional(),
  isActive: z.boolean().optional(),
  allergens: allergensField.optional(),
  waRestricted: z.boolean().optional(),
  /** Anahtar kelime eşleşen ürünü bayraksız eklemenin sebebi (00 §9 "Kırmızı çizgi korumaları" madde 4; audit). */
  waRestrictedReason: z.string().trim().max(200).optional(),
  optionGroupIds: z.array(idSchema).max(MENU_LIMITS.maxGroupsPerProduct).optional(),
});
export type ProductCreateRequest = z.infer<typeof productCreateSchema>;

export const productUpdateSchema = z.object({
  categoryId: idSchema.optional(),
  name: nameField(MENU_LIMITS.productName, 'Ürün adı').optional(),
  description: descriptionField.optional(),
  priceKurus: priceField.optional(),
  imageUrl: imageUrlField.optional(),
  isActive: z.boolean().optional(),
  allergens: allergensField.optional(),
  waRestricted: z.boolean().optional(),
  /** Bayrak kaldırılırken sebep (audit, 04 §6.8). */
  waRestrictedReason: z.string().trim().max(200).optional(),
  optionGroupIds: z.array(idSchema).max(MENU_LIMITS.maxGroupsPerProduct).optional(),
});
export type ProductUpdateRequest = z.infer<typeof productUpdateSchema>;

export const productOptionGroupsSchema = z.object({
  groupIds: z.array(idSchema).max(MENU_LIMITS.maxGroupsPerProduct),
});
export type ProductOptionGroupsRequest = z.infer<typeof productOptionGroupsSchema>;

export const soldOutRequestSchema = z.object({
  until: z.enum(['end_of_day']).nullable(),
});
export type SoldOutRequest = z.infer<typeof soldOutRequestSchema>;

export const soldOutResponseSchema = z.object({
  id: idSchema,
  soldOut: z.boolean(),
  soldOutUntil: isoDateTimeSchema.nullable(),
});
export type SoldOutResponse = z.infer<typeof soldOutResponseSchema>;

const deltaField = z
  .number()
  .int('Fiyat farkı kuruş cinsinden tam sayı olmalı.')
  .min(-MENU_LIMITS.maxOptionDeltaKurus)
  .max(MENU_LIMITS.maxOptionDeltaKurus);

/** Alkol/tütün kelimesine uyan seçeneği satışa açmanın sebebi (denetim kaydına yazılır). */
const optionReasonField = z.string().trim().max(200).optional();

export const optionInputSchema = z.object({
  id: idSchema.optional(),
  name: nameField(MENU_LIMITS.optionName, 'Seçenek adı'),
  priceDeltaKurus: deltaField.default(0),
  isActive: z.boolean().optional(),
  waRestrictedReason: optionReasonField,
});
export type OptionInput = z.input<typeof optionInputSchema>;

const minField = z.number().int().min(0, 'En az seçim negatif olamaz.').max(20);
const maxField = z.number().int().min(1, 'En çok seçim en az 1 olmalı.').max(MENU_LIMITS.maxOptionsPerGroup).nullable();

export const optionGroupCreateSchema = z
  .object({
    name: nameField(MENU_LIMITS.groupName, 'Grup adı'),
    internalName: z.string().trim().max(80).nullable().optional(),
    minSelect: minField,
    maxSelect: maxField,
    options: z.array(optionInputSchema).max(MENU_LIMITS.maxOptionsPerGroup).optional(),
  })
  .refine((v) => v.maxSelect === null || v.minSelect <= v.maxSelect, {
    message: 'En az seçim, en çok seçimden büyük olamaz.',
    path: ['minSelect'],
  });
export type OptionGroupCreateRequest = z.input<typeof optionGroupCreateSchema>;

export const optionGroupUpdateSchema = z.object({
  name: nameField(MENU_LIMITS.groupName, 'Grup adı').optional(),
  internalName: z.string().trim().max(80).nullable().optional(),
  minSelect: minField.optional(),
  maxSelect: maxField.optional(),
  /** Verilirse seçenek listesinin tamamı: id'li olanlar güncellenir, id'siz eklenir, listede olmayanlar silinir. */
  options: z.array(optionInputSchema).max(MENU_LIMITS.maxOptionsPerGroup).optional(),
});
export type OptionGroupUpdateRequest = z.input<typeof optionGroupUpdateSchema>;

export const optionCreateSchema = z.object({
  name: nameField(MENU_LIMITS.optionName, 'Seçenek adı'),
  priceDeltaKurus: deltaField.default(0),
  isActive: z.boolean().optional(),
  waRestrictedReason: optionReasonField,
});
export type OptionCreateRequest = z.input<typeof optionCreateSchema>;

export const optionUpdateSchema = z.object({
  name: nameField(MENU_LIMITS.optionName, 'Seçenek adı').optional(),
  priceDeltaKurus: deltaField.optional(),
  isActive: z.boolean().optional(),
  waRestrictedReason: optionReasonField,
});
export type OptionUpdateRequest = z.infer<typeof optionUpdateSchema>;

export const reorderRequestSchema = z
  .object({
    categories: z.array(idSchema).max(500).optional(),
    products: z.object({ categoryId: idSchema, ids: z.array(idSchema).max(1000) }).optional(),
    optionGroups: z.array(idSchema).max(500).optional(),
  })
  .refine((v) => v.categories || v.products || v.optionGroups, { message: 'Sıralanacak bir liste gönderin.' });
export type ReorderRequest = z.infer<typeof reorderRequestSchema>;

// ---------------------------------------------------------------------------
// Toplu fiyat (04 §6.5)

export const BULK_PRICE_ROUNDINGS = ['none', '0.5', '1', '5', '10'] as const;
export type BulkPriceRounding = (typeof BULK_PRICE_ROUNDINGS)[number];

export const bulkPriceRequestSchema = z.object({
  productIds: z.array(idSchema).min(1, 'En az bir ürün seçin.').max(2000),
  kind: z.enum(['percent', 'fixed']),
  /** percent: yüzde (12 = +%12, −5 = −%5; en çok 2 ondalık); fixed: kuruş (1500 = +15 TL, −1000 = −10 TL). */
  value: z.number().finite(),
  rounding: z.enum(BULK_PRICE_ROUNDINGS).default('none'),
  preview: z.boolean(),
});
export type BulkPriceRequest = z.input<typeof bulkPriceRequestSchema>;

export const bulkPriceItemSchema = z.object({
  productId: idSchema,
  name: z.string(),
  categoryName: z.string().nullable(),
  oldPriceKurus: kurusSchema,
  newPriceKurus: kurusSchema,
  diffKurus: kurusSchema,
  /** Yeni fiyat negatif ya da 0 (engellenir). */
  invalid: z.boolean(),
});
export type BulkPriceItem = z.infer<typeof bulkPriceItemSchema>;

export const bulkPriceResponseSchema = z.object({
  preview: z.boolean(),
  batchId: idSchema.nullable(),
  items: z.array(bulkPriceItemSchema),
  changedCount: z.number().int(),
  invalidCount: z.number().int(),
  /** 'large_change': %50'yi aşan değişim var (ikinci onay). */
  warnings: z.array(z.enum(['large_change'])),
});
export type BulkPriceResponse = z.infer<typeof bulkPriceResponseSchema>;

export const bulkPriceRevertResponseSchema = z.object({
  ok: z.literal(true),
  restoredCount: z.number().int(),
  /** Toplu işlemden sonra elle değiştirildiği için dokunulmayan ürün sayısı. */
  skippedCount: z.number().int().optional(),
});
export type BulkPriceRevertResponse = z.infer<typeof bulkPriceRevertResponseSchema>;

// ---------------------------------------------------------------------------
// CSV içe/dışa aktarma (04 §6.6, Faz 1 temel: kategori;ürün;açıklama;fiyat)

export const MENU_CSV_HEADER = ['kategori', 'ürün', 'açıklama', 'fiyat'] as const;

/** Taslak özeti: SHA-256, küçük harf onaltılık. */
export const menuImportDraftDigestSchema = z.string().regex(/^[0-9a-f]{64}$/, 'Geçersiz taslak özeti.');

/**
 * İçe aktarım taslak + onay (00 §9 "Kırmızı çizgi korumaları" madde 1):
 *   `preview: true`  → yalnız taslak (veritabanı değişmez) + `draftDigest`
 *   `preview: false` → yayın; `approve: true` ve önizlemede dönen `draftDigest` zorunludur.
 */
export const menuImportRequestSchema = z.object({
  csv: z.string().min(1, 'Dosya boş.').max(1_500_000, 'Dosya çok büyük.'),
  preview: z.boolean(),
  /** İşletme yetkilisinin açık yayın onayı (onay kutusu + "Onayla ve yayınla"). */
  approve: z.literal(true).optional(),
  /** Onaylanan taslağın özeti; sunucu planı yeniden hesaplar, özet tutmazsa 409 `import_draft_changed`. */
  draftDigest: menuImportDraftDigestSchema.optional(),
});
export type MenuImportRequest = z.infer<typeof menuImportRequestSchema>;

export const menuImportRowSchema = z.object({
  line: z.number().int(),
  category: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  priceKurus: kurusSchema.nullable(),
  action: z.enum(['create', 'update', 'unchanged', 'error']),
  error: z.string().optional(),
  /** Alkol/tütün vb. anahtar kelime (ad, açıklama ya da kategori adı): ürün "satılamaz" bayrağıyla eklenir/işaretlenir. */
  restrictedSuggested: z.boolean().optional(),
  productId: idSchema.optional(),
  /** Güncellenecek ürünün şu anki fiyatı (taslakta eski → yeni gösterimi). */
  previousPriceKurus: kurusSchema.nullable().optional(),
});
export type MenuImportRow = z.infer<typeof menuImportRowSchema>;

export const menuImportResponseSchema = z.object({
  preview: z.boolean(),
  /** Önizlemede taslağın özeti (yayın isteğinde geri gönderilir); yayında yayınlanan taslağın özeti. */
  draftDigest: menuImportDraftDigestSchema,
  rows: z.array(menuImportRowSchema),
  summary: z.object({
    create: z.number().int(),
    update: z.number().int(),
    unchanged: z.number().int(),
    error: z.number().int(),
    newCategories: z.array(z.string()),
  }),
});
export type MenuImportResponse = z.infer<typeof menuImportResponseSchema>;

export const uploadResponseSchema = z.object({
  url: z.string(),
  contentType: z.enum(UPLOAD_CONTENT_TYPES),
  size: z.number().int(),
});
export type UploadResponse = z.infer<typeof uploadResponseSchema>;

// ---------------------------------------------------------------------------
// "WhatsApp'ta satılamaz" önerisi (04 §6.8)

/**
 * Aksansız, küçük harf tam kelimeler. Çekimli hâller AÇIK yazılır; önek eşleştirmesi yoktur ("biraz", "rakip", "birasız"
 * ve "Efes döner" yanlış yakalanırdı). Listeyi değiştirirseniz var olan seçenekler için yeni bir tarama göçü gerekir
 * (migrations/0936_option_restriction_scan.sql bu listeyle birebir aynıdır; test denetler).
 */
export const RESTRICTED_KEYWORDS: ReadonlySet<string> = new Set([
  'bira',
  'biralar',
  'raki',
  'sarap',
  'saraplar',
  'viski',
  'votka',
  'likor',
  'cin',
  'tekila',
  'alkol',
  'alkollu',
  'sigara',
  'sigaralar',
  'nargile',
  'tutun',
  'puro',
  'tup',
  'lpg',
  'ilac',
  'ilaclar',
  // Çekimli hâller
  'birasi',
  'biralari',
  'rakisi',
  'rakilar',
  'sarabi',
  'saraplari',
  'viskisi',
  'viskiler',
  'votkasi',
  'likoru',
  'likorler',
  'tekilasi',
  'sigarasi',
  'sigaralari',
  'tutunu',
  'purosu',
  'purolar',
  'nargilesi',
  'nargileler',
  // Yaygın içki adları ve markalar
  'sampanya',
  'sampanyasi',
  'konyak',
  'konyagi',
  'vermut',
  'kokteyl',
  'kokteyli',
  'kokteyller',
  'tuborg',
  'iqos',
  'puff',
  'efes',
]);

function foldTr(value: string): string {
  return value
    .toLocaleLowerCase('tr-TR')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ş/g, 's')
    .replace(/ü/g, 'u');
}

/**
 * Yemek adı olan kalıplar (00 §9 "Kırmızı çizgi korumaları" madde 4, yanlış pozitifler): anahtar kelimeden SONRAKİ
 * kelime bu öneklerden biriyle başlıyorsa kelime sayılmaz. "Sigara böreği", "Çin mutfağı", "Çin usulü tavuk".
 * Liste dar tutulur; alkol/tütün kelimesinin kendisi listeden çıkarılmaz.
 */
const FOOD_COMPOUND_NEXT: Readonly<Record<string, RegExp>> = {
  sigara: /^bore[gk]/,
  cin: /^(mutfa|usul|yemek|yemeg|erist|lokanta|tavug|sos|pilav|corba|salata|lahana)/,
  kokteyl: /^sos/,
  puff: /^(bore[gk]|pastry)/,
};

/** Anahtar kelimeden ÖNCEKİ kelime bunlardan biriyse içki değildir: "Alkolsüz kokteyl", "Meyve kokteyli", "Karides kokteyl". */
const FOOD_COMPOUND_PREV: Readonly<Record<string, RegExp>> = {
  kokteyl: /^(alkolsuz|meyve|karides)$/,
  kokteyli: /^(alkolsuz|meyve|karides)$/,
  kokteyller: /^alkolsuz$/,
};

/** Yalnız ardından bu kalıp gelirse sayılan kelimeler: "Efes Pilsen", "Efes 50 cl" biradır; "Efes Döner" işletme/yemek adıdır. */
const REQUIRED_NEXT: Readonly<Record<string, RegExp>> = {
  efes: /^(pilsen|malt|cl$|bira|\d)/,
};

/** Kategori adında hiç sayılmayan kelimeler: kategori "Çin Mutfağı" ya da yalnız "Çin" hemen her zaman mutfak adıdır. */
const CATEGORY_IGNORED_KEYWORDS: ReadonlySet<string> = new Set(['cin']);

function restrictedWords(text: string, ignored?: ReadonlySet<string>): boolean {
  const words = foldTr(text).split(/[^a-z0-9]+/).filter(Boolean);
  return words.some(
    (w, i) =>
      RESTRICTED_KEYWORDS.has(w) &&
      !ignored?.has(w) &&
      !FOOD_COMPOUND_NEXT[w]?.test(words[i + 1] ?? '') &&
      !FOOD_COMPOUND_PREV[w]?.test(words[i - 1] ?? '') &&
      (REQUIRED_NEXT[w]?.test(words[i + 1] ?? '') ?? true),
  );
}

/** Ad/açıklamada alkol, tütün, tüp, ilaç gibi anahtar kelime var mı. */
export function suggestRestricted(...texts: Array<string | null | undefined>): boolean {
  return restrictedWords(texts.filter(Boolean).join(' '));
}

/** Kategori adında anahtar kelime var mı (`cin` sayılmaz; yemek kalıpları sayılmaz). */
export function suggestRestrictedCategory(categoryName: string | null | undefined): boolean {
  return categoryName ? restrictedWords(categoryName, CATEGORY_IGNORED_KEYWORDS) : false;
}

/** Bayrağı kaldırma / otomatik bayrağı reddetme sebebinin en kısa uzunluğu (trim sonrası). */
export const RESTRICTION_REASON_MIN = 3;

export interface RestrictionInput {
  /** İstemcinin gönderdiği bayrak (yoksa undefined). */
  requested: boolean | undefined;
  /** Mevcut ürünün bayrağı; yeni üründe undefined. */
  previous: boolean | undefined;
  /** Kayıttan sonraki ad, açıklama ve kategori adı. */
  name: string;
  description: string | null | undefined;
  categoryName: string | null | undefined;
  /** Ad, açıklama ya da kategori bu istekle değişti mi (yeni üründe true). */
  textChanged: boolean;
  /** `waRestrictedReason`. */
  reason: string | null | undefined;
}

export type RestrictionDecision =
  | { ok: true; restricted: boolean; autoFlagged: boolean; overridden: boolean; reason: string | null }
  | { ok: false; code: 'restriction_reason_required' };

/**
 * "WhatsApp'ta ve web'de satılamaz" bayrağının SUNUCU kararı (00 §9 "Kırmızı çizgi korumaları" madde 4; 04 §6.8).
 * Kural gevşetilmez:
 *   - Bayrak koymak her zaman serbesttir.
 *   - Bayrağı kaldırmak (true → false) sebep ister.
 *   - Ad/açıklama/kategori anahtar kelimeye uyuyorsa ve bu istekle değiştiyse (yeni ürün dahil) bayrak
 *     OTOMATİK konur; istemcinin `false` göndermesi yetmez. Yalnız sebep yazılırsa bayraksız kalır (yanlış
 *     pozitif, ör. "Çin böreği"), bu da denetim kaydına geçer.
 */
export function resolveRestriction(input: RestrictionInput): RestrictionDecision {
  const reason = input.reason?.trim() ? input.reason.trim() : null;
  const hasReason = reason !== null && reason.length >= RESTRICTION_REASON_MIN;
  const wanted = input.requested ?? input.previous ?? false;
  if (wanted) return { ok: true, restricted: true, autoFlagged: false, overridden: false, reason: null };
  if (input.previous === true) {
    // Kaldırma: sebep zorunlu
    if (!hasReason) return { ok: false, code: 'restriction_reason_required' };
    return { ok: true, restricted: false, autoFlagged: false, overridden: true, reason };
  }
  const keyword = suggestRestricted(input.name, input.description) || suggestRestrictedCategory(input.categoryName);
  // Metin değişmeden yazılan sebep de kayda geçer: panelin "denetleyin" uyarısı böyle kapanır
  if (keyword && (input.textChanged || hasReason)) {
    if (hasReason) return { ok: true, restricted: false, autoFlagged: false, overridden: true, reason };
    // Sebep yazılmış ama çok kısa: sessizce bayraklamak yerine sebebi iste
    if (reason !== null) return { ok: false, code: 'restriction_reason_required' };
    return { ok: true, restricted: true, autoFlagged: true, overridden: false, reason: null };
  }
  return { ok: true, restricted: false, autoFlagged: false, overridden: false, reason: null };
}

/**
 * Seçenek bayrağının SUNUCU kararı ("İçecek: Efes Pilsen"). Bayrak yalnız addan doğar, elle konmaz:
 *   - ad (ya da grup adı) değişmediyse önceki bayrak kalır; bayraklı seçenek ancak sebep yazılarak açılır
 *   - ad değiştiyse yeniden bakılır: anahtar kelime varsa bayraklanır (sebep yazılırsa bayraksız kalır), yoksa kalkar
 */
export function resolveOptionRestriction(input: {
  previous: boolean | undefined;
  name: string;
  groupName: string;
  textChanged: boolean;
  reason: string | null | undefined;
}): RestrictionDecision {
  const keyword = suggestRestricted(input.name) || suggestRestrictedCategory(input.groupName);
  const flagged = input.textChanged ? keyword : input.previous === true;
  const none = { ok: true as const, autoFlagged: false, overridden: false, reason: null };
  if (!flagged) return { ...none, restricted: false };
  const reason = input.reason?.trim() ? input.reason.trim() : null;
  if (reason === null) return { ...none, restricted: true, autoFlagged: input.previous !== true };
  if (reason.length < RESTRICTION_REASON_MIN) return { ok: false, code: 'restriction_reason_required' };
  return { ok: true, restricted: false, autoFlagged: false, overridden: true, reason };
}
