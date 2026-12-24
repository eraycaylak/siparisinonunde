// Kurulum ve yayın e-postaları (14 §12.8). Adım metinleri packages/core/src/onboarding/guide.ts'tedir (panelle ortak).

import { SETUP_GUIDE, guideHow, guideSources, type SetupGuideCode } from '@siparis/core/onboarding/guide';
import { SHARE_IYS_WARNING, shareTexts } from '@siparis/core/share-guide';
import type { EmailContent, EmailStep } from './layout';
import { dateTR, forBusiness, greeting, panelUrl } from './common';

export interface SetupReminderData {
  baseUrl: string;
  name: string | null;
  business: string | null;
  /** Kalan işler, yapılacağı sırayla; `missing`: o adımda eksik alanlar */
  remaining: readonly { code: SetupGuideCode; missing: readonly string[] }[];
  trialEndsAt: Date | null;
  /** KEP adresi girilmedi: yayını bekletmez, ama hatırlatılır (00 §9 "İşletme künyesi") */
  kepMissing?: boolean;
}

export function setupReminderEmail(d: SetupReminderData): EmailContent {
  const n = d.remaining.length;
  const onlyApproval = n === 1 && d.remaining[0]!.code === 'approval';
  const setup = panelUrl(d.baseUrl, '/panel/kurulum');
  const steps = d.remaining.map(({ code, missing }): EmailStep => {
    const g = SETUP_GUIDE[code];
    const sources = guideSources(code, missing);
    return {
      title: g.title,
      body: [
        ...(missing.length ? [[{ b: 'Eksik: ' }, missing.join(', ')]] : []),
        { list: guideHow(code) },
        ...(sources.length ? [{ b: 'Nereden bulurum?' }, { list: sources }] : []),
      ],
    };
  });
  return {
    subject: `Kurulumda kalan ${n} adım`,
    preheader: onlyApproval ? 'Yalnız yayın onayınız kaldı.' : 'Neyin kaldığını ve nasıl yapacağınızı yazdık.',
    heading: onlyApproval ? 'Yalnız yayın onayınız kaldı' : `Yayına ${n} adım kaldı`,
    blocks: [
      greeting(
        d.name,
        onlyApproval
          ? `${forBusiness(d.business)} zorunlu bilgiler tamam. Siz onaylayınca sipariş sayfanız kendiliğinden yayına çıkar.`
          : `${forBusiness(d.business)} sipariş sayfanız henüz yayında değil. Kalan ${n === 1 ? 'adım' : 'adımlar'} ve nasıl yapılacağı aşağıda.`,
      ),
      { kind: 'button', label: 'Kuruluma devam et', href: setup },
      { kind: 'steps', items: steps },
      ...(d.trialEndsAt ? [{ kind: 'p' as const, text: `Deneme süreniz ${dateTR(d.trialEndsAt)} günü biter.` }] : []),
      ...(d.kepMissing
        ? [
            {
              kind: 'note' as const,
              tone: 'warn' as const,
              text: [
                { b: 'KEP adresiniz eksik. ' },
                'Sayfanızın yayına çıkmasını bekletmez. KEP (kayıtlı elektronik posta) yasal olarak zorunludur ve bu yükümlülük size aittir: yetkili bir KEP sağlayıcısından alıp Ayarlar › İşletme bilgileri sayfasına yazın.',
              ],
            },
          ]
        : []),
      { kind: 'note', tone: 'info', text: 'Bizim onayımızı beklemezsiniz: eksik kalmayınca sayfanız kendiliğinden yayına çıkar.' },
    ],
  };
}

export interface StorePublishedData {
  baseUrl: string;
  name: string | null;
  business: string | null;
  storeUrl: string;
  /** QR kısa bağlantısı (…/q/<KOD>); dükkan kodu yoksa null */
  qrUrl: string | null;
  autoCancelMinutes: number;
  trialEndsAt: Date | null;
}

