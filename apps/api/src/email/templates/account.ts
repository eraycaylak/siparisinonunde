// Hesap e-postaları (14 §12.8): karşılama, e-posta doğrulama, parola sıfırlama, parola değişti bildirimi.
// Parola DÜZ METİN YAZILMAZ; e-postada yalnız tek kullanımlık, süreli bağlantı vardır.

import type { AccountTokenPurpose } from '@siparis/core';
import { SETUP_CHECKLIST, SETUP_GUIDE, WELCOME_STEPS } from '@siparis/core/onboarding/guide';
import type { EmailContent, EmailStep, Rich } from './layout';
import { dateTR, dateTimeTR, forBusiness, greeting, panelUrl } from './common';

export interface TemplateLink {
  url: string;
  mode: AccountTokenPurpose;
  expiresAt: Date;
}

const LINK_LABEL: Record<AccountTokenPurpose, string> = {
  set_password: 'Parolanızı belirleyin',
  verify_email: 'E-postamı doğrula',
  reset_password: 'Yeni parolanızı belirleyin',
};

export interface AccountTemplateData {
  baseUrl: string;
  /** Alıcının adı; gösterilemiyorsa null (email/text.ts displayName) */
  name: string | null;
  email: string;
  link: TemplateLink;
}

export interface WelcomeData extends AccountTemplateData {
  business: string | null;
  trialEndsAt: Date | null;
  now: Date;
}

const linkValidity = (link: TemplateLink): string => `Bağlantının son kullanma zamanı: ${dateTimeTR(link.expiresAt)}. Yalnız bir kez kullanılır.`;

