// Worker uyarıları (denetim 2026-10-04 madde 1.6/1.7): bir şey sessizce bozulmasın.
// Saf fonksiyon + tek yan etkili gönderim: scripts/webhook-spool.test.mjs ile denenir (node --test; yalnız
// silinebilir TypeScript sözdizimi).
//
// `ALERT_WEBHOOK_URL` tanımlıysa kısa bir JSON gönderilir (Slack/Telegram köprüsü, Better Stack, kendi ucu — ne
// bağlanırsa). Tanımlı değilse yalnız `console` satırı kalır: uyarı kanalı yokken de akış bozulmaz.
// AYNI ortam değişkeni adı apps/api tarafında da kullanılır (apps/api/src/lib/alert.ts); değeri koda yazılmaz,
// Worker secret'ı olarak verilir (docs/15 §13).
//
// KİŞİSEL VERİ YAZILMAZ: `ayrinti` yalnız maskeli yol, R2 anahtarı, özet, sayı ve durum kodu taşır. Müşteri telefonu,
// mesaj metni ya da webhook belirteci buraya girmez (CLAUDE.md: PII maskeleme).

export type UyariOlayi =
  /** Container alamadı, gelen webhook R2 tamponuna yazıldı (sipariş/mesaj kaybolmadı) */
  | 'webhook_tamponlandi'
  /** Tampona YAZILAMADI: sağlayıcıya 200 dönülmedi, kayıp riski var — acil */
  | 'webhook_tampon_yazilamadi'
  /** Tamponu boşaltırken geçici hata (container hâlâ hasta); kayıtlar R2'de duruyor */
  | 'webhook_drain_hatasi'
  /** Container kaydı kalıcı reddetti (4xx) ya da kayıt okunamadı; karantinaya taşındı (30 gün): elle bakılmalı */
  | 'webhook_drain_reddedildi'
  /** Container başlatılamadı */
  | 'container_baslatilamadi'
  /** Uyanık tutma turu hata verdi */
  | 'uyanik_tutma_hatasi'
  /** Son başarılı veritabanı yedeği eşikten eski: yedek zinciri kopmuş olabilir (aşağıdaki "Yedek gözcüsü") */
  | 'yedek_eskidi'
  /**
   * 5651 erişim kaydının günlük saklama temizliği (2 yıldan eski günler) başarısız oldu: süresi dolan kayıt silinmedi
   * (src/erisim-kaydi.ts). Ertesi gün kendiliğinden yeniden denenir; tekrar ediyorsa elle bakılır. Gövdede IP yok.
   */
  | 'erisim_kaydi_temizlenemedi'
  /**
   * Bilgi: çalışan container eski sürümdeydi; Worker onu SIGTERM ile durdurup yeni sürümle (ortam VE imaj) başlattı
   * (src/surum-yenileme.ts). Her dağıtımda bir kez gelir. `kapanisYedegi`: goruldu | belirsiz | gorulmedi | bilinmiyor
   * — goruldu dışındakilerde elle bakın (docs/17 §2.5 madde 4). `neden: sms_ayari_degisti` = sürüm aynı, panelden girilen
   * Netgsm ayarı alınsın diye yenilendi.
   */
  | 'container_surum_yenilendi'
  /**
   * Sürüm eşitleme yapılamadı ya da bilerek ertelendi: `neden` = yedek_eskimis | yedek_basarisiz | r2_yazilamiyor
   * (SIGTERM GÖNDERİLMEDİ) | durmadi (40 dk'da çıkmadı; destroy YOK) | sinyal_ulasmadi | deneme_hakki_doldu | eski_imaj
   * (yeniden başlatmalar eski imajı getirdi) | baslatma_sonrasi_surum_farkli. Dağıtım (DEPLOY_ID) başına bir kez.
   * `tur_takildi`: bir eşitleme turu 10 dk'yı aştı (takılı tur başına bir kez; bekçi DO'yu sıfırlar, 17 §2.9).
   */
  | 'container_surum_yenilenemedi'
  /**
   * Başlatma bekçisi (src/baslatma-bekcisi.ts; 13.12.2026 kesintisi): container ÇALIŞIRKEN başlatma denemeleri düştü
   * (`neden: baslatma_basarisiz`; `kanalHatasi: true` = "Network connection lost"), kütüphanenin başlatma sözü takılıydı
   * (`baslatma_takildi`), container'a giden istekler yanıtsız kalıyordu ve hiçbir port doğrudan yanıt vermiyordu
   * (`kanal_takildi`) ya da sürüm eşitleme turu takıldı (`surum_turu_takildi`). `yontem: yumusak` = kütüphane durumu
   * düzeltildi; `sert` = Durable Object sıfırlandı (`ctx.abort`). Bekçi container'a sinyal göndermez; sert yoldan sonra
   * container'ın ayakta kaldığı `/api/v1/health` `uptimeSec` ile doğrulanmalı (17 §2.9). Kapanış sırasında hiç tetiklenmez.
   */
  | 'container_kendini_iyilestirdi'
  /**
   * Başlatma bekçisi takılma gördü ama sel/döngü sınırı doldu (6 saatte en çok 3 iyileştirme): kendiliğinden
   * düzelmeyecek, ACİL elle bakın (17 §2.9). Saatte en çok bir kez.
   */
  | 'container_kendini_iyilestiremedi'
  /** Site açık ama arka plan işçisi ilerlemiyor: `/health/worker` üst üste iki turda `ok:false` (17 §2; saatte bir) */
  | 'worker_takildi'
  /** Yeni sürüm açılırken önceki yedek sürüm adıyla ayrılamadı (src/yedek.ts): geri dönüş için gun-<0-6> kopyası kalır */
  | 'acilis_yedegi_alinamadi';

