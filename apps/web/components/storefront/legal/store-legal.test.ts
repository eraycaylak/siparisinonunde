import { describe, expect, it } from 'vitest';
import type { StorefrontView } from '@siparis/core/menu/contracts';
import { LEGAL_DOCUMENT_VERSION, isDraftLegalVersion } from '@siparis/core/enums';
import { STOREFRONT_SIGNATURE, storefrontSignature } from '@siparis/core/messages/tr';
import {
  IMPRINT_PLACEHOLDERS,
  STORE_LEGAL_DOCS,
  STORE_LEGAL_IS_DRAFT,
  WITHDRAWAL_EXCEPTION_TEXT,
  availableImprintRows,
  buildStoreLegalDocument,
  fulfilmentLines,
  imprintRows,
  isStoreLegalDoc,
  legalDocumentPlainText,
  paymentMethodsText,
  sellerImprint,
  storeImprint,
  storeLegalHref,
  zoneLines,
  type StoreLegalDocument,
} from './store-legal';

const ID = '00000000-0000-4000-8000-000000000001';
const Z1 = '00000000-0000-4000-8000-0000000000a1';
const Z2 = '00000000-0000-4000-8000-0000000000a2';

const FULL_LEGAL = {
  legalName: 'Mehmet Yılmaz - Bozok Pide Salonu',
  taxNo: '1234567890',
  taxOffice: 'Bozok',
  address: 'Lise Caddesi No: 12, Merkez / Yozgat',
  phone: '+903542120000',
  email: 'iletisim@bozokpide.example',
  legalEntityKind: 'merchant' as const,
  mersisNo: '0123456789012345',
  kepAddress: 'bozokpide@hs01.kep.tr',
  professionalChamber: 'Yozgat Ticaret ve Sanayi Odası',
};

function store(
  opts: {
    legal?: Partial<StorefrontView['legal']>;
    branch?: Partial<StorefrontView['branch']>;
    zones?: StorefrontView['zones'];
    tenant?: Partial<StorefrontView['tenant']>;
  } = {},
): StorefrontView {
  return {
    tenant: { name: 'Bozok Pide', slug: 'bozok-pide', brandColor: null, logoUrl: null, coverUrl: null, phone: '+903542120000', ...opts.tenant },
    branch: {
      id: ID,
      name: 'Merkez',
      address: 'Lise Cad. No 12, Medrese Mah., Merkez / Yozgat',
      orderingState: 'open',
      nextOpenAt: null,
      acceptsDelivery: true,
      acceptsPickup: true,
      paymentMethods: ['cash_on_delivery', 'card_on_delivery', 'meal_card_on_delivery'],
      mealCardBrands: ['multinet', 'pluxee'],
      prepMinutes: 20,
      busyExtraMinutes: 0,
      phone: '+903542120001',
      ...opts.branch,
    },
    orderingEnabled: true,
    live: true,
    zones: opts.zones ?? [
      { id: Z1, name: 'Medrese', kind: 'neighborhoods', neighborhoods: ['Medrese'], feeKurus: 0, minOrderKurus: 15000, etaMinutes: 10 },
      { id: Z2, name: 'Erdoğan Akdağ', kind: 'neighborhoods', neighborhoods: ['Erdoğan Akdağ'], feeKurus: 2500, minOrderKurus: 0, etaMinutes: 20 },
    ],
    categories: [],
    legal: { ...FULL_LEGAL, ...opts.legal },
  };
}

/** Belgenin tüm metni (başlıklar, paragraflar, listeler, künye satırları). */
function allText(d: StoreLegalDocument): string {
  const parts: string[] = [d.title, ...d.intro];
  for (const s of d.sections) {
    parts.push(s.title);
    for (const b of s.blocks) {
      if (b.kind === 'p') parts.push(b.text);
      else if (b.kind === 'list') parts.push(...b.items);
      else parts.push(...b.rows.map((r) => `${r.label}: ${r.value}`));
    }
  }
  return parts.join('\n');
}

