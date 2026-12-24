import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import Link from 'next/link';
import { LegalPage } from '@/components/marketing/legal-page';
import { LEGAL_ENTITY, SITE_NAME, WA_DEFAULT_NOTICE } from '@/lib/site';

export const metadata: Metadata = pageMetadata({
  title: 'Gizlilik politikası',
  description: `${SITE_NAME} gizlilik politikası.`,
  path: '/yasal/gizlilik',
});

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Gizlilik politikası"
      intro={
        <p>
          Bu politika, {SITE_NAME} internet sitesini ziyaret edenlerin, demo talep edenlerin ve hizmeti kullanan işletme yetkililerinin kişisel
          verilerinin nasıl işlendiğini açıklar. Ayrıntılı bilgilendirme için{' '}
          <Link href="/yasal/kvkk-aydinlatma" className="font-semibold underline underline-offset-4">
            KVKK aydınlatma metnine
          </Link>{' '}
          bakın.
        </p>
      }
      sections={[
        {
          title: 'Veri sorumlusu',
          body: (
            <p>
              {LEGAL_ENTITY.title}, {LEGAL_ENTITY.address}. İletişim: {LEGAL_ENTITY.email}.
            </p>
          ),
        },
        {
          title: 'Hangi verileri işliyoruz?',
          body: (
            <ul>
              <li>Demo talebi: ad soyad, işletme adı, telefon, il/ilçe, işletme türü ve formda verdiğiniz diğer bilgiler.</li>
              <li>Hesap ve abonelik: işletme yetkilisinin adı, e-postası, telefonu, parola özeti (parolanın kendisi saklanmaz), oturum ve güvenlik kayıtları, seçtiğiniz paket ve ödeme kayıtları. Kart bilgisi almayız. İsterseniz telefon numaranızı SMS koduyla doğrularsınız.</li>
              <li>Destek: destek adresimize yazdığınız e-postalar, adınız ve e-posta adresiniz.</li>
              <li>Site kullanımı: yalnız hizmetin çalışması için gerekli teknik kayıtlar. Reklam veya analitik çerezi kullanmıyoruz.</li>
            </ul>
          ),
        },
        {
          title: 'Son müşteri verileri',
          body: (
            <>
              <p>
                İşletmelerin müşterilerine ait sipariş, adres ve iletişim verileri bakımından veri sorumlusu ilgili işletmedir. {SITE_NAME} bu
                verileri yalnız hizmeti sağlamak için ve işletmenin talimatıyla işler; başka işletmelerle paylaşmaz, bu kişilere kendi adına
                pazarlama yapmaz.
              </p>
              <p>
                {WA_DEFAULT_NOTICE} Ortak numaraya yazılan mesajlar, hangi işletmeye yazıldığı belli olduğunda o işletmenin panelinde görünür ve
                işletme adına saklanır.
              </p>
              <p>
                Hiçbir işletmeye bağlanamayan mesajlar ve mesajı doğru işletmeye ileten yönlendirme kaydı bakımından veri sorumlusu{' '}
                {SITE_NAME}’dir. Neyin, ne kadar tutulduğu{' '}
                <Link href="/yasal/kvkk-aydinlatma" className="font-semibold underline underline-offset-4">
                  KVKK aydınlatma metninde
                </Link>{' '}
                yazılıdır.
              </p>
              <p>
                İşletmenin telefonundaki kendi WhatsApp hesabı bunun dışındadır: o yazışmalar işletme ile Meta arasındadır; {SITE_NAME} bu
                yazışmaları, kişi listesini ya da sohbet dökümlerini almaz.
              </p>
            </>
          ),
        },
        {
          title: 'Verilerin saklandığı yer ve yurt dışına aktarım',
          body: (
            <>
              <p>
                {SITE_NAME}’in internet sitesi, işletme paneli ve veritabanı barındırma hizmet sağlayıcımız Cloudflare, Inc. (ABD) altyapısında
                çalışır; veritabanı ve görsel yedekleri de Cloudflare’de (R2) tutulur. Bu nedenle kişisel verileriniz başta ABD ve Avrupa Birliği
                olmak üzere Türkiye dışındaki veri merkezlerinde işlenebilir ve saklanabilir. Siteye bağlandığınızda bağlantınız (IP adresiniz
                dahil) Cloudflare ağından geçer.
              </p>
              <p>
                İşletme yetkilisine gönderdiğimiz hizmet e-postaları (hesap, parola, kurulum, yayın, deneme süresi, abonelik, ödeme, veri silme ve yasal metin değişikliği bildirimleri) de Cloudflare
                üzerinden iletilir. Bu e-postalarda işletmenin müşterilerine ait veri bulunmaz; reklam ve izleme amacıyla kullanılmaz.
              </p>
              <p>
                Destek adresimize yazdığınız e-postalar Cloudflare üzerinden gelir, Google LLC (Gmail, yurt dışı) hizmetinde alınır ve
                yanıtlanır. Gmail’e aktarımın KVKK m.9 kapsamındaki dayanağı henüz tamamlanmadı.
              </p>
              <p>
                Diğer yurt dışı aktarımlar, 6698 sayılı KVKK’nın 9. maddesi uyarınca Kişisel Verileri Koruma Kurulu’nun ilan ettiği standart
                sözleşmeye dayanır; Kurum’a bildirimi {SITE_NAME} imzadan itibaren 5 iş günü içinde yapar. Standart sözleşmenin imzası ve bildirim
                hazırlanıyor, henüz tamamlanmadı; tamamlandığında tarihleri{' '}
                <Link href="/yasal/alt-isleyenler" className="font-semibold underline underline-offset-4">
                  alt işleyen listesinde
                </Link>{' '}
                yayımlanır. Platformun ortak WhatsApp numarası, bildirim ve destek hattı için Meta Platforms ve WhatsApp iş çözümü sağlayıcıları Twilio
                Inc. (ABD) ile 360dialog GmbH (Almanya) (yurt dışı), SMS gönderimi için yurt içi SMS sağlayıcısı kullanılır.
              </p>
            </>
          ),
        },
        {
          title: 'İnternet trafik kaydı (5651)',
          body: (
            <p>
              {SITE_NAME} işletmelerin menü ve görsellerini barındırdığı için 5651 sayılı Kanun kapsamında yer sağlayıcı sayılabilir ve bu
              sıfatla bu sitenin ve işletme vitrinlerinin erişim kayıtlarını (IP adresi, bağlantı zamanı, istenen adres, tarayıcı bilgisi)
              tutar. Bu kayıtlar bakımından veri sorumlusu {SITE_NAME}’dir. Amaç, kanundan doğan trafik bilgisi saklama yükümlülüğünün yerine
              getirilmesi ve yetkili mercilerin taleplerinin karşılanmasıdır (KVKK m.5/2-ç). Kayıtlar 2 yıl saklanır, sonra silinir;
              Cloudflare R2’de (yurt dışı) tutulur ve yukarıdaki yurt dışına aktarım kuralları uygulanır. Bu kayıt düzeni kurulma
              aşamasındadır.
            </p>
          ),
        },
        {
          title: 'Saklama süreleri',
          body: (
            <p>
              Veriler işleme amacının gerektirdiği süre kadar saklanır ve süre dolduğunda otomatik olarak silinir ya da anonimleştirilir. Örneğin
              demo talepleri 12 ay hareketsizlikten, uygulama kayıtları 30 gün sonra silinir. Destek e-postaları son
              yazışmadan itibaren en çok 2 yıl saklanır; sözleşme ve ödemeyle ilgili olanlar yasal saklama süresi boyunca kalır. Hizmetten ayrılan işletmenin verileri, en az 30 gün önce haber verilerek kullanım koşullarındaki sürelerin sonunda silinir; sözleşme ve ödeme kayıtları yasal saklama süresi boyunca kalır.
            </p>
          ),
        },
        {
          title: 'Haklarınız ve başvuru',
          body: (
            <p>
              KVKK m.11 kapsamındaki haklarınız için {LEGAL_ENTITY.email} adresine başvurabilirsiniz. Başvurular en geç 30 gün içinde ücretsiz
              olarak yanıtlanır.
            </p>
          ),
        },
      ]}
    />
  );
}