/**
 * Uyarının tek satırlık Türkçe metni (Slack `text`, Discord `content`, Telegram `text`) ve ağırlığı. `kritik` olanlar
 * webhook kanalı yoksa e-postayla da gider (src/uyari-eposta.ts); kendiliğinden düzelen ya da bilgi olanlar gitmez.
 */
export const UYARI_METNI: Record<UyariOlayi, { metin: string; kritik: boolean }> = {
  webhook_tamponlandi: { metin: 'Site yanıt vermediği için gelen WhatsApp mesajı bekletiliyor; site açılınca kendiliğinden işlenecek', kritik: false },
  webhook_tampon_yazilamadi: { metin: 'Gelen WhatsApp mesajı bekletilemedi, sipariş kaybı olabilir', kritik: true },
  webhook_drain_hatasi: { metin: 'Bekleyen WhatsApp mesajları henüz işlenemedi, yeniden denenecek', kritik: true },
  webhook_drain_reddedildi: { metin: 'Bekleyen WhatsApp mesajları reddedildi ve ayrıldı, elle bakılmalı', kritik: true },
  container_baslatilamadi: { metin: 'Site başlatılamadı, müşteriler siteye ulaşamıyor olabilir', kritik: true },
  uyanik_tutma_hatasi: { metin: 'Site sağlık yoklamasına yanıt vermiyor', kritik: true },
  yedek_eskidi: { metin: 'Veritabanı yedeği alınamıyor', kritik: true },
  erisim_kaydi_temizlenemedi: { metin: 'Süresi dolan erişim kayıtları silinemedi, yarın yeniden denenecek', kritik: false },
  container_surum_yenilendi: { metin: 'Site yeni sürümle açıldı', kritik: false },
  container_surum_yenilenemedi: { metin: 'Site yeni sürüme geçirilemedi, elle bakılmalı', kritik: true },
  container_kendini_iyilestirdi: { metin: 'Site takıldı ve kendiliğinden düzeltildi', kritik: false },
  container_kendini_iyilestiremedi: { metin: 'Site takıldı ve kendiliğinden düzelmiyor, hemen bakın', kritik: true },
  worker_takildi: { metin: 'Arka plan işleri durdu: mesajlar, bildirimler ve zamanlı işler gecikiyor', kritik: true },
  acilis_yedegi_alinamadi: { metin: 'Yeni sürümden önceki yedek ayrılamadı', kritik: false },
};

export type UyariAyrinti = Record<string, string | number | boolean>;

export interface Uyari {
  kaynak: 'worker';
  olay: UyariOlayi;
  zaman: string;
  ayrinti: UyariAyrinti;
  /** Aynı tek satır iki adla: Slack ve Telegram `text`, Discord `content` okur (köprüsüz çalışsın; 18 §5) */
  text: string;
  content: string;
}

/** Uyarı gövdesi (saf; gönderimden ayrı denenebilir). */
export function uyariGovdesi(olay: UyariOlayi, ayrinti: UyariAyrinti = {}, now: number = Date.now()): Uyari {
  const ek = Object.entries(ayrinti).map(([k, v]) => `${k}=${v}`).join(', ');
  const text = `Yemek Gelsin: ${UYARI_METNI[olay].metin} (${olay}${ek ? `; ${ek}` : ''})`.slice(0, 1_000);
  return { kaynak: 'worker', olay, zaman: new Date(now).toISOString(), ayrinti, text, content: text };
}

