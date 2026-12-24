// Admin ve herkese açık uç noktaların sözleşmeleri (14 §6.4, §6.5). API doğrular, web tipleri buradan alır.
// Yanıtlarda son müşteri adı/telefonu/adresi yoktur (05 §A.1 #9); sır/anahtar alanı yoktur (05 §A.1 #8).

import { z } from 'zod';
import { BILLING_PERIODS } from '../plans';
import {
  CANCEL_REASONS,
  CANCELLED_BY,
  EMAIL_CHANNEL_STATES,
  EMAIL_MESSAGE_STATUSES,
  EMAIL_PROVIDERS,
  EMAIL_PURPOSES,
  FEATURE_FLAG_KINDS,
  FULFILLMENT_TYPES,
  JOB_STATUSES,
  LEAD_SOURCES,
  LEAD_STATUSES,
  LEGAL_ENTITY_KINDS,
  LIFECYCLE_STAGES,
  ORDER_CHANNELS,
  ORDER_STATUSES,
  ORDERING_STATES,
  PLAN_CODES,
  QUEUES,
  REJECTION_REASONS,
  SUBSCRIPTION_PAYMENT_METHODS,
  SUBSCRIPTION_STATUSES,
  SUSPENSION_REASONS,
  TENANT_ROLES,
  TEST_KINDS,
  WA_ACCOUNT_STATUSES,
  WA_MODES,
  WA_PROVIDERS,
} from '../enums';
import { dpaStatusSchema } from '../contracts/legal';
import { SUPPORT_NOTE_TAGS } from './support-tags';

const id = z.uuid();
const iso = z.string();
const isoOrNull = z.string().nullable();
const int = z.number().int();

/** Admin yazmalarında gerekçe (05 §A.1 #6). */
export const adminReasonSchema = z
  .string()
  .trim()
  .min(10, 'Gerekçe en az 10 karakter olmalı.')
  .max(500, 'Gerekçe en fazla 500 karakter olabilir.');

const isoInput = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Geçerli bir tarih girin.');

/** Sayfalama (liste yanıtı `{items, nextCursor?}`). */
export const adminCursorQuerySchema = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

// ---------------------------------------------------------------------------
// Özet (A-02)

export const adminOverviewSchema = z.object({
  generatedAt: iso,
  tenantsTotal: int,
  tenantsByStage: z.record(z.enum(LIFECYCLE_STAGES), int),
  newTenants7d: int,
  ordersToday: int,
  revenueTodayKurus: int,
  openNewOrders: int,
  lateNewOrders: int,
  missedOrders24h: int,
  failedJobs: int,
  pendingJobs: int,
  oldestPendingJobAgeSec: int.nullable(),
  waErrorAccounts: int,
  waSilentAccounts: int,
  leadsTotal: int,
  leadsNew: int,
  /** Saklama/imha işi sağlığı (08 §2.8 kabul kriteri): son koşu 48 saatten eskiyse ya da hatalıysa `alert` */
  retention: z.object({
    lastRunAt: isoOrNull,
    error: z.string().nullable(),
    stale: z.boolean(),
    alert: z.boolean(),
  }),
  /** E-posta kanalı (14 §12.6): `state` son denemenin sonucudur, yapılandırma değil. Adres ve içerik taşımaz */
  email: z.object({
    provider: z.enum(EMAIL_PROVIDERS),
    state: z.enum(EMAIL_CHANNEL_STATES),
    pending: int,
    sent24h: int,
    failed24h: int,
    lastErrorCode: z.string().nullable(),
  }),
  /** Abonelik işleri (A-08): para bekleyen ve süresi dolan işletmeler. Telefon ve adres yok */
  billing: z.object({
    planRequests: z.array(
      z.object({
        tenantId: id,
        tenantName: z.string(),
        planCode: z.enum(PLAN_CODES),
        billingPeriod: z.enum(BILLING_PERIODS),
        grossKurus: int,
        createdAt: iso,
      }),
    ),
    /** Denemesi 7 gün içinde bitecek ya da biten (ödemesiz) işletmeler */
    trialsEnding: z.array(z.object({ tenantId: id, tenantName: z.string(), stage: z.enum(LIFECYCLE_STAGES), endsAt: iso })),
    /** Ödenmiş dönemi 7 gün içinde bitecek ya da biten işletmeler */
    periodsEnding: z.array(z.object({ tenantId: id, tenantName: z.string(), stage: z.enum(LIFECYCLE_STAGES), endsAt: iso })),
    /** İptal isteyenler */
    cancellations: z.array(z.object({ tenantId: id, tenantName: z.string(), cancelAt: iso })),
    /** Verisi 30 gün içinde silinecek işletmeler; `deletionEnabled` false iken silme yalnız denenir (kuru çalışma) */
    dataDeletions: z.array(z.object({ tenantId: id, tenantName: z.string(), deletionAt: iso })),
    deletionEnabled: z.boolean(),
  }),
  alerts: z.object({
    missedOrders: z.array(
      z.object({ orderId: id, tenantId: id, tenantName: z.string(), number: int, cancelledAt: isoOrNull }),
    ),
    waProblems: z.array(
      z.object({
        waAccountId: id,
        tenantId: id,
        tenantName: z.string(),
        status: z.enum(WA_ACCOUNT_STATUSES),
        lastError: z.string().nullable(),
        lastWebhookAt: isoOrNull,
        silent: z.boolean(),
      }),
    ),
    failedJobs: z.array(
      z.object({
        id,
        queue: z.string(),
        type: z.string(),
        lastError: z.string().nullable(),
        tenantId: id.nullable(),
        tenantName: z.string().nullable(),
        updatedAt: iso,
      }),
    ),
    newLeads: z.array(
      z.object({
        id,
        name: z.string().nullable(),
        businessName: z.string().nullable(),
        city: z.string().nullable(),
        source: z.string(),
        createdAt: iso,
      }),
    ),
  }),
});
export type AdminOverview = z.infer<typeof adminOverviewSchema>;

