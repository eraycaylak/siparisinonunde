// Abonelik e-postaları (14 §12.8; 00 §9; 08 §6, §7.5): paket talebi, ödeme, gecikme, iptal, veri silme ve yasal değişiklik.
// Tahsilat elledir ve kart bilgisi istenmez; ödeme bilgisi (IBAN) koda yazılmaz, işletmeye ayrıca yazılı bildirilir.
// İndirim ve kampanya yazılmaz.

import { BILLING_PERIOD_LABELS, formatTLShort, type BillingPeriod } from '@siparis/core';
import type { EmailBlock, EmailContent } from './layout';
import { dateTR, forBusiness, greeting, panelUrl, shortDateTR } from './common';

export const SUBSCRIPTION_PATH = '/panel/ayarlar/abonelik';

interface Common {
  baseUrl: string;
  name: string | null;
  business: string | null;
  supportEmail: string;
}

/** Bölünmez boşluk: dar ekranda tutar ile "TL" ayrı satıra düşmesin */
const tl = (kurus: number): string => formatTLShort(kurus).replace(' ', '\u00a0');
const openPanel = (d: Common, label = 'Abonelik sayfasını aç'): EmailBlock => ({ kind: 'button', label, href: panelUrl(d.baseUrl, SUBSCRIPTION_PATH) });

export interface PlanRequestEmailData extends Common {
  planName: string;
  period: BillingPeriod;
  netKurus: number;
  vatKurus: number;
  grossKurus: number;
  renewalRule: string;
  /** Bekleyen iptal bu seçimle geri alındı */
  cancelUndone: boolean;
}

export function planRequestEmail(d: PlanRequestEmailData): EmailContent {
  return {
    subject: `Paket talebinizi aldık: ${d.planName}`,
    preheader: 'Seçtiğiniz paket, tutar ve yenileme kuralı.',
    heading: 'Paket talebinizi aldık',
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} paket seçiminiz bize ulaştı. Ödeme bilgilerini size bu adresten yazılı göndeririz.`),
      {
        kind: 'facts',
        rows: [
          { label: 'Paket', value: `${d.planName}, ${BILLING_PERIOD_LABELS[d.period].toLocaleLowerCase('tr-TR')}` },
          { label: 'Ücret', value: `${tl(d.netKurus)} + ${tl(d.vatKurus)} KDV` },
          { label: 'Ödenecek', value: [{ b: tl(d.grossKurus) }] },
        ],
      },
      ...(d.cancelUndone ? [{ kind: 'p' as const, text: 'Yeniden paket seçtiğiniz için iptal talebiniz geri alındı.' }] : []),
      { kind: 'h', text: 'Yenileme ve iptal' },
      { kind: 'p', text: d.renewalRule },
      { kind: 'note', tone: 'info', text: 'Paketiniz ödemeniz elimize ulaşınca başlar. Kart bilgisi istemeyiz; vazgeçerseniz talebi panelden geri çekebilirsiniz.' },
      openPanel(d),
    ],
  };
}

export interface PaymentReceivedEmailData extends Common {
  planName: string;
  amountKurus: number;
  periodEnd: Date;
  invoiceNo: string | null;
}

export function paymentReceivedEmail(d: PaymentReceivedEmailData): EmailContent {
  return {
    subject: 'Ödemeniz alındı',
    preheader: `Aboneliğiniz ${shortDateTR(d.periodEnd)} gününe kadar açık.`,
    heading: 'Ödemeniz alındı',
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} abonelik ödemenizi kaydettik. Teşekkür ederiz.`),
      {
        kind: 'facts',
        rows: [
          { label: 'Paket', value: d.planName },
          { label: 'Tutar', value: tl(d.amountKurus) },
          { label: 'Ödenmiş dönem', value: `${dateTR(d.periodEnd)} gününe kadar` },
          ...(d.invoiceNo ? [{ label: 'Fatura no', value: d.invoiceNo }] : []),
        ],
      },
      openPanel(d),
    ],
  };
}

