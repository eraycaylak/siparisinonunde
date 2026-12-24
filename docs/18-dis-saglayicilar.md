# 18 — Dış sağlayıcılar: ne işe yarar, nereden alınır, çalışmazsa ne olur

> **Bu dosya nedir?** Üründe **gerçekten çağrılan** her dış sağlayıcı için tek sayfa: hangi ortam değişkenini
> okur, değeri nereden alınır, çalıştığı nasıl doğrulanır, **çalışmazsa ne olur** ve maliyet kalemi nedir.
> Liste koddan türetilmiştir; kullanılmayan sağlayıcı buraya yazılmaz (değişmez kural 7, 08 §2.11 ile aynı ilke).
>
> **Kapsam dışı (bağlantı verilir):** kurulum ve dağıtım adımları → [15](15-kurulum-ve-isletim.md); uyarı
> türlerinin tamamı ve nöbet adımları → [17](17-olay-mudahale-runbook.md); Twilio adaptörünün iç ayrıntısı →
> [16](16-twilio-whatsapp.md); KVKK aktarım envanteri ve yasal dayanaklar → [08](08-mevzuat-kvkk-odeme-fatura.md)
> §2.11; Web Push servisleri (FCM / APNs / Mozilla) → 15 §10 (bir hesap ya da anahtar satın alınmaz, `VAPID_*`
> kendimiz üretiriz).
>
> **Hiçbir gerçek anahtar bu dosyada yazılı değildir** ve yazılmayacaktır. Değerler Worker secret'ı olarak verilir
> (15 §13 madde 5).

---

## 1. Özet: hangi sağlayıcı zorunlu?

| Sağlayıcı | Ne için | Durum (2026-10-05) | Yoksa ne olur |
|---|---|---|---|
| **Cloudflare** | Barındırma: Worker, container, R2 yedek, DNS/TLS | **CANLI** | Ürün yok; tek barındırma yolu bu |
| **WhatsApp iş çözümü sağlayıcısı** (Twilio ya da 360dialog) | Ortak numaranın mesaj iletimi | **Bağlanmadı** (`PLATFORM_WA_PROVIDER=mock`) | Ortak numara kapalı: vitrinde WhatsApp bağlantısı yok, işletmeye WhatsApp uyarısı gitmez (alarm zincirinin 2. halkası düşer) |
| **SMS (Netgsm)** | Doğrulama kodu, durum SMS'i, işletme alarmı | **Kod hazır, secret bekliyor** (23.12.2026, §2): Cloudflare panelinden `NETGSM_API_KEY` + `NETGSM_HEADER` girilene kadar `SMS_PROVIDER=mock` | Müşteriye SMS yedeği **teklif edilmez** ("işletmeyi arayın"); alarm zincirinin 5 dk SMS halkası `sms_unavailable` notuyla atlanır |
| **E-posta (Cloudflare Email Service)** | İşletme hesabının hizmet e-postaları (karşılama, parola, kurulum, deneme) | **Kod hazır; alan adı gönderime alınmadı** (23.12.2026, §3) | Kayıt ve panel çalışır; e-postalar bekler, alan adı açılınca kendiliğinden gider |
| **Uyarı kanalı** (`ALERT_WEBHOOK_URL`) | Operasyon uyarılarının gittiği tek dış kanal | **Bağlanmadı** (§5) | 17 §1'deki uyarı türlerinin **hiçbiri** sana ulaşmaz; yalnız `wrangler tail`'de görünür |
| **OpenFreeMap** | Panelde harita döşemeleri | **CANLI** (anahtarsız, §7) | Harita boş kalır; bölge çizimi elle koordinat girmeye düşer |
| **Google Haritalar bağlantısı** | Yol tarifi için adresi harita uygulamasında açmak | **CANLI** (anahtarsız, §7) | Bağlantı açılmaz; kurye adrese elle gider |

**Üç satır canlıya çıkmadan kapatılmalıdır:** WhatsApp iş çözümü sağlayıcısı, SMS ve uyarı kanalı. Üçü de
şu an taklit (mock) ya da tanımsızdır ve **bu durum artık sessiz değildir**: canlı açılışta
`productionConfigWarnings` (`apps/api/src/config.ts`) her biri için bir uyarı satırı yazar, ekranlar da kanalın
gittiğini söylemez (`channelDelivers`).

### Taklit (mock) sağlayıcı ne demek — tek kural

`channelDelivers(config, kanal)` (`apps/api/src/config.ts`) **tek** karar noktasıdır: taklit sağlayıcı
geliştirme/test ortamında ve simülatörlü gizli staging'de (`DEPLOY_ENV=dev`) mesajı simülatöre "teslim eder";
**canlı ortamda (NODE_ENV=production + DEPLOY_ENV=production) hiçbir yere göndermez.** Canlı ortamda taklit bir
kanal için:

1. **Gönderim denenmez.** Kayıt `failed` + nedeni yazılır, **asla `sent` işaretlenmez**.
2. **Günlüğe tek anlamlı hata satırı düşer** (`SMS GÖNDERİLMEDİ…`, `E-POSTA GÖNDERİLMEDİ…`).
3. **Uyarı kanalına gider** (`sms_provider_mock`, `email_not_configured`; saatte bir, §5).
4. **Hiçbir ekran mesajın gittiğini söylemez.** SMS'te bu, müşteriye SMS yedeğinin hiç teklif edilmemesi demektir.

> **Niçin bu kadar yazılı:** denetim 2026-10-04 madde 4.4'e kadar taklit SMS sağlayıcısı sahte bir mesaj kimliği
> döndürüyor, kayıt `sent` oluyor, günlüğe "SMS gönderildi" yazılıyordu. Müşteri ekranda **"kod gönderildi"**
> görüyor ve hiç gelmeyecek kodu bekliyordu. Bu bir yapılandırma eksiği değil, **sessiz yalandı**; düzeltmesi
> `apps/api/src/services/messaging/sms-send.ts` ve `apps/api/src/services/orders/verification.ts`'tedir.

---

## 2. SMS — Netgsm

Bütün SMS'ler Netgsm SMS API v3'ten gider (karar 00 §7, 23.12.2026). Belge: <https://api-docs.netgsm.com.tr>.

| | |
|---|---|
| **Ne işe yarar** | (a) Sipariş doğrulama kodu (03 §3.2.1), (b) sipariş durumu SMS'i (onaylandı / ret / iptal), (c) işletme sahibine 5. dakika alarmı (00 §10), (d) telefon doğrulama servisi (`services/auth/phone-verification.ts`; 24.12.2026'dan beri kayıt sonrası ekranda ve kurulumun son adımında **isteğe bağlı**: kanal kapalıysa hiç görünmez, yalnız hesaptaki kendi numarasına, hesap başına günde 3 kod) |
| **Kanallar** | Hepsi **normal SMS** `POST /sms/v3/send`, `iysFilter: NONE` (ticari ileti değil). (a) ve (d) ASCII ve tek SMS (`encoding: DEFAULT`); (b) ve (c) Türkçe harfler ek SMS harcatmıyorsa korunur. **OTP hizmeti gerekmez.** İsteğe bağlı: `NETGSM_OTP_CHANNEL=otp` ile (a) ve (d) ayrı OTP hizmetinden (`POST /sms/v3/send/otp`) gider; hesapta OTP hizmeti ve OTP paketi/kredisi ister, iletim raporu okunamaz |
| **Kod** | `apps/api/src/sms/netgsm/` (`token.ts`, `client.ts`, `http.ts`) · gönderim işi `services/messaging/sms-send.ts` · rapor ve bakiye `services/messaging/sms-reports.ts` · metin/uzunluk `packages/core/src/sms-text.ts` · kota `apps/api/src/sms/quota.ts` |
| **Ortam değişkenleri** | `SMS_PROVIDER` = `mock` \| `netgsm` · `NETGSM_API_KEY` · `NETGSM_HEADER` · `NETGSM_OTP_CHANNEL` = `sms` (varsayılan) \| `otp` (geçersiz değer `sms` sayılır + uyarı; canlıda `wrangler.jsonc` `vars`). Canlı ortamda `SMS_PROVIDER` elle verilmez: Worker'da iki secret da geçerliyse `netgsm` olur (`deploy/cloudflare/src/mode.ts`; kararı yalnız Worker'ın çalışma zamanı ortamı verir). Eski `NETGSM_USERCODE` / `NETGSM_PASSWORD` kaldırıldı (parola adreste gidiyordu) |
| **Maliyet kalemi** | SMS paketi (ya da kredi) + başlık ücreti; OTP paketi gerekmez. **Birim fiyat teyit edilmeli** (V-012). Bütün metinler tek SMS'e sığar. Aylık kota: Esnaf 100, Pro 300, Zincir şube başına 300 |
| **Kota aşımı** | SMS **yine gider**, işletmeye ayda bir uyarı düşer; %80'de ön uyarı |