// ---------------------------------------------------------------------------
// İşletmeler (A-03, A-04)

export const adminTenantListQuerySchema = adminCursorQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  stage: z.enum(LIFECYCLE_STAGES).optional(),
  /** "Takılan" hazır görünümü (05 §A-03 filtreleri): yalnız kurulumda takılmış işletmeler. */
  stuck: z
    .union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false'), z.boolean()])
    .optional()
    .transform((v) => v === true || v === '1' || v === 'true'),
});

export const adminTenantListItemSchema = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  lifecycleStage: z.enum(LIFECYCLE_STAGES),
  planCode: z.enum(PLAN_CODES),
  suspensionReason: z.enum(SUSPENSION_REASONS).nullable(),
  orderingEnabled: z.boolean(),
  isDemo: z.boolean(),
  city: z.string().nullable(),
  district: z.string().nullable(),
  trialEndsAt: isoOrNull,
  liveAt: isoOrNull,
  createdAt: iso,
  lastOrderAt: isoOrNull,
  orders7d: int,
  waStatus: z.enum(WA_ACCOUNT_STATUSES).nullable(),
  /** 00 §12a madde 8: ortak numara ya da kendi numarası */
  waMode: z.enum(WA_MODES),
  /** Dükkan kodu (ortak numarada QR/#KOD) */
  waCode: z.string().nullable(),
  /** 05 §A.2.2 huni adımı (`tenant_onboarding.step`; satır yoksa 'account_created'). */
  onboardingStep: z.string(),
  /** Adımın son değiştiği an (satır yoksa işletmenin kayıt anı) — "ne zamandan beri bu adımda". */
  onboardingStepAt: iso,
  /** Canlı değil ve aynı adımda ADMIN_ONBOARDING_STUCK_HOURS'tan uzun kaldı. */
  onboardingStuck: z.boolean(),
  /** Son hareket: son (test olmayan) sipariş ya da son üye girişi; hiç yoksa null. */
  lastActivityAt: isoOrNull,
  /**
   * Künyede eksik zorunlu alan var mı (00 §9 "İşletme künyesi"; `tenantImprintMissing`). Vitrini zaten açık
   * işletmede sipariş kesilmez; admin listesinde işaret, panelde kırmızı uyarı gösterilir.
   */
  imprintIncomplete: z.boolean(),
  /** Doğrulama e-postası gitti ama sahip adresini hâlâ doğrulamadı (00 §12a madde 12): adres yanlış ya da kayıt sahte olabilir. */
  emailUnverified: z.boolean(),
});
export type AdminTenantListItem = z.infer<typeof adminTenantListItemSchema>;

export const adminTenantListResponseSchema = z.object({
  items: z.array(adminTenantListItemSchema),
  nextCursor: z.string().optional(),
});
export type AdminTenantListResponse = z.infer<typeof adminTenantListResponseSchema>;

/** Admin sipariş satırı: müşteri adı/telefonu/adresi yok. */
export const adminOrderRowSchema = z.object({
  id,
  number: int,
  branchId: id,
  status: z.enum(ORDER_STATUSES),
  channel: z.enum(ORDER_CHANNELS),
  fulfillmentType: z.enum(FULFILLMENT_TYPES),
  totalKurus: int,
  testKind: z.enum(TEST_KINDS).nullable(),
  placedAt: iso,
  acceptedAt: isoOrNull,
  /** new → accepted süresi (sn) */
  approvalSeconds: int.nullable(),
  rejectionReason: z.enum(REJECTION_REASONS).nullable(),
  cancelReason: z.enum(CANCEL_REASONS).nullable(),
  cancelledBy: z.enum(CANCELLED_BY).nullable(),
});
export type AdminOrderRow = z.infer<typeof adminOrderRowSchema>;

export const adminTenantOrdersQuerySchema = adminCursorQuerySchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
});
export const adminTenantOrdersResponseSchema = z.object({
  items: z.array(adminOrderRowSchema),
  nextCursor: z.string().optional(),
});
export type AdminTenantOrdersResponse = z.infer<typeof adminTenantOrdersResponseSchema>;