export type OverdueStage = 'past_due' | 'read_only' | 'suspended';

export interface PaymentOverdueEmailData extends Common {
  stage: OverdueStage;
  periodEnd: Date;
  /** Online siparişin duracağı gün */
  readOnlyAt: Date;
  /** Hesabın askıya alınacağı gün */
  suspendAt: Date;
  deletionAt: Date | null;
}

export function paymentOverdueEmail(d: PaymentOverdueEmailData): EmailContent {
  const pay: EmailBlock = {
    kind: 'p',
    text: ['Ödemenizi yaptıysanız ya da ödeme bilgisi gerekiyorsa ', { a: d.supportEmail, href: `mailto:${d.supportEmail}?subject=Abonelik` }, ' adresine yazın; kaydedince hizmet hemen açılır.'],
  };
  const ended = `${forBusiness(d.business)} ödenmiş abonelik dönemi ${dateTR(d.periodEnd)} günü bitti ve yeni dönemin ödemesi bize ulaşmadı.`;
  if (d.stage === 'past_due') {
    return {
      subject: `Abonelik ödemeniz gecikti: online sipariş ${shortDateTR(d.readOnlyAt)} günü durur`,
      preheader: 'Şu an sipariş almaya devam ediyorsunuz.',
      heading: 'Abonelik ödemeniz gecikti',
      blocks: [
        greeting(d.name, ended),
        { kind: 'note', tone: 'warn', text: [{ b: `${dateTR(d.readOnlyAt)} günü online sipariş alma durur.` }, ' O güne kadar sipariş almaya devam edersiniz.'] },
        pay,
        openPanel(d),
      ],
    };
  }
  const suspended = d.stage === 'suspended';
  return {
    subject: suspended ? 'Hesabınız askıya alındı' : 'Online sipariş alma durdu',
    preheader: 'Bilgileriniz duruyor; ödeme alınınca hemen açılır.',
    heading: suspended ? 'Hesabınız askıya alındı' : 'Online sipariş alma durdu',
    blocks: [
      greeting(d.name, ended),
      {
        kind: 'list',
        items: [
          [{ b: 'Duran: ' }, 'online sipariş ve telefon siparişi kaydı. Sayfanızı açan müşteri menünüzü görür, sizi araması istenir.'],
          [{ b: 'Açık: ' }, 'panele giriş, sipariş geçmişi, raporlar ve dışa aktarma.'],
          suspended
            ? [{ b: 'Bilgileriniz: ' }, d.deletionAt ? `${dateTR(d.deletionAt)} gününe kadar saklanır, sonra silinir.` : 'saklanır.']
            : [{ b: 'Askı: ' }, `${dateTR(d.suspendAt)} gününe kadar ödeme gelmezse hesabınız askıya alınır.`],
        ],
      },
      pay,
      openPanel(d),
    ],
  };
}

export interface SubscriptionCancelEmailData extends Common {
  cancelAt: Date;
  /** İptal hemen geçerli (ödenmiş dönem ve deneme bitmiş) */
  immediate: boolean;
}

