# Yemek Gelsin

**WhatsApp'tan komisyonsuz sipariş.** Türkiye'deki restoranlar ve yerel işletmeler için bir SaaS · [yemekgelsin.net](https://yemekgelsin.net)

- Müşteri dükkanın QR'ını okutur ya da bağlantısına dokunur ve WhatsApp'tan yazar (varsayılan: tüm dükkanlar için tek "Yemek Gelsin" numarası, dükkan kodu ile).
- Sipariş web paneline sesli uyarıyla düşer.
- İşletme tek dokunuşla onaylar.
- Müşteri durum bildirimlerini WhatsApp'tan alır.

İşletme sipariş başına komisyon değil, sabit aylık ücret öder.

Marka ve alan adı kararı: [00 §12a madde 9](docs/00-kararlar-ve-sozluk.md). Depo, paket (`@siparis/*`) ve veritabanı adlarındaki `siparisinonunde` / `siparis` iç çalışma adıdır ve değişmez.

**Canlı ortam:** https://yemekgelsin.net, tamamen **Cloudflare**'de (Worker + tek container: PostgreSQL + API + worker + web; yedekler R2'de) gerçek verilerle çalışır; demo verisi yoktur ([00 §12a madde 10](docs/00-kararlar-ve-sozluk.md)). Kurulum ve her güncelleme GitHub Actions ile yapılır ("Canlı ortam (Cloudflare)", [15 §13](docs/15-kurulum-ve-isletim.md)). Üretim kipindedir: yeni işletme kaydı ve `/demo` başvuru formu açık, platform yöneticisi için iki adımlı doğrulama zorunlu, geliştirici araçları kapalı, arama motorlarına açık. Kişisel veri yurt dışında (Cloudflare) tutulur; aktarım KVKK m.9 standart sözleşmesi ve Kurum bildirimiyle yapılır ([08 §2.12](docs/08-mevzuat-kvkk-odeme-fatura.md)). Türkiye VPS'i yalnız isteğe bağlı alternatiftir, planlanmıyor ([15 §14](docs/15-kurulum-ve-isletim.md)).

> **Durum:** Faz 1 çalışır durumda: pazarlama sitesi, işletme vitrini ve sipariş akışları (A, B, E), işletme paneli, admin paneli, kurye ekranı, WhatsApp (ortak numara ya da işletmenin kendi numarası; 360dialog / Twilio / Cloud API / geliştirme simülatörü), SMS yedeği, Docker ile kurulum. Canlıya çıkıştan önce kalanlar: [15 §12 kontrol listesi](docs/15-kurulum-ve-isletim.md) ve hukuki metinlerin incelemesi. Pilot: Yozgat / Merkez.

> **Hukuki konum ("yalnız yazılım", [00 §9](docs/00-kararlar-ve-sozluk.md) ve [08](docs/08-mevzuat-kvkk-odeme-fatura.md)):** satıcı ve son müşteri verisinin sorumlusu işletmedir; Yemek Gelsin e-ticaret altyapı sağlayıcısı ve veri işleyendir (büyük olasılıkla 5651 yer sağlayıcı). Kodda uygulananlar: platform künyesi "İletişim" başlığıyla, KEP zorunlu, tacir/esnaf ayrımı; `/yasal/islem-rehberi`; DPA'nın ayrı onay kutusuyla kabulü ve kaydı; işletme künyesi (KEP, MERSİS, oda; eksikse vitrin açılmaz), ETBİS rehberi ve vitrin işlem rehberi; 5651 erişim kaydı (Worker → R2, 2 yıl); kırmızı çizgi korumaları (menü içe aktarımı yalnız taslak + işletme onayı, toplu gönderim yolu yok, alkol/tütün bayrağı sunucuda, şikâyet işletmeye yönlendirilir). Yasal metinler taslaktır (`2026-12-11-taslak`, "Hukuki inceleme bekliyor"); canlıda taslak sürümle web siparişi kapalıdır ve yayın sürümüne avukat onayıyla geçilir. Faaliyet öncesi kayıtlar (oda kaydı ve KEP, ETBİS, BTK yer sağlayıcılık bildirimi, Cloudflare standart sözleşmeleri, e-Arşiv) [15 §12](docs/15-kurulum-ve-isletim.md)'dedir; teyit bekleyenler [13 §2.4](docs/13-varsayim-ve-teyit-kaydi.md).

## Nereden başlamalı?

1. **[Yönetici özeti](docs/00-yonetici-ozeti.md):** 3 sayfada her şey.
2. **[Kararlar ve sözlük](docs/00-kararlar-ve-sozluk.md):** Bağlayıcı kararlar: isimler, sipariş durumları, roller, fiyatlar, fazlar, açık kararlar.
3. **[Yol haritası ve sprint planı](docs/09-yol-haritasi-ve-sprint-plani.md):** "Yarın sabah ne yapıyoruz?"

## Plan dokümanları

Uygulamanın bağlayıcı teknik sözleşmesi [14 — Uygulama şartnamesi](docs/14-uygulama-sartnamesi.md), sunucu kurulumu ve işletim [15 — Kurulum ve işletim rehberi](docs/15-kurulum-ve-isletim.md).

| # | Doküman | Kapsam |
|---|---|---|
| 00 | [Yönetici özeti](docs/00-yonetici-ozeti.md) | Kısa özet, takvim, riskler, karar bekleyenler |
| 00 | [Kararlar ve sözlük](docs/00-kararlar-ve-sozluk.md) | Tek doğruluk kaynağı |
| 01 | [Vizyon, pazar, iş modeli](docs/01-vizyon-pazar-is-modeli.md) | Problem, rakipler, personalar, fiyatlandırma, birim ekonomi, GTM |
| 02 | [WhatsApp entegrasyonu](docs/02-whatsapp-entegrasyonu.md) | Tech Provider, Embedded Signup, Coexistence, şablonlar, konuşma motoru, maliyet |
| 03 | [Müşteri deneyimi ve storefront](docs/03-musteri-deneyimi-ve-storefront.md) | Sipariş akışları A–E, storefront ekranları, tüm Türkçe mesaj metinleri |
| 04 | [İşletme paneli](docs/04-isletme-paneli.md) | Canlı sipariş ekranı, alarm zinciri, menü, ayarlar, kurye, raporlar |
| 05 | [Admin paneli ve pazarlama sitesi](docs/05-admin-paneli-ve-pazarlama-sitesi.md) | Süper admin, bayi paneli, site ve komisyon hesaplayıcısı |
| 06 | [Teknik mimari](docs/06-teknik-mimari.md) | Stack, multi-tenancy, gerçek zamanlılık, yazıcı, AI, altyapı, güvenlik |
| 07 | [Veri modeli ve API](docs/07-veri-modeli-ve-api.md) | Tablolar, ERD, durum makineleri, REST/SSE uç noktaları, olaylar |
| 08 | [Mevzuat, KVKK, ödeme, fatura](docs/08-mevzuat-kvkk-odeme-fatura.md) | KVKK, İYS, e-ticaret, 6493, abonelik tahsilatı, e-fatura, uyum listesi |
| 09 | [Yol haritası ve sprint planı](docs/09-yol-haritasi-ve-sprint-plani.md) | Kritik yol, Faz 0–3, 6 sprint, pilot, ekip, bütçe |
| 10 | [Riskler, operasyon, metrikler](docs/10-riskler-operasyon-ve-metrikler.md) | Risk kaydı, doğrulama deneyleri, destek, olay yönetimi, SLO, KPI |
| 11 | [Finansal model ve finansman](docs/11-finansal-model-ve-finansman.md) | Gelir-gider ve nakit projeksiyonu, senaryolar, sermaye ihtiyacı ([model betiği](docs/finans/model.py)) |
| 12 | [Marka, tasarım ve kullanılabilirlik](docs/12-marka-tasarim-ve-kullanilabilirlik.md) | Marka, tasarım sistemi, ses, basılı şablonlar, kullanılabilirlik testi, cihaz matrisi, eğitim |
| 13 | [Varsayım ve teyit kaydı](docs/13-varsayim-ve-teyit-kaydi.md) | Doğrulanması gereken varsayımlar, sahip ve son tarihleriyle |

Ham araştırma raporları ve kaynak bağlantıları: [docs/arastirma/](docs/arastirma/). Konular: WhatsApp platformu, pazar, mevzuat, mimari, ürün/UX, risk.

## Bir bakışta

- **Kanal:** Yalnız resmi WhatsApp Cloud API. Varsayılan **ortak numara**: tüm dükkanlar platformun tek numarasını kullanır, dükkan QR'daki kodla (#BOZOK) seçilir (aşağıda "Ortak numara"). Kendi numarasını isteyen işletme onu bağlar (üst paket; "Coexistence" ile numarasını ve telefondaki uygulamasını kaybetmeden).
- **Sipariş akışı:**
  - Sohbet → "Menüyü aç" linki → web sepeti → panelde sesli uyarı → WhatsApp'tan durum bildirimleri.
  - QR ve Instagram'dan gelen web siparişleri WhatsApp ile, gerekirse SMS ile doğrulanır.
- **Fiyat (KDV hariç):** Esnaf 990 TL/ay, Pro 1.790 TL/ay, Zincir 2.990 TL/şube/ay (Faz 2).
  - Komisyon yok.
  - 14 gün kartsız deneme.
  - İlk 100 işletme 12 ay %30 indirimli.
- **Stack (uygulanan, [00 §12a](docs/00-kararlar-ve-sozluk.md) ve [14](docs/14-uygulama-sartnamesi.md)):** TypeScript pnpm monorepo.
  - Tek Next.js 16 uygulaması: pazarlama sitesi, vitrin (`/s/<slug>`), işletme paneli (`/panel`), admin (`/admin`), kurye (`/kurye`).
  - Fastify 5 API (REST, SSE, WhatsApp webhook) + aynı kod tabanından worker süreci.
  - Yalnız PostgreSQL: Drizzle, `jobs` tablosu (`FOR UPDATE SKIP LOCKED`), outbox, `LISTEN/NOTIFY`. Redis yok.
  - Kendi oturum sistemimiz (scrypt, HttpOnly çerez), yöneticiler için TOTP 2FA.
  - Canlı ortam Cloudflare'de (Worker + tek container + R2 yedek); kişisel veri yurt dışında, KVKK m.9 standart sözleşmesiyle. Docker Compose + Caddy (Türkiye VPS'i) isteğe bağlı alternatif.
