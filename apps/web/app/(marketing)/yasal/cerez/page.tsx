import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/marketing/legal-page';
import { SITE_NAME } from '@/lib/site';

export const metadata: Metadata = pageMetadata({
  title: 'Çerez politikası',
  description: `${SITE_NAME} çerez politikası.`,
  path: '/yasal/cerez',
});

export default function CookiePage() {
  return (
    <LegalPage
      title="Çerez politikası"
      intro={
        <p>
          Bu sitede, sipariş sayfalarında ve işletme panelinde yalnız hizmetin çalışması için gereken çerezler ve sizin seçiminizle çalışan bir
          hatırlama çerezi kullanılır.
        </p>
      }
      sections={[
        {
          title: 'Zorunlu çerezler',
          body: (
            <ul>
              <li>
                <strong>sid</strong>: işletme paneli oturumu (HttpOnly, güvenli). Giriş yapıldığında oluşur; çıkışta ya da süre dolunca silinir.
              </li>
              <li>
                <strong>sid_admin</strong>: yalnız {SITE_NAME} destek ekibinin tarayıcısında, bir işletme hesabını görüntülerken oluşur; görüntüleme
                bitince silinir. İşletme ve müşteri tarayıcılarında oluşmaz.
              </li>
              <li>
                <strong>sf_link_…</strong> (sonunda işletmenin adresi yazar): sipariş sayfasını WhatsApp’tan gelen menü bağlantısıyla açtığınızda sizi
                tanır; numaranızı yeniden doğrulamazsınız. En çok 2 saat sonra silinir.
              </li>
            </ul>
          ),
        },
        {
          title: 'Sizin seçiminizle: “Bu cihazda hatırla”',
          body: (
            <ul>
              <li>
                <strong>sf_cust_…</strong> (sonunda işletmenin adresi yazar): yalnız sipariş verirken “Bu cihazda hatırla”yı seçerseniz oluşur. Sonraki
                siparişte ad, telefon ve adres alanlarını doldurur. 90 gün sonra silinir; daha önce silmek için sipariş sayfasında “Bu cihazı unut”a
                basın.
              </li>
            </ul>
          ),
        },
        {
          title: 'Tarayıcı depolaması',
          body: (
            <ul>
              <li>Tema tercihiniz (açık/koyu): “theme” anahtarı; sunucuya gönderilmez.</li>
              <li>Sipariş sayfasındaki sepet: siparişi tamamlayana ya da sepeti boşaltana kadar tutulur. Ad, telefon ve adres burada tutulmaz.</li>
              <li>Siparişin iki kez gönderilmesini önleyen anahtar: sekme kapanınca silinir.</li>
              <li>İşletme panelinde cihaz adı, otomatik fiş ve bildirim tercihleri: yalnız paneli kullanan cihazda tutulur.</li>
            </ul>
          ),
        },
        {
          title: 'Analitik ve reklam',
          body: (
            <p>
              Şu anda analitik veya reklam çerezi kullanılmamaktadır. İleride kullanılırsa yalnız açık rızanızla yüklenecek; “Reddet” seçeneği
              “Kabul et” kadar kolay olacaktır.
            </p>
          ),
        },
        {
          title: 'Çerezleri yönetme',
          body: (
            <p>
              Tarayıcı ayarlarından çerezleri silebilir veya engelleyebilirsiniz. Zorunlu çerezler engellenirse panele giriş yapılamaz; sipariş
              sayfasından yine sipariş verebilirsiniz, yalnız numaranızı doğrulamanız istenir.
            </p>
          ),
        },
      ]}
    />
  );
}
