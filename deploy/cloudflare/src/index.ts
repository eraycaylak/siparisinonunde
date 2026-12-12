// Yemek Gelsin — CANLI ORTAM, Cloudflare (00 §12a madde 10; 15 §13).
//
// Tek Worker, tek container örneği ("main"): container içinde PostgreSQL + API (:4000) + worker + web (:3000) çalışır
// (deploy/cloudflare/entrypoint.sh). İki kip (DEPLOY_MODE; iş akışı seçer, scripts/config-modes.mjs; ayarlar src/mode.ts):
//   - domain  (CANLI ORTAM): https://yemekgelsin.net (Custom Domain), workers.dev yedek. Gerçek veri, üretim kipi:
//             DEPLOY_ENV=production, yönetici 2FA'sı zorunlu, geliştirici araçları kapalı (/dev/* ve /api/v1/dev/* burada
//             404), kayıt ve lead formu açık, arama motorlarına açık. Seed yalnız platform yöneticisini ve bayrakları kurar
//             (SEED_MODE=admin; demo verisi yok). Kişisel veri Cloudflare'de (yurt dışı; KVKK m.9 standart sözleşme).
//   - staging (yalnız isteğe bağlı Türkiye VPS'i canlıdayken, VPS_HOST): yalnız workers.dev, gizli: sağlık uçları dışında
//             her yol parolalı; demo verili (SEED_MODE=demo), WhatsApp her zaman simülatör, kendi veri dönemi, noindex.
// Worker (kurallar src/access.ts):
//   - www.yemekgelsin.net → yemekgelsin.net (301); workers.dev'deki sayfa gezinmeleri özel alan adına (302).
//     API ve webhook istekleri workers.dev'de de çalışır.
//   - /api/* isteklerini API'ye (4000), diğerlerini web'e (3000) yönlendirir (Caddy düzeniyle aynı).
//   - Container'ın "yedek.internal" adresine yaptığı istekleri R2'ye yazar/okur (veritabanı ve görsel yedeği);
//     anahtarlar veri dönemi önekiyle (ör. e3/db/son.dump). Container dönemini açılışta alır ve yola yazar (/e3/db);
//     DATA_EPOCH artırılınca yeni container yedek bulamaz, veri sıfırdan kurulur (staging'in dönemi ayrıdır).
//   - Her yanıta "x-yg-ortam: cloudflare" ekler: isteğe bağlı VPS iş akışı DNS geçişinden sonra trafiğin artık Worker'dan
//     gelmediğini bununla anlar (.github/workflows/deploy-production.yml).
//   - Her yanıta güvenlik başlıklarını yazar (HSTS, CSP, nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy;
//     src/security-headers.ts). /api/* ve yüklenen görseller Next.js'e uğramadığı için bu tek yer kapsayıcıdır.
//   - Gelen webhook'u container alamazsa (dağıtım, yeniden başlatma, çökme) ham isteği R2 tamponuna yazar ve sağlayıcıya
//     200 döner; container ayağa kalkınca kayıtlar sırayla geri verilir (src/webhook-spool.ts). Twilio gelen mesaj
//     webhook'unu yeniden teslim etmediği için bu tampon olmadan o mesaj kalıcı olarak kayboluyordu.
//   - 5651 ERİŞİM (TRAFİK) KAYDI (yalnız canlı ortam): her isteğin asgari kaydını (UTC zaman, IP, yöntem, host,
//     belirteçleri maskeli ve sorgusuz yol, durum, kısaltılmış user-agent, Ray ID) yanıttan SONRA bir Durable Object
//     tamponuna (`ErisimKaydiTamponu`) verir; tampon dakikada bir R2'ye toplu yazar (e<dönem>/erisim-kaydi/…), 03:00
//     UTC cron turu 2 yıldan eskisini siler. Gerekçe ve kurallar src/erisim-kaydi.ts; IP günlüğe basılmaz.
//   - 5 dakikalık cron turunda container'ı uyanık tutar, YEDEK YAŞINI yoklar (eskidiyse `yedek_eskidi` uyarısı; saatte
//     bir, damga Durable Object deposunda) ve webhook tamponunu boşaltır (aşağıda `scheduled`).
//   - Aynı turda SÜRÜM EŞİTLER: çalışan container'ın sürümü (`/api/v1/health` version + imaja gömülü imageVersion)
//     Worker'ın APP_VERSION'ından farklıysa, yedek zinciri sağlıklıysa onu SIGTERM ile durdurur, ÇIKMASINI (kapanış
//     yedeği dahil) bekler ve yeni sürümle başlatır. Cloudflare'in uygulama çapındaki rollout'u 15.10.2026'dan beri
//     çalışan örneği değiştirmiyor; kurallar src/surum-yenileme.ts.
// Ortak numara (WhatsApp) alan adı kipinde (src/whatsapp-env.ts): GitHub secret'ları D360_API_KEY ve WA_PHONE tamsa
// 360dialog (varsayılan yol, 15 §6.2); META_WA_TOKEN, META_WA_PHONE_NUMBER_ID, META_APP_SECRET ve WA_PHONE (+ isteğe bağlı
// META_WA_WABA_ID) tamsa Meta Cloud API doğrudan (15 §6.2b); ikisi birlikte verilirse iş akışı durur. Hiçbiri tam değilse
// taklit (mock), yani çalışan WhatsApp yok (vitrinde ve QR'da WhatsApp bağlantısı gösterilmez). SMS her zaman mock.

import { Container, ContainerProxy, getContainer, switchPort } from '@cloudflare/containers';
import { DurableObject } from 'cloudflare:workers';
import {
  BACKUP_TUR_HEADER,
  backupLatestKey,
  epochPrefix,
  isDevToolsPath,
  isNavigation,
  isWebhookPath,
  normalizeDeployMode,
  normalizeEpoch,
  parseBackupPath,
  parseBackupTur,
  r2ProbeKey,
  redirectFor,
  requiresAuth,
} from './access';
import {
  YEDEK_UYARI_SOGUMA_MS,
  uyariGonder,
  yedekDurumunuOku,
  yedekUyariAyrinti,
  yedekUyarisiGerekir,
} from './alert';
import {
  BOSALTMA_ARALIGI_MS,
  TAMPON_ADI,
  bekleyenSonrasi,
  erisimKaydiOlustur,
  erkenBosaltmaAlarmi,
  erisimKaydiniTemizle,
  tamponuBosalt,
  temizlikZamaniMi,
  type TamponDeposu,
} from './erisim-kaydi';
import { containerEnv, modeSettings, type ModeSettings } from './mode';
import { applySecurityHeaders, type SecurityHeaderOptions } from './security-headers';
import {
  SURUM_KAYIT_ANAHTARI,
  kapanisKaniti,
  saglikYanitiniOku,
  surumEsitlemeTuru,
  yedekGuvenliginiOku,
  type KapanisKaniti,
  type SurumKaydi,
  type SurumOkumasi,
  type TurSonucu,
  type YedekGuvenligi,
} from './surum-yenileme';
import {
  DRAIN_HEADER,
  DRAIN_PATH,
  bosOzet,
  runDrain,
  shouldSpool,
  tamponaAlVeOnayla,
  type DrainOzeti,
  type UyariKancasi,
} from './webhook-spool';
import { WA_SECRET_NAMES, whatsappContainerEnv } from './whatsapp-env';