export function welcomeEmail(d: WelcomeData): EmailContent {
  const needsPassword = d.link.mode === 'set_password';
  const login = panelUrl(d.baseUrl, '/panel/giris');
  const setup = panelUrl(d.baseUrl, '/panel/kurulum');
  const first: EmailStep = needsPassword
    ? { title: 'Parolanızı belirleyin', body: ['Yukarıdaki düğmeye basın, açılan sayfada en az 8 karakterlik bir parola yazın. Panel açılır.'] }
    : { title: 'E-postanızı doğrulayın', body: ['Yukarıdaki düğmeye basın, açılan sayfada onaylayın. Parolanızı unutursanız yeni bağlantı bu adrese gelir.'] };
  const steps: EmailStep[] = [
    first,
    ...WELCOME_STEPS.map((code): EmailStep => ({ title: SETUP_GUIDE[code].title, body: [SETUP_GUIDE[code].summary] })),
  ];
  const trial: Rich | null = !d.trialEndsAt
    ? null
    : d.trialEndsAt > d.now
      ? `${dateTR(d.trialEndsAt)} gününe kadar ücretsiz. Kart bilgisi istemeyiz, kendiliğinden ücret almayız.`
      : `${dateTR(d.trialEndsAt)} günü bitti.`;
  return {
    subject: needsPassword ? 'Yemek Gelsin hesabınız açıldı: parolanızı belirleyin' : 'Yemek Gelsin hesabınız açıldı: kurulum adımlarınız',
    preheader: needsPassword ? 'Parolanızı belirleyin, adım adım kurulumu tamamlayın.' : 'E-postanızı doğrulayın, adım adım kurulumu tamamlayın.',
    heading: 'Hoş geldiniz, hesabınız açıldı',
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} Yemek Gelsin hesabınız hazır. ${needsPassword ? 'Başlamak için parolanızı belirleyin.' : 'Parolanızı belirlediniz; şimdi e-postanızı doğrulayın.'}`),
      { kind: 'button', label: LINK_LABEL[d.link.mode], href: d.link.url },
      {
        kind: 'p',
        muted: true,
        text: `${linkValidity(d.link)} Süresi geçerse ${needsPassword ? 'giriş sayfasındaki “Parolamı unuttum” ile' : 'Kurulum sayfasından'} yenisini isteyin.`,
      },
      { kind: 'h', text: 'Giriş bilgileriniz' },
      {
        kind: 'facts',
        rows: [
          { label: 'Giriş adresi', value: { a: login, href: login } },
          { label: 'Kullanıcı adınız', value: { b: d.email } },
          {
            label: 'Parolanız',
            value: needsPassword
              ? 'Yukarıdaki düğmeyle kendiniz belirlersiniz. Parolanızı e-postayla göndermeyiz ve sizden istemeyiz.'
              : 'Kayıtta kendi belirlediğiniz parola. Parolanızı e-postayla göndermeyiz ve sizden istemeyiz.',
          },
          ...(trial ? [{ label: 'Deneme süreniz', value: trial }] : []),
        ],
      },
      { kind: 'h', text: 'Sipariş almaya kadar yapacaklarınız' },
      {
        kind: 'p',
        text: ['Hepsi panelde, ', { a: 'Kurulum', href: setup }, ' sayfasındadır. İstediğiniz sırayla yapabilir, yarım bırakıp sonra devam edebilirsiniz.'],
      },
      { kind: 'steps', items: steps },
      { kind: 'h', text: 'Başlamadan yanınıza alın' },
      { kind: 'list', items: SETUP_CHECKLIST },
      {
        kind: 'note',
        tone: 'info',
        text: 'Yayına çıktığınızda menü bağlantınızı, QR’ınızı ve ilk siparişi nasıl karşılayacağınızı anlatan ikinci bir e-posta göndeririz.',
      },
      // Adres henüz doğrulanmadı: başkası yanlış ya da bile bile bu adresi yazmış olabilir
      { kind: 'note', tone: 'warn', text: 'Bu hesabı siz açmadıysanız düğmeye basmayın, e-postayı silin.' },
    ],
  };
}

/** Platform yöneticisi: parolası e-postayla sıfırlanamaz, bu adres kritik uyarıları alır (18 §5). */
export function verifyAdminEmail(d: AccountTemplateData): EmailContent {
  return {
    subject: 'E-posta adresinizi doğrulayın',
    preheader: 'Kritik uyarılar doğruladığınız adrese gelir.',
    heading: 'E-posta adresinizi doğrulayın',
    blocks: [
      greeting(d.name, 'bu adresin size ait olduğunu doğrulayın. Site ya da yedek arızası gibi kritik uyarılar bu adrese gelir.'),
      { kind: 'button', label: LINK_LABEL.verify_email, href: d.link.url },
      { kind: 'p', muted: true, text: linkValidity(d.link) },
      { kind: 'note', tone: 'info', text: 'Bu isteği siz yapmadıysanız e-postayı yok sayın; hiçbir şey değişmez.' },
    ],
  };
}

export function verifyEmail(d: AccountTemplateData): EmailContent {
  const setPassword = d.link.mode === 'set_password';
  return {
    subject: 'E-posta adresinizi doğrulayın',
    preheader: 'Tek dokunuşla doğrulayın; parolanızı unutursanız bu adresi kullanırız.',
    heading: 'E-posta adresinizi doğrulayın',
    blocks: [
      greeting(
        d.name,
        setPassword
          ? 'aşağıdaki düğmeyle parolanızı belirleyin. E-posta adresiniz de böylece doğrulanmış olur.'
          : 'bu adresin size ait olduğunu doğrulayın. Parolanızı unutursanız yeni bağlantıyı buraya göndeririz.',
      ),
      { kind: 'button', label: LINK_LABEL[d.link.mode], href: d.link.url },
      { kind: 'p', muted: true, text: linkValidity(d.link) },
      { kind: 'p', text: ['Kurulumda kaldığınız yerden devam etmek için: ', { a: panelUrl(d.baseUrl, '/panel/kurulum'), href: panelUrl(d.baseUrl, '/panel/kurulum') }] },
      { kind: 'note', tone: 'info', text: 'Bu isteği siz yapmadıysanız e-postayı yok sayın; hiçbir şey değişmez.' },
    ],
  };
}

export function passwordResetEmail(d: AccountTemplateData): EmailContent {
  return {
    subject: 'Parola sıfırlama bağlantınız',
    preheader: 'Bağlantı 60 dakika geçerlidir.',
    heading: 'Yeni parolanızı belirleyin',
    blocks: [
      greeting(d.name, 'panel parolanız için sıfırlama isteği aldık. Aşağıdaki düğmeyle yeni parolanızı belirleyin.'),
      { kind: 'button', label: LINK_LABEL.reset_password, href: d.link.url },
      { kind: 'p', muted: true, text: `Bağlantı 60 dakika geçerlidir. Son kullanma zamanı: ${dateTimeTR(d.link.expiresAt)}. Yalnız bir kez kullanılır; yenisini isterseniz bu bağlantı çalışmaz.` },
      {
        kind: 'steps',
        items: [
          { title: 'Düğmeye basın', body: ['Açılan sayfada en az 8 karakterlik yeni parolanızı yazın.'] },
          { title: 'Diğer cihazlarda yeniden girin', body: ['Parola değişince bu hesapla açılmış bütün oturumlar kapanır. Kasadaki tablet bu hesapla açıksa orada da yeni parolayla girin.'] },
        ],
      },
      { kind: 'note', tone: 'info', text: 'Bu isteği siz yapmadıysanız e-postayı yok sayın. Parolanız değişmedi; bağlantıyı kimseyle paylaşmayın.' },
    ],
  };
}

export interface PasswordChangedData {
  baseUrl: string;
  name: string | null;
  supportEmail: string;
  changedAt: Date;
  via: 'reset' | 'panel' | 'support';
  sessionsClosed: boolean;
}

export function passwordChangedEmail(d: PasswordChangedData): EmailContent {
  const how = {
    reset: 'E-postanıza gelen sıfırlama bağlantısıyla',
    panel: 'İşletme panelindeki Personel sayfasından',
    support: 'Destek ekibimiz tarafından, isteğiniz üzerine',
  }[d.via];
  return {
    subject: 'Parolanız değiştirildi',
    preheader: 'Siz yaptıysanız bir şey yapmanız gerekmez.',
    heading: 'Parolanız değiştirildi',
    blocks: [
      greeting(d.name, 'Yemek Gelsin panel parolanız değiştirildi. Siz yaptıysanız bir şey yapmanız gerekmez.'),
      {
        kind: 'facts',
        rows: [
          { label: 'Ne zaman', value: dateTimeTR(d.changedAt) },
          { label: 'Nasıl', value: how },
          {
            label: 'Oturumlar',
            value: d.sessionsClosed ? 'Bu hesapla açılmış bütün oturumlar kapatıldı. Yeni parolayla yeniden girin.' : 'Açık oturumlarınız kapatılmadı.',
          },
        ],
      },
      { kind: 'note', tone: 'warn', text: `Siz değiştirmediyseniz hemen aşağıdaki düğmeyle parolanızı sıfırlayın ve ${d.supportEmail} adresine yazın.` },
      { kind: 'button', label: 'Parolamı sıfırla', href: panelUrl(d.baseUrl, '/panel/parolami-unuttum') },
    ],
  };
}
