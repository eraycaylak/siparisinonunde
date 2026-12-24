// Container → Worker E-POSTA UCU (14 §12.7; 18 §3; 00 §12a madde 12): Cloudflare Email Service `send_email` bağlaması.
//
// Container `http://eposta.internal/v1/gonder` adresine POST atar; istek container'dan çıkarken Worker'a düşer
// (`AppContainer.outboundByHost`, yedekteki `yedek.internal` kalıbı) ve İNTERNETE HİÇ ÇIKMAZ. Uç, Worker'ın `fetch`
// işleyicisine BAĞLANMAZ: dış dünyadan ulaşılabilen bir yol değildir (scripts/eposta.test.mjs gerçek işleyiciyle sınar).
//
// Neden API anahtarı yok: gönderim yetkisi Worker'ın bağlamasıdır; container'da çalınabilecek bir sır bulunmaz.
// Gönderen ve yanıt adresini WORKER belirler (vars); container seçemez, bağlama da `allowed_sender_addresses` ile kısar.
//
// KİŞİSEL VERİ: günlüğe yalnız amaç, kod ve sınıf yazılır; adres, konu, gövde ve sağlayıcının hata METNİ (adres
// taşıyabilir) ASLA. R2 işareti yalnız mesaj kimliği ve zaman taşır.
//
// Saf modül (Node'da denenir): yalnız silinebilir TypeScript sözdizimi, göreli içe aktarma yok.

export const EPOSTA_YOLU = '/v1/gonder';
/** Gövde üst sınırı (belgedeki 25 MiB'ın çok altında: bizim e-postalarımız metin + satır içi stilli HTML). */
export const EPOSTA_GOVDE_SINIRI = 256 * 1024;
/** Sağlayıcıya verilen süre; container kendi tarafında 15 sn bekler (apps/api/src/email/providers/cloudflare.ts). */
export const EPOSTA_ZAMAN_ASIMI_MS = 12_000;
/** Tekilleştirme işareti bu kadar gün saklanır (en uzun `give_up_at` 14 gün + yedekten dönüş payı). */
export const EPOSTA_ISARET_SAKLAMA_GUN = 30;
export const EPOSTA_DIZINI = 'eposta';

/** Hata sınıfı (14 §12.6 tablosu): `apps/api` yeniden deneme kararını yalnız buna göre verir. */
export type EpostaSinifi = 'not_ready' | 'transient' | 'recipient' | 'permanent';

const HTTP_DURUMU: Record<EpostaSinifi, number> = { not_ready: 503, transient: 502, recipient: 422, permanent: 422 };

/**
 * Belgedeki kodlar → sınıf (developers.cloudflare.com/email-service/api/send-emails/workers-api "Error codes";
 * 23.12.2026'da belge deposundan okundu). Listede OLMAYAN bir kod geçici sayılır: yanlışlıkla kalıcı saymak
 * karşılama e-postasını kaybettirir, geçici saymak yalnız `give_up_at`'e kadar yeniden denetir.
 */
const KOD_SINIFI: Record<string, EpostaSinifi> = {
  // Alan adı / hesap gönderime hazır değil: kullanıcının ya da kodun hatası değil, beklenir
  E_SENDER_DOMAIN_NOT_AVAILABLE: 'not_ready',
  E_SENDER_DOMAIN_NOT_CONFIGURED: 'not_ready',
  E_EMAIL_SENDING_NOT_READY: 'not_ready',
  E_RECIPIENT_PLAN_RESTRICTED: 'not_ready',
  // Bağlamada alıcı kısıtı YOK: bu kod "alan adı gönderime alınmadan doğrulanmamış alıcıya yazıldı" demektir.
  // Alıcı hatası sanılsaydı ilk karşılama e-postaları kalıcı düşerdi.
  E_RECIPIENT_NOT_ALLOWED: 'not_ready',
  E_ACCOUNT_SUSPENDED: 'not_ready',
  E_RATE_LIMIT_EXCEEDED: 'transient',
  E_DAILY_LIMIT_EXCEEDED: 'transient',
  E_INTERNAL_SERVER_ERROR: 'transient',
  E_DELIVERY_FAILED: 'transient',
  E_RECIPIENT_SUPPRESSED: 'recipient',
  E_VALIDATION_ERROR: 'permanent',
  E_FIELD_MISSING: 'permanent',
  E_SENDER_NOT_VERIFIED: 'permanent',
  E_CONTENT_TOO_LARGE: 'permanent',
  E_TOO_MANY_RECIPIENTS: 'permanent',
  E_TOO_MANY_ATTACHMENTS: 'permanent',
};

