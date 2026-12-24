// Kurulum adımlarının "ne, neden, nasıl, nereden" anlatımı (14 §12.8). TEK KAYNAK: karşılama ve hatırlatma e-postaları
// ile panel sihirbazı aynı metni gösterir; işletme e-postada okuduğunu ekranda da bulur.
//
// Kural: fiyat, süre ve kurum adı uydurulmaz. Ekran adları (Kurulum, Menü, "İçe aktar", "Paket servis") panelde
// yazdığı gibidir; ekran değişirse burası da değişir.

import type { OnboardingStepCode } from '../settings/contracts';
import { IMPRINT_FIELD_LABELS as F } from '../settings/imprint';

export type SetupGuideCode = Exclude<OnboardingStepCode, 'go_live'> | 'etbis' | 'email' | 'approval';

export interface SetupGuideSource {
  text: string;
  fields?: readonly string[];
}

export interface SetupGuideStep {
  title: string;
  /** Karşılama e-postasındaki bir iki cümlelik özet */
  summary: string;
  /** Bu ne? */
  what: string;
  /** Neden gerekli? */
  why: string;
  /** Ekranın nasıl açılacağı; yalnız e-postada ilk satırdır (sihirbazda o ekran zaten açıktır) */
  open?: string;
  /** Nasıl yapılır (sırayla) */
  how: readonly string[];
  /** Bilgi nereden bulunur; `fields`: yalnız bu alanlar eksikken gösterilir (adımın `missing` etiketleri) */
  where: readonly SetupGuideSource[];
  /** Panelde yapıldığı yer */
  href: string;
}

