// Deneme süresi e-postaları (14 §12.8; 00 §8, §9). Abonelik tahsilatı bugün nasılsa öyle anlatılır: panelden ödeme YOKTUR,
// paket seçimi kayıtlı e-postadan `destek@`e yazılarak yapılır, ücret onaydan önce yazılı bildirilir. İndirim,
// kampanya ve "otomatik ödeme" yazılmaz.

import { DEFAULT_CALCULATOR_CONFIG, formatTLShort } from '@siparis/core';
import type { EmailBlock, EmailContent } from './layout';
import { dateTR, forBusiness, greeting, shortDateTR } from './common';

export interface TrialEmailData {
  name: string | null;
  business: string | null;
  supportEmail: string;
  trialEndsAt: Date;
  /** Online siparişin duracağı an (services/admin/trial.ts `trialStopsAt`) */
  stopsAt: Date;
  /** Sayfa hiç yayına çıkmadıysa "sipariş durur" denmez */
  published: boolean;
}

const { planPricesKurus, vatRate } = DEFAULT_CALCULATOR_CONFIG;
/** Bölünmez boşluk: dar ekranda tutar ile "TL" ayrı satıra düşmesin */
const tl = (kurus: number): string => formatTLShort(kurus).replace(' ', '\u00a0');
const price = (kurus: number): string => `Aylık ${tl(kurus)} + KDV (KDV dahil ${tl(Math.round(kurus * (1 + vatRate)))})`;

function planBlocks(d: TrialEmailData): EmailBlock[] {
  const subject = encodeURIComponent('Paket seçimi');
  return [
    { kind: 'h', text: 'Paketler' },
    {
      kind: 'facts',
      rows: [
        { label: 'Esnaf (tek şube, 2 kullanıcı, en fazla 3 teslimat bölgesi)', value: price(planPricesKurus.esnaf) },
        { label: 'Pro (tek şube, kurye ekranı, sınırsız kullanıcı ve bölge)', value: price(planPricesKurus.pro) },
      ],
    },
    { kind: 'h', text: 'Nasıl devam ederim?' },
    {
      kind: 'steps',
      items: [
        { title: 'Bize yazın', body: ['Kayıtlı e-postanızdan (bu adresten) hangi paketi istediğinizi yazın. Aşağıdaki düğme e-postayı hazır açar.'] },
        { title: 'Koşulları yazılı alın', body: ['Ücreti, dönemi ve ödeme yöntemini size yazılı bildiririz. Siz onaylamadan ücret doğmaz.'] },
        { title: 'Kullanmaya devam edin', body: ['Paketiniz açılınca menünüz, ayarlarınız ve sipariş geçmişiniz olduğu gibi kalır.'] },
      ],
    },
    { kind: 'button', label: 'Paket için e-posta yaz', href: `mailto:${d.supportEmail}?subject=${subject}`, shown: d.supportEmail },
    { kind: 'p', muted: true, text: 'Panelde ödeme ekranı yoktur ve sizden kart bilgisi istemeyiz. Devam etmek istemiyorsanız bir şey yapmanız gerekmez.' },
  ];
}

export function trialEndingEmail(d: TrialEmailData): EmailContent {
  return {
    subject: `Deneme süreniz ${shortDateTR(d.trialEndsAt)} günü bitiyor`,
    preheader: 'Ne olacağını ve nasıl devam edeceğinizi yazdık.',
    heading: `Deneme süreniz ${shortDateTR(d.trialEndsAt)} günü bitiyor`,
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} deneme süresi ${dateTR(d.trialEndsAt)} günü doluyor.`),
      {
        kind: 'list',
        items: [
          d.published
            ? `Paket seçmezseniz online sipariş alma ${dateTR(d.stopsAt)} günü durur. O güne kadar sipariş almaya devam edersiniz.`
            : `Sipariş sayfanız henüz yayında değil. Paket seçmezseniz ${dateTR(d.stopsAt)} gününden itibaren yayına alınamaz.`,
          'Panele girmeye devam edersiniz: menünüz, sipariş geçmişiniz ve dışa aktarma açık kalır.',
          'Bilgileriniz 90 gün saklanır. Bu sürede paket seçerseniz her şey olduğu gibi geri açılır.',
        ],
      },
      ...planBlocks(d),
    ],
  };
}

export function trialEndedEmail(d: TrialEmailData): EmailContent {
  return {
    subject: d.published ? `Deneme süreniz bitti: online sipariş ${shortDateTR(d.stopsAt)} günü durur` : 'Deneme süreniz bitti',
    preheader: 'Devam etmek için paket seçmeniz gerekir.',
    heading: 'Deneme süreniz bitti',
    blocks: [
      greeting(
        d.name,
        `${forBusiness(d.business)} deneme süresi ${dateTR(d.trialEndsAt)} günü doldu. ${
          d.published ? 'Şu an sipariş almaya devam ediyorsunuz.' : 'Sipariş sayfanız henüz yayında değil.'
        }`,
      ),
      {
        kind: 'note',
        tone: 'warn',
        text: d.published
          ? [{ b: `${dateTR(d.stopsAt)} günü online sipariş alma durur.` }, ' Kesintisiz devam etmek için bu tarihten önce paket seçin.']
          : [{ b: `${dateTR(d.stopsAt)} gününden itibaren sayfanız yayına alınamaz.` }, ' Devam etmek için bu tarihten önce paket seçin.'],
      },
      ...planBlocks(d),
    ],
  };
}

export function trialPausedEmail(d: TrialEmailData): EmailContent {
  return {
    subject: 'Online sipariş alma durdu',
    preheader: 'Deneme süreniz bitti; bilgileriniz duruyor.',
    heading: 'Online sipariş alma durdu',
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} deneme süresi ${dateTR(d.trialEndsAt)} günü bitti ve paket seçilmedi.`),
      {
        kind: 'list',
        items: [
          [{ b: 'Duran: ' }, d.published ? 'online sipariş. Sayfanızı açan müşteri menünüzü görür, sipariş veremez ve sizi araması istenir.' : 'yayına çıkma. Sayfanız paket seçilene kadar açılamaz.'],
          [{ b: 'Kapalı: ' }, 'menü ve ayar değişikliği, telefon siparişi kaydı.'],
          [{ b: 'Açık: ' }, 'panele giriş, sipariş geçmişi, raporlar ve dışa aktarma.'],
          [{ b: 'Bilgileriniz: ' }, '90 gün saklanır. Bu sürede paket seçerseniz her şey olduğu gibi geri açılır.'],
        ],
      },
      ...planBlocks(d),
    ],
  };
}