describe('belge adları ve bağlantılar', () => {
  it('yalnız dört belge geçerli (dördüncüsü işlem rehberi)', () => {
    expect(STORE_LEGAL_DOCS).toEqual(['aydinlatma', 'on-bilgilendirme', 'mesafeli-satis', 'islem-rehberi']);
    for (const d of STORE_LEGAL_DOCS) expect(isStoreLegalDoc(d)).toBe(true);
    expect(isStoreLegalDoc('kvkk-aydinlatma')).toBe(false);
    expect(isStoreLegalDoc('cerez')).toBe(false);
    expect(isStoreLegalDoc('')).toBe(false);
  });

  it('bağlantı işletmenin storefront yolu altında', () => {
    expect(storeLegalHref('bozok-pide', 'aydinlatma')).toBe('/s/bozok-pide/yasal/aydinlatma');
    expect(storeLegalHref('bozok-pide', 'mesafeli-satis')).toBe('/s/bozok-pide/yasal/mesafeli-satis');
  });
});

describe('künye', () => {
  it('tam künye: yer tutucu yok, telefon biçimli', () => {
    const i = storeImprint(store());
    expect(i.missing).toEqual([]);
    expect(i.legalName).toBe(FULL_LEGAL.legalName);
    expect(i.phone).toBe('0 (354) 212 00 00');
    expect(i.email).toBe(FULL_LEGAL.email);
    expect(imprintRows(i).map((r) => r.label)).toEqual([
      'Unvan',
      'İşletme adı',
      'İşletme türü',
      'MERSİS no',
      'Vergi dairesi',
      'Vergi kimlik no',
      'Adres',
      'Telefon',
      'E-posta',
      'KEP adresi',
      'Meslek odası',
    ]);
  });

  it('boş zorunlu alanlar köşeli parantezli yer tutucu; isteğe bağlı alanlar hiç gösterilmez', () => {
    const i = sellerImprint({ name: 'Yeni İşletme', legal: { legalName: '  ', taxNo: null, taxOffice: null, address: null, phone: null, email: null } });
    expect(i.legalName).toBe(IMPRINT_PLACEHOLDERS.legalName);
    expect(i.legalName).toBe('[İşletme unvanı]');
    expect(i.address).toBe('[İşletme adresi]');
    expect(i.phone).toBe('[İşletme telefonu]');
    expect(i.taxNo).toBe('[Vergi kimlik no]');
    expect(i.email).toBe('[İşletme e-posta adresi]');
    expect(i.kepAddress).toBeNull();
    expect(i.professionalChamber).toBe('[Meslek odası]');
    expect(i.missing).toEqual([
      'İşletme türü (tacir ya da esnaf)',
      'Unvan ya da ad-soyad',
      'VKN/TCKN',
      'Telefon',
      'E-posta',
      'Meslek odası',
      'Adres',
    ]);
    const labels = imprintRows(i).map((r) => r.label);
    // E-posta zorunlu: yer tutucuyla gösterilir; KEP yalnız girildiyse, isteğe bağlılar (vergi dairesi, MERSİS esnafta) gösterilmez
    expect(labels).toContain('E-posta');
    expect(labels).not.toContain('KEP adresi');
    expect(labels).not.toContain('Vergi dairesi');
    expect(labels).not.toContain('MERSİS no');
    expect(labels).not.toContain('İşletme türü');
  });

  it('künye adresi/telefonu yoksa şube adresi ve telefonu kullanılır', () => {
    const i = storeImprint(store({ legal: { address: null, phone: null } }));
    expect(i.address).toBe('Lise Cad. No 12, Medrese Mah., Merkez / Yozgat');
    expect(i.phone).toBe('0 (354) 212 00 01');
    expect(i.missing).toEqual([]);
  });

  it('altbilgi/takip kutusu yalnız dolu alanları gösterir; unvan yoksa ticari ad "İşletme adı" etiketiyle', () => {
    expect(availableImprintRows({ name: 'Bozok Pide', legal: {} })).toEqual([{ label: 'İşletme adı', value: 'Bozok Pide' }]);
    // Esnafta da tabela adı "Ad-soyad" diye basılmaz (6563 m.3)
    const esnaf = availableImprintRows({ name: 'Ali Usta Döner', legal: { legalEntityKind: 'tradesman', legalName: null } });
    expect(esnaf[0]).toEqual({ label: 'İşletme adı', value: 'Ali Usta Döner' });
    expect(esnaf.map((r) => r.label)).not.toContain('Ad-soyad');
    expect(esnaf.map((r) => r.label)).not.toContain('Unvan');
    const rows = availableImprintRows({ name: 'Bozok Pide', legal: { ...FULL_LEGAL, email: null }, phone: '+905321112233' });
    expect(rows.map((r) => r.label)).toEqual([
      'Unvan',
      'İşletme türü',
      'MERSİS no',
      'Vergi dairesi',
      'Vergi kimlik no',
      'Adres',
      'Telefon',
      'KEP adresi',
      'Meslek odası',
    ]);
    // Künye telefonu şube telefonundan önce gelir
    expect(rows.find((r) => r.label === 'Telefon')!.value).toBe('0 (354) 212 00 00');
    expect(availableImprintRows({ name: 'X', legal: {}, phone: '+905321112233' }).find((r) => r.label === 'Telefon')!.value).toBe('0 (532) 111 22 33');
  });
});