export const adminWaAccountSchema = z.object({
  id,
  tenantId: id,
  tenantName: z.string(),
  tenantSlug: z.string(),
  branchId: id,
  branchName: z.string(),
  provider: z.enum(WA_PROVIDERS),
  /** Numara maskeli (05 A-06) */
  displayPhoneMasked: z.string().nullable(),
  status: z.enum(WA_ACCOUNT_STATUSES),
  lastWebhookAt: isoOrNull,
  lastError: z.string().nullable(),
  inbound24h: int,
  outbound24h: int,
  failed24h: int,
  /** Açık saatte 2 saattir webhook yok */
  silent: z.boolean(),
  /** Şube şu an çalışma saatinde mi */
  branchOpen: z.boolean(),
  health: z.enum(['red', 'yellow', 'green']),
});
export type AdminWaAccount = z.infer<typeof adminWaAccountSchema>;

export const adminWaListQuerySchema = z.object({
  problems: z
    .union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false')])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});
/**
 * Ortak numara özeti (00 §12a madde 8): platformun tek WhatsApp numarasının yapılandırması ve son 24 saat. Webhook
 * belirteci gizlidir; yalnız son 4 karakteri gösterilir.
 */
export const adminWaSharedNumberSchema = z.object({
  displayName: z.string(),
  /** Ortak numara (E.164; platformun numarası, müşteri verisi değildir); yapılandırılmamışsa null */
  displayPhone: z.string().nullable(),
  displayPhoneFormatted: z.string().nullable(),
  provider: z.enum(['mock', 'cloud', 'd360', 'twilio']),
  providerLabel: z.string(),
  /** PLATFORM_WA_WEBHOOK_TOKEN tanımlı mı (değilse ortak webhook 404) */
  webhookConfigured: z.boolean(),
  /** Webhook adresi, belirteç maskeli (…/webhooks/wa/shared/••••abcd) */
  webhookUrlMasked: z.string().nullable(),
  /** Ortak webhook'a son olay */
  lastWebhookAt: isoOrNull,
  /** Ortak numaradaki işletmeler / şu an #KOD ile sipariş alabilenler (dükkan listesi yok, O2) */
  shops: z.object({ total: int, selectable: int }),
  /** Platform düzeyi mesajlar (nötr yanıt P09 ve diğer platform yanıtları, yönlendirilemeyen gelenler), son 24 saat */
  platform24h: z.object({ inbound: int, outbound: int, failed: int }),
  health: z.enum(['red', 'yellow', 'green']),
  /** Türkçe sorun/uyarı satırları (boşsa sorun yok) */
  problems: z.array(z.string()),
});
export type AdminWaSharedNumber = z.infer<typeof adminWaSharedNumberSchema>;

export const adminWaListResponseSchema = z.object({
  items: z.array(adminWaAccountSchema),
  summary: z.object({ total: int, red: int, yellow: int, green: int, silent: int }),
  /** Ortak numara özeti (00 §12a madde 8) */
  sharedNumber: adminWaSharedNumberSchema.optional(),
});
export type AdminWaListResponse = z.infer<typeof adminWaListResponseSchema>;

// ---------------------------------------------------------------------------
// Ortak numara "WhatsApp kurulumu" (yalnız platform_owner, izin whatsapp:setup; 15 §6.2a). İki sağlayıcı: 360dialog
// (d360, varsayılan yol: test → webhook'u 360dialog'a kaydet → şablonlar) ve Meta Cloud API doğrudan (cloud: göster →
// test → numara kaydı → abonelik → şablonlar). Gizli değerler (API anahtarı/token, App secret, webhook belirteci) hiçbir
// yanıtta tam dönmez; yalnız son 4 karakter. Meta yolunda webhook adresi ve doğrulama belirteci ayrı, denetlenen "Göster"
// çağrısıyla (POST /admin/whatsapp/setup/reveal) alınır; 360dialog'da adres sunucudan doğrudan kaydedilir.

const setupFieldSchema = z.object({
  /** Değer tanımlı mı */
  set: z.boolean(),
  /** Son 4 karakter (••••1234); tanımsızsa null */
  tail: z.string().nullable(),
});

/** Sonuç satırının tonu (arayüz rengi). */
export const adminWaSetupToneSchema = z.enum(['ok', 'warn', 'bad', 'info']);
export type AdminWaSetupTone = z.infer<typeof adminWaSetupToneSchema>;

export const adminWaSetupStatusSchema = z.object({
  provider: z.enum(['mock', 'cloud', 'd360', 'twilio']),
  providerLabel: z.string(),
  displayName: z.string(),
  /** Ortak numara E.164 (platformun numarası) */
  displayPhone: z.string().nullable(),
  displayPhoneFormatted: z.string().nullable(),
  graphApiVersion: z.string(),
  /** Yönetim çağrılarının taban adresi (graph.facebook.com/v23.0, waba-v2.360dialog.io ya da api.twilio.com) */
  apiBase: z.string(),
  fields: z.object({
    phoneNumberId: setupFieldSchema,
    wabaId: setupFieldSchema,
    apiKey: setupFieldSchema,
    appSecret: setupFieldSchema,
    webhookToken: setupFieldSchema,
    /** WA_VERIFY_TOKEN; isDefault: geliştirme varsayılanı (dev-verify) */
    verifyToken: setupFieldSchema.extend({ isDefault: z.boolean() }),
  }),
  /** Webhook adresi, belirteç maskeli (…/shared/••••abcd) */
  webhookUrlMasked: z.string().nullable(),
  /**
   * Adımlar çalıştırılabilir mi. test/templates: cloud (token + kimlik), d360 (anahtar) ya da twilio (Account SID + Auth Token);
   * register/subscribe yalnız cloud; webhook yalnız d360 (Twilio'da webhook Console'dan elle girilir, 16 §4).
   */
  actions: z.object({ test: z.boolean(), register: z.boolean(), subscribe: z.boolean(), templates: z.boolean(), webhook: z.boolean() }),
  /** Türkçe eksik/uyarı satırları (boşsa kurulum bilgileri tam) */
  problems: z.array(z.string()),
});
export type AdminWaSetupStatus = z.infer<typeof adminWaSetupStatusSchema>;

export const adminWaSetupRevealSchema = z.object({
  /** Meta › WhatsApp › Configuration › Callback URL (tam adres); PLATFORM_WA_WEBHOOK_TOKEN yoksa null */
  webhookUrl: z.string().nullable(),
  /** Meta › Verify token (WA_VERIFY_TOKEN) */
  verifyToken: z.string(),
  /** Abone olunacak webhook alanı */
  webhookField: z.literal('messages'),
});
export type AdminWaSetupReveal = z.infer<typeof adminWaSetupRevealSchema>;

const setupRowSchema = z.object({ label: z.string(), value: z.string(), tone: adminWaSetupToneSchema });

export const adminWaSetupTestSchema = z.object({
  /** Numara kullanıma hazır mı (Cloud API'ye kayıtlı, doğrulanmış, ad onaylı ya da incelemesiz kullanılabilir) */
  ready: z.boolean(),
  phone: z.object({
    id: z.string(),
    displayPhoneNumber: z.string().nullable(),
    verifiedName: z.string().nullable(),
    nameStatus: z.string().nullable(),
    qualityRating: z.string().nullable(),
    codeVerificationStatus: z.string().nullable(),
    platformType: z.string().nullable(),
    throughputLevel: z.string().nullable(),
  }),
  /** Türkçe sonuç satırları */
  rows: z.array(setupRowSchema),
  /** Sonraki adım önerileri */
  hints: z.array(z.string()),
});
export type AdminWaSetupTest = z.infer<typeof adminWaSetupTestSchema>;

export const adminWaSetupRegisterBodySchema = z.object({
  pin: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'PIN 6 haneli bir sayı olmalı.'),
});
export type AdminWaSetupRegisterBody = z.infer<typeof adminWaSetupRegisterBodySchema>;

export const adminWaSetupRegisterSchema = z.object({ ok: z.literal(true), message: z.string() });
export type AdminWaSetupRegister = z.infer<typeof adminWaSetupRegisterSchema>;

export const adminWaSetupSubscriptionSchema = z.object({
  /** WABA'ya en az bir uygulama abone mi */
  subscribed: z.boolean(),
  apps: z.array(z.object({ id: z.string().nullable(), name: z.string().nullable() })),
  message: z.string(),
});
export type AdminWaSetupSubscription = z.infer<typeof adminWaSetupSubscriptionSchema>;

/** 360dialog webhook adresi (GET/POST /admin/whatsapp/setup/webhook; yalnız d360). Adresler belirteç maskeli. */
export const adminWaSetupWebhookSchema = z.object({
  /** 360dialog'da numaraya bir webhook adresi kayıtlı mı */
  configured: z.boolean(),
  /** Kayıtlı adres bu sistemin ortak webhook adresi mi */
  matches: z.boolean(),
  /** Bu istekte 360dialog'a yazıldı mı (GET'te ve adres zaten doğruysa false) */
  changed: z.boolean(),
  /** 360dialog'daki adres (gizli yol parçaları ve sorgu maskeli) */
  urlMasked: z.string().nullable(),
  /** Olması gereken adres (…/webhooks/wa/shared/••••abcd); belirteç yoksa null */
  expectedUrlMasked: z.string().nullable(),
  message: z.string(),
});
export type AdminWaSetupWebhook = z.infer<typeof adminWaSetupWebhookSchema>;

export const adminWaTemplateStatusSchema = z.object({
  name: z.string(),
  audience: z.enum(['customer', 'platform']),
  /** Meta'daki durum (APPROVED, PENDING, REJECTED, PAUSED, DISABLED …); Meta'da yoksa null */
  status: z.string().nullable(),
  statusLabel: z.string(),
  tone: adminWaSetupToneSchema,
  /** Meta'daki kategori (UTILITY beklenir) */
  category: z.string().nullable(),
  /** Meta kategoriyi UTILITY dışına çevirdi: durum bildirimi için kullanılmamalı (02 §5.4) */
  categoryChanged: z.boolean(),
  rejectedReason: z.string().nullable(),
  rejectedReasonLabel: z.string().nullable(),
  /** Koddaki gövde (Meta'ya gönderilen metin) */
  body: z.string(),
});
export type AdminWaTemplateStatus = z.infer<typeof adminWaTemplateStatusSchema>;

export const adminWaTemplatesSchema = z.object({
  templates: z.array(adminWaTemplateStatusSchema),
  summary: z.object({ total: int, approved: int, pending: int, rejected: int, missing: int }),
  /** Yalnız "Şablonları gönder" yanıtında: oluşturulan, zaten var olduğu için atlanan, oluşturulamayan */
  sync: z
    .object({
      created: z.array(z.string()),
      skipped: z.array(z.string()),
      failed: z.array(z.object({ name: z.string(), message: z.string() })),
    })
    .optional(),
});
export type AdminWaTemplates = z.infer<typeof adminWaTemplatesSchema>;

export const adminNoteSchema = z.object({
  id,
  tenantId: id,
  body: z.string(),
  tags: z.array(z.string()),
  authorUserId: id.nullable(),
  authorName: z.string().nullable(),
  createdAt: iso,
});
export type AdminNote = z.infer<typeof adminNoteSchema>;

const noteTagSchema = z.string().refine((t) => SUPPORT_NOTE_TAGS.includes(t), 'Bilinmeyen etiket.');

export const adminNoteCreateSchema = z.object({
  body: z.string().trim().min(1, 'Not boş olamaz.').max(4000, 'Not en fazla 4000 karakter olabilir.'),
  tags: z.array(noteTagSchema).max(12).default([]),
});
export type AdminNoteCreate = z.input<typeof adminNoteCreateSchema>;

export const adminNoteUpdateSchema = z
  .object({
    body: z.string().trim().min(1, 'Not boş olamaz.').max(4000).optional(),
    tags: z.array(noteTagSchema).max(12).optional(),
  })
  .refine((v) => v.body !== undefined || v.tags !== undefined, 'Değiştirilecek alan yok.');
export type AdminNoteUpdate = z.input<typeof adminNoteUpdateSchema>;

export const adminNotesResponseSchema = z.object({ items: z.array(adminNoteSchema) });

export const adminSubscriptionSchema = z.object({
  id,
  planCode: z.enum(PLAN_CODES),
  status: z.enum(SUBSCRIPTION_STATUSES),
  trialEndsAt: isoOrNull,
  currentPeriodEnd: isoOrNull,
  founderDiscountBp: int.nullable(),
  billingPeriod: z.enum(BILLING_PERIODS).nullable(),
  cancelRequestedAt: isoOrNull,
  cancelAt: isoOrNull,
  cancelReason: z.string().nullable(),
  notes: z.string().nullable(),
  updatedAt: iso,
});

export const adminPaymentSchema = z.object({
  id,
  planCode: z.enum(PLAN_CODES),
  billingPeriod: z.enum(BILLING_PERIODS),
  amountKurus: int,
  method: z.enum(SUBSCRIPTION_PAYMENT_METHODS),
  paidAt: iso,
  periodStart: iso,
  periodEnd: iso,
  invoiceNo: z.string().nullable(),
  recordedByName: z.string().nullable(),
  voidedAt: isoOrNull,
  voidReason: z.string().nullable(),
  /** Yalnız son geçerli kayıt geri alınabilir */
  canVoid: z.boolean(),
});
export type AdminPayment = z.infer<typeof adminPaymentSchema>;

export const adminTenantDetailSchema = z.object({
  tenant: z.object({
    id,
    name: z.string(),
    slug: z.string(),
    legalName: z.string().nullable(),
    taxNo: z.string().nullable(),
    taxOffice: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    address: z.string().nullable(),
    /** Künye (00 §9 "İşletme künyesi"; 08 §4.7): tür, MERSİS, KEP, meslek odası ve isteğe bağlı alanlar. */
    legalEntityKind: z.enum(LEGAL_ENTITY_KINDS).nullable(),
    mersisNo: z.string().nullable(),
    kepAddress: z.string().nullable(),
    professionalChamber: z.string().nullable(),
    codeOfConductUrl: z.string().nullable(),
    etbisVerificationId: z.string().nullable(),
    foodRegistrationNo: z.string().nullable(),
    /** Eksik zorunlu künye alanları (boşsa tam). */
    imprintMissing: z.array(z.string()),
    lifecycleStage: z.enum(LIFECYCLE_STAGES),
    suspensionReason: z.enum(SUSPENSION_REASONS).nullable(),
    orderingEnabled: z.boolean(),
    smsFallbackEnabled: z.boolean(),
    botEnabled: z.boolean(),
    planCode: z.enum(PLAN_CODES),
    trialEndsAt: isoOrNull,
    liveAt: isoOrNull,
    webLiveAt: isoOrNull,
    isDemo: z.boolean(),
    /** 00 §12a madde 8: ortak numara ya da kendi numarası */
    waMode: z.enum(WA_MODES),
    /** Dükkan kodu; yalnız platform yöneticisi değiştirir (PATCH waCode) */
    waCode: z.string().nullable(),
    /** Ortak numaranın #KOD'lu wa.me bağlantısı (geçiş, 00 §12a madde 11); kendi numarada ya da numara yoksa null. QR bunu kodlamaz. */
    sharedWaLink: z.string().nullable(),
    /** QR kısa bağlantısı (APP_BASE_URL/q/<kod>; O4): QR'ların kodladığı, vitrine yönlendiren bağlantı; her modda. Kod yoksa null */
    qrUrl: z.string().nullable(),
    createdAt: iso,
    updatedAt: iso,
  }),
  subscription: adminSubscriptionSchema.nullable(),
  billing: z.object({
    /** Sahibin panelden verdiği, bekleyen paket talebi */
    pendingRequest: z
      .object({
        id,
        planCode: z.enum(PLAN_CODES),
        billingPeriod: z.enum(BILLING_PERIODS),
        netKurus: int,
        grossKurus: int,
        documentVersion: z.string(),
        requestedByName: z.string().nullable(),
        createdAt: iso,
      })
      .nullable(),
    payments: z.array(adminPaymentSchema),
  }),
  /** Ayrılan işletmenin verisinin silinmesi (08 §2.8 satır 12) */
  dataDeletion: z.object({
    at: isoOrNull,
    postponed: z.boolean(),
    deletedAt: isoOrNull,
    /** false: silme kapalı, iş yalnız ne yapacağını yazar (TENANT_DELETION_ENABLED) */
    enabled: z.boolean(),
  }),
  branches: z.array(
    z.object({
      id,
      name: z.string(),
      city: z.string(),
      district: z.string(),
      neighborhood: z.string().nullable(),
      phone: z.string().nullable(),
      orderingState: z.enum(ORDERING_STATES),
      isOpenBySchedule: z.boolean(),
      pausedUntil: isoOrNull,
      busyExtraMinutes: int,
      acceptsDelivery: z.boolean(),
      acceptsPickup: z.boolean(),
    }),
  ),
  members: z.array(
    z.object({
      userId: id,
      name: z.string(),
      email: z.string().nullable(),
      /** Adres e-postadaki bağlantıyla doğrulandı mı (işletmenin yazdığı adres sayılmaz); değilse destek ekibi kişinin kendi adresini ekleyebilir (00 §4) */
      emailVerified: z.boolean().optional(),
      phone: z.string().nullable(),
      role: z.enum(TENANT_ROLES),
      branchId: id.nullable(),
      lastLoginAt: isoOrNull,
      disabled: z.boolean(),
      /** Kişi işletmenin davetini henüz kabul etmedi (yetkisi yok) */
      invitePending: z.boolean().optional(),
      hasTotp: z.boolean(),
    }),
  ),
  waAccounts: z.array(adminWaAccountSchema),
  recentOrders: z.array(adminOrderRowSchema),
  stats: z.object({
    ordersTotal: int,
    orders7d: int,
    lastOrderAt: isoOrNull,
    delivered30d: int,
    revenue30dKurus: int,
    missed30d: int,
  }),
  notes: z.array(adminNoteSchema),
  activeImpersonations: z.array(z.object({ sessionId: id, impersonatorName: z.string().nullable(), expiresAt: iso })),
  allowedLifecycleTransitions: z.array(z.enum(LIFECYCLE_STAGES)),
  /** Veri işleme sözleşmesi (DPA) kabul durumu (00 §9 "DPA kabul kaydı"). IP ve tarayıcı bilgisi gösterilmez. */
  dpa: dpaStatusSchema,
  /** İşletmenin e-posta alan sahibi adresini doğruladı mı (14 §12.5). */
  emailVerified: z.boolean(),
  /** Son 20 hesap e-postası: amaç, durum, hata kodu, zaman. Adres ve içerik YOKTUR. */
  emails: z.array(
    z.object({
      id,
      purpose: z.enum(EMAIL_PURPOSES),
      status: z.enum(EMAIL_MESSAGE_STATUSES),
      errorCode: z.string().nullable(),
      attempts: int,
      createdAt: iso,
      sentAt: isoOrNull,
    }),
  ),
});
export type AdminTenantDetail = z.infer<typeof adminTenantDetailSchema>;

export const adminTenantPatchSchema = z.object({
  reason: adminReasonSchema,
  planCode: z.enum(PLAN_CODES).optional(),
  lifecycleStage: z.enum(LIFECYCLE_STAGES).optional(),
  suspensionReason: z.enum(SUSPENSION_REASONS).nullable().optional(),
  orderingEnabled: z.boolean().optional(),
  trialEndsAt: isoInput.nullable().optional(),
  /** Dükkan kodu (A–Z, 0–9; 3–12 karakter, tekil). Türkçe harf ve küçük harf normalize edilir. */
  waCode: z.string().trim().min(1).max(20).optional(),
  /** Ortak numara ↔ kendi numarası. 'own'a geçişte işletme sahibi panelden kendi numarasını bağlar. */
  waMode: z.enum(WA_MODES).optional(),
  subscription: z
    .object({
      status: z.enum(SUBSCRIPTION_STATUSES).optional(),
      founderDiscountBp: z.number().int().min(0).max(10000).nullable().optional(),
    })
    .optional(),
});
export type AdminTenantPatch = z.input<typeof adminTenantPatchSchema>;

// ---------------------------------------------------------------------------
// Elle ödeme kaydı, iptal ve veri silme tarihi (A-08). Yanıt her uçta güncel işletme detayıdır.

/** POST /admin/tenants/:id/payments — alınmış ödemeyi kaydeder; dönem sonunu ilerletir ve hizmeti açar */
export const adminPaymentCreateSchema = z.object({
  planCode: z.enum(PLAN_CODES),
  billingPeriod: z.enum(BILLING_PERIODS),
  /** Hesaba geçen tutar, KDV dahil */
  amountKurus: z.number().int().min(1, 'Tutar 0’dan büyük olmalı.').max(100_000_000),
  method: z.enum(SUBSCRIPTION_PAYMENT_METHODS),
  paidAt: isoInput,
  periodStart: isoInput,
  periodEnd: isoInput,
  invoiceNo: z.string().trim().min(1).max(60).nullable().optional(),
  reason: adminReasonSchema,
});
export type AdminPaymentCreate = z.input<typeof adminPaymentCreateSchema>;

/** POST /admin/tenants/:id/payments/:paymentId/void — hatalı kaydı geri alır (dönem sonu önceki hâline döner) */
export const adminPaymentVoidSchema = z.object({ reason: adminReasonSchema });

/** POST /admin/tenants/:id/plan-request/close — ödemesi gelmeyecek paket talebini kapatır */
export const adminPlanRequestCloseSchema = z.object({ reason: adminReasonSchema });

/** POST /admin/tenants/:id/cancellation — e-postayla gelen iptal talebi ya da vazgeçme */
export const adminCancellationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('schedule'), cancelAt: isoInput.optional(), reason: adminReasonSchema }),
  z.object({ action: z.literal('undo'), reason: adminReasonSchema }),
]);
export type AdminCancellation = z.input<typeof adminCancellationSchema>;

