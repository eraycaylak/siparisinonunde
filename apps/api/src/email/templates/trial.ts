// Deneme süresi e-postaları (14 §12.8; 00 §8, §9). Paket panelden seçilir (Ayarlar > Abonelik); ödeme elle alınır, kart
// bilgisi istenmez. İndirim, kampanya ve "otomatik ödeme" yazılmaz.

import { PLAN_LIMITS, formatTLShort, planPrice, type SelectablePlan } from '@siparis/core';
import type { EmailBlock, EmailContent } from './layout';
import { dateTR, forBusiness, greeting, panelUrl, shortDateTR } from './common';
import { SUBSCRIPTION_PATH } from './subscription';

export interface TrialEmailData {
  baseUrl: string;
  name: string | null;
  business: string | null;
  supportEmail: string;
  trialEndsAt: Date;
  /** Online siparişin duracağı an (services/admin/trial.ts `trialStopsAt`) */
  stopsAt: Date;
  /** Sayfa hiç yayına çıkmadıysa "sipariş durur" denmez */
  published: boolean;
}

/** Bölünmez boşluk: dar ekranda tutar ile "TL" ayrı satıra düşmesin */
const tl = (kurus: number): string => formatTLShort(kurus).replace(' ', '\u00a0');
const price = (plan: SelectablePlan): string => {
  const p = planPrice(plan, 'monthly');
  return `Aylık ${tl(p.netKurus)} + KDV (KDV dahil ${tl(p.grossKurus)})`;
};

function planBlocks(d: TrialEmailData): EmailBlock[] {
  const { maxUsers, maxZones } = PLAN_LIMITS.esnaf;
  return [
    { kind: 'h', text: 'Paketler' },
    {
      kind: 'facts',
      rows: [
        { label: `Esnaf (tek şube, ${maxUsers} kullanıcı, en fazla ${maxZones} teslimat bölgesi)`, value: price('esnaf') },
        { label: 'Pro (tek şube, kurye ekranı, sınırsız kullanıcı ve bölge)', value: price('pro') },
      ],
    },
    { kind: 'h', text: 'Nasıl devam ederim?' },
    {
      kind: 'steps',
      items: [
        { title: 'Paketinizi panelden seçin', body: ['Panelde Ayarlar › Abonelik sayfasını açın, ücreti ve yenileme kuralını okuyup onaylayın. Siz onaylamadan ücret doğmaz.'] },
        { title: 'Ödeme bilgisini alın', body: ['Ödeme bilgilerini size bu adresten yazılı göndeririz. Kart bilgisi istemeyiz.'] },
        { title: 'Kullanmaya devam edin', body: ['Ödemeniz ulaşınca paketiniz başlar; menünüz, ayarlarınız ve sipariş geçmişiniz olduğu gibi kalır.'] },
      ],
    },
    { kind: 'button', label: 'Paket seç', href: panelUrl(d.baseUrl, SUBSCRIPTION_PATH) },
    { kind: 'p', muted: true, text: [`Sorunuz varsa ${d.supportEmail} adresine yazın. Devam etmek istemiyorsanız bir şey yapmanız gerekmez.`] },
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
          'Bilgileriniz deneme bitişinden sonra 90 gün saklanır. Bu sürede paket seçerseniz her şey olduğu gibi geri açılır; seçmezseniz silinir.',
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
          [{ b: 'Bilgileriniz: ' }, 'deneme bitişinden sonra 90 gün saklanır. Bu sürede paket seçerseniz her şey olduğu gibi geri açılır; seçmezseniz silinir. Silmeden önce size yine yazarız.'],
        ],
      },
      ...planBlocks(d),
    ],
  };
}