describe('aydınlatma metni: WhatsApp kipine göre alıcılar (00 §9 "Platform künyesi…" madde 6)', () => {
  const textFor = (whatsappMode: 'shared' | 'own' | null) => allText(buildStoreLegalDocument('aydinlatma', store({ tenant: { whatsappMode } })));

  it('link modelinde Meta ve iş çözümü sağlayıcısı alıcı değildir; işletmenin kendi kanalı ayrı paragrafta', () => {
    const text = textFor(null);
    expect(text).not.toContain('Twilio');
    expect(text).not.toContain('360dialog');
    expect(text).not.toContain('WhatsApp sipariş hattı Yemek Gelsin');
    expect(text).toContain('Bu hesap işletmemizin kendi kanalıdır; Yemek Gelsin bu yazışmaları görmez ve işlemez');
    expect(text).toContain('Sipariş sayfası ve sipariş takip sayfası Yemek Gelsin yazılım altyapısıyla çalışır');
    expect(text).not.toContain('DUR yazabilirsiniz');
    expect(text).not.toContain('WhatsApp mesaj içerikleri: 6 ay');
  });

  it('ortak numarada Meta ve iş çözümü sağlayıcısı alıcıdır; aktarım durumu "hazırlanıyor"', () => {
    const text = textFor('shared');
    expect(text).toMatch(/Meta Platforms \(WhatsApp\)[^\n]*Twilio Inc\.[^\n]*ortak WhatsApp numarası[^\n]*hazırlanıyor, henüz tamamlanmadı/);
    expect(text).not.toContain('işletmemizin kendi kanalıdır');
    expect(text).toContain('DUR yazabilirsiniz');
    expect(text).toContain('WhatsApp mesaj içerikleri: 6 ay');
  });

  it('kendi numarası resmi API\'ye bağlı işletmede Meta alıcıdır; dayanak tamamlanmış gibi yazılmaz', () => {
    const text = textFor('own');
    expect(text).toMatch(/Meta Platforms \(WhatsApp\)[^\n]*resmi WhatsApp Business Platform[^\n]*hazırlanıyor, henüz tamamlanmadı/);
    expect(text).not.toContain('Twilio');
    expect(text).not.toMatch(/\bvb\.|\bgibi\b/i);
  });
});

