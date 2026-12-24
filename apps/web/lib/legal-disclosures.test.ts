// Yasal metinler ürünün gerçekte yaptığını söyler (08 §2.4, §2.11): iletinin gittiği yer, mesajın ve SMS'in içeriği, ortak
// numaranın yönlendirme kaydı, personel kaydının süresi. Sayfalar çizilip düz metni okunur.

import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { m05Received, m09OnTheWay, sms02Accepted, sms03aRejected } from '@siparis/core';
import { KVKK_RIGHTS } from '@siparis/core/legal/kvkk-rights';
import SubprocessorsPage from '@/app/(marketing)/yasal/alt-isleyenler/page';
import PrivacyPage from '@/app/(marketing)/yasal/gizlilik/page';
import TransactionGuidePage from '@/app/(marketing)/yasal/islem-rehberi/page';
import KvkkPage from '@/app/(marketing)/yasal/kvkk-aydinlatma/page';
import DistanceSalesTemplatePage from '@/app/(marketing)/yasal/mesafeli-satis-sablonu/page';
import PanelUsersNoticePage from '@/app/(marketing)/yasal/panel-kullanicilari/page';

const text = (page: ComponentType) =>
  renderToStaticMarkup(createElement(page))
    .replace(/<\/(p|li|h2|dd|dt)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[^\S\n]+/g, ' ');
const kvkk = text(KvkkPage);
const privacy = text(PrivacyPage);
const staff = text(PanelUsersNoticePage);
const processors = text(SubprocessorsPage);

describe('destek adresine yazılan e-postanın gittiği yer', () => {
  it.each([
    ['kvkk-aydinlatma', kvkk],
    ['gizlilik', privacy],
    ['panel-kullanicilari', staff],
  ])('%s: Google LLC (Gmail, yurt dışı) alıcı, amacı ve süresi yazar; m.9 dayanağı tamamlanmış gibi gösterilmez', (_name, page) => {
    expect(page).toMatch(/Google LLC \(Gmail, yurt dışı\)/);
    expect(page).toMatch(/destek adresimize yazdığınız e-posta/i);
    expect(page).toMatch(/son yazışmadan[^\n]*2 yıl/);
    expect(page).toMatch(/Gmail[^\n]*dayana[^\n]*henüz tamamlanmadı/);
    // Kutunun kendisi (kişisel adres) hiçbir metinde geçmez
    expect(page).not.toMatch(/@gmail\./i);
  });
});

describe('mesajların içeriği', () => {
  it('alt işleyen listesi: WhatsApp mesajında ürün, tutar ve ödeme yöntemi gider', () => {
    const sent = [
      m05Received({ isletme: 'A', no: '#1', kalemler: '• 2× Lahmacun (acılı)', toplam: '300 TL', odeme: 'Kapıda nakit', trackingUrl: 'https://x.test/t' }).body,
      m09OnTheWay({ kurye: 'Burak', dk: 10, odemeDetay: 'Kapıda nakit', no: '#1', trackingUrl: 'https://x.test/t' }).body,
    ].join('\n');
    expect(sent).toMatch(/Lahmacun \(acılı\)[\s\S]*300 TL[\s\S]*Kapıda nakit[\s\S]*Burak/);
    expect(processors).not.toMatch(/yalnız takip sayfasında gösterilir/);
    expect(processors).toMatch(/ürünler ve seçenekleri, tutar, ödeme yöntemi[^\n]*kuryenin adı/);
    expect(processors).toContain('adres ve telefon numarası tekrarlanmaz');
  });

  it('alt işleyen listesi: SMS\'te sipariş numarası, tahmini saat ve sebep de gider', () => {
    const sent = [
      sms02Accepted({ isletme: 'A', no: '#1047', saat: '19.40', takipLink: 'https://x.test/t' }),
      sms03aRejected({ isletme: 'A', no: '#1047', sebep: 'aradık ulaşamadık', subeTel: '0354 000 00 00' }),
    ].join('\n');
    expect(sent).toMatch(/#1047[\s\S]*19\.40[\s\S]*aradık ulaşamadık[\s\S]*0354/);
    expect(processors).toMatch(/doğrulama kodu, sipariş numarası ve durumu, tahmini saat, varsa ret ya da iptal sebebi/);
    expect(processors).toContain('Mesajda müşterinin adresi ve sipariş ettiği ürünler yer almaz');
  });
});

describe('ortak WhatsApp numarasının yönlendirme kaydı', () => {
  it('platform aydınlatması kaydı, amacını, süresini, sorumlusunu ve başvuru yolunu yazar', () => {
    const section = kvkk.slice(kvkk.indexOf('Ortak WhatsApp numarasına yazanlar'), kvkk.indexOf('Haklarınız (m.11)'));
    expect(section).toMatch(/veri sorumlusu Yemek Gelsin’dir/);
    expect(section).toMatch(/son yazıştığınız işletmeler/);
    expect(section).toMatch(/24 ay sonra silinir/);
    expect(section).toMatch(/30 gün sonra silinir/);
    expect(section).toContain('m.5/2-f');
    expect(section).toMatch(/@yemekgelsin\.net/);
  });
  it('gizlilik: bağlanamayan mesajın işletme panelinde görüneceği söylenmez', () => {
    expect(privacy).toMatch(/Hiçbir işletmeye bağlanamayan mesajlar[^\n]*veri sorumlusu Yemek Gelsin’dir/);
  });
});

describe('KVKK m.11 hakları', () => {
  it('iki sayfa da dokuz hakkı eksiksiz, aynı listeden gösterir', () => {
    expect(KVKK_RIGHTS).toHaveLength(9);
    for (const right of KVKK_RIGHTS) {
      expect(kvkk).toContain(right);
      expect(staff).toContain(right);
    }
    expect(KVKK_RIGHTS.join(' ')).toMatch(/üçüncü kişilere bildirilmesini isteme[\s\S]*Münhasıran otomatik sistemlerle/);
  });
});

describe('personel ve kurye kaydının süresi', () => {
  it('siparişteki iş kaydı ile güvenlik kaydı ayrı yazılır; ayrılan personelin hesabı 30 gün sonra silinir', () => {
    expect(staff).not.toContain('İşlem ve güvenlik kayıtları: 2 yıl.');
    expect(staff).toMatch(/Siparişlerdeki iş kaydınız[^\n]*sipariş kaydı durduğu sürece/);
    expect(staff).toContain('Güvenlik ve denetim kayıtları: 2 yıl.');
    expect(staff).toMatch(/başka işletmeniz kalmazsa[^\n]*30 gün sonra silinir/);
  });
});

describe('sözleşme şablonu ve işlem rehberi', () => {
  it('şablon: gel-al ödemesi teslim alırken; onaydan sonra ürün yalnız müşterinin onayıyla çıkar', () => {
    const t = text(DistanceSalesTemplatePage);
    expect(t).toMatch(/gel-al siparişlerde[^\n]*teslim alırken/i);
    expect(t).toMatch(/onayınızı alarak[^\n]*ürün çıkarabilir[^\n]*yalnız azalır/);
  });
  it('rehber: önceden bildirim hak ve yükümlülükleri etkileyen değişiklik içindir (kullanım koşullarıyla aynı kural)', () => {
    expect(text(TransactionGuidePage)).toMatch(/Hak ve yükümlülüklerinizi etkileyen[^\n]*en az 30 gün önce/);
  });
});