- **Takvim:**
  - Talep go/no-go: 20 Kasım 2026.
  - Pilot (10 işletme): Aralık 2026.
  - Ticari lansman hedefi: 15 Şubat 2027.

## Ortak numara

> **Geçiş (20.10.2026, [00 §12a madde 11](docs/00-kararlar-ve-sozluk.md)):** Yemek Gelsin **yalnız yazılım** satar; müşteriye dönük ortak numara kapanıyor, varsayılan **link modeli** olacak (işletme kendi WhatsApp Business'ından menü bağlantısını paylaşır, sipariş vitrinden gelir, doğrulama SMS ile). Aşağıdaki ortak numara anlatımı geçiş dönemindeki bugünkü durumdur; "tek numara varsayılan" kararı (madde 8) yerine geçildi.

WhatsApp'ta numara başına aracı firma ücreti (360dialog ~49 €/ay; Twilio'da sabit ücret yok, mesaj başına ödenir) Esnaf paketinden (990 TL) pahalı olabildiği için ortak numara başlangıçta varsayılan modeldi ([00 §12a madde 8](docs/00-kararlar-ve-sozluk.md), tarihçe):

- Tüm dükkanlar platformun tek WhatsApp numarasını ("Yemek Gelsin") kullanır. Her dükkanın kısa bir **dükkan kodu** (ör. `BOZOK`) vardır. QR ve müşteri bağlantısı `yemekgelsin.net/q/<kod>` kısa bağlantısıdır ve dükkanın menüsünü açar (00 §12a madde 11, O4); ortak numarada `#BOZOK` yazan müşteri de dükkana bağlanır (geçiş; `wa.me/<ortak numara>?text=Merhaba, Bozok Pide Salonu için sipariş vermek istiyorum. #BOZOK`). Dükkan listesi ve seçici yoktur (O2).
- Müşteri A dükkanının QR'ını okutursa bot A dükkanı adına yanıt verir (her mesajın ilk satırı kalın dükkan adıdır); B'nin QR'ını okutursa B adına.
- Müşteri **sonra kodsuz yazarsa**: son 24 saatte konuştuğu dükkan varsa o devam eder. Yoksa listesiz, nötr bir yanıt gider (P09): başka dükkanın adı, kodu ya da dükkan sayısı gösterilmez. Dükkan seçici, son dükkanlar düğmeleri, dükkan listesi, ad araması ve "dükkanlar"/"değiştir" komutları O2 ile kalktı; bunlar dizin sayılır ve kırmızı çizgidir ([08 §4.2](docs/08-mevzuat-kvkk-odeme-fatura.md) #2). Dükkana yalnız `#KOD` ya da QR bağlantısıyla gelinir.
- Siparişler yine o dükkanın kendi paneline düşer; müşteri, sohbet ve sipariş verisi dükkanlar arasında ayrıdır.
- İşletme sahibi kodunu, müşteri bağlantısını, QR'ını (PNG/SVG) ve yazdırılabilir masa kartını panelde **Ayarlar > WhatsApp**'ta görür. Kodu ve modu yalnız platform yöneticisi değiştirir (**admin > İşletmeler > WhatsApp**). Kendi numarasını isteyen işletme "kendi numarası" moduna alınır ve numarasını panelden bağlar.
- Kurulum (tek numara; üç yol): 360dialog — GitHub secret'ları `D360_API_KEY` + `WA_PHONE` ([15 §6.2](docs/15-kurulum-ve-isletim.md)); **Twilio** — `TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN` + `WA_PHONE`, aylık sabit ücret yok, mesaj başına 0,005 $ ([15 §6.2d](docs/15-kurulum-ve-isletim.md), [16](docs/16-twilio-whatsapp.md)); Meta Cloud API doğrudan ([15 §6.2b](docs/15-kurulum-ve-isletim.md)). Sonrası admin > WhatsApp kurulumu.

## Geliştirme kuralları

Kod yazmaya başlamadan önce [CLAUDE.md](CLAUDE.md) ve [kararlar belgesi](docs/00-kararlar-ve-sozluk.md) okunmalı. Dokümanlar, UI metinleri ve commit mesajları Türkçe; kod ve veritabanı adları İngilizce `snake_case`.

## Yerelde çalıştırma

Gereksinimler: Node.js 22+, pnpm 10 (`corepack enable`), PostgreSQL 16+.

1. **PostgreSQL:** yerel kurulum ya da Docker ile:
   ```bash
   docker run -d --name siparis-pg -p 5432:5432 \
     -e POSTGRES_USER=siparis -e POSTGRES_PASSWORD=siparis -e POSTGRES_DB=siparis_dev postgres:16
   docker exec siparis-pg createdb -U siparis siparis_test      # API testleri için
   ```
2. **Ortam değişkenleri:** `cp .env.example .env`, ardından `ENCRYPTION_KEY`'i doldurun:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Değişkenlerin anlamı: [14 §3](docs/14-uygulama-sartnamesi.md).
3. **Bağımlılıklar ve veritabanı:**
   ```bash
   pnpm install
   pnpm db:migrate        # packages/db/migrations/*.sql
   pnpm db:seed           # demo işletmeler "Bozok Pide Salonu" (#BOZOK) ve "Çamlık Döner" (#DONER) (yalnız geliştirme; üretimde çalıştırılmaz)
   # sıfırdan başlamak için: pnpm db:reset && pnpm db:seed   (yalnız *_dev / *_test veritabanları)
   ```
4. **Çalıştırma:** `pnpm dev` → API `http://localhost:4000` (+ worker), web `http://localhost:3000`.

Demo hesapları (seed `SEED_MODE=demo`; yalnız yerel geliştirme, testler ve gizli staging — canlı ortamda yoktur):

| Rol | Giriş | Parola (yerel) | Adres |
|---|---|---|---|
| Platform yöneticisi | `admin@yemekgelsin.net` | `admin1234` | `/admin/giris` |
| İşletme sahibi | `demo@yemekgelsin.net` | `demo1234` | `/panel/giris` |
| Yönetici | `mudur@yemekgelsin.net` | `mudur1234` | `/panel/giris` |
| Kasiyer | `kasa@yemekgelsin.net` | `kasa1234` | `/panel/giris` |
| Mutfak | `mutfak@yemekgelsin.net` | `mutfak1234` | `/panel/giris` |
| Kurye | `kurye@yemekgelsin.net` | `kurye1234` | panel > Kuryeler > giriş bağlantısı |
| İşletme sahibi (Çamlık Döner) | `doner@yemekgelsin.net` | `doner1234` | `/panel/giris` |

`SEED_PASSWORD` (en az 8 karakter) tanımlıysa seed **tüm** demo hesaplarına bu parolayı verir ve var olan demo hesaplarının parolasını da buna eşitler; tanımlı değilse tablodaki yerel parolalar geçerlidir. `SEED_MODE=admin` yalnız platform yöneticisini (`admin@yemekgelsin.net`, parola `SEED_PASSWORD` — zorunlu) ve üretim bayraklarını kurar; canlı ortam (Cloudflare) bu kiple çalışır (`SEED_PASSWORD = DEV_PASSWORD`, `DEPLOY_ENV=production`; demo seed orada kod düzeyinde reddedilir). İsteğe bağlı VPS yolunda seed hiç çalışmaz: yönetici `ADMIN_PASSWORD` ile açılır (15 §14).

Yukarıdaki işletme hesapları Bozok Pide Salonu'na aittir; Çamlık Döner ikinci demo işletmedir (aynı ortak numarada, kodu `DONER`). Seed işletme başına tekrar çalıştırılabilir: var olan işletme atlanır, eksik olan eklenir.

Vitrin: `http://localhost:3000/s/bozok-pide` ve `/s/camlik-doner` · Canlı sipariş ekranı: `/panel` ("Vardiyayı başlat").

**WhatsApp simülatörü** (`/dev/whatsapp`, yalnız `DEV_TOOLS=1`): gerçek WhatsApp hesabı olmadan uçtan uca akış. Numara olarak "Yemek Gelsin · ortak numara"yı seçin, müşteri telefonu yazın ve sohbetin altındaki **#BOZOK** çipine basın (Bozok'un QR'ını okutmakla aynı: ön-dolu mesaj gider) → Bozok adına gelen karşılamadaki **Menüyü aç** vitrini Akış A bağlamıyla açar; sipariş verin, paneli izleyin. **#DONER** ile aynı müşteri Çamlık Döner'e geçer; son 24 saatte dükkanı olmayan müşteri kodsuz yazınca listesiz tek nötr yanıt gelir (P09; dükkan listesi/seçici O2 ile kalktı). Sohbet, müşterinin ortak numaradaki tek sohbetidir: her mesajda hangi dükkana gittiği ya da platform yanıtı olduğu etiketlenir. Akış B için vitrinden doğrudan sipariş verip doğrulama ekranındaki kodu simülatörden `Sipariş kodu: XXXXXX` olarak gönderin. "Bekleyen işleri çalıştır" worker'ı beklemeden kuyruğu işler; "SMS kutusu" ve "Platform uyarıları" sekmeleri mock SMS'leri ve işletme sahibine giden uyarıları gösterir. Aynı uçlar API'de: `/api/v1/dev/*` (14 §6.5).

## Testler

```bash
pnpm typecheck                     # tüm paketler
pnpm test                          # Vitest: core birim + API entegrasyon (gerçek PostgreSQL, TEST_DATABASE_URL=siparis_test)
pnpm --filter @siparis/web test    # web birim testleri
pnpm e2e                           # Playwright uçtan uca senaryolar (e2e/)
pnpm test:vps                      # canlı ortam betikleri: .env birleştirme ve Cloudflare DNS geçişi (node:test, sahte API sunucusu)
```

`pnpm e2e` kendi ortamını kurar: API + worker `:4200`, web `next dev :3200` (`NEXT_DIST_DIR=.next-e2e`), veritabanı `siparis_e2e_test` (yoksa oluşturulur; her koşuda sıfırlanır, migrate + seed edilir ve iki demo şube saatten bağımsız açık yapılır). Senaryolar 14 §10'dakilerdir: Akış A (QR ile ortak numaradan), Akış B, SMS OTP (WhatsApp'sız mod), ret + geri al, kurye, admin salt-okunur destek oturumu, kayıt + kurulum sihirbazı + test siparişi, 360 px yatay taşma denetimi ve ortak numara (iki dükkanın `#KOD`'u, dükkana özel sipariş, ertesi gün kodsuz yazınca listesiz nötr yanıt, `/q/<kod>` → vitrin). Chromium `/opt/pw-browsers`'tan kullanılır; başka makinede `pnpm exec playwright install chromium`. Faydalı seçenekler: tek dosya `pnpm e2e e2e/01-akis-a.spec.ts`, tarayıcıyı görmek için `--headed`, konsol hatalarını yazdırmak için `E2E_PRINT_CONSOLE=1`; başarısız testin izi `test-results/e2e/**/trace.zip` → `pnpm exec playwright show-trace <dosya>`.

## Sunucuya kurulum

**Canlı ortam: Cloudflare** (`deploy/cloudflare/`, iş akışı "Canlı ortam (Cloudflare)"): Workers Paid planı, `CLOUDFLARE_API_TOKEN` ("Edit Cloudflare Workers" + `yemekgelsin.net` için Zone > Workers Routes > Edit ve Zone > Zone > Read) ve `DEV_PASSWORD` (platform yöneticisinin parolası) GitHub secret'larını eklemek yeter; her push Worker'ı ve container imajını dağıtır, duman testi gerçek alan adında yapılır. Veritabanı 2 dakikada bir (değişiklik varsa) ve her kapanışta R2'ye yedeklenir; beklenmedik çökmede en çok ~2 dakika kaybolabilir ([15 §13](docs/15-kurulum-ve-isletim.md)). İlk girişte yönetici iki adımlı doğrulamayı kurar.

**İsteğe bağlı: Türkiye VPS'i** (planlanmıyor): Docker Compose (postgres, api, worker, web, caddy): `docker-compose.yml`, `Caddyfile`, `docker/`. Kurulum ve güncelleme GitHub Actions'tandır: VPS'i alıp `VPS_HOST`, `VPS_PASSWORD`, `ADMIN_PASSWORD` ve `CLOUDFLARE_API_TOKEN` (Zone > DNS > Edit) secret'larını eklemek yeter (sunucudaki Caddy için yalnız DNS yetkili ayrı bir `CADDY_CLOUDFLARE_API_TOKEN` önerilir); iş akışı sunucuyu hazırlar (Docker, güvenlik duvarı, fail2ban, otomatik güncellemeler), `.env`'i üretir, derler, ilk yöneticiyi açar, günlük yedeği kurar ve alan adını VPS'e taşır; Cloudflare'deki canlı veri kendiliğinden taşınmaz ([15 §14](docs/15-kurulum-ve-isletim.md)). Alan adı/DNS, `.env` değişkenleri, ilk kurulum ve admin oluşturma (`scripts/create-admin.ts`), 360dialog ile WhatsApp bağlama, Netgsm, yedekleme/geri yükleme (`scripts/backup.sh`, `scripts/restore.sh`), güncelleme, izleme, sorun giderme ve canlıya çıkış kontrol listesi: **[15 — Kurulum ve işletim rehberi](docs/15-kurulum-ve-isletim.md)**.