/** POST /admin/tenants/:id/data-deletion/postpone — silme tarihini ileri alır (öne çekilemez) */
export const adminDeletionPostponeSchema = z.object({ until: isoInput, reason: adminReasonSchema });

// ---------------------------------------------------------------------------
// Impersonation (A-09; 00 §4)

/** Destek erişimi gerekçesi (05 A-09): en az 20 karakter. */
export const IMPERSONATION_REASON_MIN = 20;
export const impersonationReasonSchema = z
  .string()
  .trim()
  .min(IMPERSONATION_REASON_MIN, `Gerekçe en az ${IMPERSONATION_REASON_MIN} karakter olmalı.`)
  .max(500, 'Gerekçe en fazla 500 karakter olabilir.');

export const adminImpersonateRequestSchema = z.object({
  reason: impersonationReasonSchema,
  /** Destek kaydı / not numarası */
  ticketRef: z.string().trim().max(60).optional(),
});
export type AdminImpersonateRequest = z.input<typeof adminImpersonateRequestSchema>;

export const adminImpersonateResponseSchema = z.object({
  ok: z.literal(true),
  sessionId: id,
  tenantId: id,
  readOnly: z.literal(true),
  expiresAt: iso,
  redirectTo: z.string(),
});
export type AdminImpersonateResponse = z.infer<typeof adminImpersonateResponseSchema>;