export { ContainerProxy };

interface Env {
  APP: DurableObjectNamespace<AppContainer>;
  /** 5651 erişim kaydı tamponu (tek örnek, ad TAMPON_ADI; src/erisim-kaydi.ts) */
  ERISIM_KAYDI: DurableObjectNamespace<ErisimKaydiTamponu>;
  BACKUPS: R2Bucket;
  /** Sitenin kanonik adresi (https://yemekgelsin.net); scripts/prepare-config.mjs iş akışının SITE_URL'sinden yazar */
  APP_BASE_URL: string;
  /** Veri dönemi: container'a açılışta verilir, R2 anahtarlarının öneki e<DATA_EPOCH>/; artırılınca veri sıfırdan kurulur (15 §13) */
  DATA_EPOCH: string;
  /** Dağıtılan commit (prepare-config yazar); container'da APP_VERSION, sağlık ucunda görünür */
  APP_VERSION?: string;
  /**
   * Dağıtımın kimliği (iş akışı: GitHub run kimliği-denemesi; prepare-config yazar). Container'a GEÇMEZ: yalnız sürüm
   * eşitlemenin döngü korumasının anahtarıdır (src/surum-yenileme.ts) — aynı commit'in yeniden dağıtımı yeni deneme
   * hakkı alır.
   */
  DEPLOY_ID?: string;
  /**
   * domain (canlı ortam, yemekgelsin.net; DEPLOY_ENV=production) | staging (gizli, workers.dev, demo verili; DEPLOY_ENV=dev).
   * Container'ın DEPLOY_ENV, DEV_TOOLS, ADMIN_TOTP_REQUIRED değerleri ve noindex bu kipten türetilir (src/mode.ts).
   */
  DEPLOY_MODE?: string;
  /** Container'daki seed: admin (yalnız platform yöneticisi + bayraklar) | demo (demo işletmeler) */
  SEED_MODE?: string;
  /**
   * Seed hesaplarının parolası (SEED_PASSWORD): canlı ortamda platform yöneticisinin (admin@yemekgelsin.net) parolası;
   * gizli staging'de ayrıca tüm sitenin HTTP Basic parolası
   */
  DEV_PASSWORD: string;
  SESSION_SECRET: string;
  TRACKING_SECRET: string;
  ENCRYPTION_KEY: string;
  WA_VERIFY_TOKEN: string;
  /** Ortak numara webhook yolundaki gizli belirteç (/api/v1/webhooks/wa/shared/<belirteç>); scripts/secrets.mjs üretir */
  PLATFORM_WA_WEBHOOK_TOKEN: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  // Gerçek WhatsApp (isteğe bağlı GitHub secret'ları; iş akışı yalnız doluysa yükler, boşaltılınca siler; 15 §13, §6.2)
  /** 360dialog API anahtarı (varsayılan yol; numara anahtara bağlıdır) */
  D360_API_KEY?: string;
  /** Twilio hesap kimliği (AC…); gönderim adresindeki kimlik (docs/16 §3.1) */
  TWILIO_ACCOUNT_SID?: string;
  /** Twilio Auth Token: gönderim ve webhook imzası (X-Twilio-Signature) */
  TWILIO_AUTH_TOKEN?: string;
  /** Meta sistem kullanıcısı token'ı (süresiz; Meta doğrudan yolu) */
  META_WA_TOKEN?: string;
  /** Ortak numaranın Phone number ID'si */
  META_WA_PHONE_NUMBER_ID?: string;
  /** WhatsApp Business Account ID (admin kurulumundaki abonelik ve şablon adımları) */
  META_WA_WABA_ID?: string;
  /** Meta uygulamasının App secret'ı (webhook imzası) */
  META_APP_SECRET?: string;
  /** Ortak numara, E.164 */
  WA_PHONE?: string;
  // --- İzleme ve dayanıklılık (denetim 2026-10-04 madde 1.6, 1.7, 3.8) ---
  /**
   * Tamponlanan webhook'ları container'a geri verme ucunun (POST /__yg/webhook-drain) paylaşılan sırrı. Tanımsızsa uç
   * 404 döner (yalnız Worker'ın kendi cron'u boşaltır). Değeri koda YAZILMAZ: Worker secret'ı (15 §13).
   */
  WEBHOOK_DRAIN_SECRET?: string;
  /**
   * Kısa JSON uyarıların gönderildiği adres (webhook tamponlandı, drain hatası, container açılmadı). apps/api ile
   * AYNI ad kullanılır (apps/api/src/lib/alert.ts) ve src/mode.ts containerEnv ile container'a da geçirilir, yani
   * tek secret iki katmanı birden açar. Tanımsızsa yalnız günlük satırı kalır.
   */
  ALERT_WEBHOOK_URL?: string;
  /** Container'a geçirilir (apps/api süzgeci): dış kanala gidecek en düşük ağırlık, varsayılan "warning". */
  ALERT_MIN_SEVERITY?: string;
  /**
   * `/api/v1/health/worker` AYRINTILI ÖLÇÜMLERİNİN belirteci (yedek yaşı, disk, bellek; denetim 2026-10-05 bulgu
   * A-2). Uç kimlik doğrulamasızdır: sade alanlar herkese açıktır, ayrıntılar yalnız bu belirteci taşıyan isteğe
   * yazılır (apps/api/src/routes/health.ts `metricsAllowed`). Aşağıdaki yedek gözcüsü, varsa, belirteci gönderir
   * ki `yedek_eskidi` uyarısı yaşı ve eşiği de taşısın; YOKSA uyarı yine gider (karar `warnings` dizisinden
   * verilir, src/alert.ts `yedekDurumunuOku`), yalnız gövdesindeki iki sayı eksilir.
   *
   * ⚠️ DIŞ BAĞIMLILIK: bu değer container'a ancak `src/mode.ts` `PASSTHROUGH_KEYS` listesine eklenirse geçer
   * (ALERT_WEBHOOK_URL ile aynı desen). O satır yazılmadan secret verilse bile API beklenen değeri bilmez ve
   * ayrıntılar gizli kalır (15 §10, §13).
   */
  HEALTH_METRICS_TOKEN?: string;
  /** "1": CSP yalnız rapor kipinde gönderilir (ilk yayında kırılan bir şey var mı diye); src/security-headers.ts */
  CSP_REPORT_ONLY?: string;
}

const API_PORT = 4000;
const WEB_PORT = 3000;
const INSTANCE = 'main';

// --- Yedek (R2) ---------------------------------------------------------------------------------------

/**
 * Container → http://yedek.internal/[e<dönem>/]{db|uploads}: GET son yedek, PUT yeni yedek (+ haftanın günü kopyası,
 * 7 gün). Dönem yoldan okunur (container açılışta aldığı DATA_EPOCH'u yazar; src/access.ts parseBackupPath), Worker'ın
 * o anki DATA_EPOCH'undan değil: yeniden dağıtımda kapanan eski container'ın son yedeği yeni döneme düşmez.
 */
