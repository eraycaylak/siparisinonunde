import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/marketing/legal-page';
import { LEGAL_ENTITY, SITE_NAME, WA_DEFAULT_NOTICE } from '@/lib/site';

export const metadata: Metadata = pageMetadata({
  title: 'Kullanım koşulları',
  description: `${SITE_NAME} abonelik ve kullanım koşulları.`,
  path: '/yasal/kullanim-kosullari',
});

// Abonelik sözleşmesi (B2B, 08 §7.4 belge 1). 11.12.2026: "yalnız yazılım" hukuki araştırmasına göre (00 §9
// "Abonelik sözleşmesi kuralları", §12a madde 11): sorumluluk tavanı, içerik ve satıcı yükümlülükleri işletmede, açık
// yenileme kuralı, ticari/mesleki amaçlı sözleşmede cayma hakkı yok (TKHK m.3), tek taraflı değişiklik yok (TBK m.24),
// ödeme gecikmesi ve veri silme takvimi 00 §9 ile aynı (core/admin/lifecycle). Paket seçme ve iptal panelde Ayarlar > Abonelik
// ekranındadır, e-posta yolu da geçerlidir; tahsilat elledir (kart saklanmaz). Ekip menüyü yayınlamaz, hazırladığı içerik taslak olarak kalır (00 §9 madde 2 ve 8). Yetkili mahkeme seçimi avukat kararıdır (13 V-099); seçilene kadar genel hükümler yazılır.

