// Panelin kalıcı "Yardım / Nasıl yapılır" sayfasının içeriği (14 §12.8, 04 P-39). Kurulum konuları SETUP_GUIDE'dan gelir:
// e-posta, sihirbaz ve yardım aynı cümleleri söyler. Düğme ve ekran adları panelde yazdığı gibidir; ekran değişirse
// burası da değişir. Olmayan özellik ve kesin olmayan süre yazılmaz.

import { SETUP_GUIDE, guideSources, type SetupGuideCode } from '@siparis/core/onboarding/guide';
import { TENANT_ROLES, type TenantRole } from '@siparis/core/enums';
import { SHARE_IYS_WARNING } from '@siparis/core/share-guide';
import { SUPPORT_EMAIL } from './site';
import { searchKey } from './format';

export const HELP_GROUPS = {
  daily: 'Her gün',
  setup: 'Kurulum ve ayarlar',
  account: 'Hesap ve destek',
} as const;
export type HelpGroup = keyof typeof HELP_GROUPS;

export interface HelpTopic {
  /** Adres çapası: /panel/yardim#<id> */
  id: string;
  group: HelpGroup;
  title: string;
  intro: string;
  steps: readonly string[];
  /** Adımlardan sonra gösterilen kısa notlar */
  notes?: readonly string[];
  link?: { href: string; label: string };
  roles: readonly TenantRole[];
}

const ALL: readonly TenantRole[] = TENANT_ROLES.filter((r) => r !== 'courier');
const OMC: readonly TenantRole[] = ['owner', 'manager', 'cashier'];
const OM: readonly TenantRole[] = ['owner', 'manager'];