async function handleBackup(request: Request, env: Env): Promise<Response> {
  const target = parseBackupPath(new URL(request.url).pathname);
  if (!target) return new Response('bilinmeyen yedek', { status: 404 });
  const { prefix, kind } = target;
  const ext = kind === 'db' ? 'dump' : 'tar.gz';
  const latestKey = backupLatestKey(prefix, kind);

  if (request.method === 'GET') {
    const obj = await env.BACKUPS.get(latestKey);
    if (!obj) return new Response('yedek yok', { status: 404 });
    return new Response(obj.body, { headers: { 'content-type': 'application/octet-stream' } });
  }
  if (request.method === 'PUT') {
    const body = await request.arrayBuffer();
    if (body.byteLength === 0) return new Response('boş yedek', { status: 400 });
    const day = new Date().getUTCDay();
    // Yedeğin türü (kapanış/döngü) nesnenin üst verisine yazılır: sürüm eşitlemenin kapanış yedeği kanıtı buna bakar
    // (src/access.ts BACKUP_TUR_HEADER). Başlıksız eski entrypoint'in yedeği işaretsiz kalır.
    const tur = parseBackupTur(request.headers.get(BACKUP_TUR_HEADER));
    const options: R2PutOptions = tur ? { customMetadata: { tur } } : {};
    await env.BACKUPS.put(latestKey, body, options);
    await env.BACKUPS.put(`${prefix}${kind}/gun-${day}.${ext}`, body, options);
    return new Response(null, { status: 204 });
  }
  return new Response('yöntem desteklenmiyor', { status: 405 });
}

/** Geçersiz DATA_EPOCH'ta Durable Object kurucusu patlamasın: değer olduğu gibi geçer, entrypoint.sh reddeder. */
function safeEpoch(raw: string | undefined): string {
  try {
    return normalizeEpoch(raw);
  } catch (err) {
    console.error(String(err));
    return String(raw);
  }
}

// --- Container ----------------------------------------------------------------------------------------