export default function TermsPage() {
  return (
    <LegalPage
      title="Kullanım koşulları ve abonelik şartları"
      intro={
        <p>
          Bu metin, {LEGAL_ENTITY.title} (“{SITE_NAME}”, “biz”) ile hizmeti kullanan işletme (“işletme”, “siz”) arasındaki abonelik
          sözleşmesidir. İşletmeler ticari amaçla hareket ettiğinden bu ilişki tüketici işlemi değildir. Sözleşmenin hangi adımlarla
          kurulduğu ve nasıl saklandığı{' '}
          <Link href="/yasal/islem-rehberi" className="font-semibold underline underline-offset-4">
            işlem rehberinde
          </Link>{' '}
          yazılıdır.
        </p>
      }
      sections={[
        {
          title: 'Hizmetin tanımı ve konumumuz',
          body: (
            <>
              <p>
                {SITE_NAME} yalnız yazılım hizmeti satar: işletmeye kendi sipariş sayfasını (vitrin), sipariş panelini ve bildirim altyapısını
                sağlar. İşletme menü bağlantısını ve QR kodunu kendi kanallarından paylaşır; müşteri siparişini işletmenin vitrininden verir ve
                WhatsApp mesajıyla (SMS açıksa SMS koduyla) doğrular, durumunu mesajla ve takip sayfasından izler.
              </p>
              <p>
                {WA_DEFAULT_NOTICE} İsteyen işletmenin kendi WhatsApp numarası resmi WhatsApp Business Platform’a bağlanabilir. Ortak numara
                kapanacak olursa işletmelere panelde ve e-postayla önceden haber verilir.
              </p>
              <p>
                Satıcı her zaman işletmedir. {SITE_NAME} pazar yeri ya da aracı hizmet sağlayıcı değildir: işletmeleri listeleyen bir dizin,
                ortak müşteri hesabı ya da müşteri uygulaması işletmez; müşteri adına sipariş almaz, kurye sağlamaz. Müşteri parasını tahsil
                etmez, aracılık etmez ve hiçbir ödeme platformun hesabından geçmez; müşteri ödemeyi doğrudan işletmeye yapar.
              </p>
            </>
          ),
        },
        {
          title: 'Paketler, ücretler ve deneme',
          body: (
            <ul>
              <li>Fiyatlar KDV hariç yazılır; KDV ayrıca eklenir.</li>
              <li>
                Liste fiyatları yılda en çok bir kez, TÜFE oranında güncellenebilir. Güncelleme yürürlükten en az 30 gün önce bildirilir ve
                “Değişiklikler” maddesindeki fesih hakkı bu durumda da geçerlidir.
              </li>
              <li>Sipariş başına ücret, ciro yüzdesi, ödemelerden pay ya da öne çıkarma ücreti alınmaz.</li>
              <li>Kurucu üye indirimi 12 ay boyunca liste fiyatından %30 indirim oranıdır; sabit bir TL fiyat değildir.</li>
              <li>
                14 günlük deneme bize kart bilgisi verilmeden kullanılır. Paketinizi panelde Ayarlar &gt; Abonelik ekranından ya da{' '}
                {LEGAL_ENTITY.email} adresine yazarak seçersiniz; paket, KDV dahil tutar ve yenileme kuralı onayınızdan önce gösterilir ve
                e-postayla da gönderilir. Paket seçimi tek başına ücret doğurmaz: ödeme bilgisi size yazılı bildirilir, paketiniz ödemeniz
                ulaşınca başlar. Deneme bitiminde paket seçilmezse 3 gün uyarı verilir, ardından online sipariş alma durur; verileriniz deneme
                bitiminden sonra 90 gün saklanır ve bu sürede pakete geçerseniz aynen geri gelir.
              </li>
              <li>SMS doğrulama ve kritik durum SMS’leri adil kullanım kotasıyla aboneliğe dahildir (Esnaf ayda 100, Pro ayda 300, Zincir şube başına 300).</li>
            </ul>
          ),
        },
        {
          title: 'Yenileme, iptal ve cayma hakkı',
          body: (
            <ul>
              <li>
                Aylık abonelik her ay, yıllık abonelik her yıl aynı paketle <strong>yenilenir</strong> ve yeni dönemin ücreti doğar. Kartınız
                kayıtlı olmadığından hesabınızdan kendiliğinden para çekilmez; yeni dönemin ödemesini siz yaparsınız.
              </li>
              <li>
                Aboneliği istediğiniz zaman panelde Ayarlar &gt; Abonelik ekranından ya da kayıtlı e-posta adresinizden {LEGAL_ENTITY.email}{' '}
                adresine yazarak iptal edebilirsiniz. İkisi de geçerli bir fesih bildirimidir; ayrıca noter, KEP ya da imzalı yazı gerekmez.
                İptalin alındığı size e-postayla bildirilir.
              </li>
              <li>İptal, ödenmiş dönemin sonunda geçerli olur; dönem sonuna kadar hizmet sürer ve bir sonraki dönem için ücret alınmaz. O güne kadar iptali panelden geri alabilirsiniz; yeniden paket seçerseniz iptal talebiniz de geri alınmış olur.</li>
              <li>
                Sözleşme işletmenin ticari veya mesleki faaliyeti için kurulduğundan tüketici işlemi değildir; tüketici mevzuatındaki cayma
                hakkı uygulanmaz.
              </li>
            </ul>
          ),
        },
        {
          title: 'WhatsApp (Meta) ücretleri',
          body: (
            <>
              <p>
                Ortak numaradan giden WhatsApp (Meta) mesajlarının ücreti platform hesabına yansır. Bu ücretin pakete yansıtılması gerekirse
                “Değişiklikler” maddesine göre önceden bildirilir. Ortak numara platforma aittir; işletmeye özel kod ve QR yalnız hizmet
                süresince kullanılır.
              </p>
              <p>
                İşletme kendi numarasını resmi API’ye bağlarsa WhatsApp (Meta) mesaj ücretleri
                abonelik fiyatına dahil değildir ve işletmenin kendi Meta/WhatsApp hesabından tahsil edilir; WhatsApp hesabı, numarası ve bu
                hesaba bağlı varlıklar işletmeye aittir.
              </p>
              <p>İşletmenin telefonundaki WhatsApp Business uygulamasının koşulları işletme ile Meta arasındadır.</p>
            </>
          ),
        },
        {
          title: 'İşletmenin yükümlülükleri',
          body: (
            <ul>
              <li>
                Menü, fiyat, porsiyon, görsel, alerjen bilgisi ve vitrindeki diğer bütün içerik işletmenindir; doğruluğundan ve hukuka
                uygunluğundan işletme sorumludur. Menü fiyatları KDV dahil girilir.
              </li>
              <li>
                Menüyü ve fiyatları {SITE_NAME} yayınlamaz. Kurulum desteğinde ekibimizin işletmenin verdiği bilgiden hazırladığı içerik
                yalnız bir <strong>taslak</strong> olarak kalır: işletme yetkilisi taslağı panelde kendi hesabıyla kontrol eder ve onaylayıp
                yayınlar; onay kayda geçer. Yayınlanan içerikten işletme sorumludur.
              </li>
              <li>
                Satıcının yükümlülükleri işletmeye aittir: ön bilgilendirme ve mesafeli satış kuralları, künye bilgileri, fatura ya da fiş
                düzenleme, ürün ve teslimat sorumluluğu, müşteri şikâyetlerinin karşılanması ve web sipariş sayfasından sipariş almadan önce
                ETBİS kaydı.
              </li>
              <li>
                KEP adresi almak ve künyede göstermek işletmenin yasal yükümlülüğüdür. KEP adresinin henüz girilmemiş olması vitrinin
                yayınlanmasını durdurmaz; bu yükümlülüğü ortadan kaldırmaz.
              </li>
              <li>Alkol, tütün ürünleri, ilaç ve tüp gaz WhatsApp ve web üzerinden satılamaz; bu ürünler menüde satışa açılamaz.</li>
              <li>WhatsApp Business ve Meta Ticaret Politikası kurallarına uyulur.</li>
              <li>Sipariş durum mesajlarına kampanya veya indirim eklenmez. Ticari ileti gönderimi için İYS kaydı ve alıcının önceden onayı gerekir.</li>
              <li>İşletme, son müşterisinin kişisel verileri bakımından veri sorumlusudur; {SITE_NAME} bu verileri işletme adına işler.</li>
            </ul>
          ),
        },
        {
          title: 'Ödeme gecikmesi',
          body: (
            <p>
              Ödenmiş dönem bittiğinde yeni dönemin ödemesi ulaşmadıysa size e-postayla haber verilir ve panelde uyarı gösterilir; sipariş
              almaya devam edersiniz. Dönem bitiminden sonraki 10. günden itibaren online sipariş alma durur ve panel salt-okunur olur: siparişler, geçmiş ve dışa aktarma açık
              kalır, menü, ayar ve personel düzenleme ile telefon siparişi kaydı kapanır. 21. günden itibaren hesap askıya alınır; panel salt-okunur kalır, geçmiş ve dışa aktarma açıktır. Ödeme kaydedilince hizmet yeniden açılır. 75. günden sonra
              verileriniz silinir; en az 30 gün önce size haber verilir.
            </p>
          ),
        },
        {
          title: 'Sözleşmenin sonu ve veri dışa aktarma',
          body: (
            <p>
              Müşteri listesi ve sipariş geçmişi abonelik süresince her zaman dışa aktarılabilir. Veriler; iptalde hesabın kapanmasından en
              az 30 gün, ödeme gecikmesinde dönem bitiminden 75 gün, paket seçilmeyen denemede deneme bitiminden 90 gün sonra silinir. Silme
              günü en az 30 gün önce e-postayla ve panelde bildirilir; bu süre boyunca verilerinizi indirebilirsiniz. Sözleşme ve ödeme
              kayıtları yasal saklama süresi boyunca kalır (veri işleme sözleşmesi).
            </p>
          ),
        },
        {
          title: 'Hizmet seviyesi ve sorumluluk',
          body: (
            <>
              <p>
                Aylık %99,9 erişilebilirlik bir hedeftir, taahhüt değildir. {SITE_NAME}, işletmenin içeriğinden, satış ilişkisinden ve
                işletmenin satıcı olarak yükümlülüklerinden sorumlu değildir.
              </p>
              <p>
                {SITE_NAME}’in bu sözleşmeden doğan toplam sorumluluğu, zarara yol açan olaydan önceki <strong>12 ayda işletmenin ödediği
                abonelik ücreti</strong> ile sınırlıdır. Kâr kaybı, sipariş kaybı ya da itibar kaybı gibi dolaylı zararlar bu sözleşme
                kapsamında karşılanmaz. Bu sınırlar {SITE_NAME}’in kastı ya da ağır kusuru hâlinde uygulanmaz.
              </p>
            </>
          ),
        },
        {
          title: 'Değişiklikler',
          body: (
            <p>
              {SITE_NAME} bu koşulları tek taraflı ve bildirimsiz değiştirmez. Hak ve yükümlülüklerinizi etkileyen her değişiklik yürürlükten
              en az <strong>30 gün önce</strong>, neyin değiştiği yazılarak panelde ve kayıtlı e-posta adresinize bildirilir; o güne kadar eski
              koşullar geçerlidir. Yalnız yazım düzeltmesi olan değişiklikler bildirimsiz yayımlanabilir.
              Sayfanın başındaki yürürlük tarihi yeni açılan hesaplar içindir; mevcut işletmelerde bildirimde yazan gün geçerlidir. Değişikliği kabul etmeyen işletme, yürürlük tarihine kadar aboneliği ceza ya da
              ek ücret ödemeden feshedebilir.
            </p>
          ),
        },
        {
          title: 'Uygulanacak hukuk ve uyuşmazlık',
          body: (
            <p>
              Bu sözleşmeye Türk hukuku uygulanır. Uyuşmazlıklarda yetkili mahkeme ve icra daireleri genel hükümlere göre belirlenir.
            </p>
          ),
        },
      ]}
    />
  );
}
