// Vitrin künyesi görünümü (00 §9 "İşletme künyesi" madde 5; 08 §4.3, §4.7): kapalı <details> yok, görünür "İletişim"
// başlığı; ETBİS rozeti yalnız kendi ürettiğimiz bağlantıyla; işletmenin girdiği HTML hiçbir koşulda basılmaz.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EtbisBadge, ImprintSection, StoreLegalLinks } from './store-legal-links';
import { availableImprintRows, complaintContact, imprintEtbisUrl } from './store-legal';

const legal = {
  legalEntityKind: 'tradesman' as const,
  legalName: 'Mehmet Yılmaz',
  taxNo: '12345678901',
  taxOffice: 'Bozok',
  address: 'Lise Cd. 12, Yozgat',
  phone: '+903542120000',
  email: 'iletisim@bozok.test',
  kepAddress: 'mehmet@hs01.kep.tr',
  professionalChamber: 'Yozgat Esnaf ve Sanatkârlar Odası',
  codeOfConductUrl: 'https://www.tesk.org.tr/kurallar',
  etbisVerificationId: 'ABC123DEF456',
};

describe('ImprintSection', () => {
  it('görünür "İletişim" başlığı; <details> yok; esnafta Ad-soyad', () => {
    const html = renderToStaticMarkup(<ImprintSection rows={availableImprintRows({ name: 'Bozok Pide', legal })} etbisUrl={imprintEtbisUrl(legal)} />);
    expect(html).toContain('<h2');
    expect(html).toContain('İletişim');
    expect(html).not.toContain('<details');
    expect(html).toContain('Ad-soyad');
    expect(html).toContain('mehmet@hs01.kep.tr');
    expect(html).toContain('Meslek odası');
    expect(html).toContain('href="https://www.tesk.org.tr/kurallar"');
    expect(html).toContain('href="https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it('tacirde Unvan ve MERSİS', () => {
    const html = renderToStaticMarkup(
      <ImprintSection rows={availableImprintRows({ name: 'X', legal: { ...legal, legalEntityKind: 'merchant', legalName: 'Bozok Gıda Ltd. Şti.', mersisNo: '0123456789012345' } })} />,
    );
    expect(html).toContain('Unvan');
    expect(html).toContain('MERSİS no');
    expect(html).not.toContain('Ad-soyad');
  });

  it('enjeksiyon: kötü ETBİS kimliği ve https olmayan bağlantı çizilmez', () => {
    const bad = { ...legal, codeOfConductUrl: 'javascript:alert(1)', etbisVerificationId: '"><img src=x onerror=alert(1)>' };
    const html = renderToStaticMarkup(<ImprintSection rows={availableImprintRows({ name: 'X', legal: bad })} etbisUrl={imprintEtbisUrl(bad)} />);
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('ETBİS');
  });

  it('satıra elle konmuş https olmayan bağlantı anchor olmaz', () => {
    const html = renderToStaticMarkup(<ImprintSection rows={[{ label: 'X', value: 'tıkla', href: 'javascript:alert(1)' }]} />);
    expect(html).not.toContain('<a');
  });
});

describe('EtbisBadge', () => {
  it('yalnız etbis.eticaret.gov.tr doğrulama bağlantısını çizer', () => {
    expect(renderToStaticMarkup(<EtbisBadge url="https://etbis.eticaret.gov.tr/sitedogrulama/ABC123DEF456" />)).toContain("ETBİS&#x27;e kayıtlıdır");
    expect(renderToStaticMarkup(<EtbisBadge url="https://evil.com/sitedogrulama/ABC123DEF456" />)).toBe('');
    expect(renderToStaticMarkup(<EtbisBadge url="javascript:alert(1)" />)).toBe('');
  });
});

describe('StoreLegalLinks', () => {
  it('dört belgeye bağlantı: işlem rehberi dahil', () => {
    const html = renderToStaticMarkup(<StoreLegalLinks slug="bozok-pide" />);
    for (const doc of ['aydinlatma', 'on-bilgilendirme', 'mesafeli-satis', 'islem-rehberi']) expect(html).toContain(`/s/bozok-pide/yasal/${doc}`);
    expect(html).toContain('İşlem rehberi');
  });
});

describe('şikâyet yolu satıcıya yönlenir (00 §9 "Kırmızı çizgi korumaları" madde 5)', () => {
  it('İletişim bölümünde satıcının telefonu ve e-postası; platform satıcı adına yanıt vermez', () => {
    const complaint = complaintContact({ name: 'Bozok Pide', legal });
    expect(complaint).not.toBeNull();
    const html = renderToStaticMarkup(<ImprintSection rows={availableImprintRows({ name: 'Bozok Pide', legal })} complaint={complaint} />);
    expect(html).toContain('Talep ve şikâyet');
    expect(html).toContain('href="tel:+903542120000"');
    expect(html).toContain('href="mailto:iletisim@bozok.test"');
    expect(html).toContain('doğrudan satıcıya (Mehmet Yılmaz)');
    expect(html).toContain('satıcı adına şikâyet yanıtlamaz');
    expect(html).not.toMatch(/yemekgelsin\.net\/(destek|iletisim|sikayet)/);
  });

  it('telefon ve e-posta yoksa şikâyet kutusu çizilmez; künye satırları yoksa ve şikâyet varsa bölüm yine çizilir', () => {
    expect(complaintContact({ name: 'X', legal: {} })).toBeNull();
    expect(renderToStaticMarkup(<ImprintSection rows={[]} complaint={null} />)).toBe('');
    const onlyPhone = complaintContact({ name: 'X', legal: {}, phone: '+905321112233' });
    expect(onlyPhone).toMatchObject({ email: null, phone: { href: 'tel:+905321112233' } });
    expect(renderToStaticMarkup(<ImprintSection rows={[]} complaint={onlyPhone} />)).toContain('Talep ve şikâyet');
  });

  it('bozuk ya da zararlı değer bağlantıya dönüşmez; ad metin olarak basılır', () => {
    const bad = complaintContact({
      name: '<img src=x onerror=alert(1)>',
      legal: { email: 'javascript:alert(1)', phone: 'javascript:alert(1)' },
    });
    expect(bad).toBeNull();
    const c = complaintContact({ name: '<b>Ad</b>', legal: { email: 'a@b.test' } });
    const html = renderToStaticMarkup(<ImprintSection rows={[]} complaint={c} />);
    expect(html).not.toContain('<b>Ad</b>');
    expect(html).toContain('&lt;b&gt;Ad&lt;/b&gt;');
  });
});