/** Kurulum adımından yardım konusu; bağlantı sihirbazdaki adıma ya da ilgili ayar sayfasına gider. */
function fromGuide(code: SetupGuideCode, id: string, link: HelpTopic['link'], extra: readonly string[] = []): HelpTopic {
  const g = SETUP_GUIDE[code];
  return { id, group: 'setup', title: g.title, intro: `${g.what} ${g.why}`, steps: g.how, notes: [...guideSources(code), ...extra], link, roles: OM };
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: 'siparis-gelince',
    group: 'daily',
    title: 'Sipariş geldiğinde ne yapacaksınız?',
    intro: 'Sipariş Canlı ekrana kart olarak düşer ve siz onaylayana kadar ses çalar.',
    steps: [
      'Canlı ekranda karta bakın: ürünler, not, adres ve ödeme şekli kartta yazar.',
      '“Onayla”ya basın. Süre düğmenin üstünde yazar (ör. “Onayla · 30 dk”); yanındaki düğmelerle başka süre seçebilirsiniz.',
      'Yemek hazır olunca “Hazır”a basın.',
      'Paket serviste “Yola çıkar”a basıp kuryeyi seçin, teslim edilince “Teslim edildi”ye basın. Gel-alda müşteri alınca “Teslim edildi”ye basın.',
      'Siparişi alamayacaksanız “Reddet”e basıp nedenini seçin. Yanlış bastıysanız hemen çıkan “Geri al”a basın.',
    ],
    notes: [
      'Süresinde onaylanmayan sipariş kendiliğinden iptal olur ve müşteriye bilgi verilir. Süre 15 dakika olarak gelir; işletme sahibi ya da yönetici Ayarlar › Sipariş alarmı sayfasından değiştirir.',
      'Müşteri siparişinin durumunu takip sayfasından izler; ödemeyi teslimatta ya da kasada doğrudan siz alırsınız.',
    ],
    link: { href: '/panel', label: 'Canlı ekranı aç' },
    roles: ALL,
  },
  {
    id: 'ses',
    group: 'daily',
    title: 'Sipariş sesi ve bildirim',
    intro: 'Tarayıcı, siz bir kez dokunmadan ses çalmaz. Bu yüzden her gün başlarken sesi açarsınız.',
    steps: [
      'Canlı ekranda “Siparişleri almaya başla”ya dokunun. Kısa bir ses duyarsanız ses açıktır.',
      'Üst çubukta kırmızı “Ses kapalı” simgesi varsa ona dokunun.',
      'Ses gelmiyorsa cihazın sesini yükseltin ve sessiz modu kapatın; sonra yeniden dokunun.',
      'Paneli açık bırakın. Telefonda panel kapalıyken de haber almak için “Bu cihazda bildirimler” sayfasından bildirimi açın.',
    ],
    notes: [
      'iPhone ve iPad’de bildirim için panel önce ana ekrana eklenir; nasıl yapılacağı bildirim sayfasında yazar.',
      'Bildirim sesin yerini tutmaz: sipariş saatlerinde bir cihazda Canlı ekran açık dursun.',
    ],
    link: { href: '/panel/ayarlar/bildirimler/cihaz', label: 'Bu cihazda bildirimler' },
    roles: ALL,
  },
  {
    id: 'durdur',
    group: 'daily',
    title: 'Yoğunken ya da ara verince',
    intro: 'Sipariş almayı kısa süre durdurabilir ya da hazırlık süresini uzatabilirsiniz.',
    steps: [
      'Üst çubuktaki sipariş durumuna dokunun (ör. “Sipariş alıyor”).',
      'Hiç sipariş almak istemiyorsanız “Sipariş almayı durdur” altında süre seçin: 15, 30, 60 dakika ya da kapanışa kadar.',
      'Yalnız geciktirecekseniz “Yoğunum” altında +10 ya da +20 dakika seçin; sipariş gelmeye devam eder, müşteri uzun süreyi görür.',
      'Erken bitirmek için aynı yerden “Normale dön”e basın.',
    ],
    roles: OMC,
  },
  {
    id: 'tukendi',
    group: 'daily',
    title: 'Ürün bitince',
    intro: 'Biten ürünü kapatırsanız müşteri sipariş edemez; ertesi gün kendiliğinden açılır.',
    steps: ['Menü sayfasında ürünü bulun (üstteki arama kutusunu kullanabilirsiniz).', 'Ürünün “Tükendi” anahtarını açın.', 'Ürün yeniden gelirse aynı anahtarı kapatın.'],
    notes: ['Onayladığınız siparişteki ürün bittiyse kasiyer ya da yönetici siparişi açıp “Düzelt” ile ürünü çıkarır; önce müşteriyi arayıp onayını alın, sonra fişi yeniden yazdırın.'],
    link: { href: '/panel/menu', label: 'Menüyü aç' },
    roles: ALL,
  },
  {
    id: 'telefon-siparisi',
    group: 'daily',
    title: 'Telefonla gelen sipariş',
    intro: 'Arayan müşterinin siparişini panele yazarsanız fişi, durumu ve raporu diğer siparişlerle aynı olur.',
    steps: ['Telefon siparişi sayfasını açın, müşterinin numarasını yazın.', 'Ürünleri seçin, teslimat ya da gel-alı ve ödemeyi girin. Toplamı sistem hesaplar.', 'Kaydedin; sipariş Canlı ekrana düşer.'],
    link: { href: '/panel/telefon-siparisi', label: 'Telefon siparişi gir' },
    roles: OMC,
  },
  {
    id: 'siparis-gelmiyor',
    group: 'daily',
    title: 'Sipariş gelmiyorsa kontrol edin',
    intro: 'Sırayla bakın; çoğu zaman ilk ikisidir.',
    steps: [
      'Panelin üstünde kırmızı bağlantı bandı varsa interneti kontrol edin, sonra sayfayı yenileyin.',
      'Üst çubuktaki sipariş durumu “Kapalı” ya da “Durduruldu” yazıyorsa çalışma saatine ya da durdurmaya bakın.',
      'Menü bağlantınızı telefonunuzdan açın: ürünler görünüyor ve sepete ekleniyor mu?',
      'Hesapla ilgili bir bant varsa (deneme bitti gibi) banttaki yolu izleyin.',
    ],
    notes: [`Hepsi doğruysa ve sipariş hâlâ gelmiyorsa ${SUPPORT_EMAIL} adresine yazın.`],
    roles: ALL,
  },
  fromGuide('business_info', 'kunye', { href: '/panel/ayarlar/isletme', label: 'İşletme bilgilerini aç' }),
  fromGuide('menu', 'menu', { href: '/panel/menu', label: 'Menüyü aç' }, [
    'Porsiyon ve ekstra için “Seçenek grupları” sekmesinde grup oluşturup ürüne bağlayın.',
    'Fiyat değiştirmek için ürün satırındaki fiyata dokunun; birçok ürünü birlikte değiştirmek için “Toplu fiyat”ı kullanın.',
  ]),
  fromGuide('hours', 'saatler', { href: '/panel/ayarlar/saatler', label: 'Çalışma saatlerini aç' }, ['Bayram ve tatil için aynı sayfadaki “Özel günler ve tatiller” bölümüne gün ekleyin.']),
  {
    id: 'bolge',
    group: 'setup',
    title: 'Teslimat bölgesi ve ücreti',
    intro: 'Müşteri adresine teslimat olup olmadığını ve ücreti sipariş vermeden görür.',
    steps: [
      'Teslimat bölgeleri sayfasında “Bölge ekle”ye basın.',
      'Bölgeye ad verin ve mahalleleri yazın. İsterseniz haritada alan çizin ya da şubeden uzaklık (km) girin.',
      'Teslimat ücretini, en az sepet tutarını ve tahmini süreyi girip kaydedin.',
      'Uzak yerlere farklı ücret alıyorsanız ikinci bir bölge ekleyin.',
    ],
    notes: ['Yalnız gel-al çalışıyorsanız Ayarlar › Şube ve sipariş durumu sayfasında “Paket servis”i kapatın; bölge gerekmez.'],
    link: { href: '/panel/ayarlar/bolgeler', label: 'Teslimat bölgelerini aç' },
    roles: OM,
  },
  {
    id: 'odeme',
    group: 'setup',
    title: 'Ödeme yöntemleri',
    intro: 'Ödemeyi müşteriden doğrudan siz alırsınız; para bizim hesabımızdan geçmez. Online kartla ödeme henüz yoktur.',
    steps: ['Ödeme yöntemleri sayfasını açın.', 'Kapıda nakit, kart ve yemek kartından kabul ettiklerinizi açın. Gel-al açıksa kasada ödeme her zaman sunulur.', 'Yemek kartı alıyorsanız hangi markalar olduğunu işaretleyin ve kaydedin.'],
    link: { href: '/panel/ayarlar/odeme', label: 'Ödeme yöntemlerini aç' },
    roles: OM,
  },
  {
    id: 'paylas',
    group: 'setup',
    title: 'QR ve menü bağlantısını paylaşma',
    intro: 'Müşteri QR’ı okutur ya da bağlantıya dokunur; menünüz açılır, siparişini oradan verir.',
    steps: [
      'QR ve paylaşım sayfasını açın, QR’ı indirin ya da afişi ve paket kartını yazdırın.',
      'QR’ı kapıya, kasaya, masalara ve paketlere koyun.',
      'WhatsApp Business › Ayarlar › İşletme araçları › Karşılama mesajı bölümüne sayfadaki hazır metni yapıştırın; size yazan müşteriye menünüz kendiliğinden gider.',
      'Instagram › Profili düzenle › Bağlantılar bölümüne menü bağlantınızı ekleyin.',
    ],
    notes: [SHARE_IYS_WARNING],
    link: { href: '/panel/ayarlar/qr', label: 'QR ve paylaşım sayfasını aç' },
    roles: OM,
  },
  fromGuide('test_order', 'test-siparisi', { href: '/panel/kurulum?adim=test_order', label: 'Test siparişi ver' }),
  fromGuide('approval', 'yayin', { href: '/panel/kurulum?adim=go_live', label: 'Yayın adımını aç' }),
  fromGuide('etbis', 'etbis', { href: '/panel/ayarlar/etbis', label: 'ETBİS rehberini aç' }),
  {
    id: 'personel',
    group: 'setup',
    title: 'Personel ve kurye ekleme',
    intro: 'Herkes kendi hesabıyla girer. Kasiyer siparişleri yönetir, mutfak yalnız hazırlanacakları görür, kurye kendine verilen siparişi görür.',
    steps: [
      'Personel sayfasında “Personel ekle”ye basın, ad ve rol seçin.',
      'Kasiyer ve mutfak için geçici bir parola belirleyip kendisine söyleyin.',
      'Kurye parola kullanmaz: Kuryeler sayfasından giriş bağlantısı oluşturup telefonuna gönderin.',
      'İşten ayrılanı “Devre dışı” yapın; hesabı hemen kapanır.',
    ],
    link: { href: '/panel/ayarlar/personel', label: 'Personel sayfasını aç' },
    roles: OM,
  },
  {
    id: 'parola',
    group: 'account',
    title: 'Parola ve e-posta',
    intro: 'Parolanızı kimseyle paylaşmayın; biz de sizden istemeyiz.',
    steps: [
      'Parolanızı unuttuysanız giriş sayfasında “Parolamı unuttum”a basın; bağlantı kayıtlı e-postanıza gelir.',
      'E-posta gelmediyse istenmeyen (spam) klasörüne bakın.',
      'Personel parolasını işletme sahibi Ayarlar › Personel sayfasındaki “Parola” düğmesiyle yeniler.',
      'Hesabınızı daha iyi korumak için Güvenlik sayfasından iki adımlı doğrulamayı açın.',
    ],
    link: { href: '/panel/ayarlar/guvenlik', label: 'Güvenlik sayfasını aç' },
    roles: ALL,
  },
  {
    id: 'deneme',
    group: 'account',
    title: 'Paket, ödeme ve iptal',
    intro: 'Deneme süresince ücret alınmaz ve kart bilgisi istenmez. Bittiğinde kendiliğinden ücret doğmaz.',
    steps: [
      'Ayarlar › Abonelik sayfasını açın.',
      'Paketinizi ve ödeme dönemini seçin; tutarı ve yenileme kuralını okuyup onaylayın.',
      'Ödeme bilgisini kayıtlı e-postanıza yazılı göndeririz. Paketiniz ödemeniz ulaşınca başlar.',
      'Bırakmak isterseniz aynı sayfada “Aboneliği iptal et”e basın; ödediğiniz dönemin sonuna kadar hizmet sürer.',
    ],
    notes: ['Paket seçmezseniz online sipariş alma durur; panel, sipariş geçmişi ve dışa aktarma açık kalır. Bilgileriniz deneme bitiminden sonra 90 gün saklanır.'],
    link: { href: '/panel/ayarlar/abonelik', label: 'Abonelik sayfasını aç' },
    roles: ['owner'],
  },
  {
    id: 'destek',
    group: 'account',
    title: 'Bize ulaşma',
    intro: 'Burada cevabını bulamadığınız soruyu yazın.',
    steps: [`${SUPPORT_EMAIL} adresine işletme adınızı ve sorununuzu yazın.`, 'Ekranla ilgiliyse ekran görüntüsü ekleyin. Müşterinin adını, telefonunu ve adresini yazmayın; sipariş numarası yeterlidir.'],
    link: { href: `mailto:${SUPPORT_EMAIL}`, label: 'E-posta yaz' },
    roles: ALL,
  },
];

/** Rolün göreceği konular; arama boşlukla ayrılmış her kelimeyi başlıkta ya da metinde arar (Türkçe harf duyarsız). */
export function helpTopicsFor(role: TenantRole | null, query = ''): HelpTopic[] {
  if (!role) return [];
  const words = searchKey(query).split(/\s+/).filter(Boolean);
  return HELP_TOPICS.filter((t) => {
    if (!t.roles.includes(role)) return false;
    if (!words.length) return true;
    const text = searchKey([t.title, t.intro, ...t.steps, ...(t.notes ?? [])].join(' '));
    return words.every((w) => text.includes(w));
  });
}