describe('aydınlatma metni (08 §2.4-B)', () => {
  const d = buildStoreLegalDocument('aydinlatma', store());
  const text = allText(d);

  it('veri sorumlusu işletme, platform veri işleyen', () => {
    expect(d.title).toBe('KVKK aydınlatma metni');
    expect(d.version).toBe(LEGAL_DOCUMENT_VERSION);
    expect(d.sections[0]!.title).toBe('Veri sorumlusu');
    expect(text).toContain('Kişisel verilerinizin veri sorumlusu, künyesi aşağıda yer alan işletmedir');
    expect(d.sections[0]!.blocks.find((b) => b.kind === 'facts')).toMatchObject({ rows: expect.arrayContaining([{ label: 'Unvan', value: FULL_LEGAL.legalName }]) });
    expect(d.intro[0]).toMatch(new RegExp(`^${FULL_LEGAL.legalName} olarak, 6698 sayılı`));
    expect(text).toMatch(/Yemek Gelsin, verilerinizi yalnız bizim adımıza ve talimatımızla işleyen veri işleyendir/);
  });

  it('zorunlu içerik: amaçlar ve hukuki sebepler, toplama yöntemi, aktarım, saklama, m.11 hakları', () => {
    expect(d.sections.map((s) => s.title)).toEqual([
      'Veri sorumlusu',
      'İşlenen kişisel veriler',
      'İşleme amaçları ve hukuki sebepler',
      'Toplama yöntemi',
      'Aktarılan taraflar ve aktarım amacı',
      'İnternet trafik kaydı (5651)',
      'Saklama süreleri',
      'Haklarınız (KVKK m.11)',
    ]);
    expect(text).toContain('m.5/2-c');
    expect(text).toContain('m.5/2-ç');
    expect(text).toContain('m.5/2-f');
    expect(text).toMatch(/WhatsApp.*yurt dışı/);
    expect(text).toContain('KVKK m.9');
    expect(text).toContain("Türkiye'deki SMS hizmet sağlayıcısı");
    // Barındırma Cloudflare'de, yurt dışında (00 §12a madde 10): alıcı, ülke ve m.9 dayanağı açıkça yazılır
    expect(text).toContain('Cloudflare, Inc.');
    expect(text).toMatch(/Cloudflare, Inc\.[^.]*yurt dışı/);
    expect(text).toContain('ABD ve Avrupa Birliği');
    // İmza ve bildirim tamamlanmadı: platform sayfalarıyla aynı "hazırlanıyor" dili (00 §9 madde 4)
    expect(text).toContain("KVKK m.9 uyarınca Kişisel Verileri Koruma Kurulu'nun ilan ettiği standart sözleşmedir");
    expect(text).toContain('Standart sözleşmenin imzası ve bildirim hazırlanıyor, henüz tamamlanmadı');
    expect(text).not.toContain('standart sözleşmeye dayanır');
    expect(text).not.toContain('KVKK m.9 hükümlerine uygun olarak yapılır');
    // Artık doğru olmayan "Türkiye'de barındırılır" ifadesi yok
    expect(text).not.toMatch(/Türkiye'de(ki sunucularda)? barındırıl/);
    expect(text).not.toContain("Türkiye'deki barındırma");
    expect(text).toContain('30 gün sonra silinir');
    expect(text).toContain('7 gün sonra geçersiz olur');
    expect(text).toContain('24 ay');
    expect(text).toContain('35 gün');
  });

  it('5651 trafik kaydı: veri sorumlusu Yemek Gelsin, 2 yıl, platform aydınlatmasına bağlantı', () => {
    const section = d.sections.find((s) => s.title === 'İnternet trafik kaydı (5651)')!;
    const para = section.blocks.map((b) => (b.kind === 'p' ? b.text : '')).join(' ');
    expect(para).toContain("veri sorumlusu Yemek Gelsin'dir");
    expect(para).toContain('2 yıl');
    expect(para).toContain('https://yemekgelsin.net/yasal/kvkk-aydinlatma');
    expect(para).toContain('kurulma aşamasındadır');
    // İşletmenin kendi işlem güvenliği kaydı ayrı yazılır (1 yıl), trafik kaydıyla karışmaz
    expect(text).toContain('Siparişi onayladığınız andaki işlem güvenliği kaydı');
  });

  it('başvuru yazılı: künye adresi ve e-postası; telefon bilgi için', () => {
    const rights = d.sections.at(-1)!;
    const para = rights.blocks.filter((b) => b.kind === 'p').map((b) => (b.kind === 'p' ? b.text : '')).join(' ');
    expect(para).toContain(`${FULL_LEGAL.address} adresine, ${FULL_LEGAL.email} e-posta adresine ya da ${FULL_LEGAL.kepAddress} KEP adresine`);
    expect(para).toContain('0 (354) 212 00 00 numaralı telefondan');
    expect(para).toContain('30 gün');
  });

  it('belirsiz ifade yok ("vb.", "gibi") ve açık rıza istenmez (08 §2.4)', () => {
    expect(text).not.toMatch(/\bvb\.|\bvs\.|\bgibi\b/i);
    expect(text).toContain('açık rıza metni değildir');
  });

  it('künye eksikse yer tutucularla üretilir', () => {
    const empty = buildStoreLegalDocument('aydinlatma', store({ legal: { legalName: null, taxNo: null, address: null, phone: null, email: null, kepAddress: null }, branch: { address: null, phone: null } }));
    expect(empty.imprint.missing.length).toBeGreaterThan(0);
    expect(allText(empty)).toContain('[İşletme unvanı]');
    expect(allText(empty)).toContain('[İşletme adresi] adresine ya da [İşletme e-posta adresi] e-posta adresine');
  });

  it("KEP'i olmayan ama başka eksiği olmayan esnafın dört belgesinde de köşeli parantez kalmaz", () => {
    const s = store({ legal: { legalEntityKind: 'tradesman', mersisNo: null, kepAddress: null } });
    expect(storeImprint(s).missing).toEqual([]);
    for (const doc of STORE_LEGAL_DOCS) {
      const text = legalDocumentPlainText(buildStoreLegalDocument(doc, s));
      expect(text, doc).not.toContain('[');
      expect(text, doc).not.toContain('KEP');
    }
  });

  it('sipariş sayfasının çerezleri süreleriyle anlatılır', () => {
    const text = allText(buildStoreLegalDocument('aydinlatma', store()));
    expect(text).toMatch(/en çok 2 saat[\s\S]*Bu cihazda hatırla[\s\S]*90 gün[\s\S]*Bu cihazı unut/);
  });
});

describe('ön bilgilendirme ve mesafeli satış (08 §4.4)', () => {
  it('ön bilgilendirme: satıcı, fiyat, ödeme, teslimat, cayma istisnası, şikâyet yolu', () => {
    const d = buildStoreLegalDocument('on-bilgilendirme', store());
    const text = allText(d);
    expect(d.title).toBe('Ön bilgilendirme formu');
    expect(text).toContain(`Unvan: ${FULL_LEGAL.legalName}`);
    expect(text).toContain('KDV dahil');
    expect(text).toContain(WITHDRAWAL_EXCEPTION_TEXT);
    expect(text).toContain('Mesafeli Sözleşmeler Yönetmeliği m.15');
    expect(text).toContain('tüketici hakem heyetine');
    expect(text).toContain('ödeme yükümlülüğü doğar');
    expect(text).toContain('Yemek Gelsin satıcı ya da aracı değildir');
    // Bölgeye göre teslimat ücreti ve minimum sepet
    expect(text).toContain('Medrese: teslimat ücretsiz, minimum sipariş 150 TL.');
    expect(text).toContain('Erdoğan Akdağ: teslimat ücreti 25 TL.');
  });

  it('mesafeli satış: taraflar, kurulma anı, doğrulamanın ayrı onay olmadığı, cayma istisnası', () => {
    const d = buildStoreLegalDocument('mesafeli-satis', store());
    const text = allText(d);
    expect(d.title).toBe('Mesafeli satış sözleşmesi');
    expect(d.sections[0]!.title).toBe('Taraflar');
    expect(text).toContain(`Vergi kimlik no: ${FULL_LEGAL.taxNo}`);
    expect(text).toContain('ayrı bir sözleşme onayı değildir');
    expect(text).toContain(WITHDRAWAL_EXCEPTION_TEXT);
    expect(text).toContain('taksit yapılmaz');
  });

  it('cayma cümlesi checkout kilitli metniyle aynı (03 §4.4)', () => {
    expect(WITHDRAWAL_EXCEPTION_TEXT).toBe('Gıda siparişleri çabuk bozulabilen ürünler olduğundan cayma hakkı kapsamı dışındadır.');
  });

  it('ödeme yöntemleri: online kart yok, yemek kartı markaları, gel-alda kasa', () => {
    expect(paymentMethodsText(store())).toBe('kapıda nakit, kapıda kredi/banka kartı, kapıda yemek kartı (Multinet, Pluxee); gel-al siparişlerde kasada ödeme ya da teslim alırken nakit, kredi/banka kartı, yemek kartı (Multinet, Pluxee).');
    expect(paymentMethodsText(store({ branch: { paymentMethods: ['cash_on_delivery', 'online_card'], acceptsPickup: false } }))).toBe('kapıda nakit.');
  });

  it('teslimat satırları teslim türlerine göre; paket servis kapalıysa bölge listesi boş', () => {
    const both = fulfilmentLines(store());
    expect(both).toHaveLength(2);
    expect(both[0]).toMatch(/^Paket servis: .*Tahmini teslim süresi \d+–\d+ dk;/);
    expect(both[1]).toContain('Gel-al: siparişinizi Lise Cad. No 12, Medrese Mah., Merkez / Yozgat adresinden teslim alırsınız');
    expect(both[1]).toContain('20 dakikadır');
    const pickupOnly = store({ branch: { acceptsDelivery: false } });
    expect(fulfilmentLines(pickupOnly)).toHaveLength(1);
    expect(zoneLines(pickupOnly)).toEqual([]);
  });
});

describe('sürüm ve içerik özeti (08 §7.5; denetim B2, H19)', () => {
  it('taslak işareti sürümden türetilir, sayfaya çivilenmez', () => {
    expect(isDraftLegalVersion('2026-09-28-taslak')).toBe(true);
    expect(isDraftLegalVersion('2026-10-15')).toBe(false);
    expect(isDraftLegalVersion('2026-10-15-DRAFT')).toBe(true);
    expect(STORE_LEGAL_IS_DRAFT).toBe(isDraftLegalVersion(LEGAL_DOCUMENT_VERSION));
  });

  it('kanonik düz metin sürümü, künyeyi ve bütün bölümleri taşır', () => {
    const d = buildStoreLegalDocument('mesafeli-satis', store());
    const text = legalDocumentPlainText(d);
    expect(text.startsWith('# Mesafeli satış sözleşmesi')).toBe(true);
    expect(text).toContain(`surum: ${LEGAL_DOCUMENT_VERSION}`);
    expect(text).toContain('belge: mesafeli-satis');
    expect(text).toContain(`kunye: Unvan = ${FULL_LEGAL.legalName}`);
    for (const [i, section] of d.sections.entries()) expect(text).toContain(`## ${i + 1}. ${section.title}`);
    // Satır içi boşluk normalleştirilir: biçim değişikliği özeti değiştirmez
    expect(text.split('\n').every((line) => line === line.trim() && !/\s{2,}/.test(line))).toBe(true);
  });

  it('aynı şablon farklı işletmede farklı metin üretir: özet işletmeye özgüdür', () => {
    const a = legalDocumentPlainText(buildStoreLegalDocument('on-bilgilendirme', store()));
    const b = legalDocumentPlainText(buildStoreLegalDocument('on-bilgilendirme', store({ legal: { legalName: 'Başka Unvan' } })));
    expect(a).not.toBe(b);
  });

  it('metin değişmedikçe düz metin kararlıdır (aynı girdi, aynı çıktı)', () => {
    const once = legalDocumentPlainText(buildStoreLegalDocument('aydinlatma', store()));
    const twice = legalDocumentPlainText(buildStoreLegalDocument('aydinlatma', store()));
    expect(once).toBe(twice);
  });
});

// O3 (00 §7, §12a madde 11): altbilgideki işletmeci beyanı ile vitrin yasal metinlerindeki platform rolü cümlesi aynı şeyi
// söyler — satıcı işletmedir, Yemek Gelsin yalnız yazılım altyapısı sağlar, satıcı ya da aracı değildir. Bu dosyadaki
// metinler yasal içerik özetine girer (scripts/check-legal.ts): hizalama metni DEĞİŞTİRMEDEN test ile kilitlenir.
describe('işletmeci beyanı ile platform rolü hizalı', () => {
  it('ön bilgilendirme ve mesafeli satış: platform yazılım altyapısıdır, satıcı/aracı/taraf değildir, ödeme almaz', () => {
    const statement = storefrontSignature('Bozok Pide');
    expect(statement).toContain('yalnız yazılım altyapısı sağlar');
    for (const doc of ['on-bilgilendirme', 'mesafeli-satis'] as const) {
      const text = legalDocumentPlainText(buildStoreLegalDocument(doc, store()));
      expect(text, doc).toContain(`${STOREFRONT_SIGNATURE.platform} yazılım altyapısıyla çalışır`);
      expect(text, doc).toContain('satıcı ya da aracı değildir, satış sözleşmesinin tarafı değildir ve ödeme almaz');
    }
  });

  it('aydınlatma metni: veri sorumlusu işletme, platform yazılım altyapısı ve veri işleyen', () => {
    const text = legalDocumentPlainText(buildStoreLegalDocument('aydinlatma', store()));
    expect(text).toContain(`${STOREFRONT_SIGNATURE.platform} yazılım altyapısıyla çalışır`);
    expect(text).toContain('veri işleyendir');
    expect(text).not.toMatch(/Altyapı: Yemek Gelsin/);
  });
});

describe('vitrin künyesi: tacir ve esnaf (00 §9 "İşletme künyesi")', () => {
  const tradesman = {
    ...FULL_LEGAL,
    legalEntityKind: 'tradesman' as const,
    legalName: 'Mehmet Yılmaz',
    mersisNo: null,
    professionalChamber: 'Yozgat Esnaf ve Sanatkârlar Odası',
  };

  it('tacir: unvanın ardından MERSİS; MERSİS boşsa yer tutucu ve eksik', () => {
    const rows = imprintRows(storeImprint(store()));
    expect(rows[0]).toEqual({ label: 'Unvan', value: FULL_LEGAL.legalName });
    expect(rows.findIndex((r) => r.label === 'MERSİS no')).toBeLessThan(rows.findIndex((r) => r.label === 'Vergi kimlik no'));
    expect(rows.find((r) => r.label === 'İşletme türü')!.value).toBe('Tacir (ticaret siciline kayıtlı)');
    const noMersis = storeImprint(store({ legal: { mersisNo: null } }));
    expect(noMersis.mersisNo).toBe('[MERSİS no]');
    expect(noMersis.missing).toEqual(['MERSİS no']);
  });

  it('esnaf: "Ad-soyad" etiketi, ardından VKN; MERSİS istenmez', () => {
    const i = storeImprint(store({ legal: tradesman }));
    expect(i.missing).toEqual([]);
    const rows = imprintRows(i);
    expect(rows[0]).toEqual({ label: 'Ad-soyad', value: 'Mehmet Yılmaz' });
    expect(rows.map((r) => r.label)).not.toContain('MERSİS no');
    expect(rows.find((r) => r.label === 'İşletme türü')!.value).toBe('Esnaf ve sanatkâr');
    const avail = availableImprintRows({ name: 'Bozok Pide', legal: tradesman });
    expect(avail.map((r) => r.label).slice(0, 4)).toEqual(['Ad-soyad', 'İşletme türü', 'Vergi dairesi', 'Vergi kimlik no']);
  });

  it('esnafta girilmiş MERSİS VKN\'den sonra gösterilir', () => {
    const rows = availableImprintRows({ name: 'X', legal: { ...tradesman, mersisNo: '0123456789012345' } });
    expect(rows.findIndex((r) => r.label === 'MERSİS no')).toBeGreaterThan(rows.findIndex((r) => r.label === 'Vergi kimlik no'));
  });

  it('isteğe bağlı alanlar: davranış kuralları yalnız https bağlantı, gıda kayıt no, ETBİS bağlantısı kimlikten', () => {
    const i = storeImprint(
      store({ legal: { codeOfConductUrl: 'https://www.tobb.org.tr/kurallar', foodRegistrationNo: 'TR-66-K-000123', etbisVerificationId: 'ABC123DEF456' } }),
    );
    const rows = imprintRows(i);
    expect(rows.find((r) => r.label === 'Meslek ve davranış kuralları')).toEqual({
      label: 'Meslek ve davranış kuralları',
      value: 'https://www.tobb.org.tr/kurallar',
      href: 'https://www.tobb.org.tr/kurallar',
    });
    expect(rows.find((r) => r.label === 'Gıda işletmesi kayıt/onay no')!.value).toBe('TR-66-K-000123');
    expect(rows.find((r) => r.label === 'ETBİS kaydı')!.href).toBe('https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456');
  });

  it('enjeksiyon: geçersiz ETBİS kimliği ve https olmayan bağlantı hiç basılmaz', () => {
    const i = storeImprint(
      store({ legal: { codeOfConductUrl: 'javascript:alert(1)', etbisVerificationId: '"><script>alert(1)</script>' } }),
    );
    expect(i.codeOfConductUrl).toBeNull();
    expect(i.etbisUrl).toBeNull();
    const text = JSON.stringify(imprintRows(i));
    expect(text).not.toContain('script');
    expect(text).not.toContain('javascript');
  });
});

describe('işlem rehberi (vitrinin dördüncü yasal sayfası)', () => {
  const d = buildStoreLegalDocument('islem-rehberi', store());
  const text = allText(d);

  it('işletme verisinden üretilir: adımlar, saklama, düzeltme, iletişim', () => {
    expect(d.title).toBe('İşlem rehberi');
    expect(d.version).toBe(LEGAL_DOCUMENT_VERSION);
    expect(d.sections.map((s) => s.title)).toEqual([
      'Sipariş adımları',
      'Sözleşmenin saklanması ve erişim',
      'Giriş hatalarının düzeltilmesi',
      'Satıcı ve iletişim',
    ]);
    expect(d.intro[0]).toContain('Bozok Pide sipariş sayfasından');
    expect(text).toContain('paket servis ya da gel-al');
    expect(text).toContain('"Siparişi onayla"ya bastığınızda sözleşme kurulur');
    expect(text).toContain('/s/bozok-pide/yasal/mesafeli-satis');
    expect(text).toContain('/s/bozok-pide/yasal/on-bilgilendirme');
    expect(text).toContain('Takip sayfası sipariş tamamlandıktan sonra 7 gün açık kalır');
    expect(text).toContain('Sepette ürün adedini değiştirebilir');
    expect(text).toContain('"Siparişi tamamla" sayfasında');
    expect(text).toContain(FULL_LEGAL.kepAddress);
    expect(text).toContain('Yemek Gelsin satıcı ya da aracı değildir');
  });

  it('yalnız gel-al alan işletmede teslim türü yalnız gel-al', () => {
    const pickup = allText(buildStoreLegalDocument('islem-rehberi', store({ branch: { acceptsDelivery: false } })));
    expect(pickup).toContain('teslim türünü (gel-al)');
    expect(pickup).not.toContain('paket servis ya da gel-al');
  });

  it('ETBİS bölümü yalnız doğrulama kimliği varsa ve bağlantıyı biz üretiriz', () => {
    expect(text).not.toContain('ETBİS');
    const withEtbis = buildStoreLegalDocument('islem-rehberi', store({ legal: { etbisVerificationId: 'ABC123DEF456' } }));
    expect(withEtbis.sections.map((s) => s.title)).toContain('Elektronik Ticaret Bilgi Sistemi (ETBİS)');
    expect(allText(withEtbis)).toContain('https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456');
  });

  it('düz metin özeti üretilebilir ve belirsiz ifade yok', () => {
    expect(legalDocumentPlainText(d)).toContain('belge: islem-rehberi');
    expect(text).not.toMatch(/\bvb\.|\bvs\./i);
  });
});