export const adminImpersonationEndResponseSchema = z.object({
  ok: z.literal(true),
  ended: int,
  restored: z.boolean(),
  redirectTo: z.string(),
});
export type AdminImpersonationEndResponse = z.infer<typeof adminImpersonationEndResponseSchema>;

// ---------------------------------------------------------------------------
// İşler / DLQ (A-11)

export const adminJobsQuerySchema = adminCursorQuerySchema.extend({
  status: z.enum(JOB_STATUSES).default('failed'),
  queue: z.enum(QUEUES).optional(),
  type: z.string().trim().max(100).optional(),
});

export const adminJobSchema = z.object({
  id,
  queue: z.string(),
  type: z.string(),
  status: z.enum(JOB_STATUSES),
  attempts: int,
  maxAttempts: int,
  runAt: iso,
  lastError: z.string().nullable(),
  tenantId: id.nullable(),
  tenantName: z.string().nullable(),
  dedupeKey: z.string().nullable(),
  /** Maskeli yük (telefon/adres alanları gizli) */
  payload: z.record(z.string(), z.unknown()),
  createdAt: iso,
  updatedAt: iso,
  finishedAt: isoOrNull,
});
export type AdminJob = z.infer<typeof adminJobSchema>;

export const adminJobsResponseSchema = z.object({
  items: z.array(adminJobSchema),
  nextCursor: z.string().optional(),
  counts: z.object({ pending: int, running: int, failed: int }),
});
export type AdminJobsResponse = z.infer<typeof adminJobsResponseSchema>;

