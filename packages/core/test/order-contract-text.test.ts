// Siparişle saklanan sözleşme ve vitrin yasal metinleri: ödeme adları teslim türüne göre, onaydan sonra ürün çıkarma,
// mesaj içeriği (03 §6, 04 §4.12, 08 §4.4).

import { describe, expect, it } from 'vitest';
import type { FulfillmentType, PaymentMethod } from '../src/enums';
import { buildOrderContract } from '../src/legal/order-contract';
import { buildStoreLegalDocument, legalDocumentPlainText, paymentMethodsText, type LegalStore, type StoreLegalDoc } from '../src/legal/store-legal';

const store = (branch: Partial<LegalStore['branch']> = {}, whatsappMode: LegalStore['tenant']['whatsappMode'] = 'shared'): LegalStore => ({
  tenant: { name: 'Deneme Lokanta', slug: 'deneme', brandColor: null, logoUrl: null, coverUrl: null, phone: null, whatsappMode },
  branch: {
    name: 'Merkez',
    address: 'Deneme Cad. 1',
    acceptsDelivery: true,
    acceptsPickup: true,
    paymentMethods: ['cash_on_delivery', 'card_on_delivery', 'meal_card_on_delivery'],
    mealCardBrands: ['multinet'],
    prepMinutes: 20,
    busyExtraMinutes: 0,
    phone: null,
    ...branch,
  } as LegalStore['branch'],
  zones: [],
  legal: {} as LegalStore['legal'],
});
const text = (doc: StoreLegalDoc, s = store()) => legalDocumentPlainText(buildStoreLegalDocument(doc, s));

describe('ödeme yönteminin adı teslim türüne göre', () => {
  const method = (fulfillmentType: FulfillmentType, paymentMethod: PaymentMethod) => {
    const body = buildOrderContract({
      store: store(),
      number: 1,
      placedAt: new Date('2026-12-26T10:00:00Z'),
      fulfillmentType,
      paymentMethod,
      mealCardBrand: 'multinet',
      quote: { lines: [], subtotalKurus: 100, deliveryFeeKurus: 0, totalKurus: 100 },
    });
    return JSON.stringify(body.documents[0]);
  };
  it('gel-al sözleşme örneğinde "kapıda" yazmaz; paket serviste yazar', () => {
    expect(method('pickup', 'cash_on_delivery')).toContain('Nakit (teslim alırken)');
    expect(method('pickup', 'meal_card_on_delivery')).toContain('Yemek kartı (teslim alırken) (Multinet)');
    expect(method('delivery', 'cash_on_delivery')).toContain('Kapıda nakit');
  });
  it('kabul edilen yöntemler: gel-alda kasada ödeme her zaman, ötekiler teslim alırken', () => {
    expect(paymentMethodsText(store())).toBe(
      'kapıda nakit, kapıda kredi/banka kartı, kapıda yemek kartı (Multinet); gel-al siparişlerde kasada ödeme ya da teslim alırken nakit, kredi/banka kartı, yemek kartı (Multinet).',
    );
    expect(paymentMethodsText(store({ acceptsDelivery: false, paymentMethods: ['cash_on_delivery'] }))).toBe('gel-al siparişlerde kasada ödeme ya da teslim alırken nakit.');
    expect(paymentMethodsText(store({ acceptsDelivery: false, paymentMethods: [] }))).toBe('gel-al siparişlerde kasada ödeme.');
    expect(paymentMethodsText(store({ acceptsPickup: false, paymentMethods: ['cash_on_delivery'] }))).toBe('kapıda nakit.');
    expect(paymentMethodsText(store({ acceptsPickup: false, paymentMethods: [] }))).toBe('sipariş formunda gösterilir.');
  });
});

describe('onaydan sonra ürün çıkarma', () => {
  it.each(['on-bilgilendirme', 'mesafeli-satis'] as const)('%s: yalnız müşterinin onayıyla, tutar yalnız azalır, örnek değişmez', (doc) => {
    expect(text(doc)).toMatch(/onayın\S* alarak siparişten ürün çıkarabilir[^\n]*tutar yalnız azalır[^\n]*takip sayfasında/);
    expect(text(doc)).toMatch(/sözleşme örneği değişmez/);
  });
});

describe('aydınlatma: mesajlarda ne gider', () => {
  it.each(['shared', 'own'] as const)('WhatsApp (%s): ürünler, tutar ve ödeme yöntemi mesajda yer alır', (mode) => {
    const t = text('aydinlatma', store({}, mode));
    expect(t).not.toContain('yalnız takip sayfasında gösterilir');
    expect(t).toMatch(/sipariş numarası, ürünler ve seçenekleri, tutar, ödeme yöntemi[^\n]*kuryenin adı[^\n]*adresiniz ve telefon numaranız tekrarlanmaz/);
  });
  it('SMS: sipariş numarası, saat, sebep ve işletme telefonu; adres ve ürünler gitmez', () => {
    const t = text('aydinlatma', store({}, null));
    expect(t).not.toContain('yalnız telefon numaranız, kod');
    expect(t).toMatch(/işletme adı ve telefonu, doğrulama kodu, sipariş numarası ve durumu, tahmini saat, varsa ret ya da iptal sebebi ve takip bağlantısı/);
    expect(t).toContain('adresiniz ve sipariş ettiğiniz ürünler gönderilmez');
  });
  it('ortak numaranın yönlendirme kaydı yalnız ortak numarada anlatılır', () => {
    expect(text('aydinlatma', store({}, 'shared'))).toMatch(/son yazıştığınız işletmeleri[^\n]*veri sorumlusu Yemek Gelsin'dir[^\n]*https:\/\/yemekgelsin\.net\/yasal\/kvkk-aydinlatma/);
    for (const mode of ['own', null] as const) expect(text('aydinlatma', store({}, mode))).not.toContain('son yazıştığınız işletmeleri');
  });
});