export const SETUP_GUIDE: Record<SetupGuideCode, SetupGuideStep> = {
  business_info: {
    title: 'İşletme bilgilerinizi girin',
    summary: 'Unvan ya da ad soyad, vergi numarası, adres, telefon ve meslek odası. Tacirseniz MERSİS numarası da gerekir.',
    what: 'Sipariş sayfanızda satıcı olarak görünen künyeniz: kim olduğunuz ve size nasıl ulaşılacağı.',
    why: 'İnternetten satış yapan işletmenin bu bilgileri göstermesi yasal zorunluluktur. Künye tamamlanmadan sayfanız yayına çıkmaz.',
    open: 'Kurulum sayfasında “İşletme bilgileri” adımını açın.',
    how: [
      'İşletme türünüzü seçin: ticaret siciline kayıtlıysanız “Tacir”, değilseniz “Esnaf ve sanatkâr”.',
      'Alanları belgelerinizde yazdığı gibi doldurup kaydedin.',
      'KEP adresiniz yoksa başvurun; çıkınca bu ekrana yazarsınız. Yayını bekletmez ama yasal olarak zorunludur.',
    ],
    where: [
      { text: 'Vergi levhası: unvan ya da ad soyad, vergi numarası, vergi dairesi, adres.', fields: [F.legalName, F.merchantName, F.tradesmanName, F.taxNo, F.address] },
      { text: 'KEP (kayıtlı elektronik posta) adresi: yetkili bir KEP hizmet sağlayıcısından alınır; çıkması zaman alabilir. Yayını bekletmez.' },
      { text: 'Meslek odası: oda kayıt belgenizde yazar.', fields: [F.professionalChamber] },
      { text: 'MERSİS numarası (yalnız tacir): ticaret sicili belgelerinizde yazar; e-Devlet’te “MERSİS” diye aratarak da bulabilirsiniz.', fields: [F.mersisNo] },
    ],
    href: '/panel/kurulum',
  },
  menu: {
    title: 'Menünüzü ve fiyatlarınızı ekleyin',
    summary: 'Önce kategorileri (ör. Pideler, İçecekler), sonra ürünleri fiyatıyla girin. En az 1 aktif ürün gerekir.',
    what: 'Müşterinin göreceği ürünler ve fiyatlar.',
    why: 'Sipariş sayfanız menünüzden oluşur. Fiyatı siz belirlersiniz; siz onaylamadan hiçbir ürün yayınlanmaz.',
    how: [
      'Menü sayfasında “Kategoriler” sekmesinden bir kategori ekleyin (ör. Pideler).',
      '“Ürün ekle”ye basın: adını, KDV dahil fiyatını ve kategorisini girip kaydedin.',
      'Menünüz kalabalıksa “İçe aktar” ile CSV dosyası yükleyin. Yüklediğiniz liste önce taslak olarak gösterilir, siz onaylayınca menüye girer.',
      'Alkol ve tütün ürünlerini eklemeyin; internetten satılamazlar.',
    ],
    where: [],
    href: '/panel/menu',
  },
  hours: {
    title: 'Çalışma saatlerinizi kontrol edin',
    summary: 'Her gün 10.00–22.00 hazır gelir. Sizin saatleriniz farklıysa düzeltin; kapalı saatte sipariş alınmaz.',
    what: 'Müşterinin hangi gün ve saatte sipariş verebileceği.',
    why: 'Kapalı olduğunuz saatte sipariş düşmesin.',
    open: 'Kurulum sayfasında “Çalışma saatleri” adımını açın.',
    how: [
      'Gün gün açılış ve kapanış saatini yazın, kapalı günleri kapatın.',
      'Gece yarısından sonra kapanıyorsanız kapanış saatini olduğu gibi yazın (ör. 18.00–02.00).',
    ],
    where: [],
    href: '/panel/kurulum',
  },
  zones: {
    title: 'Teslimat ve ödemeyi ayarlayın',
    summary: 'Hangi mahallelere, hangi ücretle ve en az ne kadarlık siparişle gittiğinizi girin; kapıda ödeme yöntemlerini seçin.',
    what: 'Teslimat yaptığınız yerler, teslimat ücreti, en az sepet tutarı ve kapıda kabul ettiğiniz ödemeler.',
    why: 'Müşteri adresine teslimat olup olmadığını ve ücreti sipariş vermeden görür. Ödemeyi doğrudan siz alırsınız; para bizim hesabımızdan geçmez.',
    open: 'Kurulum sayfasında “Teslimat ve ödeme” adımını açın.',
    how: [
      '“Bölge ekle”ye basın: mahalleleri yazın, teslimat ücretini, en az sepet tutarını ve tahmini süreyi girin.',
      'Kapıda nakit, kart ya da yemek kartından hangilerini aldığınızı seçin.',
      'Yalnız gel-al çalışıyorsanız Ayarlar › Şube ve sipariş durumu sayfasında “Paket servis”i kapatın; bölge girmeniz gerekmez.',
    ],
    where: [],
    href: '/panel/kurulum',
  },
  whatsapp: {
    title: 'WhatsApp için ayrıca bir şey yapmanız gerekmez',
    summary: 'Numara bağlamadan başlarsınız. Menü bağlantınızı kendi WhatsApp Business hesabınızdan müşterinize verirsiniz.',
    what: 'Müşterinin menünüze ulaştığı bağlantı ve QR.',
    why: 'Müşteri bağlantıyı açar, siparişini sayfanızdan verir; sipariş panelinize düşer.',
    how: ['Yayına çıkınca Ayarlar › QR ve paylaşım sayfasındaki hazır metinleri kullanın.'],
    where: [],
    href: '/panel/ayarlar/qr',
  },
  test_order: {
    title: 'Test siparişi verin (önerilir)',
    summary: 'Sipariş geldiğinde ne duyacağınızı ve nereye basacağınızı bir kez deneyin. Raporlarınıza girmez.',
    what: 'Menünüzdeki ilk üründen oluşturulan deneme siparişi.',
    why: 'İlk gerçek siparişte sesi ve ekranı tanımış olursunuz.',
    open: 'Kurulum sayfasında “Test siparişi” adımını açın.',
    how: [
      '“Test siparişi oluştur”a basın.',
      'Canlı ekranda “Siparişleri almaya başla”ya dokunun ve sesi duyun.',
      '“Onayla”ya basın.',
    ],
    where: [],
    href: '/panel/kurulum',
  },
  etbis: {
    title: 'ETBİS kaydınızı yapın',
    summary:
      'İnternetten satış yapan işletme, satışa başlamadan önce Ticaret Bakanlığının ETBİS sistemine kaydolur. Kaydı e-Devlet ile siz yaparsınız; formda sorulanlar panelde hazırdır.',
    what: 'Ticaret Bakanlığının Elektronik Ticaret Bilgi Sistemi kaydı.',
    why: 'Satıcı sizsiniz; kaydın sahibi de sizsiniz. Sizin adınıza yapamayız.',
    how: [
      'Panelde Ayarlar › ETBİS kaydı sayfasını açın.',
      'Bilgileri kopyalayıp ETBİS formuna yapıştırın.',
      'Kayıt bitince verilen doğrulama bağlantısını aynı sayfaya ekleyin.',
    ],
    where: [{ text: 'e-Devlet şifreniz.' }],
    href: '/panel/ayarlar/etbis',
  },
  email: {
    title: 'E-postanızı doğrulayın',
    summary: 'Size gönderdiğimiz bağlantıyı açıp e-postanızı doğrulayın.',
    what: 'E-posta adresinin size ait olduğunun doğrulanması.',
    why: 'Parolanızı unutursanız yeni bağlantı bu adrese gelir.',
    how: ['Gelen kutunuzda “Yemek Gelsin” e-postasını bulun; yoksa istenmeyen klasörüne bakın.', 'Düğmeye basın ve açılan sayfada onaylayın.', 'Bulamazsanız Kurulum sayfasından yeniden isteyin.'],
    where: [],
    href: '/panel/kurulum',
  },
  approval: {
    title: 'Kontrol edip yayın onayı verin',
    summary:
      'Menünüzü, fiyatlarınızı ve saatlerinizi son kez kontrol edin, Kurulum sayfasının son adımında onaylayın. Eksik kalmadıysa sayfanız kendiliğinden yayına çıkar; bizim onayımızı beklemezsiniz.',
    what: 'Sayfanızın müşteriye açılması için verdiğiniz tek seferlik onay.',
    why: 'Yarım menü ya da yanlış fiyat müşteriye görünmesin diye son söz sizindir.',
    open: 'Kurulum sayfasında “Yayın onayı” adımını açın.',
    how: [
      'Menünüzü, fiyatlarınızı, saatlerinizi ve teslimat ücretinizi bir kez daha okuyun.',
      'Kontrol ettiğinizi işaretleyip “Yayın onayı ver”e basın.',
      'Zorunlu adımlarda eksik kalmadıysa sayfanız kendiliğinden yayına çıkar ve size haber veririz.',
    ],
    where: [],
    href: '/panel/kurulum',
  },
};

