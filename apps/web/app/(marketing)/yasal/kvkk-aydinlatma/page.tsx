import type { Metadata } from 'next';
import Link from 'next/link';
import { KVKK_RIGHTS } from '@siparis/core/legal/kvkk-rights';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/marketing/legal-page';
import { LEGAL_ENTITY, SITE_NAME, WA_DEFAULT_NOTICE } from '@/lib/site';

export const metadata: Metadata = pageMetadata({
  title: 'KVKK aydınlatma metni',
  description: '6698 sayılı KVKK m.10 kapsamında aydınlatma metni.',
  path: '/yasal/kvkk-aydinlatma',
});

export default function KvkkPage() {
  return (
    <LegalPage
      title="KVKK aydınlatma metni"
      intro={
        <p>
          6698 sayılı Kişisel Verilerin Korunması Kanunu’nun 10. maddesi uyarınca, {SITE_NAME} internet sitesi ziyaretçileri, demo talep
          edenler, işletme panelini kullanan yetkililer, destek adresimize ya da ortak WhatsApp numarasına yazanlar ve internet trafik kaydı
          bakımından işletme vitrinlerini ziyaret edenler bilgilendirilir. Personel ve kuryeler için ayrı bir{' '}
          <Link href="/yasal/panel-kullanicilari" className="font-semibold underline underline-offset-4">
            aydınlatma metni
          </Link>{' '}
          vardır. Bu metin bir rıza metni değildir ve onay istenmez; işletme hesabı açılırken okunduğu kayda geçer.
        </p>
      }
      sections={[
        {
          title: 'Veri sorumlusunun kimliği',
          body: (
            <p>
              {LEGAL_ENTITY.title} ({LEGAL_ENTITY.type}), {LEGAL_ENTITY.address}, {LEGAL_ENTITY.email}.
            </p>
          ),
        },
        {
          title: 'İşlenen veriler ve amaçlar',
          body: (
            <ul>
              <li>Kimlik ve iletişim (ad soyad, telefon, e-posta): demo talebinin karşılanması, hesabın açılması, destek ve bilgilendirme. İsterseniz telefon numaranızın size ait olduğunun SMS koduyla doğrulanması.</li>
              <li>
                Destek yazışmaları (destek adresimize yazdığınız e-postalar, adınız ve e-posta adresiniz): sorunuzun, talebinizin ya da KVKK
                başvurunuzun yanıtlanması.
              </li>
              <li>İşletme bilgileri (işletme adı, il/ilçe, işletme türü): hizmete uygunluğun değerlendirilmesi ve teklif hazırlanması.</li>
              <li>İşlem güvenliği (oturum, IP, cihaz bilgisi, denetim kayıtları): hesabın ve hizmetin güvenliğinin sağlanması.</li>
              <li>Abonelik, ödeme ve fatura bilgileri (seçilen paket, tutar, dönem; kart bilgisi alınmaz): sözleşmenin kurulması ve ifası, yasal yükümlülüklerin yerine getirilmesi.</li>
              <li>
                İnternet trafik kaydı (IP adresi, bağlantı zamanı, istenen adres, tarayıcı bilgisi): 5651 sayılı Kanun kapsamında yer
                sağlayıcı olarak trafik bilgisi saklama yükümlülüğünün yerine getirilmesi ve yetkili mercilerin taleplerinin karşılanması. Bu
                sitenin ve işletme vitrinlerinin ziyaretçilerini kapsar; bu kayıtlar bakımından veri sorumlusu {SITE_NAME}’dir.
              </li>
            </ul>
          ),
        },
        {
          title: 'Hukuki sebepler',
          body: (
            <p>
              Veriler; sözleşmenin kurulması veya ifası (m.5/2-c), hukuki yükümlülüğün yerine getirilmesi (m.5/2-ç) ve temel hak ve özgürlüklere
              zarar vermemek kaydıyla meşru menfaat (m.5/2-f) hukuki sebeplerine dayanılarak işlenir.
            </p>
          ),
        },
        {
          title: 'Aktarılan taraflar',
          body: (
            <p>
              Barındırma hizmet sağlayıcısı Cloudflare, Inc. (yurt dışı; internet sitesi, işletme paneli, veritabanı ve yedeklerin
              barındırılması; işletme yetkilisine hizmet e-postalarının ve destek adresimize gelen e-postaların iletilmesi), destek
              adresimize yazdığınız e-postaların alınması ve yanıtlanması için Google LLC (Gmail, yurt dışı), yurt içi SMS hizmet sağlayıcısı, WhatsApp mesaj iletimi için Meta
              Platforms ve WhatsApp iş çözümü sağlayıcıları Twilio Inc. (ABD) ile 360dialog GmbH (Almanya) (yurt dışı), panel bildirimini açan kullanıcının tarayıcısına göre Google LLC, Apple Inc.,
              Mozilla Corporation ya da Microsoft Corporation bildirim servisi (yurt dışı; yalnız cihazın bildirim adresi ve IP adresi), paneldeki
              harita için OpenFreeMap (yurt dışı; yalnız IP adresi), muhasebe ve e-fatura hizmet sağlayıcısı ile yetkili kamu kurumları. Aktarımlar yalnız belirtilen amaçlarla sınırlıdır.
            </p>
          ),
        },
        {
          title: 'Yurt dışına aktarım',
          body: (
            <>
              <p>
                Verileriniz Cloudflare, Inc. altyapısında işlendiği ve saklandığı için başta ABD ve Avrupa Birliği olmak üzere Türkiye
                dışındaki veri merkezlerine aktarılır. Aktarımın dayanağı, KVKK m.9 uyarınca Kişisel Verileri Koruma Kurulu’nun ilan ettiği
                standart sözleşmedir (veri sorumlusundan veri işleyene modülü); Kurum’a bildirimi {SITE_NAME} imzadan itibaren 5 iş günü
                içinde yapar. Standart sözleşmenin imzası ve bildirim hazırlanıyor, henüz tamamlanmadı. WhatsApp mesajlarının iletiminde Meta
                Platforms’a ve iş çözümü sağlayıcısına (Twilio Inc. ya da 360dialog GmbH) yapılan aktarım da aynı madde kapsamındadır.
              </p>
              <p>
                Destek adresimize yazdığınız e-postalar Google LLC’nin Gmail hizmetinde (yurt dışı) tutulur. Gmail’e aktarımın KVKK m.9
                kapsamındaki dayanağı henüz tamamlanmadı. E-posta kullanmak istemezseniz{' '}
                <Link href="/kunye" className="font-semibold underline underline-offset-4">
                  iletişim ve künye
                </Link>{' '}
                sayfasındaki KEP ya da posta adresimize yazabilirsiniz.
              </p>
              <p>
                İnternet trafik kayıtları Cloudflare R2’de (yurt dışı) aynı kurallarla tutulur.
              </p>
            </>
          ),
        },
        {
          title: 'Saklama süresi',
          body: (
            <>
              <p>
                Veriler işleme amacının gerektirdiği süre kadar saklanır, sonra silinir ya da anonim hâle getirilir. İnternet trafik kayıtları
                2 yıl saklanır, sonra silinir; bu kayıt düzeni kurulma aşamasındadır.
              </p>
              <p>
                Destek adresimize yazdığınız e-postalar son yazışmadan itibaren en çok 2 yıl saklanır. Sözleşme ve ödemeyle ilgili olanlar yasal
                saklama süresi boyunca kalır.
              </p>
            </>
          ),
        },
        {
          title: 'Toplama yöntemi',
          body: <p>İnternet sitesindeki formlar, işletme paneli, e-posta, telefon ve WhatsApp üzerinden elektronik ortamda.</p>,
        },
        {
          title: 'Ortak WhatsApp numarasına yazanlar',
          body: (
            <>
              <p>
                Bir işletmeye ortak {SITE_NAME} WhatsApp numarasından yazdığınızda, mesajınızı doğru işletmeye iletmek için bir yönlendirme kaydı
                tutarız. Bu kayıt ve hiçbir işletmeye bağlanamayan mesajlar bakımından veri sorumlusu {SITE_NAME}’dir.
              </p>
              <ul>
                <li>
                  Yönlendirme kaydı: telefon numaranız ya da WhatsApp kullanıcı kimliğiniz, son yazıştığınız işletmeler (en çok beş) ve son yazışma
                  zamanı. Adınız, adresiniz ve siparişiniz bu kayıtta yer almaz. Son mesajınızdan 24 ay sonra silinir.
                </li>
                <li>Hiçbir işletmeye bağlanamayan mesajlarınız ve bunlara verdiğimiz yanıtlar: 30 gün sonra silinir.</li>
                <li>Hukuki sebep: mesajınızın doğru işletmeye ulaşmasındaki meşru menfaat (m.5/2-f).</li>
                <li>Aktarılan taraflar: yukarıdaki listede yazan Meta Platforms, WhatsApp iş çözümü sağlayıcısı ve Cloudflare, Inc.</li>
                <li>Bilgi almak, itiraz etmek ya da kaydın silinmesini istemek için {LEGAL_ENTITY.email} adresine yazın.</li>
              </ul>
              <p>Bir işletmeye ulaşan mesajlarınızın ve siparişinizin veri sorumlusu ise o işletmedir.</p>
            </>
          ),
        },
        {
          title: 'Haklarınız (m.11)',
          body: (
            <>
              <p>KVKK m.11 uyarınca şu haklara sahipsiniz:</p>
              <ul>
                {KVKK_RIGHTS.map((right) => (
                  <li key={right}>{right}</li>
                ))}
              </ul>
              <p>Başvurularınızı {LEGAL_ENTITY.email} adresine iletebilirsiniz; en geç 30 gün içinde yanıtlanır.</p>
            </>
          ),
        },
        {
          title: 'Son müşteriler için not',
          body: (
            <p>
              İşletmelerin web menüsünden veya WhatsApp üzerinden sipariş veren müşteriler için veri sorumlusu siparişi verdikleri işletmedir.
              Bu kişilere yönelik aydınlatma metni, ilgili işletmenin sipariş sayfasında işletme bilgileriyle birlikte yayımlanır. {WA_DEFAULT_NOTICE} İşletmenin telefonundaki
              kendi WhatsApp hesabındaki yazışmalar ise işletme ile Meta arasındadır. Vitrin ziyaretlerinin internet trafik
              kaydı ise yukarıda yazıldığı gibi {SITE_NAME}’in sorumluluğundadır.
            </p>
          ),
        },
      ]}
    />
  );
}