export class AppContainer extends Container<Env> {
  defaultPort = WEB_PORT;
  requiredPorts = [WEB_PORT, API_PORT];
  // Son istekten 30 dk sonra uyur (SIGTERM → son yedek). Açık panel (SSE) bağlantısı uyumayı engeller. Canlı ortamda
  // Worker'ın Cron Trigger'ı (5 dk'da bir, aşağıda scheduled) container'ı hiç uyutmaz: uyanış (R2'den geri yükleme +
  // migration) WhatsApp yanıtını 20+ sn geciktiriyordu ve Twilio webhook'u 15 sn'de keser; arka plan işleri (alarm,
  // zaman aşımı iptali, saklama) de ancak container ayaktayken çalışır.
  sleepAfter = '30m';
  enableInternet = true;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    const mode = normalizeDeployMode(env.DEPLOY_MODE);
    const staging = mode === 'staging';
    // Ortak numara kipi: D360_API_KEY + WA_PHONE → 360dialog; TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + WA_PHONE → Twilio;
    // META_* + WA_PHONE → Meta Cloud API; değilse mock. Gizli staging canlı numarayı ASLA kullanmaz (iş akışı
    // secret'ları da yüklemez).
    const wa = whatsappContainerEnv(staging ? {} : env);
    if (wa.conflict) console.error(`WhatsApp: ${wa.conflict}`);
    const someWaSecret = !staging && WA_SECRET_NAMES.some((k) => (env[k] ?? '').trim() !== '');
    console.log(
      `kip: ${mode} (DEPLOY_ENV=${modeSettings(mode).deployEnv}); ` +
        (wa.mode === 'd360'
          ? 'WhatsApp: gerçek numara (360dialog)'
          : wa.mode === 'twilio'
            ? 'WhatsApp: gerçek numara (Twilio)'
            : wa.mode === 'cloud'
              ? 'WhatsApp: gerçek numara (Meta Cloud API)'
              : `WhatsApp: mock (${staging ? 'simülatör' : 'canlı ortamda çalışan WhatsApp yok'})${someWaSecret && wa.missing.length ? `; eksik: ${wa.missing.join(', ')}` : ''}`),
    );
    // Ortam değişkenleri ve gerekçeleri: src/mode.ts containerEnv (DEPLOY_ENV, DEV_TOOLS, 2FA kipten türetilir)
    this.envVars = containerEnv(mode, { ...env, DATA_EPOCH: safeEpoch(env.DATA_EPOCH) }, wa.env);
  }

  /**
   * Container çalışıp iki port da dinliyor mu; değilse başlatır (ilk açılış: geri yükleme + migration ~1 dk).
   * `healthy` kaydı tek başına yetmez: kütüphanenin `stop()`'u durumu değiştirmez ve kayıt, çıkış olayı işlenene kadar
   * `healthy` kalabilir. Süreç gerçekten çıktıysa (`running` false) başlatma yoluna girilir; `startAndWaitForPorts`
   * önce bekleyen durma olaylarını işler (syncPendingStoppedEvents), sonra başlatır.
   */
  async ensureReady(): Promise<boolean> {
    const state = await this.getState();
    if (state.status === 'healthy' && this.ctx.container?.running !== false) return true;
    try {
      await this.startAndWaitForPorts({ ports: [WEB_PORT, API_PORT], cancellationOptions: { portReadyTimeoutMS: 150_000 } });
      return true;
    } catch (err) {
      console.error('container başlatılamadı', err);
      return false;
    }
  }

  override onStart(): void {
    console.log('container başladı');
  }

  override onStop(): void {
    console.log('container durdu');
  }

  override onError(error: unknown): void {
    console.error('container hatası', error);
  }

  // --- Webhook tamponunu boşaltma (denetim 1.7) -------------------------------------------------------
  // Tek container örneği ("main") olduğu için bu Durable Object tamponun tek kapısıdır: aşağıdaki kilitle aynı anda
  // iki boşaltma turu çalışmaz, yani kayıtlar sıra bozulmadan ve tekrarsız geri verilir. Turun kendisi
  // src/webhook-spool.ts runDrain'dedir (denenebilsin diye).
  #drain: Promise<DrainOzeti> | null = null;

  /** Tamponu boşalt; bir tur çalışıyorsa onun sonucu beklenir (yeni tur açılmaz). */
  async drainWebhooks(limit?: number): Promise<DrainOzeti> {
    const calisan = this.#drain;
    if (calisan) return calisan;
    const tur = this.#tur(limit);
    this.#drain = tur;
    try {
      return await tur;
    } finally {
      if (this.#drain === tur) this.#drain = null;
    }
  }

  // --- Yedek gözcüsünün soğuması (denetim 2026-10-05 bulgu B) ----------------------------------------
  // Cron her 5 dakikada bir koşar ve `scheduled` her turda YENİ bir isolate'te çalışabilir: modül değişkeni dizgin
  // olarak güvenilmez. Damga bu Durable Object'in deposunda tutulur (tek container örneği "main" olduğu için tek
  // kapı) — Worker yeniden dağıtılsa bile kaybolmaz.
  static readonly YEDEK_UYARI_ANAHTARI = 'yedekUyariAnMs';

  /**
   * Soğuma dolduysa damgayı `simdiMs` ile tazeler ve `true` döner; dolmadıysa `false`. Damga gönderimden ÖNCE
   * yazılır: uyarı kanalı yavaş/bozuk olsa bile aynı uyarı peş peşe tekrarlanmaz (apps/api `sendAlert` ile aynı
   * yaklaşım). Karar mantığı saf `yedekUyarisiGerekir`'dedir (src/alert.ts, birim testli).
   */
  async yedekUyarisiSirasiMi(simdiMs: number, sogumaMs: number = YEDEK_UYARI_SOGUMA_MS): Promise<boolean> {
    const anahtar = AppContainer.YEDEK_UYARI_ANAHTARI;
    const son = await this.ctx.storage.get<number>(anahtar);
    const sonUyariMs = typeof son === 'number' && Number.isFinite(son) ? son : null;
    // `eskidi: true` verilir: "eşik aşıldı mı" kararı çağıran tarafta verilmiştir, burada yalnız soğuma sorulur.
    if (!yedekUyarisiGerekir({ yasSn: null, esikSn: null, eskidi: true }, sonUyariMs, simdiMs, sogumaMs)) return false;
    await this.ctx.storage.put(anahtar, simdiMs);
    return true;
  }

  // --- Sürüm eşitleme (uygulama kontrollü yeniden başlatma; kurallar ve gerekçe src/surum-yenileme.ts) ----------
  // Tek container örneği ("main") olduğu için bu Durable Object tek kapıdır. Tur SIGTERM'den sonra çıkışı ve yeni
  // container'ın açılışını beklerken 5 dakikayı aşabilir: üst üste gelen cron turu yeni bir tur AÇMAZ, süreni bekler.
  #surum: Promise<TurSonucu> | null = null;

  /** Sürüm eşitleme turu (5 dakikalık cron'dan). Bir tur sürüyorsa onun sonucu döner. */
  async surumuEsitle(): Promise<TurSonucu> {
    const calisan = this.#surum;
    if (calisan) return calisan;
    const tur = this.#surumTuru();
    this.#surum = tur;
    try {
      return await tur;
    } finally {
      if (this.#surum === tur) this.#surum = null;
    }
  }

  /**
   * Çalışan container'a DOĞRUDAN portundan sorar (`ctx.container.getTcpPort`). `containerFetch` KULLANILMAZ: o,
   * container çalışmıyor ya da `healthy` değilse önce BAŞLATIR — kapanış sırasında istemeden yeni container açardı.
   */
  async #containerGovdesi(yol: string): Promise<{ status: number; govde: unknown } | null> {
    const c = this.ctx.container;
    if (!c?.running) return null;
    try {
      const res = await c.getTcpPort(API_PORT).fetch(`http://container${yol}`, { signal: AbortSignal.timeout(10_000) });
      return { status: res.status, govde: await res.json().catch(() => null) };
    } catch {
      return null;
    }
  }

  #surumTuru(): Promise<TurSonucu> {
    return surumEsitlemeTuru({
      hedef: this.env.APP_VERSION,
      dagitim: this.env.DEPLOY_ID,
      kayitOku: () => this.ctx.storage.get(SURUM_KAYIT_ANAHTARI),
      kayitYaz: (kayit: SurumKaydi) => this.ctx.storage.put(SURUM_KAYIT_ANAHTARI, kayit),
      durumOku: async () => ({ calisiyor: this.ctx.container?.running === true, durum: (await this.getState()).status }),
      surumOku: async (): Promise<SurumOkumasi> => {
        const r = await this.#containerGovdesi('/api/v1/health');
        // 200 dışı (veritabanı düştü, açılış sürüyor) sürüm kararı için yeterli değil: okunamadı sayılır, dokunulmaz.
        // Gövdedeki uptimeSec (503'te de var) yine okunur: kapanan container'ı trafiğin açtığı yenisinden ayırır.
        return r ? saglikYanitiniOku(r.status, r.govde) : { okundu: false };
      },
      yedekOku: async (): Promise<YedekGuvenligi> => {
        const r = await this.#containerGovdesi('/api/v1/health/worker');
        return r ? yedekGuvenliginiOku(r.govde) : 'bilinmiyor';
      },
      // SIGTERM'den hemen önce R2'ye yazılabiliyor mu: kapanış yedeği aynı kovaya aynı bağlamayla gider. Yoklama nesnesi
      // yazılıp hemen silinir; herhangi bir hata "yazılamıyor" sayılır (SIGTERM ertelenir).
      r2Yoklama: async () => {
        try {
          const anahtar = r2ProbeKey(epochPrefix(normalizeEpoch(this.env.DATA_EPOCH)));
          await this.env.BACKUPS.put(anahtar, new Date().toISOString());
          await this.env.BACKUPS.delete(anahtar);
          return true;
        } catch (err) {
          console.error('sürüm eşitleme: R2 yazma yoklaması başarısız', err);
          return false;
        }
      },
      // Yalnız SIGTERM: kütüphane `container.signal(15)` çağırıp döner (çıkışı tur bekler). destroy() YOK.
      durdur: () => this.stop('SIGTERM'),
      baslat: () => this.ensureReady(),
      // Kapanış yedeği kanıtı: Worker'ın yedek işleyicisi gövdeyi R2'ye yazmadan 204 dönmez, entrypoint.sh de 204'ü
      // beklemeden kapanmaz. SIGTERM'den SONRA yazılmış ve KAPANIŞ yedeği olarak işaretli (customMetadata.tur) döküm
      // varsa kapanış yedeği inmiştir; zaman tek başına yetmez (süren döngü yedeği de SIGTERM'den sonra inebilir).
      // Not: anahtar Worker'ın ŞU ANKİ dönemidir; dağıtım DATA_EPOCH'u değiştirdiyse eski container eski döneme yazar.
      kapanisYedegi: async (sigtermMs: number): Promise<KapanisKaniti> => {
        try {
          const obj = await this.env.BACKUPS.head(backupLatestKey(epochPrefix(normalizeEpoch(this.env.DATA_EPOCH)), 'db'));
          return kapanisKaniti(obj ? { yuklenmeMs: obj.uploaded.getTime(), tur: obj.customMetadata?.tur ?? null } : null, sigtermMs);
        } catch {
          return 'bilinmiyor';
        }
      },
      uyar: (olay, ayrinti) => uyariGonder(this.env.ALERT_WEBHOOK_URL, olay, ayrinti),
      bekle: (ms: number) =>
        new Promise<void>((r) => {
          setTimeout(r, ms);
        }),
      simdi: () => Date.now(),
    });
  }

  async #tur(limit?: number): Promise<DrainOzeti> {
    const state = await this.getState();
    // Container ayakta değilken boşaltmak isteği 150 sn bekletir: kayıtlar sonraki tura kalsın
    if (state.status !== 'healthy') return bosOzet();
    return runDrain({
      bucket: this.env.BACKUPS,
      epoch: safeEpoch(this.env.DATA_EPOCH),
      limit,
      uyar: (olay, ayrinti) => uyariGonder(this.env.ALERT_WEBHOOK_URL, olay, ayrinti),
      drainSecret: this.env.WEBHOOK_DRAIN_SECRET,
      baseUrl: this.env.APP_BASE_URL,
      gonder: (istek) => this.containerFetch(istek, API_PORT),
    });
  }
}