/** Adımın yapılışı, ekranın nasıl açılacağıyla birlikte (e-postalar). */
export function guideHow(code: SetupGuideCode): string[] {
  const g = SETUP_GUIDE[code];
  return g.open ? [g.open, ...g.how] : [...g.how];
}

/** Adımın "nereden bulurum" satırları; eksik alanlar biliniyorsa yalnız onların kaynağı. */
export function guideSources(code: SetupGuideCode, missing: readonly string[] = []): string[] {
  return SETUP_GUIDE[code].where.filter((w) => !missing.length || !w.fields || w.fields.some((f) => missing.includes(f))).map((w) => w.text);
}

/** Karşılama e-postasındaki adım sırası (parola adımından sonra). WhatsApp'ta yapılacak iş olmadığı için yoktur. */
export const WELCOME_STEPS: readonly SetupGuideCode[] = ['business_info', 'menu', 'hours', 'zones', 'test_order', 'etbis', 'approval'];

/** Kuruluma oturmadan önce hazır bulundurulacaklar. */
export const SETUP_CHECKLIST: readonly string[] = [
  'Vergi levhanız',
  'KEP adresiniz (yoksa bugün başvurun; yayını bekletmez)',
  'Oda kayıt belgeniz',
  'Tacirseniz MERSİS numaranız',
  'Güncel menünüz ve fiyatlarınız',
  'Teslimat yaptığınız mahalleler ve teslimat ücretiniz',
];
