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
//   - Container'ın "eposta.internal" adresine yaptığı istekleri Cloudflare Email Service ile gönderir (src/eposta.ts;
//     yalnız canlı ortamda). İnternete açık bir yol değildir.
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
//   - BAŞLATMA BEKÇİSİ (13.12.2026 kesintisi, ~22 dk; src/baslatma-bekcisi.ts): container başlatma ve bekleme
//     çağrılarının HEPSİ sınırlı sürelidir (kütüphanenin `startAndWaitForPorts`'u geçersiz kılınır; containerFetch'in
//     kendi başlatması da buradan geçer). API isteği container'ı en çok 20 sn bekler, sonra 503; sayfa gezintisi
//     bekleme sayfası alır; webhook tampona yazılır. Container ÇALIŞIRKEN başlatma denemeleri düşüyorsa ("Network
//     connection lost" ya da üst üste 3 deneme + hiçbir port yanıt vermiyor), başlatma sözü takılıysa ya da kanal
//     kilitlendiyse bekçi kütüphane durumunu düzeltir ya da DO'yu sıfırlar (döngü/sel korumalı, uyarılı; sürüm
//     eşitleme eski container'ı kapatırken asla).
// Ortak numara (WhatsApp) alan adı kipinde (src/whatsapp-env.ts): GitHub secret'ları D360_API_KEY ve WA_PHONE tamsa
// 360dialog (varsayılan yol, 15 §6.2); META_WA_TOKEN, META_WA_PHONE_NUMBER_ID, META_APP_SECRET ve WA_PHONE (+ isteğe bağlı
// META_WA_WABA_ID) tamsa Meta Cloud API doğrudan (15 §6.2b); ikisi birlikte verilirse iş akışı durur. Hiçbiri tam değilse
// taklit (mock), yani çalışan WhatsApp yok (vitrinde ve QR'da WhatsApp bağlantısı gösterilmez).
// SMS: NETGSM_API_KEY ve NETGSM_HEADER tamsa Netgsm, değilse mock (src/mode.ts smsContainerEnv; docs/18 §2). İkisi
// Cloudflare panelinden girilir; çalışan container yeni değeri sürüm eşitlemenin "SMS ayarı" denetimiyle alır.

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
  UYARI_METNI,
  YEDEK_UYARI_SOGUMA_MS,
  uyariGonder,
  workerGozcuTuru,
  workerSaglikliMi,
  workerUyariAyrinti,
  yedekDurumunuOku,
  yedekUyariAyrinti,
  yedekUyarisiGerekir,
  type UyariAyrinti,
  type UyariOlayi,
} from './alert';
import {
  UYARI_ALICISI_YOLU,
  UYARI_ALICI_ANAHTARI,
  UYARI_YOLU,
  uyariAdresiGecerli,
  uyariEpostasiGonder,
  uyariIstegiCoz,
  type UyariEpostaSonucu,
  type UyariEpostasi,
} from './uyari-eposta';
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
import { epostaGonder, epostaIsaretleriniTemizle } from './eposta';
import { acilisKopyalariniTemizle, acilisKopyasiAl, yedekYaz } from './yedek';
import { EPOSTA_HOST, containerEnv, modeSettings, netgsmProblems, type ModeSettings } from './mode';
import { applySecurityHeaders, type SecurityHeaderOptions } from './security-headers';
import {
  API_BEKLEME_MS,
  BEKCI_AYAR_VARSAYILAN,
  BaslatmaBekcisi,
  IYILESTIRME_KAYIT_ANAHTARI,
  VEKIL_YANIT_SINIRI_MS,
  WEBHOOK_YANIT_SINIRI_MS,
  istekIcinHazirla,
  kutuphaneSecenekleri,
  sinirli,
  type HazirlikSonucu,
  type IyilestirmeKaydi,
  type KontrolSonucu,
} from './baslatma-bekcisi';
import {
  BASLATMA_KAYIT_ANAHTARI,
  SURUM_ESITLEME_BASLIGI,
  SURUM_KAYIT_ANAHTARI,
  baslatmaKaydiCoz,
  esitlemeOzeti,
  kapanisKaniti,
  kayitCoz,
  ortamOzeti,
  saglikYanitiniOku,
  smsOzeti,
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
  karantinayiTemizle,
  runDrain,
  shouldSpool,
  sinirliGovde,
  tamponKarari,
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
  /** SMS (Netgsm; Cloudflare panelinden elle girilen secret'lar, iş akışı SİLMEZ; docs/18 §2) */
  NETGSM_API_KEY?: string;
  NETGSM_HEADER?: string;
  /** Doğrulama kodunun kanalı: sms (varsayılan) | otp (wrangler.jsonc vars) */
  NETGSM_OTP_CHANNEL?: string;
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
  // --- E-posta (Cloudflare Email Service; src/eposta.ts, 18 §3) ---
  /** `send_email` bağlaması; gizli staging'de config-modes.mjs siler (uç 503 `baglama_yok` döner, e-posta gitmez) */
  EPOSTA?: SendEmail;
  /** Gönderen adresi ve adı (container SEÇEMEZ; bağlamanın allowed_sender_addresses'ıyla aynı olmalı) */
  EMAIL_FROM_ADDRESS?: string;
  EMAIL_FROM_NAME?: string;
  /** Yanıtların gideceği adres */
  EMAIL_REPLY_TO?: string;
  /** "1": CSP yalnız rapor kipinde gönderilir (ilk yayında kırılan bir şey var mı diye); src/security-headers.ts */
  CSP_REPORT_ONLY?: string;
}

const API_PORT = 4000;
const WEB_PORT = 3000;
const INSTANCE = 'main';
/** Cron'un ve sürüm eşitlemenin başlatmayı bekleme sınırı: bekçinin duvar saati sınırı + pay. */
const CRON_BASLATMA_BEKLEME_MS = BEKCI_AYAR_VARSAYILAN.baslatmaSinirMs + 5_000;
/** Bir sürüm eşitleme turunun en uzun meşru süresi (çıkış 3 dk + başlatma ~3 dk + yoklamalar); aşan tur takılıdır. */
const SURUM_TURU_TAKILMA_MS = 10 * 60_000;
/**
 * Sürüm eşitlemenin `durduruluyor` kaydı en çok bu kadar süre "eski container kapanıyor" sayılır (bekçinin kapanış
 * koruması); sürüm eşitleme 40 dk'da vazgeçer (`durmaZamanAsimiMs`).
 */
