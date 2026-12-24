// Siparişe bağlı sözleşme örneği (03 §7.6; 08 §4.4, §7.5; denetim H19). Sipariş anında, sipariş transaction'ında üretilip
// `order_contract_snapshots.body`'ye yazılır; işletme künyesi ya da metin sürümü sonradan değişse de müşteri ONAYLADIĞI
// metni görür. Müşterinin adı, telefonu, adresi ve notu örneğe YAZILMAZ: gösterirken siparişten birleştirilir, böylece
// KVKK silmesinde ayrıca temizlik gerekmez.

import { z } from 'zod';
import {
  FULFILLMENT_TYPE_LABELS,
  MEAL_CARD_BRAND_LABELS,
  paymentMethodLabel,
  type FulfillmentType,
  type MealCardBrand,
  type PaymentMethod,
} from '../enums';
import { DEFAULT_TIMEZONE } from '../hours';
import { formatTL } from '../money';
import type { QuoteResult } from '../pricing';
import { buildStoreLegalDocument, type LegalStore } from './store-legal';
import { list, p } from './store-legal-imprint';

const rowSchema = z.object({ label: z.string(), value: z.string(), href: z.string().optional() });
const blockSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('p'), text: z.string() }),
  z.object({ kind: z.literal('list'), items: z.array(z.string()) }),
  z.object({ kind: z.literal('facts'), rows: z.array(rowSchema) }),
]);
export const contractDocumentSchema = z.object({
  title: z.string(),
  intro: z.array(z.string()),
  sections: z.array(z.object({ title: z.string(), blocks: z.array(blockSchema) })),
});
export type ContractDocument = z.infer<typeof contractDocumentSchema>;

export const orderContractBodySchema = z.object({ documents: z.array(contractDocumentSchema) });
export type OrderContractBody = z.infer<typeof orderContractBodySchema>;

/** GET /store/track/:token/contract ve GET /panel/orders/:id/contract. */
export const orderContractResponseSchema = z.object({
  number: z.number().int(),
  business: z.object({ name: z.string(), slug: z.string() }),
  /** Alıcı bilgisi siparişten gelir (örnekte saklanmaz); takip sayfasında maskelidir. */
  buyer: z.array(rowSchema),
  /** Kabul kaydı (`legal_acceptances`); telefon siparişinde yoktur. */
  acceptance: z.object({ version: z.string(), acceptedAt: z.string() }).nullable(),
  /** Saklanan örnek; bu özellikten önceki siparişte ve telefon siparişinde null. */
  contract: z.object({ version: z.string(), sha256: z.string(), createdAt: z.string(), documents: z.array(contractDocumentSchema) }).nullable(),
});
export type OrderContractResponse = z.infer<typeof orderContractResponseSchema>;

export interface OrderContractInput {
  store: LegalStore;
  number: number;
  placedAt: Date;
  timezone?: string | null;
  fulfillmentType: FulfillmentType;
  paymentMethod: PaymentMethod;
  mealCardBrand?: MealCardBrand | null;
  quote: Pick<QuoteResult, 'lines' | 'subtotalKurus' | 'deliveryFeeKurus' | 'totalKurus'>;
}

/** Müşterinin onayladığı üç parça: sipariş özeti, doldurulmuş ön bilgilendirme formu, mesafeli satış sözleşmesi. */
export function buildOrderContract(i: OrderContractInput): OrderContractBody {
  const when = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'long', timeStyle: 'short', timeZone: i.timezone || DEFAULT_TIMEZONE }).format(i.placedAt);
  const items = i.quote.lines.map((l) => {
    const opts = l.options.map((o) => o.optionName).join(', ');
    return `${l.quantity} × ${l.name}${opts ? ` (${opts})` : ''}: birim ${formatTL(l.unitPriceKurus + l.optionsUnitKurus)}, tutar ${formatTL(l.lineTotalKurus)}`;
  });
  const brand = i.paymentMethod === 'meal_card_on_delivery' && i.mealCardBrand ? ` (${MEAL_CARD_BRAND_LABELS[i.mealCardBrand]})` : '';
  const delivery = i.fulfillmentType === 'delivery';
  const summary: ContractDocument = {
    title: 'Sipariş özeti',
    intro: [],
    sections: [
      {
        title: 'Sipariş',
        blocks: [
          {
            kind: 'facts',
            rows: [
              { label: 'Sipariş no', value: `#${i.number}` },
              { label: 'Onay zamanı', value: when },
              { label: 'Teslim türü', value: FULFILLMENT_TYPE_LABELS[i.fulfillmentType] },
              { label: 'Ödeme yöntemi', value: `${paymentMethodLabel(i.paymentMethod, i.fulfillmentType)}${brand}` },
            ],
          },
        ],
      },
      { title: 'Ürünler', blocks: [list(items)] },
      {
        title: 'Tutar',
        blocks: [
          {
            kind: 'facts',
            rows: [
              { label: 'Ürünler toplamı', value: formatTL(i.quote.subtotalKurus) },
              ...(delivery ? [{ label: 'Teslimat ücreti', value: formatTL(i.quote.deliveryFeeKurus) }] : []),
              { label: 'Toplam', value: formatTL(i.quote.totalKurus) },
            ],
          },
          p('Fiyatlara KDV dahildir.'),
        ],
      },
    ],
  };
  const docs = (['on-bilgilendirme', 'mesafeli-satis'] as const).map((d): ContractDocument => {
    const { title, intro, sections } = buildStoreLegalDocument(d, i.store);
    return { title, intro, sections };
  });
  return { documents: [summary, ...docs] };
}

/** Kanonik düz metin: saklanan özet (sha256) bundan alınır; jsonb anahtar sırasından etkilenmez. */
export function orderContractPlainText(version: string, body: OrderContractBody): string {
  const out: string[] = [`surum: ${version}`];
  for (const d of body.documents) {
    out.push(`# ${d.title}`, ...d.intro);
    d.sections.forEach((s, i) => {
      out.push(`## ${i + 1}. ${s.title}`);
      for (const b of s.blocks) {
        if (b.kind === 'p') out.push(b.text);
        else if (b.kind === 'list') out.push(...b.items.map((t) => `- ${t}`));
        else out.push(...b.rows.map((r) => `${r.label} = ${r.value}`));
      }
    });
  }
  return out.map((l) => l.replace(/\s+/g, ' ').trim()).join('\n');
}