### Secret'lar nereden girilir, ne zaman devreye girer

- **Tek kaynak Cloudflare paneli:** Workers & Pages → `siparisinonunde-dev` → Settings → Variables and Secrets, tür
  **Secret** ("Text" seçilirse değer panelde açık görünür ve bir sonraki dağıtımda silinir). Dağıtım iş akışı bu iki secret'ı **asla silmez**
  (`.github/workflows/deploy-gate.test.mjs` denetler) ve özetinde yalnız adlarına bakıp "tanımlı / eksik / okunamadı" yazar.
- **Kendiliğinden devreye girer:** panelden secret girmek yeni bir Worker sürümü oluşturur ama çalışan container'ın ortamı
  eski kalır. Worker'ın 5 dakikalık turu, container'ın SMS ayarının farklı olduğunu görür ve container'ı sürüm
  eşitlemenin güvenli yolundan (yedek kapısı → kapanış yedeği → yeniden başlatma) bir kez yeniler: **yaklaşık 5–15 dk
  sonra, ~1–2 dk kesintiyle** (15 §13 "SMS ayarı"). Yoğun saatte girmeyin. İş akışını çalıştırmak gerekmez.
- **Yayın sürerken girmeyin** (GitHub > Actions'ta "Canlı ortam (Cloudflare)" çalışıyorsa bitmesini bekleyin): yayın
  başarısız olursa Worker, yayından önceki sürüme döner; secret'lar sürümün parçası olduğu için arada girilen kaybolur
  (iş akışı özeti yazar). Yayından önce girilmiş secret'lar geri almada da korunur.
- **İsteğe bağlı ikinci yol:** aynı adlı GitHub secret'ı verilirse her dağıtımda yüklenir ve paneldekinin **üzerine yazar**.
  Yalnız bir yeri kullanın; panel kullanılıyorsa GitHub'a eklemeyin.
- **SMS'i kapatmak:** `Admin > Bayraklar > sms_fallback` (hemen; alarm SMS'i sürer) ya da paneldeki secret'ı silmek.

### Sahadan gelen bilgi (LAZIM projesi, proje sahibinden, 23.12.2026)

LAZIM canlıda Netgsm'den **14 günde 518 SMS'i hatasız** gönderdi. Kodları OTP hizmetiyle değil **normal SMS** olarak
gönderiyor (hesapta yalnız 10 OTP kredisi var, hizmet kullanılmıyor); IP kısıtı yok; yalnız bilgilendirme gittiği için İYS
engeli yok; onaylı tek başlık `LAZIMLOJSTK`. LAZIM da Cloudflare'den gönderdiği için "yurt dışından erişim kapalı" riski
**düşüktür**, ama LAZIM eski uca kullanıcı kodu + şifreyle bağlanıyor: v3 ucu ve API anahtarı için ilk "Hesabı denetle"
ile **teyit edilmeli** (V-091). Hesap son kayda göre (23 Kasım) **şahıs adına**: gerçek müşteri trafiğinden önce Lazım
Teknoloji Ltd. Şti. adına olmalı (KVKK veri işleyen sözleşmesi ve fatura; 08 §2.11).

### Oturum (token) nasıl yönetilir

API anahtarıyla 24 saatlik bir token alınır ve **her yenileme önceki token'ı geçersiz kılar**. API ve worker ayrı
süreç olduğundan token veritabanında (`sms_provider_accounts`, `ENCRYPTION_KEY` ile şifreli) durur ve danışma kilidi
altında tek yerde yenilenir; bitmesine 2 saat kala erkenden yenilenir; 401'de bir kez yenilenip istek bir kez
tekrarlanır (erken yenilemenin yanıtı kaybolduysa bekleme uygulanmaz). Anahtar değişince ya da veritabanı yedekten dönünce ortamdaki anahtarla kendiliğinden toparlanır.

> ⚠️ **Yemek Gelsin'e AYRI API alt kullanıcısı gerekir.** Aynı anahtarı başka bir proje (ör. LAZIM) de kullanırsa iki
> sistem birbirinin token'ını sürekli düşürür. Belirtisi `sms_token_contention` uyarısıdır.

### Yeniden deneme kuralı (mükerrer SMS yok)

Netgsm istekleri tekilleştirmez. Yalnız **hiçbir şeyin gönderilmediği kesinse** yeniden denenir:

| Yanıt | Sonuç |
|---|---|
| 202 | `sent` ("Netgsm kabul etti"; teslim demek değildir) |
| 429 (`Retry-After` ile), OTP hizmetinde 503, bağlantı kurulamadı, token alınamadı (geçici) | Kuyruk yeniden dener |
| 400, 403, 413, 422, 429 "suspended", anahtar reddi | `failed`, yeniden denenmez. Hesap sorunuysa uyarı gider ve vitrin SMS teklif etmez (aşağıdaki tablo) |
| Yanıt zaman aşımı / kopan bağlantı, 500, normal SMS'te 503 | `unknown`: gitmiş olabilir, **yeniden gönderilmez** (doğrulama kodu dahil). İletim raporundan netleşir |

İletim raporu 5 dakikada bir `GET /report` ile okunur (`delivered` / `failed`; doğrulama kodları dahil). Yalnız
`NETGSM_OTP_CHANNEL=otp` iken kodların raporu API'de yoktur ve `sent` kalır. Webhook bilerek kullanılmadı: hesap başına tek kayıttır (hesabı paylaşan proje ezer) ve kaçan
raporu yeniden göndermez.

### Çalışmazsa ne olur

