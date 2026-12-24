import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/marketing/legal-page';
import { LEGAL_ENTITY, SITE_NAME } from '@/lib/site';

// İşlem rehberi (6563 m.3/2 ve Yönetmelik; ETBİS SSS 9; 08 §4.7): kendi sitemizde abonelik sözleşmesinin hangi
// adımlarla kurulduğu, sözleşmenin saklanıp saklanmadığı ve nasıl erişildiği, veri girişi hatalarının sözleşme
// kurulmadan önce nasıl düzeltileceği. Kayıt formu (`components/auth/signup-form.tsx`) bu sayfaya bağlanır.
// Anlatılan adımlar kayıt akışının bugünkü davranışıdır (apps/api/src/routes/auth.ts: 14 günlük deneme, kabul kaydı;
// signup-form.tsx: üç onay kutusu; signup-done.tsx: parola; publish-step.tsx: yayın onayı). Paket seçme ve iptal: Ayarlar > Abonelik ya da kayıtlı e-posta (00 §9 madde 2).

export const metadata: Metadata = pageMetadata({
  title: 'İşlem rehberi',
  description: `${SITE_NAME} aboneliğinin adımları, sözleşmenin saklanması ve hataların düzeltilmesi.`,
  path: '/yasal/islem-rehberi',
});

const TERMS_LINK = (
  <Link href="/yasal/kullanim-kosullari" className="font-semibold underline underline-offset-4">
    kullanım koşulları ve abonelik şartları
  </Link>
);

export default function TransactionGuidePage() {
  return (
    <LegalPage
      title="İşlem rehberi"
      intro={
        <p>
          Bu rehber, {SITE_NAME} aboneliğinin internet sitemizde hangi adımlarla kurulduğunu, sözleşmenin saklanıp saklanmadığını ve bilgi
          girerken yapılan hataların nasıl düzeltileceğini anlatır. Abonelik işletmeler içindir; sözleşme Türkçe kurulur.
        </p>
      }
      sections={[
        {
          title: 'Sözleşmenin adımları',
          body: (
            <ul>
              <li>
                Kayıt formunda işletme adını, adınızı soyadınızı, cep telefonunuzu, e-posta adresinizi, ilinizi ve ilçenizi girersiniz.
              </li>
              <li>
                Formun sonunda üç ayrı onay kutusu yer alır: biri {TERMS_LINK}, biri veri işleme sözleşmesi (DPA) içindir; üçüncüsü alkol,
                tütün, ilaç ve tüp gazı WhatsApp ve web üzerinden satmayacağınıza ilişkin beyandır. Metinleri yeni sekmede açıp
                okuyabilirsiniz; üç kutu da işaretlenmeden hesap açılmaz. KVKK aydınlatma metni bilgilendirmedir, onay kutusu değildir.
              </li>
              <li>
                “Hesabımı aç” düğmesine bastığınızda sözleşme elektronik ortamda kurulur ve 14 günlük deneme başlar. Deneme için kart ya da
                ödeme bilgisi istenmez.
              </li>
              <li>
                Parolanızı hesap açıldıktan sonra kendiniz belirlersiniz: açılan ekranda ya da e-postanıza gönderilen süreli bağlantıyla. Parolanız
                e-postayla gönderilmez.
              </li>
              <li>
                Sipariş sayfanız siz yayın onayı vermeden yayınlanmaz. Onayınızdan sonra zorunlu bilgiler tamamlandığında sayfa kendiliğinden
                yayına çıkar.
              </li>
              <li>
                Ücretli pakete geçiş ayrı bir adımdır: panelde Ayarlar &gt; Abonelik ekranından ya da {LEGAL_ENTITY.email} adresine yazarak
                paketinizi seçersiniz. Paket, KDV dahil tutar ve yenileme kuralı onayınızdan önce gösterilir, seçiminiz e-postayla da
                gönderilir. Ödeme bilgisi size yazılı bildirilir; paket ödemeniz ulaşınca başlar. Paket seçilmezse deneme sonunda kullanım
                koşullarındaki kural uygulanır. Aboneliği de aynı ekrandan ya da aynı adrese kayıtlı e-postanızdan yazarak iptal edersiniz.
              </li>
            </ul>
          ),
        },
        {
          title: 'Sözleşmenin saklanması ve erişim',
          body: (
            <>
              <p>
                Kabul ettiğiniz her sözleşme ayrı kayda geçer: işletme, kabul eden kullanıcı, metnin sürümü ve içerik özeti, zaman, IP
                adresi ve tarayıcı bilgisi. İçerik özeti, kabul edilen metnin değiştirilmediğini gösteren parmak izidir (SHA-256). Yayımlanmış
                bir sürümün metni değiştirilmez: metin değişirse yeni bir sürüm yayımlanır ve eski sürümün özeti silinmez. Hak ve
                yükümlülüklerinizi etkileyen değişiklik yürürlüğe girmeden en az 30 gün önce panelde ve e-postayla bildirilir. Her yeni sürümde neyin
                değiştiği panelde yazar; kullanım koşulları ve veri işleme sözleşmesi (DPA)
                panelde işletme sahibine yeniden sorulur.
              </p>
              <p>
                Yürürlükteki metinler bu sitenin “Yasal” bölümünde her zaman açıktır. Kabul ettiğiniz sürümün metnini ve kabul kaydını{' '}
                {LEGAL_ENTITY.email} adresine kayıtlı e-postanızdan yazarak isteyebilirsiniz.
              </p>
            </>
          ),
        },
        {
          title: 'Hataların düzeltilmesi',
          body: (
            <>
              <p>
                Hesap açılmadan önce formdaki bütün alanları görür ve değiştirebilirsiniz. Eksik ya da hatalı bir alan varsa form gönderilmez
                ve hatanın yanında ne düzeltilmesi gerektiği yazar.
              </p>
              <p>
                Hesap açıldıktan sonra işletme ve şube bilgilerinizi panelde Ayarlar bölümünden düzeltebilirsiniz. Panelden değiştiremediğiniz
                bir bilgiyi (ör. doğrulanmış e-posta adresi) düzeltmek için {LEGAL_ENTITY.email} adresine yazın.
              </p>
            </>
          ),
        },
        {
          title: 'İletişim',
          body: (
            <p>
              Sorularınız için {LEGAL_ENTITY.email} adresine yazabilirsiniz. Hizmet sağlayıcının KEP adresi dahil bütün bilgileri{' '}
              <Link href="/kunye" className="font-semibold underline underline-offset-4">
                iletişim ve künye
              </Link>{' '}
              sayfasındadır.
            </p>
          ),
        },
      ]}
    />
  );
}