AppContainer.outboundByHost = {
  'yedek.internal': (request: Request, env: Env) => handleBackup(request, env),
};

// --- 5651 erişim kaydı tamponu --------------------------------------------------------------------------

/**
 * Erişim kaydı tamponu (tek örnek, ad "erisim"): Worker her istekten sonra `ekle` ile bir NDJSON satırı verir; satır
 * DO'nun SQLite deposuna yazılır (DO bellekten atılsa da kaybolmaz) ve bir alarm kurulur. Alarm dakikada bir tamponu
 * R2'ye toplu yazar (src/erisim-kaydi.ts tamponuBosalt). Alarm turları birbiriyle çakışmaz; tur sürerken gelen satırlar
 * daha büyük id alır ve silinmez (silme yalnız okunan son id'ye kadardır).
 *
 * KİŞİSEL VERİ: satırlar tam IP taşır. Buradaki hiçbir günlük satırı satır içeriğini, IP'yi ya da yolu YAZMAZ; yalnız
 * sayı ve hata türü. Okuma ucu YOKTUR (RPC'de de yok): kayıt yalnız R2 konsolundan, adli/idari talepte okunur.
 */
export class ErisimKaydiTamponu extends DurableObject<Env> {
  #tabloHazir = false;
  /** Bellekteki ipucu: alarm kurulu mu (her `ekle`de depoya sormamak için). DO yeniden yüklenince false olur. */
  #alarmKurulu = false;
  /** Bellekteki yaklaşık bekleyen satır sayısı (erken boşaltma kararı için); DO yüklenince bir kez COUNT ile dolar. */
  #bekleyen: number | null = null;
  /** Son başarısız boşaltmanın zamanı: geri çekilme (erken boşaltma alarmı 1 dk dolmadan öne çekilmez). */
  #sonHataMs: number | null = null;