| Arıza | Davranış |
|---|---|
| Secret'lar yok ya da biçimsiz | Yayın tamamlanır, SMS kapalı (`mock`): vitrin SMS **teklif etmez** ("işletmeyi arayın"), alarm SMS halkası `sms_unavailable` notuyla atlanır; iş akışı özeti hangi secret'ın Cloudflare'de eksik olduğunu, Worker günlüğü (`SMS: mock (…)`) biçim sorununu yazar |
| Anahtar geçersiz, IP/ülke izni yok | `sms_auth_failed` (tek uyarı, sel yok); yeni oturum açılana kadar vitrin SMS teklif etmez; `Admin > SMS` nedeni Türkçe yazar |
| Başlık / gönderim izni / bakiye / askı | `sms_sender_rejected`, `sms_service_not_active`, `sms_credit_empty`, `sms_account_suspended` (17 §1 U-40…U-44); vitrin SMS teklif etmez. Başlık ve bakiyeyi gözcü de görür: secret'lar girilince ilk 5 dakikada, sonra 3 saatte bir (sorun sürerken 5 dakikada bir) denetler ve sorun varsa hiçbir müşterinin kodu yanmadan kanalı kapatır; düzelince en geç ~15 dk'da açılır. Gönderim izninin (`otp` kanalında OTP hizmetinin) kapalı olduğu yalnız gönderimle anlaşılır: 1 saat kapanır, başarılı "Bana test kodu gönder" hemen açar. Normal SMS'te kredi yetersizliği iletim raporunda da çıkabilir; o da kanalı kapatır |
| Kod isteme saldırısı (SMS pompalama) | Yalnız TR cep; numara başına 10 dk'da 3 ve günde 5, IP (IPv6'da /64) başına saatte 10; **işletme başına saatte 60, platform genelinde saatte 300** sipariş kodu (veritabanında sayılır) → `sms_otp_cap` (17 §1 U-45), müşteriye "işletmeyi arayın" |
| `sms_fallback` bayrağı kapalı | OTP ve durum SMS'i gitmez (**alarm SMS'i etkilenmez**) |

### ⚠️ Eray'ın yapacağı adımlar (SMS)

1. **Hesap sahibi:** Netgsm hesabının **Lazım Teknoloji Ltd. Şti.** adına olduğunu doğrula. Şahıs adınaysa devir ya da şirket
   adına yeni hesap iste; fatura ve KVKK veri işleyen sözleşmesi şirket adına olmalı. **Gerçek müşteri trafiğinden önce
   şart**; kendi numarana deneme için beklemene gerek yok.