const KAPANIS_KAYDI_GECERLILIK_MS = 45 * 60_000;
/** Bekçinin doğrudan API yoklaması: veritabanına DOKUNMAYAN bir yol (Fastify 404; çerezsiz istekte oturum sorgusu yok). */
const API_YOKLAMA_YOLU = '/__yg-bekci-yoklama';

// --- Yedek (R2) ---------------------------------------------------------------------------------------

/**
 * Container → http://yedek.internal/[e<dönem>/]{db|uploads}: GET son yedek, PUT yeni yedek (+ haftanın günü kopyası,
 * 7 gün; src/yedek.ts, gövde belleğe alınmadan akıtılır). Dönem yoldan okunur (container açılışta aldığı DATA_EPOCH'u yazar; src/access.ts parseBackupPath), Worker'ın
 * o anki DATA_EPOCH'undan değil: yeniden dağıtımda kapanan eski container'ın son yedeği yeni döneme düşmez.
 */
async function handleBackup(request: Request, env: Env): Promise<Response> {
  const target = parseBackupPath(new URL(request.url).pathname);
  if (!target) return new Response('bilinmeyen yedek', { status: 404 });
  const { prefix, kind } = target;
  const ext = kind === 'db' ? 'dump' : 'tar.gz';
  const latestKey = backupLatestKey(prefix, kind);

  if (request.method === 'GET') {
    // Açılış: container migration çalıştırmadan önceki son yedek bu sürümün adıyla ayrılır (src/yedek.ts, docs/17 §4).
    // Hata ya da yavaşlık geri yüklemeyi DURDURMAZ: site açılır, uyarı gider.
    if (kind === 'db') {
      try {
        const r = await sinirli(acilisKopyasiAl(env.BACKUPS, prefix, latestKey, env.APP_VERSION), 60_000);
        if (!r.bitti) throw new Error('60 sn içinde bitmedi');
        if (r.deger) console.log(`açılış yedeği ayrıldı: ${r.deger}`);
      } catch (err) {
        await uyariVer(env, 'acilis_yedegi_alinamadi', { hata: String(err).slice(0, 200) });
      }
    }
    const obj = await env.BACKUPS.get(latestKey);
    if (!obj) return new Response('yedek yok', { status: 404 });
    return new Response(obj.body, { headers: { 'content-type': 'application/octet-stream' } });
  }
  if (request.method === 'PUT') {
    const day = new Date().getUTCDay();
    // Yedeğin türü (kapanış/döngü) nesnenin üst verisine yazılır: sürüm eşitlemenin kapanış yedeği kanıtı buna bakar
    // (src/access.ts BACKUP_TUR_HEADER). Başlıksız eski entrypoint'in yedeği işaretsiz kalır.
    const tur = parseBackupTur(request.headers.get(BACKUP_TUR_HEADER));
    const options: R2PutOptions = tur ? { customMetadata: { tur } } : {};
    const durum = await yedekYaz(request, {
      kova: env.BACKUPS,
      anahtar: latestKey,
      gunAnahtari: `${prefix}${kind}/gun-${day}.${ext}`,
      secenek: options,
      kapanis: tur === 'kapanis',
      sabitAkis: (bayt) => new FixedLengthStream(bayt),
      simdi: Date.now(),
    });
    return new Response(durum === 204 ? null : durum === 400 ? 'boş yedek' : 'yedek yazılamadı', { status: durum });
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
    const smsSorun = staging ? ['gizli staging'] : netgsmProblems(env);
    console.log(`SMS: ${smsSorun.length ? `mock (${smsSorun.join('; ')})` : 'gerçek (Netgsm)'}`);
    // Ortam değişkenleri ve gerekçeleri: src/mode.ts containerEnv (DEPLOY_ENV, DEV_TOOLS, 2FA kipten türetilir)
    this.envVars = containerEnv(mode, { ...env, DATA_EPOCH: safeEpoch(env.DATA_EPOCH) }, wa.env);
    this.#bekci = new BaslatmaBekcisi({
      durum: async () => (await this.getState()).status,
      calisiyor: () => this.ctx.container?.running === true,
      baslat: (sinyal) => this.#kutuphaneBaslat(sinyal),
      portYokla: (port, ms) => this.#portYokla(port, ms),
      portlar: [WEB_PORT, API_PORT],
      saglikYokla: async (ms) => (await this.#containerGovdesi('/api/v1/health', ms))?.status === 200,
      kapanisKaydi: () => this.#kapanisKaydi(),
      surumTuruTakili: () => this.#surum !== null && Date.now() - this.#surum.basMs >= SURUM_TURU_TAKILMA_MS,
      kayitOku: () => this.ctx.storage.get(IYILESTIRME_KAYIT_ANAHTARI),
      // `put` sözü önbelleğe yazılınca çözülür; sert yol hemen ardından DO'yu sıfırlar. `sync` kaydı diske indirir
      // (döngü/sel koruması sıfırlamadan sonra da görülsün; uyarı adresi boşken çıkış kapısı da devreye girmez).
      kayitYaz: async (kayit: IyilestirmeKaydi) => {
        await this.ctx.storage.put(IYILESTIRME_KAYIT_ANAHTARI, kayit);
        await this.ctx.storage.sync();
      },
      yumusakIyilestir: () => this.#kutuphaneDurumunuOnar(),
      sertIyilestir: (neden) => {
        // DO'yu sıfırlar: bellekteki kütüphane alanları (startInFlight, monitor, durum önbelleği) gider; container'ın
        // çalışmayı sürdürdüğü VARSAYIMDIR (13.12 20:25 gözlemi + kütüphanenin aynı çağrıyı çalışan container varken
        // yapması; belge açıkça yazmıyor). Bir sonraki istekte kurucu `monitor()`'ü yeniden bağlar. Kesilen alarm
        // yeniden denenir (varsayılan). Yerel geliştirmede `abort` yoksa yalnız günlük.
        if (typeof this.ctx.abort === 'function') this.ctx.abort(neden);
        else console.error(`başlatma bekçisi: ctx.abort yok; DO sıfırlanamadı (${neden})`);
      },
      uyar: (olay, ayrinti) => this.#uyar(olay, ayrinti),
      simdi: () => Date.now(),
    });
  }

  // --- Başlatma (src/baslatma-bekcisi.ts; 13.12.2026 kesintisi) -------------------------------------------------
  // DO'da TEK başlatma sözü vardır ve kütüphaneye HER ZAMAN duvar saati sınırıyla girilir. Herkes (istek yolu, cron,
  // sürüm eşitleme, kütüphanenin containerFetch'i) bu söze katılır ama EN ÇOK kendi süresi kadar bekler.
  #bekci: BaslatmaBekcisi;
  #ozet: Promise<string | null> | null = null;

  /** Bu Worker'ın container ortamının özeti (rollout yarışı denetimi; src/surum-yenileme.ts ortamOzeti). */
  #ortamOzeti(): Promise<string | null> {
    this.#ozet ??= ortamOzeti(this.envVars ?? {}).catch(() => null);
    return this.#ozet;
  }

  /**
   * Kütüphanenin gerçek başlatma yolu. `instanceGetTimeoutMS`/`portReadyTimeoutMS` duvar saati sınırından (sinyal)
   * çok büyük verilir: kütüphanenin son denemesi — ve onun container çıkana kadar süresiz bekleyen `handleError`'ı —
   * sinyal düşmeden hiç gelmez (container.js 0.3.7 `doStartContainer`; ayrıntı src/baslatma-bekcisi.ts başı).
   */
  async #kutuphaneBaslat(sinyal: AbortSignal): Promise<void> {
    if (this.ctx.container?.running !== true) {
      // Container'ı BU ortamla başlatacağız: kaydı başlatmadan ÖNCE yaz (rollout yarışı; başarısızlık başlatmayı durdurmaz)
      try {
        const surum = (this.env.APP_VERSION ?? '').trim();
        const ozet = await this.#ortamOzeti();
        if (surum && ozet) await this.ctx.storage.put(BASLATMA_KAYIT_ANAHTARI, { surum, ortamOzeti: ozet, smsOzeti: await smsOzeti(this.envVars ?? {}), ms: Date.now() });
      } catch (err) {
        console.error('başlatma kaydı yazılamadı', err);
      }
    }
    await super.startAndWaitForPorts(kutuphaneSecenekleri([WEB_PORT, API_PORT], sinyal));
  }

  /**
   * Bekçinin kapanış koruması: sürüm eşitleme SIGTERM gönderdi (`durduruluyor`) ve o andan sonra YENİ bir container
   * başlatılmadı (başlatma kaydı SIGTERM'den eski) → SIGTERM anı; değilse null.
   */
  async #kapanisKaydi(): Promise<number | null> {
    const k = kayitCoz(await this.ctx.storage.get(SURUM_KAYIT_ANAHTARI));
    if (!k || k.asama !== 'durduruluyor' || k.sigtermMs === undefined) return null;
    if (Date.now() - k.sigtermMs > KAPANIS_KAYDI_GECERLILIK_MS) return null;
    const b = baslatmaKaydiCoz(await this.ctx.storage.get(BASLATMA_KAYIT_ANAHTARI));
    if (b && b.ms >= k.sigtermMs) return null;
    return k.sigtermMs;
  }

  /**
   * Kütüphanenin başlatma kapısı GEÇERSİZ KILINDI: `containerFetch` (container `healthy` değilken) ve diğer her yol
   * kütüphaneye kendi (sınırsız olabilen) seçenekleriyle değil, bekçinin tek sınırlı sözüyle girer. Çağıranın sinyali
   * (containerFetch'te istemci isteğininki) yalnız ONUN beklemesini keser; başlatma sürer. Portlar her zaman ikisi.
   */
  override async startAndWaitForPorts(...args: Parameters<Container<Env>['startAndWaitForPorts']>): Promise<void> {
    const [ilk, ikinci] = args;
    const dis =
      ilk !== null && typeof ilk === 'object' && !Array.isArray(ilk) ? ilk.cancellationOptions?.abort : ikinci?.abort;
    const soz = this.#bekci.baslatma();
    let tamam: boolean;
    if (dis) {
      if (dis.aborted) throw new Error('Container request aborted.');
      tamam = await new Promise<boolean>((coz, reddet) => {
        const iptal = () => reddet(new Error('Container request aborted.'));
        dis.addEventListener('abort', iptal, { once: true });
        soz.then(coz, reddet).finally(() => dis.removeEventListener('abort', iptal));
      });
    } else {
      tamam = await soz;
    }
    if (!tamam) throw new Error('container başlatılamadı (başlatma bekçisi)');
  }

  /** Port DOĞRUDAN yanıt veriyor mu (kütüphane durumundan bağımsız; herhangi bir HTTP yanıtı yeter). */
  async #portYokla(port: number, ms: number): Promise<boolean> {
    const c = this.ctx.container;
    if (!c?.running) return false;
    try {
      const yol = port === API_PORT ? API_YOKLAMA_YOLU : '/robots.txt';
      const res = await c.getTcpPort(port).fetch(`http://container${yol}`, { signal: AbortSignal.timeout(ms) });
      await res.body?.cancel().catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * YUMUŞAK iyileştirme: takılı kütüphane durumunu container'a dokunmadan tutarlı yapar — takılı başlatma sözü
   * (`startInFlight`) silinir, izleyici geri çağrıları bağlanır, durum `healthy` yazılır. Yalnız çalışan container'da
   * ve kütüphanenin beklenen biçiminde (0.3.7; scripts/baslatma-bekcisi.test.mjs kaynağı denetler) uygulanır; biçim
   * değiştiyse false döner ve bekçi sert yola (DO sıfırlama) geçer. Takılı eski söz container çıkınca kendisi düşer
   * (kimlik denetimi nedeniyle yeni bir başlatmayı ezmez).
   */
  async #kutuphaneDurumunuOnar(): Promise<boolean> {
    const c = this.ctx.container;
    const ic = this as unknown as {
      startInFlight?: unknown;
      monitor?: Promise<unknown>;
      state?: { setHealthy?: () => Promise<void> };
      setupMonitorCallbacks?: () => void;
    };
    const state = ic.state;
    const setHealthy = state?.setHealthy;
    if (!c?.running || !('startInFlight' in ic) || typeof setHealthy !== 'function' || typeof ic.setupMonitorCallbacks !== 'function') {
      return false;
    }
    ic.startInFlight = undefined;
    ic.monitor ??= c.monitor();
    ic.setupMonitorCallbacks();
    await this.ctx.blockConcurrencyWhile(async () => {
      await setHealthy.call(state);
    });
    this.renewActivityTimeout();
    return true;
  }

  /**
   * Container'ı (gerekiyorsa) başlatır; EN ÇOK `beklemeMs` bekler (1 sn – 180 sn). Başlatma sürer, bekleyen 503 alır.
   */
  async hazirla(beklemeMs: number = API_BEKLEME_MS): Promise<HazirlikSonucu> {
    const ms = Math.min(Math.max(Number.isFinite(beklemeMs) ? beklemeMs : API_BEKLEME_MS, 1_000), 180_000);
    return this.#bekci.hazirla(ms);
  }

  /**
   * Container çalışıp iki port da dinliyor mu; değilse başlatır (ilk açılış: geri yükleme + migration ~1 dk) ve en çok
   * bekçinin duvar saati sınırı kadar bekler. `healthy` kaydı tek başına yetmez: kütüphanenin `stop()`'u durumu
   * değiştirmez ve kayıt, çıkış olayı işlenene kadar `healthy` kalabilir. Süreç gerçekten çıktıysa (`running` false)
   * başlatma yoluna girilir; kütüphane önce bekleyen durma olaylarını işler (syncPendingStoppedEvents), sonra başlatır.
   */
  async ensureReady(): Promise<boolean> {
    return (await this.hazirla(CRON_BASLATMA_BEKLEME_MS)) === 'hazir';
  }

  /** Worker'ın istek yolu için: istek container'a hemen aktarılabilir mi (çalışıyor, `healthy`, kapanmıyor). */
  async istekDurumu(): Promise<{ hazir: boolean }> {
    return { hazir: await this.#bekci.hazirMi() };
  }

  /** Takılma kontrolü (cron turunun başında; gerekirse kendini iyileştirme). */
  async bekciKontrol(): Promise<KontrolSonucu> {
    return this.#bekci.kontrol();
  }

  /** Worker container'a aktardığı isteğin yanıtını `sureMs` içinde alamadı (kanal kilitlenmesi belirtisi). */
  vekilZamanAsimi(sureMs: number = VEKIL_YANIT_SINIRI_MS): void {
    this.#bekci.vekilZamanAsimi(sureMs);
  }

  /** Duman testi için sürüm eşitleme özeti (`x-yg-surum-esitleme`; src/surum-yenileme.ts esitlemeOzeti). */
  async surumEsitlemeOzeti(): Promise<string | null> {
    return esitlemeOzeti(kayitCoz(await this.ctx.storage.get(SURUM_KAYIT_ANAHTARI)), this.env.APP_VERSION, this.env.DEPLOY_ID);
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
  static readonly WORKER_GOZCU_ANAHTARI = 'workerGozcusu';

  /** Worker gözcüsü turu: sayacı işler, bu turda `worker_takildi` uyarısı gidecekse true (src/alert.ts). */
  async workerUyarisiSirasiMi(saglikli: boolean, simdiMs: number): Promise<boolean> {
    const anahtar = AppContainer.WORKER_GOZCU_ANAHTARI;
    const r = workerGozcuTuru(await this.ctx.storage.get(anahtar), saglikli, simdiMs);
    await this.ctx.storage.put(anahtar, r.kayit);
    return r.uyar;
  }

  // --- Kritik uyarının e-posta yolu (src/uyari-eposta.ts) -------------------------------------------------------
  // Alıcı ve sel koruması bu depodadır: container ölüyken de okunur, Worker yeniden dağıtılsa da kaybolmaz.

  /** DO'nun kendi uyarıları: önce webhook, gitmediyse ve kritikse e-posta. */
  async #uyar(olay: UyariOlayi, ayrinti: UyariAyrinti = {}): Promise<boolean> {
    if (await uyariGonder(this.env.ALERT_WEBHOOK_URL, olay, ayrinti)) return true;
    const { metin, kritik } = UYARI_METNI[olay];
    return kritik && (await this.uyariEpostasi({ kaynak: 'worker', olay, mesaj: metin, ayrinti })) === 'gonderildi';
  }

  async uyariEpostasi(u: UyariEpostasi): Promise<UyariEpostaSonucu> {
    return uyariEpostasiGonder(u, {
      depo: this.ctx.storage,
      // Gizli staging'de gerçek e-posta gitmez (handleEposta ile aynı kural)
      baglama: modeSettings(normalizeDeployMode(this.env.DEPLOY_MODE)).emailProvider === 'cloudflare' ? this.env.EPOSTA : undefined,
      gonderen: epostaGonderen(this.env),
      simdi: () => Date.now(),
    });
  }

  /** Alıcı adresi (container bildirir); null = uygun yönetici yok, eski adres silinir. */
  async uyariAlicisiYaz(eposta: string | null): Promise<void> {
    if (eposta === null) await this.ctx.storage.delete(UYARI_ALICI_ANAHTARI);
    else if (uyariAdresiGecerli(eposta) && (await this.ctx.storage.get(UYARI_ALICI_ANAHTARI)) !== eposta) {
      await this.ctx.storage.put(UYARI_ALICI_ANAHTARI, eposta);
      console.log('uyarı e-postası alıcısı güncellendi');
    }
  }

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
  // container'ın açılışını beklerken 5 dakikayı aşabilir: üst üste gelen cron turu yeni bir tur AÇMAZ ve süren tura
  // KATILMAZ (13.12.2026: katılan cron turları takılı turla birlikte asıldı, uyanık tutma ve tampon boşaltma 20 dk hiç
  // çalışmadı). Turun her adımı sınırlıdır (çıkış 3 dk, başlatma bekçinin sınırı, yoklamalar 10 sn).
  #surum: { soz: Promise<TurSonucu>; basMs: number; uyarildi?: boolean } | null = null;

  /** Sürüm eşitleme turu (5 dakikalık cron'dan). Bir tur sürüyorsa beklemeden `tur_suruyor`/`tur_takildi` döner. */
  async surumuEsitle(): Promise<TurSonucu> {
    const suren = this.#surum;
    if (suren) {
      const gecen = Date.now() - suren.basMs;
      const dk = Math.round(gecen / 60_000);
      if (gecen < SURUM_TURU_TAKILMA_MS) {
        console.log(`sürüm eşitleme: önceki tur ${dk} dk'dır sürüyor; bu cron turu ona katılmadan geçti`);
        return { eylem: 'tur_suruyor', neden: 'onceki_tur_suruyor' };
      }
      console.error(`sürüm eşitleme: önceki tur ${dk} dk'dır bitmedi (takılı); yeni tur açılmıyor, uyanık tutma sürüyor (başlatma bekçisi DO'yu sıfırlar: surum_turu_takildi)`);
      if (!suren.uyarildi) {
        suren.uyarildi = true;
        await this.#uyar('container_surum_yenilenemedi', { neden: 'tur_takildi', dk });
      }
      return { eylem: 'tur_takildi', neden: 'onceki_tur_takildi' };
    }
    const kayit = { soz: this.#surumTuru(), basMs: Date.now() };
    this.#surum = kayit;
    try {
      return await kayit.soz;
    } finally {
      if (this.#surum === kayit) this.#surum = null;
    }
  }

  /**
   * Çalışan container'a DOĞRUDAN portundan sorar (`ctx.container.getTcpPort`). `containerFetch` KULLANILMAZ: o,
   * container çalışmıyor ya da `healthy` değilse önce BAŞLATIR — kapanış sırasında istemeden yeni container açardı.
   */
  async #containerGovdesi(yol: string, ms = 10_000): Promise<{ status: number; govde: unknown } | null> {
    const c = this.ctx.container;
    if (!c?.running) return null;
    try {
      const res = await c.getTcpPort(API_PORT).fetch(`http://container${yol}`, { signal: AbortSignal.timeout(ms) });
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
      // Yalnız SIGTERM: kütüphane `container.signal(15)` çağırıp döner (çıkışı tur bekler). destroy() YOK. Bekçiye
      // önceden haber verilir: çıkışa kadar istekler kapanan container'a aktarılmaz (503 / bekleme sayfası / tampon).
      durdur: async () => {
        this.#bekci.kapanisBasladi();
        try {
          await this.stop('SIGTERM');
        } catch (err) {
          this.#bekci.kapanisBitti();
          throw err;
        }
      },
      // Bekçinin TEK sınırlı başlatma sözü: tur süresiz bağlanmaz, başlatma cron'un bağlamından bağımsız DO'da sürer
      // (tur zaman aşımına düşse de gelen istekler aynı söze katılır).
      baslat: () => this.ensureReady(),
      baslatmaKaydiOku: () => this.ctx.storage.get(BASLATMA_KAYIT_ANAHTARI),
      ortamOzeti: () => this.#ortamOzeti(),
      smsOzeti: () => smsOzeti(this.envVars ?? {}),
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
      uyar: (olay, ayrinti) => this.#uyar(olay, ayrinti),
      bekle: (ms: number) =>
        new Promise<void>((r) => {
          setTimeout(r, ms);
        }),
      simdi: () => Date.now(),
    });
  }

  async #tur(limit?: number): Promise<DrainOzeti> {
    // Container ayakta değilken (ya da kapanırken) boşaltmak isteği bekletir: kayıtlar sonraki tura kalsın
    if (!(await this.#bekci.hazirMi())) return bosOzet();
    return runDrain({
      bucket: this.env.BACKUPS,
      epoch: safeEpoch(this.env.DATA_EPOCH),
      limit,
      uyar: (olay, ayrinti) => this.#uyar(olay, ayrinti),
      drainSecret: this.env.WEBHOOK_DRAIN_SECRET,
      baseUrl: this.env.APP_BASE_URL,
      // Her kayıt sınırlı: yanıt gelmezse kayıt R2'de kalır (tur durur), kilit (#drain) süresiz tutulmaz.
      gonder: async (istek) => {
        const r = await sinirli(this.containerFetch(istek, API_PORT), WEBHOOK_YANIT_SINIRI_MS);
        if (r.bitti) return r.deger;
        this.#bekci.vekilZamanAsimi(WEBHOOK_YANIT_SINIRI_MS);
        throw new Error(`container ${WEBHOOK_YANIT_SINIRI_MS / 1000} sn'de yanıt vermedi`);
      },
    });
  }
}

const epostaGonderen = (env: Env) => ({
  email: (env.EMAIL_FROM_ADDRESS ?? '').trim(),
  name: (env.EMAIL_FROM_NAME ?? '').trim() || 'Yemek Gelsin',
});

/** Worker'ın uyarıları: önce webhook, gitmediyse ve kritikse e-posta (container'a dokunmaz). ASLA hata atmaz. */
async function uyariVer(env: Env, olay: UyariOlayi, ayrinti: UyariAyrinti = {}): Promise<boolean> {
  if (await uyariGonder(env.ALERT_WEBHOOK_URL, olay, ayrinti)) return true;
  const { metin, kritik } = UYARI_METNI[olay];
  if (!kritik) return false;
  try {
    const r = await sinirli(getContainer(env.APP, INSTANCE).uyariEpostasi({ kaynak: 'worker', olay, mesaj: metin, ayrinti }), 20_000);
    return r.bitti && r.deger === 'gonderildi';
  } catch (err) {
    console.error(`uyarı e-postası istenemedi (${olay})`, err);
    return false;
  }
}

/** Container → kritik uyarı (`/v1/uyari`) ve alıcı bildirimi (`/v1/uyari-alicisi`). Yanıt yalnız sonuç kodu taşır. */
async function uyariUcu(yol: string, request: Request, env: Env): Promise<Response> {
  const govde = (await request.text()).slice(0, 16_384);
  const app = getContainer(env.APP, INSTANCE);
  if (yol === UYARI_YOLU) {
    const u = uyariIstegiCoz(govde);
    if (!u) return Response.json({ ok: false, sonuc: 'gecersiz_istek' }, { status: 400 });
    const sonuc = await app.uyariEpostasi(u);
    // Soğuma ve günlük sınır hata değildir: çağıran yeniden denemesin
    return Response.json({ ok: sonuc === 'gonderildi', sonuc }, { status: sonuc === 'gonderilemedi' || sonuc === 'kanal_yok' || sonuc === 'alici_yok' ? 503 : 200 });
  }
  let eposta: unknown;
  try {
    eposta = (JSON.parse(govde) as { eposta?: unknown }).eposta;
  } catch {
    eposta = undefined;
  }
  if (eposta !== null && !uyariAdresiGecerli(eposta)) return Response.json({ ok: false, sonuc: 'gecersiz_istek' }, { status: 400 });
  await app.uyariAlicisiYaz(eposta);
  return Response.json({ ok: true });
}

/**
 * Container → http://eposta.internal/v1/gonder (src/eposta.ts). Kip burada yeniden denetlenir: gizli staging'de bağlama
 * yanlışlıkla dağıtılsa bile gerçek e-posta gitmez.
 */
async function handleEposta(request: Request, env: Env): Promise<Response> {
  const yol = new URL(request.url).pathname;
  if (request.method === 'POST' && (yol === UYARI_YOLU || yol === UYARI_ALICISI_YOLU)) return uyariUcu(yol, request, env);
  return epostaGonder(request, {
    baglama: env.EPOSTA,
    gonderimAcik: modeSettings(normalizeDeployMode(env.DEPLOY_MODE)).emailProvider === 'cloudflare',
    kova: env.BACKUPS,
    donemOneki: epochPrefix(safeEpoch(env.DATA_EPOCH)),
    gonderen: epostaGonderen(env),
    yanitAdresi: (env.EMAIL_REPLY_TO ?? '').trim() || undefined,
    simdi: () => Date.now(),
    gunluk: (satir) => console.log(satir),
  });
}

// Yalnız CONTAINER'ın erişebildiği iç adresler: container'dan çıkan istek yakalanır, internete çıkmaz. Buradaki
// işleyiciler aşağıdaki `fetch`'e BAĞLANMAZ (dış dünyadan ulaşılamaz; scripts/eposta.test.mjs).
AppContainer.outboundByHost = {
  'yedek.internal': (request: Request, env: Env) => handleBackup(request, env),
  [EPOSTA_HOST]: (request: Request, env: Env) => handleEposta(request, env),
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
const tamponaAl = async (env: Env, ctx: ExecutionContext, request: Request, url: URL, govde: ArrayBuffer, neden: string) => {
  // Uydurma adres ya da yanlış ortak belirteç tampona yazılmaz: container da 404 derdi (src/webhook-spool.ts tamponKarari)
  if (tamponKarari(url.pathname, env.PLATFORM_WA_WEBHOOK_TOKEN, timingSafeEqual) !== 'yaz') return devToolsNotFound();
  const uyar: UyariKancasi = (olay, ayrinti) => ctx.waitUntil(uyariVer(env, olay, ayrinti));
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
    const hazir = await sinirli(app.ensureReady(), CRON_BASLATMA_BEKLEME_MS + 10_000);
    if (hazir.bitti && hazir.deger) await sinirli(app.drainWebhooks(), 5 * 60_000);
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
  const govde = webhookPost ? await sinirliGovde(request) : null;
  if (webhookPost && !govde) {
    return withEnvHeaders(
      new Response('Gövde çok büyük.', { status: 413, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }),
      settings,
      guvenlik,
    );
  }

  const app = getContainer(env.APP, INSTANCE);
  // Hazır mı: çalışıyor + `healthy` + sürüm eşitleme kapatmıyor. RPC'nin kendisi de sınırlı (DO asılırsa hazır değil).
  let hazir = false;
  try {
    const durum = await sinirli(app.istekDurumu(), 10_000);
    hazir = durum.bitti && durum.deger.hazir;
  } catch (err) {
    console.error('container durumu okunamadı', err);
  }
  let yenidenAyaktaMi = false;
  if (!hazir) {
    // Gelen webhook: container'ın AÇILMASINI BEKLEMEDEN tampona yazılır ve sağlayıcıya 200 dönülür. Beklemek üç
    // şeyi birden bozuyordu: (1) ensureReady 150 sn'ye kadar sürer, Twilio 15 sn'de keser; (2) istemci koparsa
    // Worker iptal edilebilir ve kayıt hiç yazılmaz — tam da önlenmek istenen kayıp; (3) bekleyen isteklerin
    // tampon zaman damgası geliş sırasını değil bekleyişin bittiği anı gösterir, yani mesaj SIRASI bozulur
    // (sohbet durumu sıraya duyarlı). Container arka planda uyandırılır, hemen ardından tampon sırayla boşaltılır.
    if (govde && !navigation) {
      const yanit = await tamponaAl(env, ctx, request, url, govde, 'container_hazir_degil');
      if (yanit.status === 404) return withEnvHeaders(yanit, settings, guvenlik);
      if (yanit.ok) {
        ctx.waitUntil(uyandirVeBosalt(app));
        return withEnvHeaders(yanit, settings, guvenlik);
      }
      // Tampona yazılamadı (R2 erişilemez; uyarı tamponaAl içinde verildi): container'ı (sınırlı) bekleyip isteği
      // doğrudan iletmeyi dene — 200 dönmek kaydı olmayan bir kayba onay vermek olurdu.
    }
    // Sayfa gezintisi beklemez (bekleme sayfası; başlatma arka planda). Diğer istekler EN ÇOK API_BEKLEME_MS (20 sn)
    // bekler, sonra 503 — takılı bir başlatma sözüne süresiz bağlanmaz (13.12.2026; src/baslatma-bekcisi.ts).
    // Uyarı burada gönderilmez (her istek bir uyarı üretip kanalı boğardı); uyarıyı 5 dakikalık uyanık tutma turu verir.
    const hazirlik = await istekIcinHazirla(app, {
      navigation,
      beklemeMs: API_BEKLEME_MS,
      arkaPlan: (soz) => ctx.waitUntil(soz),
    });
    if (!hazirlik.devam) return withEnvHeaders(hazirlik.yanit, settings, guvenlik);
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
  // Yanıt BAŞLIKLARI sınırlı beklenir (gövde akışı — SSE dahil — sınırsız): kanal kilitlenirse (13.12 aday 2) istemci
  // süresiz asılmaz; bekçiye bildirilir (tekrarlanır ve doğrudan yoklama da yanıtsızsa DO sıfırlanır).
  const yanitSiniri = govde ? WEBHOOK_YANIT_SINIRI_MS : VEKIL_YANIT_SINIRI_MS;
  try {
    const sonuc = await sinirli(app.fetch(switchPort(forwarded, port)), yanitSiniri);
    if (!sonuc.bitti) {
      ctx.waitUntil(app.vekilZamanAsimi(yanitSiniri).catch(() => undefined));
      console.error(`container ${yanitSiniri / 1000} sn içinde yanıt vermedi (port ${port})`);
      // Webhook: tampona alınır (yeniden teslimde wamid tekilliği olası çifti eler)
      if (govde) return withEnvHeaders(await tamponaAl(env, ctx, request, url, govde, 'container_zaman_asimi'), settings, guvenlik);
      return withEnvHeaders(
        new Response('Sistem şu an yanıt vermiyor, biraz sonra tekrar deneyin.', {
          status: 504,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '10', 'cache-control': 'no-store' },
        }),
        settings,
        guvenlik,
      );
    }
    const res = sonuc.deger;
    // Container isteği aldı ama sunucu hatası döndü (DB düştü, süreç çöktü): webhook'u kaybetme, tampona al.
    // 401/404 gibi geçerli retler olduğu gibi sağlayıcıya döner (shouldSpool).
    if (govde && shouldSpool(res.status)) {
      return withEnvHeaders(await tamponaAl(env, ctx, request, url, govde, `container_${res.status}`), settings, guvenlik);
    }
    const out = withEnvHeaders(res, settings, guvenlik);
    // Duman testi: rollout yarışında `version` etiketi eski kalabilir; Worker sürüm eşitlemenin kararını ekler
    // (`tamam;ortam_esdeger;<sha>` = imaj hedefte, ortam APP_VERSION dışında aynı; src/surum-yenileme.ts).
    if (request.method === 'GET' && url.pathname === '/api/v1/health') {
      try {
        const ozet = await sinirli(app.surumEsitlemeOzeti(), 3_000);
        if (ozet.bitti && ozet.deger) out.headers.set(SURUM_ESITLEME_BASLIGI, ozet.deger);
      } catch {
        // Özet okunamadı: başlık yazılmaz (duman testi yalnız version/imageVersion'a bakar)
      }
    }
    return out;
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
   *      Aynı gövdede işçi üst üste iki turda sağlıksızsa `worker_takildi` (saatte bir).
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
            await uyariVer(env, 'erisim_kaydi_temizlenemedi', { hata: String(err).slice(0, 200) });
          },
        ),
      );
      // E-posta tekilleştirme işaretleri (30 gün; kişisel veri taşımaz). Hatası yalnız günlüğe düşer: ertesi gün telafi edilir.
      ctx.waitUntil(
        epostaIsaretleriniTemizle(env.BACKUPS, controller.scheduledTime).then(
          (n) => console.log(`e-posta işaretleri: ${n} eski nesne silindi`),
          (err) => console.error(`e-posta işaretleri temizlenemedi (${String(err).slice(0, 200)})`),
        ),
      );
      ctx.waitUntil(
        acilisKopyalariniTemizle(env.BACKUPS, controller.scheduledTime).then(
          (n) => console.log(`açılış yedekleri: ${n} eski kopya silindi`),
          (err) => console.error(`açılış yedekleri temizlenemedi (${String(err).slice(0, 200)})`),
        ),
      );
      // Reddedilen webhook kayıtları (30 gün; ham gövde kişisel veri taşır). Hatası ertesi gün telafi edilir.
      ctx.waitUntil(
        karantinayiTemizle(env.BACKUPS, controller.scheduledTime).then(
          (n) => console.log(`webhook karantinası: ${n} eski kayıt silindi`),
          (err) => console.error(`webhook karantinası temizlenemedi (${String(err).slice(0, 200)})`),
        ),
      );
    }
    if (mode !== 'domain') return;
    ctx.waitUntil(
      (async () => {
        const app = getContainer(env.APP, INSTANCE);
        // Her RPC sınırlı beklenir: hiçbir adım takılı bir başlatma/izleme sözüne süresiz bağlanamaz (13.12.2026).
        const zamanAsimi = (ne: string) => new Error(`${ne} zaman aşımı`);
        // -1. Başlatma bekçisi: takılı başlatma (container çalışıyor, portlar doğrudan yanıt veriyor) varsa iyileştirir.
        // Sürüm eşitlemeden ÖNCE ve ondan BAĞIMSIZ: takılı bir eşitleme turu bu kontrolü engelleyemez.
        try {
          const k = await sinirli(app.bekciKontrol(), 30_000);
          if (k.bitti && k.deger.eylem !== 'yok') console.error(`başlatma bekçisi: ${k.deger.eylem} (${k.deger.neden})`);
        } catch (err) {
          // Sert iyileştirme (ctx.abort) bu RPC'yi de keser: beklenen bir hatadır, tur sürer.
          console.error('başlatma bekçisi kontrolü', err);
        }
        // 0. Sürüm eşitleme: kendi try'ında, hatası uyanık tutmayı DURDURMAZ (kayıt her adımdan önce yazıldığı için
        // sonraki tur kaldığı yerden sürer). Süren tura katılmaz (`tur_suruyor`).
        try {
          const r = await sinirli(app.surumuEsitle(), SURUM_TURU_TAKILMA_MS);
          if (!r.bitti) throw zamanAsimi('sürüm eşitleme turu');
          if (r.deger.eylem === 'bekle_cikis') {
            console.log('uyanık tutma: container sürüm yenilemesi için kapanıyor; tur atlandı (çıkış sonraki turda beklenir)');
            return;
          }
        } catch (err) {
          console.error('sürüm eşitleme hatası', err);
        }
        try {
          const h = await sinirli(app.hazirla(CRON_BASLATMA_BEKLEME_MS), CRON_BASLATMA_BEKLEME_MS + 10_000);
          const hazirlik: HazirlikSonucu = h.bitti ? h.deger : 'zaman_asimi';
          if (hazirlik === 'kapaniyor') {
            console.log('uyanık tutma: container sürüm yenilemesi için kapanıyor; tur atlandı');
            return;
          }
          if (hazirlik !== 'hazir') {
            console.error(`uyanık tutma: container başlatılamadı (${hazirlik})`);
            await uyariVer(env, 'container_baslatilamadi', { kaynak: 'uyanik_tutma', sonuc: hazirlik });
            return;
          }
          // Sağlık yoklaması kendi try'ındadır: yoklama patlasa bile AŞAĞIDAKİ tampon boşaltma çalışmalı — yoksa
          // bozuk bir /health ucu tamponu süresiz rehin alır (kayıtlar her turda atlanır).
          try {
            const r = await sinirli(app.fetch(switchPort(new Request('http://container/api/v1/health'), API_PORT)), 30_000);
            if (!r.bitti) {
              await app.vekilZamanAsimi(30_000).catch(() => undefined);
              throw zamanAsimi('sağlık yoklaması');
            }
            const res = r.deger;
            if (!res.ok) {
              console.error(`uyanık tutma: sağlık ucu ${res.status}`);
              await uyariVer(env, 'uyanik_tutma_hatasi', { durum: res.status });
            }
          } catch (err) {
            console.error('uyanık tutma: sağlık yoklaması başarısız', err);
            await uyariVer(env, 'uyanik_tutma_hatasi', { hata: String(err).slice(0, 200) });
          }
          // Yedek gözcüsü (denetim 2026-10-05 bulgu B): yedek yaşını YALNIZ `/health/worker` görür, yukarıdaki
          // canlılık yoklaması ise sade `/health`'e gider. Bu ikinci yoklama olmadan "günlerce yazılamayan yedek"in
          // hiçbir haber yolu yoktu. Kendi try'ındadır: patlasa bile aşağıdaki tampon boşaltma çalışır.
          // Durum kodu sorgulanmaz: gövde 503'te de aynı alanları taşır. `ok:false` (veritabanı düştü, kuyruk gecikti,
          // iş takıldı) üst üste iki turda görülürse `worker_takildi` gider: işçi asılırsa süreç ölmediği için `/health`
          // 200 kalır ve bunu başka hiçbir yoklama görmez (ISL-04).
          try {
            // Belirteç varsa gönderilir: `lastBackupAgeSec`/`maxBackupAgeSec` yalnız o zaman gövdede olur (denetim
            // 2026-10-05 bulgu A-2). Yoksa başlık hiç yazılmaz ve karar `warnings` dizisinden verilir — uyarı
            // gider, gövdesinde yaş ve eşik olmaz (`yedekUyariAyrinti` bilinmeyen alanı YAZMAZ).
            const olcumBelirteci = (env.HEALTH_METRICS_TOKEN ?? '').trim();
            const istek = new Request('http://container/api/v1/health/worker', {
              headers: olcumBelirteci ? { 'x-health-metrics-token': olcumBelirteci } : {},
            });
            const r = await sinirli(app.fetch(switchPort(istek, API_PORT)), 30_000);
            if (!r.bitti) throw zamanAsimi('/api/v1/health/worker');
            const govde: unknown = await r.deger.json().catch(() => null);
            const saglikli = workerSaglikliMi(govde);
            if (saglikli !== null && (await app.workerUyarisiSirasiMi(saglikli, Date.now()))) {
              await uyariVer(env, 'worker_takildi', workerUyariAyrinti(govde));
            }
            const okuma = yedekDurumunuOku(govde);
            // Soğuma Durable Object deposundadır: aynı uyarı her 5 dakikada bir değil, en çok saatte bir gider.
            if (okuma.eskidi && (await app.yedekUyarisiSirasiMi(Date.now()))) {
              await uyariVer(env, 'yedek_eskidi', yedekUyariAyrinti(okuma));
            }
          } catch (err) {
            // Yedek yaşı okunamadı: uyarı ÜRETİLMEZ (bilinmeyen durum alarm değildir), yalnız günlüğe düşer
            console.error('yedek gözcüsü: /api/v1/health/worker okunamadı', err);
          }
          // Dağıtım/çökme penceresinde tamponlanan webhook'lar: container ayaktayken sırayla geri verilir (denetim 1.7).
          // En kötü durumda kayıt bir sonraki turu (5 dk) bekler; kaybolmaz.
          if (!(await sinirli(app.drainWebhooks(), 5 * 60_000)).bitti) throw zamanAsimi('webhook tamponu boşaltma');
        } catch (err) {
          console.error('uyanık tutma hatası', err);
          await uyariVer(env, 'uyanik_tutma_hatasi', { hata: String(err).slice(0, 200) });
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