/**
 * Uyarıyı gönderir. ASLA hata atmaz (uyarı kanalının hatası asıl işi bozmamalı) ve en çok 5 sn bekler.
 * Dönüş: gönderildi mi (adres yoksa false).
 */
export async function uyariGonder(
  url: string | undefined,
  olay: UyariOlayi,
  ayrinti: UyariAyrinti = {},
  deps: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<boolean> {
  const govde = uyariGovdesi(olay, ayrinti, deps.now ?? Date.now());
  console.error(`uyarı: ${olay} ${JSON.stringify(ayrinti)}`);
  const adres = (url ?? '').trim();
  if (!adres) return false;
  const send = deps.fetchImpl ?? fetch;
  try {
    const res = await send(adres, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(govde),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) console.error(`uyarı gönderilemedi: ALERT_WEBHOOK_URL ${res.status}`);
    return res.ok;
  } catch (err) {
    // Adresin kendisi loglanmaz (belirteç taşıyabilir)
    console.error('uyarı gönderilemedi (ALERT_WEBHOOK_URL)', err);
    return false;
  }
}

// --- Yedek gözcüsü (denetim 2026-10-05 bulgu B) --------------------------------------------------------
//
// Yedek yaşını YALNIZ `/api/v1/health/worker` görür; Worker'ın 5 dakikalık uyanık tutma turu ise sade `/health`'e
// gidiyordu, yani "günlerce yazılamayan yedek" riskinin HİÇ haber yolu yoktu (uç 503 dönse bile dış izleme
// kurulmamışsa kimse bakmıyordu). Tur artık ikinci bir yoklama yapar, gövdeyi buradaki saf işlevlerle okur ve eşik
// aşımında `yedek_eskidi` uyarısı gönderir (deploy/cloudflare/src/index.ts `scheduled`).
//
// Saf tutuldu ki `scripts/webhook-spool.test.mjs` içinde Worker çalışma zamanı olmadan denenebilsin.

/**
 * `yedek_eskidi` uyarısı en çok bu sıklıkla gider: cron 5 dk'da bir koşar, dizgin olmasa düzelmeyen bir arıza her
 * 5 dakikada bir aynı uyarıyı yollardı. Soğuma Durable Object deposundadır (isolate yeniden yaratılınca kaybolmaz;
 * index.ts `yedekUyarisiSirasiMi`). API ucunun kendi uyarısı 30 dk'da bir geldiği için (apps/api/src/routes/health.ts
 * `HEALTH_ALERT_COOLDOWN_MS`) bu ikinci göz bilerek daha seyrektir.
 */
export const YEDEK_UYARI_SOGUMA_MS = 60 * 60_000;

/** `/api/v1/health/worker` gövdesinden yedek yaşı okuması. Bilinmeyen alan `null`'dır ve uyarı üretmez. */
export interface YedekOkumasi {
  /** Son başarılı yedeğin yaşı (sn); uç bilmiyorsa (durum dosyası yok/bozuk) null. */
  yasSn: number | null;
  /** Ucun bildirdiği eşik (sn); `0` = eşik kapalı, bilinmiyorsa null. */
  esikSn: number | null;
  /** Eşik aşıldı mı. */
  eskidi: boolean;
}

function sayiOku(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

/**
 * Sağlık ucunun gövdesini okur. Kararın TEK KAYNAĞI ucun kendi `warnings` dizisidir (eşiği o değerlendirir,
 * `0 = kapalı` dahil); dizi hiç yoksa (eski bir API sürümü yanıt veriyorsa) yaş/eşik karşılaştırmasına düşülür.
 * Gövde JSON değil, boş ya da beklenmedik şekilde ise "bilinmiyor" döner — uyarı üretilmez (yanlış alarm, kanalı
 * güvenilmez yapar).
 */
export function yedekDurumunuOku(govde: unknown): YedekOkumasi {
  if (govde === null || typeof govde !== 'object') return { yasSn: null, esikSn: null, eskidi: false };
  const o = govde as Record<string, unknown>;
  const yasSn = sayiOku(o.lastBackupAgeSec);
  const esikSn = sayiOku(o.maxBackupAgeSec);
  const uyarilar = Array.isArray(o.warnings) ? o.warnings.filter((x): x is string => typeof x === 'string') : null;
  const eskidi = uyarilar
    ? uyarilar.includes('backup_stale')
    : yasSn !== null && esikSn !== null && esikSn > 0 && yasSn > esikSn;
  return { yasSn, esikSn, eskidi };
}

/**
 * Uyarı gönderilmeli mi: eşik aşılmış VE soğuma dolmuş olmalı. `sonUyariMs` null ise (hiç gönderilmemiş) hemen
 * gönderilir. İleri tarihli damga (saat sapması ya da bozuk kayıt) dizgini süresiz kilitlemesin diye gönderime
 * izin verir.
 */
export function yedekUyarisiGerekir(
  okuma: YedekOkumasi,
  sonUyariMs: number | null,
  simdiMs: number,
  sogumaMs: number = YEDEK_UYARI_SOGUMA_MS,
): boolean {
  if (!okuma.eskidi) return false;
  if (sogumaMs <= 0 || sonUyariMs === null) return true;
  const gecen = simdiMs - sonUyariMs;
  if (gecen < 0) return true;
  return gecen >= sogumaMs;
}

/**
 * `yedek_eskidi` uyarısının gövdesi: nöbetçinin ilk bakacağı iki sayı (yaş ve eşik) + kaynak etiketi. Bilinmeyen
 * alan YAZILMAZ (uydurma sayı raporlanmaz). Kişisel veri yoktur.
 */
export function yedekUyariAyrinti(okuma: YedekOkumasi): UyariAyrinti {
  const ayrinti: UyariAyrinti = { kaynak: 'yedek_gozcusu' };
  if (okuma.yasSn !== null) ayrinti.yasSn = okuma.yasSn;
  if (okuma.esikSn !== null) ayrinti.esikSn = okuma.esikSn;
  return ayrinti;
}

// --- Worker gözcüsü (ISL-04) ---------------------------------------------------------------------------
//
// Arka plan işçisi asılırsa (süreç ölmeden) `/api/v1/health` 200 kalır; bunu yalnız `/health/worker` `ok:false` gösterir.
// Tek kötü tur uyarı DEĞİLDİR (açılışta kuyruk birkaç dakika gecikebilir): üst üste iki tur (10 dk) aranır.

export const WORKER_UYARI_TURU = 2;

/** Depodaki sayaç: üst üste kötü tur ve son uyarı anı. */
export interface WorkerGozcuKaydi {
  tur: number;
  uyariMs: number | null;
}

/** `/health/worker` gövdesi → işçi sağlıklı mı; gövde okunamadıysa null (sayaç değişmez). */
export function workerSaglikliMi(govde: unknown): boolean | null {
  const ok = govde !== null && typeof govde === 'object' ? (govde as { ok?: unknown }).ok : undefined;
  return typeof ok === 'boolean' ? ok : null;
}

/** Yeni sayaç ve bu turda uyarı gidecek mi (soğuma: yedek gözcüsüyle aynı, saatte bir). */
export function workerGozcuTuru(ham: unknown, saglikli: boolean, simdiMs: number): { kayit: WorkerGozcuKaydi; uyar: boolean } {
  const o = (ham !== null && typeof ham === 'object' ? ham : {}) as { tur?: unknown; uyariMs?: unknown };
  const uyariMs = typeof o.uyariMs === 'number' && o.uyariMs <= simdiMs ? o.uyariMs : null;
  if (saglikli) return { kayit: { tur: 0, uyariMs }, uyar: false };
  const tur = (typeof o.tur === 'number' && o.tur > 0 ? Math.floor(o.tur) : 0) + 1;
  const uyar = tur >= WORKER_UYARI_TURU && (uyariMs === null || simdiMs - uyariMs >= YEDEK_UYARI_SOGUMA_MS);
  return { kayit: { tur, uyariMs: uyar ? simdiMs : uyariMs }, uyar };
}

/** Uyarı gövdesine girecek ölçümler (yalnız sayı ve durum). */
export function workerUyariAyrinti(govde: unknown): UyariAyrinti {
  const o = (govde !== null && typeof govde === 'object' ? govde : {}) as Record<string, unknown>;
  const out: UyariAyrinti = {};
  if (typeof o.db === 'string') out.db = o.db.slice(0, 20);
  const gecikme = sayiOku(o.jobLagSec);
  if (gecikme !== null) out.gecikmeSn = gecikme;
  const takili = sayiOku(o.stuckJobs);
  if (takili !== null) out.takiliIs = takili;
  return out;
}