  #sql(): SqlStorage {
    const sql = this.ctx.storage.sql;
    if (!this.#tabloHazir) {
      sql.exec('CREATE TABLE IF NOT EXISTS kayitlar (id INTEGER PRIMARY KEY AUTOINCREMENT, satir TEXT NOT NULL)');
      this.#tabloHazir = true;
    }
    return sql;
  }

  #say(): number {
    const satir = this.#sql().exec<{ n: number }>('SELECT COUNT(*) AS n FROM kayitlar').one();
    return Number(satir.n) || 0;
  }

  #depo(): TamponDeposu {
    const sql = this.#sql();
    return {
      oku: (limit) =>
        sql
          .exec<{ id: number; satir: string }>('SELECT id, satir FROM kayitlar ORDER BY id LIMIT ?', limit)
          .toArray()
          .map((r) => ({ id: Number(r.id), satir: String(r.satir) })),
      sil: (sonId) => {
        sql.exec('DELETE FROM kayitlar WHERE id <= ?', sonId);
      },
    };
  }

  /** Bir kayıt satırı (JSON) ekler. Hata atarsa çağıran yalnız günlüğe yazar; istek etkilenmez. */
  async ekle(satir: string): Promise<void> {
    this.#sql().exec('INSERT INTO kayitlar (satir) VALUES (?)', satir);
    this.#bekleyen = (this.#bekleyen ?? this.#say() - 1) + 1;
    const erken = erkenBosaltmaAlarmi({ bekleyen: this.#bekleyen, sonHataMs: this.#sonHataMs, simdi: Date.now() });
    if (erken !== null) {
      // Dakika dolmadan boşalt: alarmı hemen çalışacak şekilde öne çek (boşaltma tek yoldan, alarmdan yürür)
      await this.ctx.storage.setAlarm(erken);
      this.#alarmKurulu = true;
      return;
    }
    if (!this.#alarmKurulu) {
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + BOSALTMA_ARALIGI_MS);
      this.#alarmKurulu = true;
    }
  }

  override async alarm(): Promise<void> {
    this.#alarmKurulu = false;
    if (this.#bekleyen === null) this.#bekleyen = this.#say();
    try {
      const ozet = await tamponuBosalt(this.#depo(), {
        kova: this.env.BACKUPS,
        epoch: safeEpoch(this.env.DATA_EPOCH),
        simdi: () => Date.now(),
      });
      this.#sonHataMs = null;
      // Tur sırasında `ekle` ile gelen satırlar sayaca zaten eklendi; yazılıp silinenler düşülür (COUNT taraması yok)
      this.#bekleyen = bekleyenSonrasi(this.#bekleyen ?? 0, ozet.satir);
      if (ozet.satir > 0) console.log(`erişim kaydı: ${ozet.satir} satır, ${ozet.nesne} nesne R2'ye yazıldı`);
    } catch (err) {
      // Satırlar tamponda kalır; 1 dk sonra yeniden denenir (geri çekilme: `ekle` bu sürede alarmı öne çekmez).
      // Yarıda kalan turda silinmiş satırlar olabilir; sayaç bir sonraki DO yüklenişinde COUNT ile düzelir.
      this.#sonHataMs = Date.now();
      // Hata metni yalnız tür/ileti (satır içeriği değil).
      console.error(`erişim kaydı: R2'ye yazılamadı, satırlar tamponda bekliyor (${String(err).slice(0, 200)})`);
    }
    if ((this.#bekleyen ?? 0) > 0 && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + BOSALTMA_ARALIGI_MS);
      this.#alarmKurulu = true;
    }
  }
}

/**
 * İsteğin erişim kaydını tampona verir (yalnız ctx.waitUntil ile; yanıtı bekletmez). Hata atmaz: kayıt yazılamazsa
 * istek etkilenmez, günlüğe yalnız hata iletisi düşer (IP ve yol ASLA basılmaz).
 */
async function erisimKaydiniTamponaVer(env: Env, satir: string): Promise<void> {
  try {
    await env.ERISIM_KAYDI.get(env.ERISIM_KAYDI.idFromName(TAMPON_ADI)).ekle(satir);
  } catch (err) {
    console.error(`erişim kaydı tampona yazılamadı (${String(err).slice(0, 200)})`);
  }
}

// --- Worker -------------------------------------------------------------------------------------------

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** HTTP Basic: kullanıcı adı serbest, parola DEV_PASSWORD. */
function authorized(request: Request, env: Env): boolean {
  if (!env.DEV_PASSWORD) return false;
  const header = request.headers.get('authorization') ?? '';
  const [scheme, encoded] = header.split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !encoded) return false;
  let decoded = '';
  try {
    decoded = new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const password = decoded.slice(decoded.indexOf(':') + 1);
  return timingSafeEqual(password, env.DEV_PASSWORD);
}

const unauthorized = () =>
  new Response('Yemek Gelsin staging: parola gerekli.', {
    status: 401,
    headers: {
      'www-authenticate': 'Basic realm="Yemek Gelsin staging", charset="UTF-8"',
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });

/** Canlı ortamda geliştirici araçları yoktur: container'a gitmeden 404. */
const devToolsNotFound = () =>
  new Response('Bulunamadı.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

const STARTING_PAGE = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5"><title>Başlatılıyor · Yemek Gelsin</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;background:#faf7f2;color:#1f2937;text-align:center}</style></head>
<body><main><h1 style="font-size:1.25rem">Sistem başlatılıyor</h1><p>Site bir süre kullanılmadığı için uykudaydı. Sayfa birkaç saniye içinde kendiliğinden yenilenecek.</p></main></body></html>`;

/**
 * Ortam ve güvenlik başlıkları: her yanıtta "x-yg-ortam: cloudflare" (isteğe bağlı VPS iş akışı trafiğin Worker'dan mı
 * geldiğini bununla ayırır); gizli staging'de ayrıca "x-robots-tag: noindex, nofollow" (canlı ortam arama motorlarına
 * açıktır). Güvenlik başlıkları (HSTS, CSP, nosniff…) buradan geçen HER yanıta yazılır — /api/* ve yüklenen görseller
 * (/api/v1/uploads/*) dahil, çünkü o yanıtlar Next.js'e hiç uğramaz (src/security-headers.ts; denetim 3.8).
 */
function withEnvHeaders(res: Response, settings: ModeSettings, guvenlik: SecurityHeaderOptions): Response {
  const out = new Response(res.body, res);
  out.headers.set('x-yg-ortam', 'cloudflare');
  if (settings.noindex) out.headers.set('x-robots-tag', 'noindex, nofollow');
  applySecurityHeaders(out.headers, guvenlik);
  return out;
}

/**
 * Gelen webhook'u R2 tamponuna yazıp sağlayıcıya 200 döner (ayrıntı: src/webhook-spool.ts tamponaAlVeOnayla).
 * Uyarı gönderimi yanıtı bekletmez: ctx.waitUntil ile istekten sonra sürer.
 */
const tamponaAl = (env: Env, ctx: ExecutionContext, request: Request, url: URL, govde: ArrayBuffer, neden: string) => {
  const uyar: UyariKancasi = (olay, ayrinti) => ctx.waitUntil(uyariGonder(env.ALERT_WEBHOOK_URL, olay, ayrinti));
  return tamponaAlVeOnayla(
    { bucket: env.BACKUPS, epoch: safeEpoch(env.DATA_EPOCH), uyar },
    { yontem: request.method, yol: `${url.pathname}${url.search}`, basliklar: request.headers, govde },
    neden,
  );
};

/**
 * POST /__yg/webhook-drain — tamponu container'a geri verir. Paylaşılan sır (WEBHOOK_DRAIN_SECRET) zorunludur;
 * sır tanımsız ya da yanlışsa ucun varlığı bile belli olmasın diye 404 döner. Worker'ın kendi Cron Trigger'ı bu uca
 * HTTP ile değil doğrudan (RPC) gider, yani sır yoksa da zamanlanmış boşaltma çalışır.
 */
async function handleDrain(request: Request, env: Env): Promise<Response> {
  const json = (govde: unknown, status: number) =>
    new Response(JSON.stringify(govde), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  // Sır ÖNCE bakılır: yanlış ya da eksik sırda yöntem hatası bile dönülmez (405 "yöntem desteklenmiyor" yanıtı
  // ucun var olduğunu açığa vuruyordu; gizli staging'de parola kapısını da atlıyordu).
  const sir = (env.WEBHOOK_DRAIN_SECRET ?? '').trim();
  const verilen = request.headers.get(DRAIN_HEADER) ?? '';
  if (!sir || !timingSafeEqual(verilen, sir)) return devToolsNotFound();
  if (request.method !== 'POST') {
    return new Response('yöntem desteklenmiyor', { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } });
  }
  try {
    return json(await getContainer(env.APP, INSTANCE).drainWebhooks(), 200);
  } catch (err) {
    console.error('webhook drain ucu hatası', err);
    return json({ ok: false, hata: 'drain başarısız' }, 500);
  }
}

/**
 * Container'ı arka planda uyandırır, ayağa kalkarsa tamponu boşaltır. Yanıtı bekletmemek için yalnız
 * `ctx.waitUntil` ile çağrılır; hata atmaz (tur başarısız olursa kayıtlar R2'de durur, 5 dakikalık cron yeniden dener).
 */
async function uyandirVeBosalt(app: DurableObjectStub<AppContainer>): Promise<void> {
  try {
    if (await app.ensureReady()) await app.drainWebhooks();
    else console.error('webhook tamponu: container açılmadı, kayıtlar sonraki tura kaldı');
  } catch (err) {
    console.error('webhook tamponu boşaltılamadı (container uyandırma)', err);
  }
}

/**
 * İsteğin asıl işleyicisi (yönlendirme, parola, container'a aktarma, webhook tamponu). `fetch` bunu sarar ve canlı
 * ortamda yanıtın durum koduyla 5651 erişim kaydını yazar.
 */
async function istegiIsle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const accept = request.headers.get('accept');
  const navigation = isNavigation(request.method, accept);
  const mode = normalizeDeployMode(env.DEPLOY_MODE);
  const settings = modeSettings(mode);
  const guvenlik: SecurityHeaderOptions = {
    https: url.protocol === 'https:',
    cspReportOnly: (env.CSP_REPORT_ONLY ?? '').trim() === '1',
  };

  // Tamponu boşaltma ucu: paylaşılan sırla korunur, container'a hiç gitmez (yönlendirme ve parola kapısından önce)
  if (url.pathname === DRAIN_PATH) return withEnvHeaders(await handleDrain(request, env), settings, guvenlik);

  // www → kök alan adı (301); workers.dev'deki sayfa gezinmeleri → özel alan adı (302). Container gerekmez.
  const redirect = redirectFor(url, request.method, accept, env.APP_BASE_URL);
  if (redirect) {
    return withEnvHeaders(new Response(null, { status: redirect.status, headers: { location: redirect.location } }), settings, guvenlik);
  }
  // Canlı ortamda geliştirici araçları 404; gizli staging'de sağlık uçları dışında her yol parolalı
  if (settings.blockDevTools && isDevToolsPath(url.pathname)) return withEnvHeaders(devToolsNotFound(), settings, guvenlik);
  if (requiresAuth(url.pathname, mode) && !authorized(request, env)) return withEnvHeaders(unauthorized(), settings, guvenlik);

  // Gelen webhook (POST): gövde belleğe alınır ki container alamazsa R2 tamponuna yazılabilsin (denetim 1.7).
  // Yalnız webhook yolları; GET /webhooks/* (Meta doğrulaması) canlı yanıt ister, tamponlanmaz.
  const webhookPost = request.method === 'POST' && isWebhookPath(url.pathname);
  const govde = webhookPost ? await request.arrayBuffer() : null;

  const app = getContainer(env.APP, INSTANCE);
  const state = await app.getState();
  let yenidenAyaktaMi = false;
  if (state.status !== 'healthy') {
    if (navigation) {
      // Uyuyan container'ı arka planda uyandır; kullanıcı bekleme sayfası görür
      ctx.waitUntil(app.ensureReady());
      return withEnvHeaders(
        new Response(STARTING_PAGE, {
          status: 503,
          headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '5', 'cache-control': 'no-store' },
        }),
        settings,
        guvenlik,
      );
    }
    // Gelen webhook: container'ın AÇILMASINI BEKLEMEDEN tampona yazılır ve sağlayıcıya 200 dönülür. Beklemek üç
    // şeyi birden bozuyordu: (1) ensureReady 150 sn'ye kadar sürer, Twilio 15 sn'de keser; (2) istemci koparsa
    // Worker iptal edilebilir ve kayıt hiç yazılmaz — tam da önlenmek istenen kayıp; (3) bekleyen isteklerin
    // tampon zaman damgası geliş sırasını değil bekleyişin bittiği anı gösterir, yani mesaj SIRASI bozulur
    // (sohbet durumu sıraya duyarlı). Container arka planda uyandırılır, hemen ardından tampon sırayla boşaltılır.
    if (govde) {
      const yanit = await tamponaAl(env, ctx, request, url, govde, 'container_hazir_degil');
      if (yanit.ok) {
        ctx.waitUntil(uyandirVeBosalt(app));
        return withEnvHeaders(yanit, settings, guvenlik);
      }
      // Tampona yazılamadı (R2 erişilemez; uyarı tamponaAl içinde verildi): container'ı bekleyip isteği doğrudan
      // iletmeyi dene — 200 dönmek kaydı olmayan bir kayba onay vermek olurdu.
    }
    if (!(await app.ensureReady())) {
      // Uyarı burada gönderilmez: container düştüğünde her istek bir uyarı üretir ve kanalı boğar. Uyarıyı 5
      // dakikalık uyanık tutma turu verir (aşağıdaki scheduled); webhook yolu ise her hâlde uyarı üretir.
      console.error('container başlatılamadı (istek 503)');
      return withEnvHeaders(new Response('Sistem başlatılamadı, biraz sonra tekrar deneyin.', { status: 503 }), settings, guvenlik);
    }
    yenidenAyaktaMi = true;
  }

  // Container yeni ayağa kalktı: tamponda bekleyen kayıt olabilir, sırayla geri verilir (yanıtı bekletmez).
  if (yenidenAyaktaMi) {
    ctx.waitUntil(app.drainWebhooks().then(() => undefined, (err) => console.error('webhook drain başlatılamadı', err)));
  }

  // Uygulama gerçek istemci IP'sini X-Forwarded-For'dan okur (Fastify trustProxy); Basic parola (staging) içeriye iletilmez
  const headers = new Headers(request.headers);
  headers.delete('authorization');
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) headers.set('x-forwarded-for', ip);
  headers.set('x-forwarded-proto', 'https');
  headers.set('x-forwarded-host', url.host);
  // Webhook gövdesi okunduğu için istek yeniden kurulur (okunmuş gövdeli istek aktarılamaz). Gövdenin KOPYASI
  // verilir: container yanıtı 5xx gelirse tampona yazılacak baytlar her durumda elimizde kalsın.
  const forwarded = govde
    ? new Request(url.toString(), { method: request.method, headers, body: govde.slice(0) })
    : new Request(request, { headers });

  const port = url.pathname.startsWith('/api/') ? API_PORT : WEB_PORT;
  try {
    const res = await app.fetch(switchPort(forwarded, port));
    // Container isteği aldı ama sunucu hatası döndü (DB düştü, süreç çöktü): webhook'u kaybetme, tampona al.
    // 401/404 gibi geçerli retler olduğu gibi sağlayıcıya döner (shouldSpool).
    if (govde && shouldSpool(res.status)) {
      return withEnvHeaders(await tamponaAl(env, ctx, request, url, govde, `container_${res.status}`), settings, guvenlik);
    }
    return withEnvHeaders(res, settings, guvenlik);
  } catch (err) {
    if (govde) {
      console.error('webhook container\'a iletilemedi', err);
      return withEnvHeaders(await tamponaAl(env, ctx, request, url, govde, 'container_hatasi'), settings, guvenlik);
    }
    throw err;
  }
}

export default {
  /**
   * Canlı ortamda HER isteğin (yönlendirme, 401, 404 ve hata dahil) erişim kaydı yanıt belirlendikten sonra
   * ctx.waitUntil ile tampona verilir. İşleyici hata atarsa durum 500 yazılır (istemci 5xx alır). Gizli staging'de
   * kayıt yoktur (src/mode.ts erisimKaydi).
   */
  async fetch(request, env, ctx): Promise<Response> {
    if (!modeSettings(normalizeDeployMode(env.DEPLOY_MODE)).erisimKaydi) return istegiIsle(request, env, ctx);
    let durum = 500;
    try {
      const yanit = await istegiIsle(request, env, ctx);
      durum = yanit.status;
      return yanit;
    } finally {
      ctx.waitUntil(erisimKaydiniTamponaVer(env, JSON.stringify(erisimKaydiOlustur(request, durum, Date.now()))));
    }
  },

  /**
   * Uyanık tutma (Cron Trigger, wrangler.jsonc triggers.crons): canlı ortamda container'a 5 dk'da bir sağlık isteği gider;
   * her istek uyku sayacını (sleepAfter) sıfırlar, container uyumaz. Uyuyorsa uyandırılır (ör. dağıtımdan sonra).
   * Maliyet: basic örnek sürekli açık ≈ 7 $/ay (bellek + disk sağlanan kaynağa, CPU yalnız kullanıma göre; 15 §13).
   * Gizli staging'de çalışmaz (config-modes.mjs tetikleyiciyi de siler).
   *
   * Tur önce SÜRÜM EŞİTLER (0), sonra ÜÇ iş yapar; her biri kendi try'ındadır (biri patlayınca diğerleri çalışmalı):
   *   0. Sürüm eşitleme (src/surum-yenileme.ts): çalışan container'ın ortamı ya da imajı (`version`/`imageVersion`)
   *      Worker'ın APP_VERSION'ından farklıysa (en az 4 dk süredir) yedek kapısı → SIGTERM → çıkış → yeni sürümle
   *      başlatma. ensureReady'den ÖNCE koşar ki eski container çıktıktan sonraki başlatmayı (kapanış yedeği kanıtıyla)
   *      kendisi yapsın. Container GERÇEKTEN kapanıyorsa (`bekle_cikis`) tur burada biter: kapanan container'a sağlık
   *      yoklaması boşuna `uyanik_tutma_hatasi` üretirdi. Sinyal ulaşmadıysa ya da trafik yeni bir container açtıysa
   *      karar `bekle_cikis` DEĞİLDİR (yineleme / `kapanis_bitti`), yani yoklama ve tampon boşaltma sürer.
   *   1. `/api/v1/health` — canlılık; 200 değilse `uyanik_tutma_hatasi`.
   *   2. `/api/v1/health/worker` — yedek gözcüsü; yedek eşikten eskiyse `yedek_eskidi` (soğuma: saatte bir,
   *      damga Durable Object deposunda). Yedek yaşını başka hiçbir yoklama görmüyordu (denetim 2026-10-05 bulgu B).
   *      Varsa `HEALTH_METRICS_TOKEN` başlığıyla sorar: uyarı gövdesine yaş ve eşik de girsin (bulgu A-2).
   *   3. Webhook tamponunu boşaltma (denetim 1.7).
   */
  async scheduled(controller, env, ctx): Promise<void> {
    const mode = normalizeDeployMode(env.DEPLOY_MODE);
    // 5651 erişim kaydının 2 yıllık saklaması: günde bir (03:00 UTC turu), container'dan BAĞIMSIZ (container düşse de
    // süresi dolan kayıt silinir). Silme idempotenttir: kaçan tur ertesi gün telafi edilir. KİPTEN BAĞIMSIZDIR: aynı
    // Worker gizli staging'e geçse (kayıt tutmayı bırakır) de canlı dönemde yazılmış kayıtlar paylaşılan kovada süresiz
    // kalmasın (KVKK m.7). Silme yalnız `erisim-kaydi/` öneklerine dokunur; staging verisine zarar vermez.
    if (temizlikZamaniMi(controller.scheduledTime)) {
      ctx.waitUntil(
        erisimKaydiniTemizle(env.BACKUPS, controller.scheduledTime).then(
          (ozet) => console.log(`erişim kaydı saklama: ${ozet.gun} gün, ${ozet.nesne} nesne silindi${ozet.yarim ? ' (kalan yarın)' : ''}`),
          async (err) => {
            console.error('erişim kaydı saklama temizliği başarısız', err);
            await uyariGonder(env.ALERT_WEBHOOK_URL, 'erisim_kaydi_temizlenemedi', { hata: String(err).slice(0, 200) });
          },
        ),
      );
    }
    if (mode !== 'domain') return;
    ctx.waitUntil(
      (async () => {
        const app = getContainer(env.APP, INSTANCE);
        // 0. Sürüm eşitleme: kendi try'ında, hatası uyanık tutmayı DURDURMAZ (kayıt her adımdan önce yazıldığı için
        // sonraki tur kaldığı yerden sürer).
        try {
          const sonuc = await app.surumuEsitle();
          if (sonuc.eylem === 'bekle_cikis') {
            console.log('uyanık tutma: container sürüm yenilemesi için kapanıyor; tur atlandı (çıkış sonraki turda beklenir)');
            return;
          }
        } catch (err) {
          console.error('sürüm eşitleme hatası', err);
        }
        try {
          if (!(await app.ensureReady())) {
            console.error('uyanık tutma: container başlatılamadı');
            await uyariGonder(env.ALERT_WEBHOOK_URL, 'container_baslatilamadi', { kaynak: 'uyanik_tutma' });
            return;
          }
          // Sağlık yoklaması kendi try'ındadır: yoklama patlasa bile AŞAĞIDAKİ tampon boşaltma çalışmalı — yoksa
          // bozuk bir /health ucu tamponu süresiz rehin alır (kayıtlar her turda atlanır).
          try {
            const res = await app.fetch(switchPort(new Request('http://container/api/v1/health'), API_PORT));
            if (!res.ok) {
              console.error(`uyanık tutma: sağlık ucu ${res.status}`);
              await uyariGonder(env.ALERT_WEBHOOK_URL, 'uyanik_tutma_hatasi', { durum: res.status });
            }
          } catch (err) {
            console.error('uyanık tutma: sağlık yoklaması başarısız', err);
            await uyariGonder(env.ALERT_WEBHOOK_URL, 'uyanik_tutma_hatasi', { hata: String(err).slice(0, 200) });
          }
          // Yedek gözcüsü (denetim 2026-10-05 bulgu B): yedek yaşını YALNIZ `/health/worker` görür, yukarıdaki
          // canlılık yoklaması ise sade `/health`'e gider. Bu ikinci yoklama olmadan "günlerce yazılamayan yedek"in
          // hiçbir haber yolu yoktu. Kendi try'ındadır: patlasa bile aşağıdaki tampon boşaltma çalışır.
          // Durum kodu BİLEREK sorgulanmaz: bu yoklamanın işi yalnız yedek yaşıdır, gövde 503'te de aynı alanları
          // taşır. `ok:false` (veritabanı düştü, kuyruk gecikti, iş takıldı) burada uyarıya ÇEVRİLMEZ; o sinyalin
          // haber yolu dış izlemedir (docs/17 §1 E-2).
          // AÇIK KÖR NOKTA (denetim 2026-10-04, "uyanık tutma cron'u yalnız /health'i çağırıyor"; E-2 kurulana
          // kadar açık): worker DÖNGÜSÜ asılırsa süreç ölmediği için `/health` 200 kalır ve yukarıdaki canlılık
          // uyarısı üretilmez, `/health/worker` 503 döner ama bu tur onu okumaz. Süreç gerçekten ölürse
          // entrypoint.sh `wait -n` container'ı düşürür ve hâl U-13/U-14'e düşer; asılma o ağa takılmaz.
          try {
            // Belirteç varsa gönderilir: `lastBackupAgeSec`/`maxBackupAgeSec` yalnız o zaman gövdede olur (denetim
            // 2026-10-05 bulgu A-2). Yoksa başlık hiç yazılmaz ve karar `warnings` dizisinden verilir — uyarı
            // gider, gövdesinde yaş ve eşik olmaz (`yedekUyariAyrinti` bilinmeyen alanı YAZMAZ).
            const olcumBelirteci = (env.HEALTH_METRICS_TOKEN ?? '').trim();
            const istek = new Request('http://container/api/v1/health/worker', {
              headers: olcumBelirteci ? { 'x-health-metrics-token': olcumBelirteci } : {},
            });
            const res = await app.fetch(switchPort(istek, API_PORT));
            const okuma = yedekDurumunuOku(await res.json().catch(() => null));
            // Soğuma Durable Object deposundadır: aynı uyarı her 5 dakikada bir değil, en çok saatte bir gider.
            if (okuma.eskidi && (await app.yedekUyarisiSirasiMi(Date.now()))) {
              await uyariGonder(env.ALERT_WEBHOOK_URL, 'yedek_eskidi', yedekUyariAyrinti(okuma));
            }
          } catch (err) {
            // Yedek yaşı okunamadı: uyarı ÜRETİLMEZ (bilinmeyen durum alarm değildir), yalnız günlüğe düşer
            console.error('yedek gözcüsü: /api/v1/health/worker okunamadı', err);
          }
          // Dağıtım/çökme penceresinde tamponlanan webhook'lar: container ayaktayken sırayla geri verilir (denetim 1.7).
          // En kötü durumda kayıt bir sonraki turu (5 dk) bekler; kaybolmaz.
          await app.drainWebhooks();
        } catch (err) {
          console.error('uyanık tutma hatası', err);
          await uyariGonder(env.ALERT_WEBHOOK_URL, 'uyanik_tutma_hatasi', { hata: String(err).slice(0, 200) });
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