2. Netgsm portalı → **Abonelik İşlemleri → API İşlemleri** → **yalnız Yemek Gelsin için yeni bir API alt kullanıcısı** aç
   (**şart**; LAZIM'ınkini kullanma), SMS yetkisi ver, **IP kısıtı tanımlama**.
3. **Gönderici başlığı:** onaylı `LAZIMLOJSTK` ile başlanabilir (işletme adı her mesajın içinde yazar). Müşteriye tanıdık gelmesi
   için `YEMEKGELSIN` (≤ 11 karakter) başvurusu yap.
4. Normal SMS paketi ya da kredi olduğunu kontrol et. **OTP hizmeti gerekmez.**
5. API İşlemleri ekranında alt kullanıcının **API Anahtarı** (`</>`) düğmesi → ana hesabın telefonuna gelen kod → Kopyala.
   Anahtarı sohbete ya da e-postaya yapıştırma.
6. Cloudflare paneli → **Workers & Pages → siparisinonunde-dev → Settings → Variables and Secrets → Add** → tür **Secret** →
   `NETGSM_API_KEY` (anahtar) ve `NETGSM_HEADER` (başlığın Netgsm'deki birebir yazımı) → **Deploy**. GitHub'a ekleme; yayın sürerken girme.
7. 5–15 dk bekle (container kendini yeniler, ~1–2 dk kesinti), sonra `https://yemekgelsin.net/admin/sms`: durum "API anahtarı:
   Tanımlı" → **Hesabı denetle** (`country_not_allowed` / `ip_not_allowed` çıkarsa Netgsm desteğinden yurt dışı API erişimini
   açtır) → **Bana test kodu gönder** → **Bana test bilgilendirme SMS'i gönder**. Ardından 15 §7 madde 5'teki gerçek sipariş
   denemesi. Sonucu 13'e (V-091…V-094) yaz.

**SMS açılınca siteyi güncelle:** SMS canlıda kapalı olduğu için pazarlama metinleri onu "yakında" diye anlatır (24.12.2026). Doğrulama geçince şu dosyalardaki ifadeler birlikte geri çevrilir: `apps/web/lib/plans.ts` (`soon`), `apps/web/lib/faq.ts`, `apps/web/app/(marketing)/{page,nasil-calisir/page,fiyatlar/page}.tsx`. Bunlar yasal içerik özetine girmez.

---

## 3. E-posta

> **Karar (23.12.2026, 00 §12a madde 12): sağlayıcı Cloudflare Email Service'tir** (Worker `send_email` bağlaması). Yeni alt işleyen ve API anahtarı gerekmez. **Kanal kodu yazıldı (23.12.2026):** canlıda sağlayıcı kipten türetilir (`cloudflare`); alan adı gönderime alınana kadar hiçbir e-posta gitmez, bekler. Sözleşme, hata sınıfları ve bekleme kuralları [14](14-uygulama-sartnamesi.md) §12.6–§12.7'dedir.

| | |
|---|---|
| **Ne işe yarar** | İşletme hesabının hizmet e-postaları (karşılama, parola, kurulum, deneme bitişi). Reklam ve kampanya gönderilmez (İYS; Cloudflare de yalnız işlem e-postasını destekler) |
| **Kod** | Worker: `deploy/cloudflare/src/eposta.ts` (iç uç, hata sınıfları, tekilleştirme) · API: `apps/api/src/services/account-email/index.ts` (giden kutusu), `renderers.ts` (şablon bağlama), `schedule.ts` (hatırlatma ve deneme e-postaları) · `apps/api/src/services/messaging/email-send.ts` → `deliverEmail()` (taşıma), `sendEmail()` (kutusuz tek seferlik) · adaptörler `apps/api/src/email/providers/{mock,cloudflare,resend}.ts` |
| **Yol** | Worker süreci → `http://eposta.internal/v1/gonder` → container'dan çıkarken Worker'a düşer (`outboundByHost`) → `env.EPOSTA.send()`. İnternete açık uç yoktur |
| **Gönderen / yanıt** | `Yemek Gelsin <bilgi@yemekgelsin.net>` / `destek@yemekgelsin.net` (Email Routing catch-all → Gmail; yurt dışı alıcı, 08 §2.11; saklama en çok 2 yıl, 15 §12). Worker `vars`'ında; bağlama yalnız bu göndereni kabul eder |
| **Ortam değişkenleri** | Secret **yok**. Container'a yalnız `EMAIL_GATEWAY_URL=http://eposta.internal` verilir (kipten; gizli staging'de verilmez → `mock`; staging'de `mock` teslim etmez sayılır, e-postalar bekler), API `EMAIL_PROVIDER`'ı ondan seçer; Worker `vars`: `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO` |
| **Maliyet** | Workers Paid'de ayda 3.000 e-posta dahil, sonrası 1.000'i 0,35 $ (belge `email-service/platform/pricing`, 23.12.2026). Yeni hesabın günlük kotası sayı olarak yazmıyor (13 V-120) |
| **Alternatif** | Resend adaptörü kodda durur (`EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + `EMAIL_FROM`), canlıda kullanılmaz. Seçilirse yeni alt işleyendir (ABD): önce 08 §2.11, `/yasal/alt-isleyenler`, aydınlatma metinleri ve 30 gün önceden bildirim |

### Akışlar

Hesap e-postalarının tablosu (tetik, konu, içerik, durma koşulu) 14 §12.8'dedir; şablonlar `apps/api/src/email/templates/`'te, bağlanmaları `services/account-email/renderers.ts`'tedir. **Dokuz e-postanın hepsi bağlıdır (23.12.2026):** karşılama, doğrulama, parola sıfırlama, parola değişti, kurulum hatırlatması (en çok 3), sayfanız yayında, deneme bitiyor / bitti / sipariş durdu. Hatırlatma ve deneme e-postalarını `cron.account_emails` (saatlik, 10:00–19:59) üretir. Örnekleri görmek için `node --import tsx scripts/email-preview.ts` (hiçbir şey göndermez). E-postadaki tek görsel `yemekgelsin.net/brand/icon-192.png`'dir (izleme yok). Bağlantılı e-postada belirteç yalnız `accountEmailLink()` ile alınır ve **`SESSION_SECRET`** ile imzalanır: bu gizli değer değişirse gönderilmiş bağlantılar ölmez, yeniden denenen e-posta yeni bağlantı taşır (14 §12.4). Kapsam dışı kalanlar: `lead_notice` (demo formu bize haber verir), `kvkk_request` (KVKK m.11 başvurusu alındı bilgisi), `invoice` (abonelik faturası); her biri kendi metnini ve yasal incelemesini ister.

> **Yasal metin koşulu karşılandı (23.12.2026, sürüm `2026-12-24`; CLAUDE.md değişmez kural 7):** Cloudflare'in amaçlarına "işletme yetkilisine hizmet e-postası iletimi" eklendi (`kvkk-aydinlatma`, `gizlilik`, `alt-isleyenler`; 08 §2.11). Alan adı bu sürüm **canlıya çıktıktan sonra** gönderime alınır.

**Kullanıcı ekranı:** kayıt sonu (`/panel/kayit/tamam`) ve Kurulum sayfası e-postanın gerçek durumunu gösterir; "gönderdik" yalnız satır `sent` ise yazılır. "Yeniden gönder" ve "Adresi düzelt" oradadır. İşletme "e-posta gelmedi" derse admin → işletme detayı → **Hesap e-postaları** kartında amaç, durum ve hata kodu görünür (14 §12.12).

### ⚠️ Eray'ın tek seferlik adımı (e-posta)

1. Cloudflare paneli → **Compute → Email Service → Email Sending → Onboard Domain** → `yemekgelsin.net` → **Done**. DNS kayıtlarını (`cf-bounce` alt alanında MX, SPF, DKIM) Cloudflare ekler; genellikle 5–15 dk. Email Routing (gelen posta) etkilenmez.
2. **DMARC'a bakın:** alan adında DMARC kaydı yoksa `p=reject` eklenir. O andan sonra `destek@yemekgelsin.net` adına Gmail'den ("şu adresten gönder") yazılan yanıtlar alıcıda reddedilebilir (13 V-121). Belge, başka bir hizmet de aynı alan adıyla e-posta gönderiyorsa politikayı `p=none` yapmayı önerir (DNS → Records → `_dmarc`; kayıt düzenlenebilir).

**Otomatik deneme:** dağıtım iş akışı duman testinden sonra `wrangler email sending settings` ile durumu okur ve kapalıysa `enable` dener (`deploy-dev-cloudflare.yml` "E-posta gönderimi"). Bunun için token'a **Account > Email Sending > Edit** eklenmelidir; yoksa adım yalnız uyarı yazar. `enable` komutunun DNS kayıtlarını panel gibi kendisinin ekleyip eklemediği **teyit edilmeli** (13 V-119). Adım dağıtımı hiçbir koşulda durdurmaz.

### Nasıl doğrulanır

1. Admin → **Özet** → "E-posta gönderimi" kartı: ilk e-posta gidince "Çalışıyor"; alan adı hazır değilken "Hazır değil · n e-posta bekliyor · `E_…`".
2. `npx wrangler tail siparisinonunde-dev`: `e-posta gönderildi: amaç=…` ya da `e-posta gönderilemedi: amaç=… kod=… sınıf=…`. Bu satırlarda adres **görünmemelidir**.
3. `email_messages` satırı `status='sent'` ve `provider_message_id` dolu; Cloudflare → Email Sending → Activity log'da aynı ileti.

### Çalışmazsa ne olur

| Arıza | Davranış |
|---|---|
| Alan adı gönderime alınmamış ya da kurulum sürüyor (`E_SENDER_DOMAIN_*`, `E_EMAIL_SENDING_NOT_READY`, `E_RECIPIENT_NOT_ALLOWED`) | Kayıt ve panel çalışır. E-posta `pending` bekler (karşılama 14 gün); 5 dk, 15 dk, sonra saatte bir denenir, kanal açılınca bekleyenler **kendiliğinden** gider. Uyarı `email_channel_not_ready` (6 saatte bir). İş kuyruğunda hata birikmez |
| Kota, geçici hata, ağ, zaman aşımı | `pending`; 1, 5, 15 dk, sonra saatte bir. Süresi dolan `failed` / `gave_up` + uyarı |
| Alıcı adresi reddediliyor (`E_RECIPIENT_SUPPRESSED`; 3 kez `E_DELIVERY_FAILED`) | `failed`; ekran adresi düzelttirir (14 §12.6) |
| Yapılandırma ya da kod hatası (`E_SENDER_NOT_VERIFIED`, `E_VALIDATION_ERROR`, `E_HEADER_*`) | `failed` + uyarı `email_send_failed`. `E_SENDER_NOT_VERIFIED`: `vars.EMAIL_FROM_ADDRESS` ile bağlamanın `allowed_sender_addresses`'ı ayrışmıştır |
| Mesaj kimliği dönmedi | **Başarı sayılmaz** (`kimlik_yok` / `no_id`), yeniden denenir |
| Yanıt yolda kayboldu, container eski yedekten açıldı | Worker'ın R2 işareti (`e<dönem>/eposta/…`, 30 gün, kişisel veri yok) aynı e-postayı ikinci kez göndermez |

---

## 4. Cloudflare

| | |
|---|---|
| **Ne işe yarar** | Worker (`siparisinonunde-dev`) istekleri yönlendirir ve container'ı uyanık tutar; **tek container** PostgreSQL + API + worker + web'i çalıştırır; **R2** (`siparisinonunde-dev-yedek`) veritabanı ve görsel yedeklerini tutar; DNS, CDN, TLS ve alan adı kaydı (Registrar) aynı hesapta |
| **Kod / yapılandırma** | `deploy/cloudflare/wrangler.jsonc` · `deploy/cloudflare/src/` · `deploy/cloudflare/entrypoint.sh` · `.github/workflows/deploy-dev-cloudflare.yml` |
| **Ortam değişkenleri** | Dağıtım: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (GitHub secret'ları). Çalışma zamanı: `wrangler.jsonc` `vars` + Worker secret'ları (`npx wrangler secret put …`) |
| **API token yetkileri** | Workers Scripts: Edit · Workers R2 Storage: Edit · Account Settings: Read · Zone > Workers Routes: Edit · Zone > Zone: Read (özel alan adı için) · **Logs: Write** (§8 Logpush için eklenir) |
| **Maliyet kalemleri** | Workers Paid (container ve Workers Logpush için gerekir) · Container çalışma süresi (`instance_type: basic` = 1/4 vCPU, 1 GiB, 4 GB disk; `max_instances: 1`) · R2 depolama + işlem · Logpush dışa aktarma (§8) · alan adı yenileme. Güncel oranlar: `developers.cloudflare.com/workers/platform/pricing`, `/r2/pricing`, `/logs/logpush/pricing` (**teyit edilmeli**) |
| **Nasıl doğrulanır** | `GET /api/v1/health` → `{"ok":true,"db":"up"}` · `GET /api/v1/health/worker` → `degraded:false`, `warnings:[]`, `lastBackupAgeSec` **sayı** · R2 > kovada `e3/db/son.dump` tazeleniyor · `npx wrangler tail siparisinonunde-dev` |
| **Çalışmazsa** | Container açılamazsa Worker bekleme sayfası gösterir ve webhook'ları tamponlar (15 §13); 5 dk'lık uyanık tutma turu `container_baslatilamadi` uyarısı gönderir. R2 yazılamazsa yedek zinciri durur → `backup_stale` / `yedek_eskidi` (15 §10) |

---

## 5. Uyarı kanalı — `ALERT_WEBHOOK_URL`

| | |
|---|---|
| **Kanal boşsa** | **Kritik** uyarılar platform sahibinin e-postasına gider (aşağıda "E-posta yedeği"); kritik olmayanlar yalnız günlüğe düşer |
| **Ne işe yarar** | Operasyon uyarılarının gittiği anlık dış kanal: kalıcı iş hatası, takılı iş, DLQ eşiği, yedek eskimesi, disk/bellek eşiği, alarm zinciri eksikliği, imza/numara uyuşmazlığı, yasal metin kapısı, canary — **ve bu turda eklenen `sms_provider_mock`, `email_not_configured`, `email_send_failed`** |
| **Kod** | `apps/api/src/lib/alert.ts` (`alert()` / `sendAlert()`) · Worker tarafı `deploy/cloudflare/src/alert.ts` · **türlerin tamamı ve her biri için ilk 5 dakika: [17](17-olay-mudahale-runbook.md) §1** (burada kopyası tutulmaz) |
| **Ortam değişkenleri** | `ALERT_WEBHOOK_URL` (yalnız `http`/`https`) · `ALERT_MIN_SEVERITY` = `info` \| `warning` \| `critical` (varsayılan `warning`) |
| **Nereden alınır** | **Telegram** (en kolayı): @BotFather → `/newbot` → belirteç; botla bir sohbet açıp bir mesaj yazın; `https://api.telegram.org/bot<BELİRTEÇ>/getUpdates` adresindeki `chat.id`'yi alın; değer `https://api.telegram.org/bot<BELİRTEÇ>/sendMessage?chat_id=<ID>`. **Slack:** Incoming Webhook adresi. **Discord:** kanal ayarları → Entegrasyonlar → Webhook adresi. Adres gizlidir: yalnız Cloudflare'e secret olarak girilir, sohbete ya da depoya yazılmaz |
| **Gövde** | `POST`, JSON: `{service, env, kind, severity, message, data, at, text, content}` (`text`/`content` tek satır Türkçe özet: Slack ve Telegram `text`, Discord `content` okur, köprü gerekmez); 5 sn zaman aşımı; aynı uyarı için 10 dk soğuma (bellekte) |
| **Kişisel veri** | Gönderilmez: uzun rakam dizileri maskelenir, metinler kırpılır, en çok 20 alan (`scrubText` / `scrubData`) |
| **Maliyet kalemi** | Telegram/Slack/Discord webhook'u ücretsiz; Better Stack benzeri servis abonelik ister (**teyit edilmeli**) |
| **Nasıl doğrulanır** | Kanalı bağla, sonra bilerek bir uyarı üret: en kolayı eşik testi (`HEALTH_MAX_BACKUP_AGE_SEC` düşürülüp `/health/worker` yoklanır) ya da bu turdan sonra **SMS/e-posta hâlâ mock olduğu için ilk `sms.send`/`sendEmail` çağrısı zaten uyarı üretir** |
| **Çalışmazsa** | **Uygulama çalışmaya devam eder**; kritik uyarı e-postaya düşer, gerisi yalnız günlüktedir |

**E-posta yedeği (24.12.2026, denetim ISL-04).** Kanal boşken ya da yanıt vermezken kritik uyarı platform sahibinin adresine e-postayla gider. Uyarıyı Worker gönderir, yani container ölüyken de çalışır; yeni bir dış servis yoktur (§3'teki Cloudflare Email Sending).

- **Alıcı** `platform_owner` hesabının adresidir: önce doğrulanmış adres; yoksa yalnız platformun kendi alan adındaki adres (ilk kurulumun yönetici hesabı). Başka alan adındaki adres doğrulanmadan **kullanılmaz**. Adres koda, depoya ve günlüğe yazılmaz.
- **Doğrulama:** `/admin/guvenlik` → "Kritik uyarılar" → **Adresimi doğrula** → e-postadaki bağlantı. Worker en geç bir saatte öğrenir. Aynı kart uyarıların şu an kime gittiğini gösterir.
- **Sel koruması:** aynı tür uyarı 6 saatte bir, günde en çok 5 Worker + 5 container uyarısı.
- **Sınırlar:** e-posta anlık değildir ve gece uyandırmaz; Email Sending alan adı açılmamışsa hiç gitmez (§3); yöneticinin adresi gerçekten okunan bir posta kutusu olmalıdır; isteğe bağlı VPS yolunda yoktur. Bu yüzden anlık kanal yine bağlanmalıdır.

⚠️ **Eray'ın yapacağı adım:** bir alıcı kanal aç ve `npx wrangler secret put ALERT_WEBHOOK_URL`.
`ALERT_WEBHOOK_URL` ve `ALERT_MIN_SEVERITY` container beyaz listesinde **zaten vardır** (§11 işi bunlar için
gerekmez) ve bu turda `apps/api/src/config.ts` şemasına da eklendi: geçersiz bir adres artık açılışta yakalanır,
çalışma anında sessizce yok sayılmaz.

---

## 6. WhatsApp iş çözümü sağlayıcısı — Twilio ya da 360dialog

> Adaptörün iç ayrıntısı ve kurulum ekranları: [16](16-twilio-whatsapp.md) ve 15 §6.2. Burada yalnız
> "hangi değişken, nereden, çalışmazsa ne olur" satırları var.

> **Geçiş notu (00 §12a madde 11, 20.10.2026):** müşteriye dönük ortak numara kapanıyor; link modeli varsayılan olacak.
> A3'ten sonra bu sağlayıcı yalnız platform uyarı ve destek numarasını taşır (alarm zincirinin 2 dk halkası, kurye
> girişi); vitrin ve Akış B WhatsApp'a bağlı olmaz. Link modelinde müşteri tarafının zorunlu sağlayıcısı SMS'tir (§2):
> SMS canlıya bağlanıp OTP duman testi geçmeden ortak numara müşteriye kapatılmaz (A0 → A3).

| | |
|---|---|
| **Ne işe yarar** | **Ortak numaranın** (00 §12a madde 8) mesaj iletimi: gönderim, gelen mesaj ve teslim durumu webhook'ları, şablon onayı. Üç yol: `twilio` (varsayılan), `d360` (360dialog), `cloud` (Meta'ya doğrudan) |
| **Kod** | `apps/api/src/wa/providers/{twilio,d360,graph,mock}.ts` · seçim `apps/api/src/wa/registry.ts` · Worker tarafı ortam kurulumu `deploy/cloudflare/src/whatsapp-env.ts` |
| **Ortam değişkenleri** | `PLATFORM_WA_PROVIDER` = `mock` \| `cloud` \| `d360` \| `twilio` · `PLATFORM_WA_API_KEY` · `PLATFORM_WA_PHONE_NUMBER_ID` (**twilio'da Twilio Account SID**, `AC` + 32 onaltılık; cloud'da Graph `phone_number_id`) · `PLATFORM_WA_WABA_ID` (yalnız cloud, isteğe bağlı) · `PLATFORM_WA_DISPLAY_PHONE` (E.164) · `PLATFORM_WA_WEBHOOK_TOKEN` · `WA_APP_SECRET` (cloud'da **zorunlu**) · `WA_VERIFY_TOKEN` |
| **GitHub secret adları** | Twilio: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` · 360dialog: `D360_API_KEY` · Meta: `META_WA_TOKEN`, `META_WA_PHONE_NUMBER_ID`, `META_WA_WABA_ID`, `META_APP_SECRET` · ortak: `WA_PHONE` |
| **Nereden alınır** | Twilio Console > Account Info (SID + Auth Token) ve WhatsApp Sender kaydı · 360dialog panelinden API anahtarı · Meta için Business hesabı + uygulama + numara doğrulaması |
| **Maliyet kalemleri** | Meta'nın oturum/şablon ücretleri + sağlayıcı aylık ücreti/mesaj payı. Aylık ücretsiz oturum tavanı `WABA_CONVERSATION_CAP` ile sınırlanır; tavana yaklaşınca `WABA_SHED_NONCRITICAL=1` önemsiz durum mesajlarını düşürür (sipariş mesajları düşmez). **Birim fiyatlar teyit edilmeli** |
| **Nasıl doğrulanır** | `Admin › WhatsApp` ortak numara kartında "son webhook" taze · `WhatsApp kurulumu › Bağlantıyı test et` · webhook doğrulaması: `curl -i "https://yemekgelsin.net/api/v1/webhooks/wa/shared/<belirteç>?hub.mode=subscribe&hub.verify_token=<WA_VERIFY_TOKEN>&hub.challenge=42"` → `42` |
| **Çalışmazsa** | `mock`: ortak numara kapalı — vitrinde/QR'da WhatsApp bağlantısı gösterilmez, alarm zincirinin 2 dk halkası `platform_wa_unavailable` notuyla atlanır (gitmiş gibi kaydedilmez). Eksik anahtar: **süreç açılmaz** (`productionConfigErrors`). Token/ödeme hatası hesabı `error`'a çeker, işletme WhatsApp'sız moda düşer (bu da SMS'e bağlıdır → §2) |

---

## 7. Harita ve döşemeler

| | OpenFreeMap | Google Haritalar bağlantısı |
|---|---|---|
| **Ne işe yarar** | Panelde şube konumu ve teslimat bölgelerinin haritada gösterilmesi | Teslimat adresini yol tarifi için harita uygulamasında açmak |
| **Kod** | `apps/web/components/settings/map/use-maplibre.ts` → `MAP_STYLE_URL = https://tiles.openfreemap.org/styles/liberty` (MapLibre GL tarayıcıda dinamik yüklenir) | `apps/web/components/orders/labels.ts` → `https://www.google.com/maps/search/?api=1&query=…` |
| **Ortam değişkeni / anahtar** | **Yok** — anahtarsız, hesap gerekmez | **Yok** — yalnız bağlantı; Google Maps Platform API'si çağrılmaz, anahtar tutulmaz |
| **Maliyet kalemi** | **Yok** (OpenFreeMap ücretsiz; harita verisi OpenStreetMap katkıcılarınındır — atıf gösterilmeli) | **Yok** |
| **Kişisel veri** | Müşteri verisi gönderilmez; servis yalnız paneli kullanan kişinin IP'sini ve istenen döşemeleri görür | Aktarım **yalnız personel/kurye tıklayınca** doğar ve o siparişin adresiyle sınırlıdır; otomatik istek gitmez |
| **Çalışmazsa** | Harita boş kalır (WebGL yok ya da stil yüklenmezse bileşen zarifçe düşer); bölge çizimi elle koordinat girmeye kalır | Bağlantı açılmaz; adres metni panelde ve fişte yazılı kaldığı için operasyon durmaz |
| **Alternatif gerekirse** | Anahtarlı bir döşeme servisine (MapTiler vb.) geçmek **yeni bir alt işleyen** demektir: 08 §2.11 + `/yasal/alt-isleyenler` + 30 gün bildirim | — |

---

## 8. 5651 trafik ve erişim kaydı — **12.12.2026'dan beri KOD İŞİ (Worker yazar); Logpush seçilmedi**

> **Güncel karar ([00](00-kararlar-ve-sozluk.md) §9 "Platform künyesi…" madde 5):** kaydı Cloudflare Logpush değil
> **Worker'ın kendisi** tutar: `deploy/cloudflare/src/erisim-kaydi.ts` her isteğin asgari kaydını (UTC zaman, tam IP,
> yöntem, host, belirteçleri maskeli ve sorgusuz yol, durum, kısaltılmış user-agent, Ray ID) bir Durable Object
> tamponunda biriktirir ve dakikada bir **yedek kovasına ayrı önekle** (`e<dönem>/erisim-kaydi/YYYY/MM/DD/`) toplu yazar;
> 2 yıllık saklamayı kova yaşam döngüsü kuralı değil Worker'ın günlük cron turu uygular (yalnız bu önek; yedeklerin
> 35 günlük düzenine karışmaz). Gerekçe: dış hesap ayarı, ayrı R2 API anahtarı ve Transformers gerektirmez; maskeleme
> kuralı kodda ve testli (`scripts/erisim-kaydi.test.mjs`); alanlar zaten bizim seçimimizdir. Kurulum ve doğrulama
> [15](15-kurulum-ve-isletim.md) §13'tedir. Aşağıdaki "Bugünkü gerçek durum" ve Logpush adımları **seçilmeyen
> alternatif** olarak, tarihçe için duruyor; Worker yolu bir gün yetmezse (ör. Worker'a uğramayan trafik) buradan
> devam edilir.

### Bugünkü gerçek durum

İşletme içeriğini (menü, fotoğraf) barındırdığımız için **yer sağlayıcı** sayılabiliriz; 5651 m.5 trafik
bilgisinin saklanmasını ister (süre 1–2 yıl aralığında [O], kesin süre **teyit edilmeli**). Aydınlatma metinleri **2 yıl** yazar (00 §9 "Platform künyesi ve abonelik sözleşmesi kuralları" madde 5, 11.12.2026); aşağıdaki süreler buna göredir.

**(12.12.2026 öncesi) Canlı ortamda hiçbir erişim kaydı tutulmuyordu.** 15 §10'daki "Caddy erişim logları, 366 gün" satırı **yalnız
isteğe bağlı Türkiye VPS yolu** içindir: canlı ortam Cloudflare container'ıdır ve o imajda Caddy **yoktur**
(`deploy/cloudflare/Dockerfile`). Yani:

- Uygulama günlüğü (`wrangler tail`) kalıcı değildir ve trafik kaydı değildir.
- `retention.access_logs` işi **trafik kaydı tutmaz**: sipariş onayındaki ve belge kabulündeki IP/tarayıcı
  alanını 1 yıl sonra **boşaltır** (08 §2.8 satır 10 uygulama notu). Ayrı bir yükümlülüktür.

### Seçilmeyen alternatif: Cloudflare Logpush → R2

Logpush, Cloudflare kenarından geçen her isteği seçilen alanlarla bir hedefe yazar; R2 **iç hedef** sayılır.
(2026-09-30'dan beri Free/Pro/Business/Enterprise planlarında kullanım bazlı; Workers Trace Events ayrı
fiyatlanır.)

**Adım adım:**

1. **Ayrı bir R2 kovası aç** — ör. `yemekgelsin-erisim-kaydi`. Yedek kovasına (`siparisinonunde-dev-yedek`)
   **karıştırma**: yedeklerin saklama süresi 35 gün, erişim kaydının 2 yıldır; aynı kovada tek bir yaşam döngüsü
   kuralı ikisinden birini bozar.
2. **R2 API token'ı üret** (R2 > API tokens): Logpush'un yazması için Access Key ID + Secret Access Key.
3. **Logpush işi oluştur** — Cloudflare dashboard > (zone) Logpush > Create a Logpush job > **R2 Object Storage**,
   dataset **`http_requests`**, "Organize logs into daily subfolders" **açık**. API ile karşılığı:
   `destination_conf: "r2://<kova>/<yol>/{DATE}?account-id=…&access-key-id=…&secret-access-key=…"`,
   `dataset: "http_requests"`.
4. **Alanları SEÇ (maskeleme burada başlar).** Varsayılanı olduğu gibi kabul etme: 5651 için gereken asgari
   alanlar zaman damgası, kaynak IP, istenen kaynak, yöntem, yanıt kodu ve boyuttur. Önerilen küme:
   `EdgeStartTimestamp`, `EdgeEndTimestamp`, `ClientIP`, `ClientRequestHost`, `ClientRequestMethod`,
   `ClientRequestURI`, `EdgeResponseStatus`, `EdgeResponseBytes`, `RayID`.
   **Bilerek DIŞARIDA bırakılacaklar:** çerezler, `Authorization` ve istek/yanıt başlıkları, `ClientRequestUserAgent`
   gerekmiyorsa o da (parmak izi alanıdır).
5. **Belirteçleri maskele.** `ClientRequestURI` yoldaki gizli belirteçleri taşır: takip linki (`/t/<token>`),
   ortak webhook yolu (`/api/v1/webhooks/wa/shared/<belirteç>`), kurye girişi (`?t=`). Caddy yolunda bunlar `***`
   yazılıyordu; Logpush'ta karşılığı **Transformers**'tır (SQL ile alan maskeleme/süzme; 2026-09-30'da genel
   kullanıma açıldı). Belirteç maskelenmezse **log dosyası oturum açma anahtarına dönüşür** — bu kuralın sebebi
   budur, isteğe bağlı değildir.
6. **2 yıl saklama:** kovaya yaşam döngüsü kuralı koy —
   `npx wrangler r2 bucket lifecycle add yemekgelsin-erisim-kaydi 5651-iki-yil <önek> --expire-days 731`
   (731: artık yılı da kapsar; aydınlatma metinlerindeki 2 yılla aynı. 15 §10'daki Caddy süresi 366 gündür ve yalnız VPS yoludur).
7. **Bütünlük (isteğe bağlı ama önerilir):** `npx wrangler r2 bucket lock add … --retention-days 731` ile kaydı
   silinemez/üzerine yazılamaz yap. 5651'de kaydın **değiştirilmemiş** olması delil değeri için önemlidir.
8. **Doğrula:** 1–2 saat sonra kovada `{DATE}` klasörü ve dosyalar görünmeli. Bir dosya indirip kontrol et:
   (a) satır sayısı trafikle makul mü, (b) **belirteç içeren bir URI maskeli mi**, (c) çerez/başlık alanı var mı
   (olmamalı). Bu üç kontrol yapılmadan iş "tamam" sayılmaz.
9. **Dokümanı güncelle:** 08 §2.8 satır 10'un yöntem hücresi ve §4.7, kurulumdan sonra "kurulu" olarak
   düzeltilir (bu turda "kurulmadı" olarak gerçeğe uyduruldu).

**Maliyet kalemleri:** Logpush iç hedef dışa aktarma — hesap başına **25 GB/ay dahil**, sonrası **GB başına
$0,03**; Transformers — **1 GB/ay dahil**, sonrası **GB başına $0,04**; ayrıca R2 depolama ve işlem ücreti
(`developers.cloudflare.com/r2/pricing`). Pilot trafiğinde dahil kotanın altında kalması beklenir
(**ilk ay ölçülerek teyit edilmeli**). API token'ına **Logs: Write** yetkisi eklenmelidir.

**Yapılmazsa ne olur:** yer sağlayıcı yükümlülüğü karşılanmaz; bir içerik şikâyeti ya da adli talepte trafik
kaydı sunulamaz. Ayrıca bir güvenlik olayında "kim, ne zaman, neye erişti" sorusunun cevabı yoktur — 08 §2.9'un
"T0 + 4 saat etki analizi" adımı erişim loglarına dayanır.

---

## 9. PITR (saniye hassasiyetinde geri dönüş) — **KOD İŞİ DEĞİL, İŞLETME KARARI**

### Bugünkü gerçek durum

Dayanıklılık **tek bir `pg_dump` zincirine** bağlıdır: `deploy/cloudflare/entrypoint.sh` 30 saniyede bir
(değişiklik varsa) ve kapanışta R2'ye döküm yazar; container her açılışta son dökümü geri yükler. Yani:

- **Kurtarma noktası hedefi (RPO) ≈ 1 dakika (24.12.2026'ya kadar 2), en kötü hâlde daha fazla:** döküm uzadıkça aralık son sürenin 4 katına çıkar. Son dökümden sonraki siparişler
  geri dönüşte **kaybolur**.
- **PITR yoktur.** "Dün 14:35'e dön" denemez; yalnız `son.dump` ve 7 günlük gece kopyaları vardır.
- 08 §2.8 satır 17'nin "Yedekler (PITR), 35 gün rotasyon" ifadesi **gerçeği yansıtmıyordu**; bu turda düzeltildi.

### Seçenekler

| Seçenek | Nasıl | RPO | Karmaşıklık | Maliyet kalemi | Not |
|---|---|---|---|---|---|
| **A. Bugünkü hâli iyileştir** (döküm sıklığı + kopya sayısı) | `entrypoint.sh` tur süresini düşür, gece kopyası sayısını artır | Dakikalar | **Düşük** (var olan zincir) | Yalnız R2 depolama/işlem | **Yapıldı (24.12.2026).** PITR **değildir**; 2 dk'lık kaybı ~1 dk'ya indirdi, sorunun sınıfını değiştirmez |
| **B. WAL arşivleme — pgBackRest ya da WAL-G → R2** | Container'a araç eklenir, R2'nin S3 uyumlu ucuna WAL gönderir; tam yedek + sürekli WAL | **Saniyeler** | **Yüksek**: container'a ikinci bir süreç, R2 S3 kimlik bilgileri, geri yükleme tatbikatı, disk tamponu (1 GiB / 4 GB disk sınırı!) | R2 depolama + işlem (WAL çok küçük nesne üretir → **işlem** ücreti depolamadan baskın olabilir) | 15 §8'de "pilot öncesi zorunlu paket"in parçası diye yazılı. **Risk:** tek container'da PostgreSQL'in yanına ikinci bir yazıcı koymak açılış sırasını ve "yarım geri yükleme" korumasını karmaşıklaştırır |
| **C. Yönetilen PostgreSQL'e taşı** (PITR sağlayıcıda) | Veritabanı container'dan çıkar, dış servise taşınır; container yalnız API + worker + web çalıştırır | **Saniyeler** (sağlayıcının taahhüdü) | **Orta**: kod değişikliği yok (`DATABASE_URL`), ama ağ gecikmesi, bağlantı havuzu ve **yeni bir alt işleyen** gelir | Aylık abonelik + çıkış trafiği | **KVKK etkisi:** yeni yurt dışı alt işleyen → 08 §2.11 + `/yasal/alt-isleyenler` + m.9 standart sözleşme + 30 gün bildirim. Konum Türkiye/AB seçilebilirse aktarım yükü azalır |
| **D. PITR'ı bilinçli ERTELE** | Karar yazılır, RPO ≈ 1 dk kabul edilir | 1 dk | **Sıfır** | Yok | **Yalnız yazılı kabulle:** 08 §2.8 satır 17 ve DPA eki (08 §2.2 madde 3) "PITR" demeye devam ederse **işletmeye yanlış taahhüt** verilmiş olur. Bu turda o satırlar gerçeğe uyduruldu |

### Öneri ve karar sırası

1. **Önce ölç:** aylık sipariş hacminde 1 dakikalık kayıp kaç sipariştir? Pilotta (Yozgat/Merkez) bu sayı küçükse
   **D** (yazılı kabul; A yapıldı) pilot boyunca yeterlidir.
2. **Pilot büyüdüğünde C'yi B'ye tercih et:** 1 GiB bellek / 4 GB diskli tek container'da WAL arşivleme işletilmesi
   zor bir yoldur ve "yarım geri yükleme" korumasının (15 §13) yanına ikinci bir arıza sınıfı ekler. Yönetilen
   veritabanı aynı RPO'yu bakım yükü olmadan verir; bedeli bir alt işleyen ve aylık ücrettir.
3. **Hangisi seçilirse seçilsin: aylık geri yükleme tatbikatı.** Hiç denenmemiş bir yedek yedek değildir; tarih ve
   sonuç 13 (varsayım ve teyit kaydı) dosyasına yazılır.

⚠️ **Eray'ın yapacağı adım:** A–D arasından **birini seç ve 00 §12a'ya karar olarak yaz.** Seçim yapılmadığı
sürece yürürlükteki durum D'dir (RPO ≈ 1 dk) ve bunun yazılı kabulü yoktur.

---

## 10. ⚠️ Eray'ın yapacağı adımlar — tek liste

| # | Adım | Bağımlı olan | Bölüm |
|---|---|---|---|
| 1 | `ALERT_WEBHOOK_URL`'e bir alıcı kanal bağla (Telegram adımları §5'te) ve `/admin/guvenlik` → "Kritik uyarılar"dan adresini doğrula | 17 §1'deki **tüm** uyarılar; aşağıdaki adımların doğrulanması | §5 |
| 2 | **Beyaz liste işi** (`deploy/cloudflare/src/mode.ts`) — **yapıldı** (23.12.2026) | — | §11 |
| 3 | Netgsm: hesap şirket adına, ayrı API alt kullanıcısı, başlık, Cloudflare panelinde 2 secret (OTP hizmeti gerekmez) | SMS yedeği, 5 dk alarm halkası | §2 |
| 4 | Cloudflare → Email Sending → `yemekgelsin.net`'i ekle (tek sefer, secret yok; **önce** 08 §2.11 ve yasal metinler) | Karşılama, parola ve deneme e-postaları | §3 |
| 5 | WhatsApp iş çözümü sağlayıcısı sözleşmesi + secret'lar | Ortak numara, 2 dk alarm halkası | §6 |
| 6 | 5651 erişim kaydını canlıda doğrula (Worker yazar; R2'de `e3/erisim-kaydi/` dosyasını indirip üç kontrol; isteğe bağlı önek kilidi) — Logpush kurulmaz | 5651 yer sağlayıcı yükümlülüğü | §8, 15 §13 |
| 7 | PITR için A–D'den birini seç ve 00 §12a'ya yaz | Dayanıklılık taahhüdü, DPA eki | §9 |
| 8 | Her adımın doğrulama sonucunu 13 (varsayım ve teyit kaydı) dosyasına yaz | — | — |

**Sıra önemlidir:** 1 olmadan yalnız kritik arızalar, o da e-postayla (4 tamamsa) ulaşır. 3 ve 4 birbirinden bağımsızdır.

---

## 11. DIŞ BAĞIMLILIK — canlı yolda SMS değişkenleri container'a ULAŞMIYOR

> **SMS ve e-posta için 23.12.2026'da KAPANDI.** SMS secret'ları Cloudflare panelinden girilir ve `smsContainerEnv` ile container'a
> ulaşır (§2). E-posta sağlayıcısı kipten türetilir (`modeSettings().emailProvider`: canlıda `cloudflare`, staging'de `mock`;
> container'a `EMAIL_GATEWAY_URL` olarak geçer, 14 §12.7), secret gerekmez. Aşağıdaki maddeler arıza kaydı olarak durur.

> **Bu bölüm bir arıza kaydıdır.** §2 ve §3'teki secret'ları vermek, aşağıdaki iki düzeltme yapılmadan
> **hiçbir şeyi değiştirmez.** Değişiklik `deploy/cloudflare/` altındadır ve bu turda **bilerek yapılmadı**
> (sahiplik alanı dışı; ayrıca kendi beyaz liste kapısı testi var).

**1) `SMS_PROVIDER` koda sabitlenmiş.** `deploy/cloudflare/src/mode.ts:184`:

```ts
SMS_PROVIDER: 'mock',
```

Bu satır `passthroughEnv(env)`'den **sonra** yazıldığı için hiçbir `vars` ya da secret onu ezemez. Canlı ortamda
SMS sağlayıcısı **her koşulda** taklittir.

**2) Beyaz liste kapalıdır.** `deploy/cloudflare/src/mode.ts:106` → `PASSTHROUGH_KEYS` bir **kapalı** listedir:
orada yazmayan hiçbir Worker değişkeni container'a geçmez. Listede `NETGSM_*` **yoktur**. (`ALERT_WEBHOOK_URL` ve `ALERT_MIN_SEVERITY` vardır.)

Dosyanın kendi yorumu bu sapmanın geçmişini anlatıyor: künye, canary ve WhatsApp kotası değişkenleri de tam bu
yüzden canlıda hiç devreye girmemişti.

### Yapılacak düzeltme (sahibi: `deploy/cloudflare/`)

1. `ContainerInputs`'a `SMS_PROVIDER`, `NETGSM_USERCODE`, `NETGSM_PASSWORD`, `NETGSM_HEADER` alanlarını ekle.
2. `SMS_PROVIDER: 'mock'` sabitini kaldır. **Düz passthrough YETMEZ**, çünkü `devToolsAllowed()` gizli
   staging'de WhatsApp simülatörüne yalnız **tüm sağlayıcılar mock iken** izin verir: gerçek bir SMS sağlayıcısı
   staging'e sızarsa simülatör kapanır. Doğru şekil `whatsapp-env.ts` ile aynıdır — kipe duyarlı bir türetme:
   *staging → her zaman `mock`; domain → üçü (usercode/password/header) **tamsa** `netgsm`, aksi halde `mock`.*
   Yarım yapılandırma `netgsm` seçerse `productionConfigErrors` container'ı hiç açmaz; bu yüzden karar
   "üçü tamsa" olmalıdır (iş akışının `deploy-production.yml:469`'daki özet satırı da aynı kuralı anlatıyor).
3. `deploy/cloudflare/scripts/mode.test.mjs` içindeki `SCOPE_OUT` listesinden ilgili satırları **sil**
   (`NETGSM_*`) ve yeni türetmeyi sınayan vakalar yaz:
   staging'de her zaman mock, domain'de yarım yapılandırmada mock, tam yapılandırmada gerçek sağlayıcı.
4. `.github/workflows/deploy-dev-cloudflare.yml`'e secret'ları ekle (`deploy-production.yml` `NETGSM_*`'ı
   zaten okuyor; canlı Cloudflare yolu okumuyor).

**Doğrulama:** `cd deploy/cloudflare && npm test` → beyaz liste kapısı yeşil; sonra dağıtım sonrası
`npx wrangler tail siparisinonunde-dev` açılış günlüğünde `SMS_PROVIDER=mock` uyarısının **kaybolması**.
