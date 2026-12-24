import type { Metadata } from 'next';
import Link from 'next/link';
import { KVKK_RIGHTS } from '@siparis/core/legal/kvkk-rights';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/marketing/legal-page';
import { LEGAL_ENTITY, SITE_NAME } from '@/lib/site';
import { PANEL_USERS_NOTICE_PATH } from '@/lib/legal-paths';

// Personel ve kurye aydınlatması (08 §2.4-C; KVKK m.10). Panel girişi, kurye girişi ve bildirim izni ekranları buraya
// bağlanır. Aydınlatmadır, rıza değildir: "okudum" onayı istenmez, kaydı tutulmaz.

export const metadata: Metadata = pageMetadata({
  title: 'Personel ve kurye aydınlatma metni',
  description: 'İşletme panelini ve kurye ekranını kullanan personel için KVKK m.10 aydınlatma metni.',
  path: PANEL_USERS_NOTICE_PATH,
});

export default function PanelUsersNoticePage() {
  return (
    <LegalPage
      title="Personel ve kurye aydınlatma metni"
      intro={
        <p>
          Çalıştığınız işletme {SITE_NAME} kullanıyor. Bu metin, işletme panelinde ya da kurye ekranında hesabı olan sizin
          bilgilerinizin 6698 sayılı KVKK uyarınca nasıl işlendiğini anlatır. Onay istenmez.
        </p>
      }
      sections={[
        {
          title: 'Kim sorumlu?',
          body: (
            <ul>
              <li>
                <strong>Çalıştığınız işletme:</strong> sizi personel olarak eklemesi, görev vermesi ve siparişlerdeki iş kayıtlarınız için.{' '}
                {SITE_NAME} bu bilgileri işletme adına işler.
              </li>
              <li>
                <strong>{SITE_NAME}:</strong> hesabınız ve hesabınızın güvenliği için. {LEGAL_ENTITY.title} ({LEGAL_ENTITY.type}),{' '}
                {LEGAL_ENTITY.address}, {LEGAL_ENTITY.email}.
              </li>
            </ul>
          ),
        },
        {
          title: 'Hangi bilgileriniz, ne için?',
          body: (
            <ul>
              <li>Ad, telefon, e-posta ve görev: hesabınızın açılması, giriş yapmanız, işletmenin size görev verip ulaşması.</li>
              <li>Parola özeti (parolanın kendisi saklanmaz), oturum, IP adresi ve cihaz bilgisi: hesabınızın korunması.</li>
              <li>Yaptığınız işlemlerin kaydı (örneğin siparişi onaylama, yola çıkma, teslim etme ve saati): siparişin takibi, hata ve kötüye kullanımın araştırılması.</li>
              <li>Destek adresimize yazdığınız e-postalar: sorunuzun ya da başvurunuzun yanıtlanması.</li>
              <li>Bildirimi açtıysanız cihazınızın bildirim adresi: yeni sipariş ya da teslimat haberinin telefonunuza gelmesi. Bildirimi istediğiniz an kapatabilirsiniz.</li>
            </ul>
          ),
        },
        {
          title: 'Konumunuz izlenmez',
          body: <p>Kurye ekranı konumunuzu almaz ve kaydetmez. Bağlantı yokken yaptığınız işlemler, gönderilene kadar yalnız kendi telefonunuzda durur.</p>,
        },
        {
          title: 'Hukuki sebepler',
          body: (
            <p>
              Sözleşmenin kurulması ya da ifası (KVKK m.5/2-c) ile temel hak ve özgürlüklerinize zarar vermemek kaydıyla meşru menfaat, yani
              hesap ve sipariş güvenliği (m.5/2-f).
            </p>
          ),
        },
        {
          title: 'Kimlere aktarılır?',
          body: (
            <>
              <ul>
                <li>Cloudflare, Inc. (yurt dışı): barındırma, yedekleme ve hizmet e-postalarının iletimi.</li>
                <li>Google LLC (Gmail, yurt dışı): destek adresimize yazdığınız e-postaların alınması ve yanıtlanması.</li>
                <li>Netgsm (Türkiye): telefonunuza gönderilen kod ve sipariş uyarısı SMS’leri.</li>
                <li>
                  İşletmeniz WhatsApp uyarısını sizin telefonunuza açtıysa Meta Platforms ile Twilio Inc. ya da 360dialog GmbH (yurt dışı):
                  telefonunuz ve uyarı metni.
                </li>
                <li>
                  Bildirimi açtıysanız tarayıcınızın bildirim servisi (yurt dışı): Google LLC, Apple Inc., Mozilla Corporation ya da Microsoft
                  Corporation. Servis bildirimin içeriğini göremez; cihazınızın bildirim adresini ve IP adresini görür.
                </li>
                <li>OpenFreeMap (yurt dışı): paneldeki haritayı açtığınızda IP adresinizi görür.</li>
                <li>
                  Google LLC (Google Haritalar, yurt dışı): yalnız “Haritada aç”a dokunursanız. Bağlantı sizin cihazınızda açılır ve Google’ın
                  kendi koşulları geçerlidir.
                </li>
                <li>Yetkili kamu kurumları: kanunun gerektirdiği durumlarda.</li>
              </ul>
              <p>
                Cloudflare’e aktarımın dayanağı KVKK m.9 standart sözleşmesidir; imza ve Kurum bildirimi hazırlanıyor, henüz tamamlanmadı. Gmail’e
                aktarımın dayanağı da henüz tamamlanmadı. İşletme verisini işleyen sağlayıcıların listesi:{' '}
                <Link href="/yasal/alt-isleyenler" className="font-semibold underline underline-offset-4">
                  Alt işleyenler
                </Link>
                .
              </p>
            </>
          ),
        },
        {
          title: 'Ne kadar saklanır?',
          body: (
            <ul>
              <li>Oturum bilgisi: oturum süresi bitene kadar (kurye bağlantısıyla girişte 12 saat).</li>
              <li>
                Siparişlerdeki iş kaydınız (onaylama, yola çıkma, teslim ve saati): sipariş kaydı durduğu sürece, işletmenizin aboneliği boyunca.
              </li>
              <li>Güvenlik ve denetim kayıtları: 2 yıl.</li>
              <li>
                Hesap bilgileri: hesabınız açık kaldığı sürece. Silinmesini isterseniz en geç 30 günde sonuçlandırırız. Çalıştığınız işletme sizi
                çıkarır ve başka işletmeniz kalmazsa hesap bilgileriniz 30 gün sonra silinir.
              </li>
              <li>Destek e-postaları: son yazışmadan itibaren en çok 2 yıl.</li>
              <li>Bildirim adresi: siz bildirimi kapatana kadar.</li>
            </ul>
          ),
        },
        {
          title: 'Nasıl toplanır?',
          body: <p>İşletmenizin sizi eklemesi, kendi kaydınız ve panel ile kurye ekranını kullanmanız sırasında elektronik ortamda.</p>,
        },
        {
          title: 'Haklarınız (KVKK m.11)',
          body: (
            <>
              <ul>
                {KVKK_RIGHTS.map((right) => (
                  <li key={right}>{right}</li>
                ))}
              </ul>
              <p>
                İş kayıtlarınız için işletmenize, hesabınız için {LEGAL_ENTITY.email} adresine yazın. En geç 30 gün içinde ücretsiz yanıtlanır.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