export function storePublishedEmail(d: StorePublishedData): EmailContent {
  const share = shareTexts(d.business ?? '', d.qrUrl ?? d.storeUrl);
  const url = (path: string) => panelUrl(d.baseUrl, path);
  return {
    subject: 'Sipariş sayfanız yayında',
    preheader: 'Menü bağlantınız, QR’ınız ve ilk siparişte yapacaklarınız.',
    heading: 'Sipariş sayfanız yayında',
    blocks: [
      greeting(
        d.name,
        `${forBusiness(d.business)} sipariş sayfanız açıldı. Müşteriniz menünüzden sipariş verir, sipariş panelinize düşer, ödemeyi teslimatta ya da kasada doğrudan siz alırsınız.`,
      ),
      {
        kind: 'facts',
        rows: [
          { label: 'Menü bağlantınız', value: { a: d.storeUrl, href: d.storeUrl } },
          ...(d.qrUrl ? [{ label: 'QR’ınızın açtığı kısa bağlantı', value: { a: d.qrUrl, href: d.qrUrl } }] : []),
        ],
      },
      { kind: 'button', label: 'Paneli aç', href: url('/panel') },
      { kind: 'h', text: 'Sipariş gelince ne yapacaksınız?' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Paneli açık tutun',
            body: ['Sipariş alacağınız bilgisayar, tablet ya da telefonda Canlı ekranı açın. “Siparişleri almaya başla”ya dokunun ve cihazın sesini açın.'],
          },
          {
            title: 'Sesi duyunca siparişi onaylayın',
            body: [`Siparişi okuyup “Onayla”ya basın. ${d.autoCancelMinutes} dakika içinde onaylanmayan sipariş kendiliğinden iptal olur ve müşteriye bilgi verilir.`],
          },
          { title: 'Durumu ilerletin', body: ['Sipariş hazır olunca, yola çıkınca ve teslim edilince ilgili düğmeye basın. Müşteri siparişini takip sayfasından izler.'] },
          {
            title: 'Bir test siparişi verin',
            body: [['Henüz denemediyseniz ', { a: 'Kurulum', href: url('/panel/kurulum') }, ' sayfasından oluşturun; sesi ve ekranı görürsünüz, raporlarınıza girmez.']],
          },
        ],
      },
      { kind: 'h', text: 'Menünüzü müşterinize ulaştırın' },
      {
        kind: 'steps',
        items: [
          {
            title: 'QR, afiş ve paket kartı',
            body: [['Panelde ', { a: 'Ayarlar › QR ve paylaşım', href: url('/panel/ayarlar/qr') }, ' sayfasından indirip yazdırın. Kapıya, kasaya, masalara ve paketlere koyun.']],
          },
          {
            title: 'WhatsApp Business karşılama mesajı',
            body: ['WhatsApp Business › Ayarlar › İşletme araçları › Karşılama mesajı. Şu metni yapıştırın; size ilk kez yazan müşteriye kendiliğinden gider:'],
            copy: share.welcome,
          },
          {
            title: 'WhatsApp Business hızlı yanıt',
            body: [`WhatsApp Business › İşletme araçları › Hızlı yanıtlar. Kısayola /${share.quickReplyShortcut} yazıp şu metni ekleyin; müşteri menü sorunca tek dokunuşla gönderirsiniz:`],
            copy: share.quickReply,
          },
          { title: 'Instagram profiliniz', body: ['Instagram › Profili düzenle › Bağlantılar bölümüne ekleyin:'], copy: share.instagramBio },
        ],
      },
      { kind: 'note', tone: 'warn', text: SHARE_IYS_WARNING },
      { kind: 'h', text: 'ETBİS kaydınız' },
      {
        kind: 'p',
        text: [
          'Yapmadıysanız şimdi yapın: internetten satış yapan işletme Ticaret Bakanlığının ETBİS sistemine kaydolur. Kaydı siz yaparsınız; formda sorulanlar ',
          { a: 'Ayarlar › ETBİS kaydı', href: url('/panel/ayarlar/etbis') },
          ' sayfasında hazırdır.',
        ],
      },
      ...(d.trialEndsAt ? [{ kind: 'p' as const, muted: true, text: `Deneme süreniz ${dateTR(d.trialEndsAt)} günü biter. Bitmeden önce size yazarız.` }] : []),
    ],
  };
}