export function subscriptionCancelEmail(d: SubscriptionCancelEmailData): EmailContent {
  return {
    subject: 'İptal talebiniz alındı',
    preheader: d.immediate ? 'Hesabınız kapanıyor.' : `Hizmet ${shortDateTR(d.cancelAt)} gününe kadar sürer.`,
    heading: 'İptal talebiniz alındı',
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} abonelik iptal talebiniz bize ulaştı. Başka bir şey yapmanız gerekmez.`),
      {
        kind: 'list',
        items: [
          d.immediate
            ? 'Ödenmiş döneminiz olmadığı için hesabınız en geç yarın kapanır.'
            : `Hizmetiniz ${dateTR(d.cancelAt)} gününe kadar aynen sürer; o gün online sipariş alma durur ve hesabınız kapanır.`,
          'Sonraki dönem için ücret alınmaz.',
          'Hesap kapandıktan sonra en az 30 gün boyunca sipariş geçmişinizi ve müşteri listenizi panelden indirebilirsiniz. Sonra verileriniz silinir; silmeden önce size yine yazarız.',
        ],
      },
      ...(d.immediate ? [] : [{ kind: 'p' as const, text: 'Fikrinizi değiştirirseniz bu tarihe kadar iptali panelden geri alabilirsiniz.' }]),
      openPanel(d),
    ],
  };
}

export interface DataDeletionEmailData extends Common {
  deletionAt: Date;
  /** Kapanmış hesapta "paket seçin" denmez */
  canReturn: boolean;
}

export function dataDeletionEmail(d: DataDeletionEmailData): EmailContent {
  return {
    subject: `İşletmenizin verileri ${shortDateTR(d.deletionAt)} gününden sonra silinecek`,
    preheader: 'İhtiyacınız olan listeleri bu tarihten önce indirin.',
    heading: 'Verileriniz yakında silinecek',
    blocks: [
      greeting(d.name, `${forBusiness(d.business)} hizmet bittiği için veriler ${dateTR(d.deletionAt)} gününden sonra silinecek.`),
      {
        kind: 'list',
        items: [
          [{ b: 'Silinecek: ' }, 'menünüz, görselleriniz, müşteri listeniz, sipariş geçmişiniz, sohbetler ve personel hesapları. Silme geri alınamaz.'],
          [{ b: 'Kalacak: ' }, 'yasal olarak saklamamız gereken sözleşme ve ödeme kayıtları.'],
          [{ b: 'Sizin yapacağınız: ' }, 'müşteri listenizi ve sipariş geçmişinizi panelden indirin.'],
        ],
      },
      { kind: 'button', label: 'Müşteri listesini aç', href: panelUrl(d.baseUrl, '/panel/musteriler') },
      {
        kind: 'p',
        text: d.canReturn
          ? ['Devam etmek isterseniz bu tarihten önce ', { a: 'paket seçin', href: panelUrl(d.baseUrl, SUBSCRIPTION_PATH) }, '; her şey olduğu gibi geri açılır.']
          : ['Geri dönmek isterseniz bu tarihten önce ', { a: d.supportEmail, href: `mailto:${d.supportEmail}` }, ' adresine yazın.'],
      },
    ],
  };
}

export interface LegalChangeEmailData extends Common {
  effectiveAt: Date;
  summary: string;
}

export function legalChangeEmail(d: LegalChangeEmailData): EmailContent {
  return {
    subject: `Koşullarımız ${shortDateTR(d.effectiveAt)} günü değişiyor`,
    preheader: 'Neyin değiştiğini ve haklarınızı yazdık.',
    heading: `Koşullarımız ${shortDateTR(d.effectiveAt)} günü değişiyor`,
    blocks: [
      greeting(d.name, `kullanım koşullarımızın ve veri işleme sözleşmemizin yeni metni ${dateTR(d.effectiveAt)} günü sizin için geçerli olur. O güne kadar bugünkü koşullar sürer.`),
      { kind: 'p', text: [{ b: 'Değişen: ' }, `${d.summary}.`] },
      {
        kind: 'list',
        items: [
          [{ a: 'Kullanım koşulları', href: panelUrl(d.baseUrl, '/yasal/kullanim-kosullari') }],
          [{ a: 'Veri işleme sözleşmesi', href: panelUrl(d.baseUrl, '/yasal/dpa') }],
        ],
      },
      { kind: 'p', text: 'Yeni metni panelin üstündeki banttan kabul edersiniz. Kabul etmiyorsanız bu tarihe kadar aboneliğinizi ceza ya da ek ücret ödemeden bitirebilirsiniz.' },
      openPanel(d),
    ],
  };
}