const KOD_BICIMI = /^E_[A-Z][A-Z_]{1,60}$/;

/** Atılan hata → kod ve sınıf. Hatanın METNİ okunmaz ve döndürülmez (adres taşıyabilir). */
export function hataSinifla(err: unknown): { code: string; sinif: EpostaSinifi } {
  const ham = err !== null && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  if (typeof ham === 'string' && KOD_BICIMI.test(ham)) {
    const sinif = KOD_SINIFI[ham] ?? (/^E_HEADERS?_/.test(ham) ? 'permanent' : 'transient');
    return { code: ham, sinif };
  }
  // Kodsuz TypeError: çağrının biçimi yanlış (kod hatası); yeniden denemek düzeltmez
  if (err instanceof TypeError) return { code: 'tur_hatasi', sinif: 'permanent' };
  return { code: 'bilinmeyen_hata', sinif: 'transient' };
}

/** `send_email` bağlamasının kullanılan yüzü (@cloudflare/workers-types SendEmail'in alt kümesi). */
export interface EpostaBaglamasi {
  send(ileti: {
    from: { email: string; name: string };
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

/** R2 kovasının kullanılan yüzü. */
export interface IsaretKovasi {
  get(anahtar: string): Promise<{ text(): Promise<string> } | null>;
  put(anahtar: string, deger: string): Promise<unknown>;
}

export interface EpostaBagimliliklari {
  /** Bağlama yoksa (gizli staging, eksik yapılandırma) undefined: uç 503 `baglama_yok` döner, hiçbir şey gitmez. */
  baglama: EpostaBaglamasi | undefined;
  /** Yalnız canlı ortamda (domain kipi) true. Kip kapalıysa bağlama dağıtılmış olsa bile gönderim YAPILMAZ. */
  gonderimAcik: boolean;
  kova: IsaretKovasi;
  /** Veri dönemi öneki (ör. "e3/"). */
  donemOneki: string;
  gonderen: { email: string; name: string };
  yanitAdresi?: string;
  simdi: () => number;
  gunluk: (satir: string) => void;
  zamanAsimiMs?: number;
}

export interface EpostaIstegi {
  idempotencyKey: string;
  purpose: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

const ANAHTAR_BICIMI = /^[0-9a-f-]{36}(_[0-9a-f-]{36})?$/;
/** Tek alıcı: virgül, boşluk, köşeli ayraç ve tırnak yok (dizi ya da "a@x, b@y" ikinci bir alıcıya gidemez). */
const ADRES_BICIMI = /^[^\s<>@,;"]{1,64}@[^\s<>@,;"]+\.[^\s<>@,;".]{2,}$/;
// eslint-disable-next-line no-control-regex
const DENETIM_KARAKTERI = /[\u0000-\u001f\u007f]/;

/** Gövdeyi doğrular; geçersizse null. Alan ADI bile geri dönmez: ayrıntı container'ın kendi hatasıdır. */
export function istegiCoz(govde: string): EpostaIstegi | null {
  let ham: unknown;
  try {
    ham = JSON.parse(govde);
  } catch {
    return null;
  }
  if (ham === null || typeof ham !== 'object' || Array.isArray(ham)) return null;
  const { idempotencyKey, purpose, to, subject, text, html } = ham as Record<string, unknown>;
  if (typeof idempotencyKey !== 'string' || !ANAHTAR_BICIMI.test(idempotencyKey)) return null;
  if (typeof purpose !== 'string' || !/^[a-z_]{1,40}$/.test(purpose)) return null;
  if (typeof to !== 'string' || to.length > 254 || !ADRES_BICIMI.test(to)) return null;
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 200 || DENETIM_KARAKTERI.test(subject)) return null;
  if (typeof text !== 'string' || !text.trim()) return null;
  if (html !== undefined && typeof html !== 'string') return null;
  return { idempotencyKey, purpose, to, subject, text, ...(html ? { html } : {}) };
}

const json = (govde: unknown, status: number) =>
  new Response(JSON.stringify(govde), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

const gecersiz = () => json({ ok: false, code: 'gecersiz_istek', sinif: 'permanent' }, 400);

export const isaretAnahtari = (donemOneki: string, idempotencyKey: string) => `${donemOneki}${EPOSTA_DIZINI}/${idempotencyKey}.json`;

/** Daha önce gönderilmişse sağlayıcı mesaj kimliği; işaret yoksa ya da okunamadıysa null. */
async function oncekiGonderim(d: EpostaBagimliliklari, anahtar: string): Promise<string | null> {
  try {
    const nesne = await d.kova.get(anahtar);
    if (!nesne) return null;
    const v = JSON.parse(await nesne.text()) as { messageId?: unknown };
    return typeof v.messageId === 'string' && v.messageId ? v.messageId : null;
  } catch {
    // R2 okunamadı: göndermek, hiç göndermemekten iyidir (en kötü ihtimalle aynı e-posta ikinci kez gider)
    d.gunluk('e-posta: tekilleştirme işareti okunamadı');
    return null;
  }
}

async function isaretYaz(d: EpostaBagimliliklari, anahtar: string, messageId: string): Promise<void> {
  try {
    await d.kova.put(anahtar, JSON.stringify({ messageId, at: new Date(d.simdi()).toISOString() }));
  } catch {
    d.gunluk('e-posta: tekilleştirme işareti yazılamadı (e-posta gönderildi)');
  }
}

/**
 * Tek e-postayı gönderir. Sözleşme 14 §12.7: 200 `{ok:true, messageId, tekrar}`; hata `{ok:false, code, sinif}`
 * (400 geçersiz istek, 422 alıcı/kalıcı, 502 geçici, 503 kanal hazır değil).
 *
 * TEKİLLİK: Cloudflare gönderim API'sinde belgelenmiş bir idempotency anahtarı yok. Başarıdan sonra R2'ye işaret
 * yazılır, göndermeden önce ona bakılır: yanıtı kaybolan istek ve container'ın 2 dakika eski yedekten açılması aynı
 * e-postayı ikinci kez göndermez. Zaman aşımından SONRA tamamlanan gönderimin işareti de (yetişirse) yazılır.
 */
export async function epostaGonder(request: Request, d: EpostaBagimliliklari): Promise<Response> {
  if (new URL(request.url).pathname !== EPOSTA_YOLU) return new Response('bilinmeyen e-posta ucu', { status: 404 });
  if (request.method !== 'POST') return new Response('yöntem desteklenmiyor', { status: 405, headers: { allow: 'POST' } });
  if (Number(request.headers.get('content-length') ?? 0) > EPOSTA_GOVDE_SINIRI) return gecersiz();
  const baytlar = await request.arrayBuffer();
  if (baytlar.byteLength === 0 || baytlar.byteLength > EPOSTA_GOVDE_SINIRI) return gecersiz();
  const istek = istegiCoz(new TextDecoder().decode(baytlar));
  if (!istek) {
    d.gunluk('e-posta reddedildi: gecersiz_istek');
    return gecersiz();
  }

  const hata = (code: string, sinif: EpostaSinifi) => {
    d.gunluk(`e-posta gönderilemedi: amaç=${istek.purpose} kod=${code} sınıf=${sinif}`);
    return json({ ok: false, code, sinif }, HTTP_DURUMU[sinif]);
  };
  const baglama = d.baglama;
  if (!d.gonderimAcik || !baglama || !d.gonderen.email) return hata('baglama_yok', 'not_ready');

  const anahtar = isaretAnahtari(d.donemOneki, istek.idempotencyKey);
  const onceki = await oncekiGonderim(d, anahtar);
  if (onceki) return json({ ok: true, messageId: onceki, tekrar: true }, 200);

  let zamanlayici: ReturnType<typeof setTimeout> | undefined;
  let suresiDoldu = false;
  const gonderim = (async () => {
    const r = await baglama.send({
      from: d.gonderen,
      to: istek.to,
      ...(d.yanitAdresi ? { replyTo: d.yanitAdresi } : {}),
      subject: istek.subject,
      text: istek.text,
      ...(istek.html ? { html: istek.html } : {}),
      // İzinli başlık (RFC 3834): alıcının "ofis dışındayım" yanıtlayıcısı bize yazmasın. Listede olmayan tek bir
      // başlık bütün gönderimi reddettirir (belge "headers"); başka başlık EKLENMEZ.
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    const messageId = typeof r?.messageId === 'string' ? r.messageId : '';
    // Zaman aşımı zaten yanıtlandıysa işaret burada yazılır: yeniden deneme aynı e-postayı ikinci kez göndermesin
    if (suresiDoldu && messageId) await isaretYaz(d, anahtar, messageId);
    return messageId;
  })();
  try {
    const sonuc = await Promise.race([
      gonderim,
      new Promise<null>((coz) => {
        zamanlayici = setTimeout(() => {
          suresiDoldu = true;
          coz(null);
        }, d.zamanAsimiMs ?? EPOSTA_ZAMAN_ASIMI_MS);
      }),
    ]);
    if (sonuc === null) {
      gonderim.catch(() => undefined);
      return hata('zaman_asimi', 'transient');
    }
    // Kimliksiz başarı "gönderildi" sayılmaz (apps/api providers/resend.ts `no_id` ile aynı kural)
    if (!sonuc) return hata('kimlik_yok', 'transient');
    await isaretYaz(d, anahtar, sonuc);
    d.gunluk(`e-posta gönderildi: amaç=${istek.purpose}`);
    return json({ ok: true, messageId: sonuc, tekrar: false }, 200);
  } catch (err) {
    const { code, sinif } = hataSinifla(err);
    return hata(code, sinif);
  } finally {
    if (zamanlayici !== undefined) clearTimeout(zamanlayici);
  }
}

// --- İşaretlerin saklanması ------------------------------------------------------------------------------------

export interface TemizlikKovasi {
  list(secenek: { prefix?: string; delimiter?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; uploaded: Date }[];
    delimitedPrefixes?: string[];
    truncated: boolean;
    cursor?: string;
  }>;
  delete(anahtarlar: string[]): Promise<unknown>;
}

/**
 * 30 günden eski tekilleştirme işaretlerini siler (bütün veri dönemleri; 03:00 UTC turu). Yalnız `e<n>/eposta/` altına
 * dokunur: yedekler ve 5651 erişim kaydı aynı kovadadır. Tur başına en çok `enCokSayfa` liste (kalan ertesi gün).
 */
export async function epostaIsaretleriniTemizle(
  kova: TemizlikKovasi,
  simdiMs: number,
  saklamaGun: number = EPOSTA_ISARET_SAKLAMA_GUN,
  enCokSayfa = 50,
): Promise<number> {
  const kesim = simdiMs - saklamaGun * 86_400_000;
  const kok = await kova.list({ prefix: '', delimiter: '/', limit: 1000 });
  let silinen = 0;
  let sayfa = 0;
  for (const donem of (kok.delimitedPrefixes ?? []).filter((p) => /^e[0-9]{1,6}\/$/.test(p))) {
    let cursor: string | undefined;
    do {
      if (sayfa++ >= enCokSayfa) return silinen;
      const r = await kova.list({ prefix: `${donem}${EPOSTA_DIZINI}/`, limit: 1000, ...(cursor ? { cursor } : {}) });
      const eski = r.objects.filter((o) => o.uploaded.getTime() < kesim).map((o) => o.key);
      if (eski.length) await kova.delete(eski);
      silinen += eski.length;
      cursor = r.truncated ? r.cursor : undefined;
    } while (cursor);
  }
  return silinen;
}