// ---------------------------------------------------------------------------
// Bayraklar (A-13)

export const adminFlagSchema = z.object({
  key: z.string(),
  enabled: z.boolean(),
  kind: z.enum(FEATURE_FLAG_KINDS),
  label: z.string(),
  description: z.string().nullable(),
  /** false: DB'de kayıt yok (varsayılan açık) */
  persisted: z.boolean(),
  updatedAt: isoOrNull,
  updatedByName: z.string().nullable(),
});
export type AdminFlag = z.infer<typeof adminFlagSchema>;

export const adminFlagsResponseSchema = z.object({ items: z.array(adminFlagSchema) });

export const adminFlagPatchSchema = z.object({
  key: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  /** Kill-switch kapatırken zorunlu (≥ 10 karakter) */
  reason: z.string().trim().max(500).optional(),
});
export type AdminFlagPatch = z.input<typeof adminFlagPatchSchema>;

// ---------------------------------------------------------------------------
// Lead'ler (A-20)

export const adminLeadsQuerySchema = adminCursorQuerySchema.extend({
  status: z.enum(LEAD_STATUSES).optional(),
  source: z.string().trim().max(40).optional(),
  q: z.string().trim().max(100).optional(),
});

export const adminLeadSchema = z.object({
  id,
  name: z.string().nullable(),
  businessName: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  city: z.string().nullable(),
  source: z.string(),
  status: z.enum(LEAD_STATUSES),
  notes: z.string().nullable(),
  calculatorInput: z.record(z.string(), z.unknown()).nullable(),
  tenantId: id.nullable(),
  tenantName: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type AdminLead = z.infer<typeof adminLeadSchema>;

export const adminLeadsResponseSchema = z.object({
  items: z.array(adminLeadSchema),
  nextCursor: z.string().optional(),
  counts: z.record(z.enum(LEAD_STATUSES), int),
});
export type AdminLeadsResponse = z.infer<typeof adminLeadsResponseSchema>;

export const adminLeadPatchSchema = z
  .object({
    status: z.enum(LEAD_STATUSES).optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
    /** `won` yalnız bir işletmeye bağlanarak kapanır (05 A-20) */
    tenantId: id.nullable().optional(),
    tenantSlug: z.string().trim().max(60).optional(),
  })
  .refine(
    (v) => v.status !== undefined || v.notes !== undefined || v.tenantId !== undefined || v.tenantSlug !== undefined,
    'Değiştirilecek alan yok.',
  );
export type AdminLeadPatch = z.input<typeof adminLeadPatchSchema>;

// ---------------------------------------------------------------------------
// Denetim (A-18)

export const adminAuditQuerySchema = adminCursorQuerySchema.extend({
  tenantId: id.optional(),
  /** Aktör kullanıcı kimliği ya da e-postası */
  actor: z.string().trim().max(200).optional(),
  /** Aksiyon öneki (ör. 'admin.', 'order.') */
  action: z.string().trim().max(100).optional(),
  impersonation: z
    .union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false')])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});

export const adminAuditEntrySchema = z.object({
  id,
  createdAt: iso,
  action: z.string(),
  entityType: z.string().nullable(),
  entityId: z.string().nullable(),
  tenantId: id.nullable(),
  tenantName: z.string().nullable(),
  actorUserId: id.nullable(),
  actorName: z.string().nullable(),
  actorEmail: z.string().nullable(),
  impersonatorUserId: id.nullable(),
  impersonatorName: z.string().nullable(),
  data: z.record(z.string(), z.unknown()).nullable(),
  ip: z.string().nullable(),
});
export type AdminAuditEntry = z.infer<typeof adminAuditEntrySchema>;

export const adminAuditResponseSchema = z.object({
  items: z.array(adminAuditEntrySchema),
  nextCursor: z.string().optional(),
});
export type AdminAuditResponse = z.infer<typeof adminAuditResponseSchema>;

// ---------------------------------------------------------------------------
// Herkese açık: demo talebi / hesaplayıcı lead'i (14 §6.5; 05 C.5.1, C.4.5)

export const PUBLIC_LEAD_SOURCES = ['demo_form', 'calculator'] as const satisfies readonly (typeof LEAD_SOURCES)[number][];

export const publicLeadRequestSchema = z.object({
  name: z.string().trim().min(2, 'Adını ve soyadını yaz.').max(120, 'Ad en fazla 120 karakter olabilir.'),
  businessName: z.string().trim().min(2, 'İşletmenin adını yaz.').max(160, 'İşletme adı çok uzun.'),
  phone: z.string().trim().min(10, 'Telefonu 0 (5xx) xxx xx xx biçiminde yaz.').max(30, 'Telefonu kontrol et.'),
  city: z.string().trim().min(2, 'İli yaz.').max(80, 'İl adı çok uzun.'),
  source: z.enum(PUBLIC_LEAD_SOURCES).default('demo_form'),
  notes: z.string().trim().max(2000, 'Not en fazla 2000 karakter olabilir.').optional(),
  calculatorInput: z.record(z.string(), z.unknown()).optional(),
  district: z.string().trim().max(80).optional(),
  email: z.email('Geçerli bir e-posta yaz.').max(200).optional(),
  waOptIn: z.boolean().optional(),
  /** Bal küpü: doluysa 204 döner, kayıt açılmaz. */
  website: z.string().max(500).optional(),
});
export type PublicLeadRequest = z.input<typeof publicLeadRequestSchema>;

export const publicLeadResponseSchema = z.object({ ok: z.literal(true) });

/**
 * GET /public/signup-status: yeni işletme kaydı açık mı (signup_open kill-switch'i; 00 §12a madde 10). Kayıt sayfası
 * kapalıyken form yerine "Kayıtlar çok yakında açılıyor" bilgisini gösterir (Cloudflare ortamında kayıt kapalıdır).
 */
export const publicSignupStatusResponseSchema = z.object({ open: z.boolean() });
export type PublicSignupStatus = z.infer<typeof publicSignupStatusResponseSchema>;

