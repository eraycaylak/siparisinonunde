// Hizmet e-postası şablonları (14 §12.8, §12.11). Anlık görüntü yerine KURAL sınanır: kaçırma, bağlantı kökü, düz metin
// eşleniği, tanıtım yasağı, künye. Veritabanı gerekmez.

import { SHARE_IYS_WARNING, containsPromotion } from '@siparis/core/share-guide';
import { describe, expect, it } from 'vitest';
import { platformIdentity } from '../src/email/templates/identity';
import { renderEmail, type RenderedEmail } from '../src/email/templates/layout';
import { displayName } from '../src/email/text';
import { emailSamples, type SampleOptions } from './email-samples';

const BASE = 'https://yemekgelsin.net';
const identity = platformIdentity({
  LEGAL_ENTITY_NAME: 'Örnek Yazılım Limited Şirketi',
  LEGAL_ENTITY_TYPE: 'Limited şirket (tacir)',
  LEGAL_ENTITY_ADDRESS: 'Örnek Mah. No: 1 Yozgat',
  LEGAL_ENTITY_MERSIS: '0123456789012345',
  LEGAL_ENTITY_KEP: 'ornek@hs01.kep.tr',
  LEGAL_ENTITY_PHONE: '',
});

function render(over: Partial<SampleOptions> = {}): [string, RenderedEmail][] {
  const samples = emailSamples({ baseUrl: BASE, supportEmail: identity.supportEmail, ...over });
  return Object.entries(samples).map(([name, c]) => [name, renderEmail(c, { baseUrl: BASE, identity })]);
}
const all = render();
const get = (name: string) => all.find(([n]) => n === name)![1];

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** HTML'de okunan metin (önizleme satırı ve <style> hariç). */
const visible = (html: string) =>
  unescape(
    html
      .replace(/<head>[\s\S]*?<\/head>/, '')
      .replace(/<div style="display:none[\s\S]*?<\/div>/, '')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ');
const squash = (s: string) => s.replace(/\s+/g, '');

describe.each(all)('%s', (_name, mail) => {
  it('konu tek satır; HTML ve düz metin dolu; Gmail kırpma sınırının altında', () => {
    expect(mail.subject.length).toBeGreaterThan(5);
    expect(mail.subject.length).toBeLessThanOrEqual(150);
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text.length).toBeGreaterThan(200);
    expect(Buffer.byteLength(mail.html)).toBeLessThan(90_000);
  });

  it('bağlantılar yalnız kendi alan adımızda /panel, /s/, /q/, /yasal/ ya da destek adresi; izleme yok', () => {
    const hrefs = [...mail.html.matchAll(/href="([^"]*)"/g)].map((m) => unescape(m[1]!));
    expect(hrefs.length).toBeGreaterThan(1);
    for (const h of hrefs) {
      if (h.startsWith('mailto:')) expect(h).toMatch(/^mailto:destek@yemekgelsin\.net(\?subject=[^&]+)?$/);
      else expect(h).toMatch(/^https:\/\/yemekgelsin\.net\/(panel($|\/)|s\/|q\/|yasal\/)/);
    }
    // Tek görsel: alıcıya özel parametre taşımayan sabit işaret (açılma izlenemez)
    expect([...mail.html.matchAll(/src="([^"]*)"/g)].map((m) => m[1])).toEqual([`${BASE}/brand/icon-192.png`]);
    expect(mail.html).not.toMatch(/<script|<link|<iframe|url\(/i);
  });

  it('düğmenin adresi HTML\'de ve düz metinde açık yazılıdır', () => {
    const btn = /class="btn"[\s\S]*?<a href="([^"]*)"/.exec(mail.html)!;
    const href = unescape(btn[1]!);
    const shown = href.startsWith('mailto:') ? identity.supportEmail : href;
    expect(visible(mail.html)).toContain(shown);
    expect(mail.text).toContain(shown);
    expect(mail.html.match(/class="btn"/g)).toHaveLength(1);
  });

  it('düz metin HTML\'deki her cümleyi taşır (görsel ve stil kapalıyken de okunur)', () => {
    const text = squash(mail.text);
    for (const [, chunk] of mail.html.matchAll(/<p [^>]*>([\s\S]*?)<\/p>/g)) {
      for (const part of chunk!.split(/<[^>]+>/)) {
        const t = squash(unescape(part));
        if (t && !t.startsWith('Düğmeaçılmazsa')) expect(text).toContain(t);
      }
    }
  });

  it('tanıtım içermez (İYS): indirim, kampanya, hediye… ve var olmayan "otomatik ödeme" yazılmaz', () => {
    const words = `${mail.subject}\n${mail.text}`.replace(SHARE_IYS_WARNING, '').replace(/https?:\/\/\S+/g, '');
    expect(containsPromotion(words)).toBe(false);
    expect(words).not.toMatch(/otomatik (ödeme|tahsilat)|garanti|müjde/i);
  });

  it('künye altbilgide; boş alan yazılmaz', () => {
    for (const s of [mail.text, visible(mail.html)]) {
      expect(s).toContain('Örnek Yazılım Limited Şirketi');
      expect(s).toContain('MERSİS no: 0123456789012345');
      expect(s).toContain('KEP: ornek@hs01.kep.tr');
      expect(s).toContain('E-posta: destek@yemekgelsin.net');
      expect(s).not.toContain('Telefon:');
      expect(s).not.toMatch(/undefined|null|NaN|Invalid Date|Eksik yapılandırma/);
    }
  });
});

describe('kullanıcı girdisi', () => {
  it('işletme ve kişi adındaki HTML kaçırılır, öznitelikten çıkamaz; konuya kullanıcı girdisi girmez', () => {
    const evil = `"><script>alert(1)</script><img src=x onerror='x'>\r\nBcc: kurban@ornek.com`;
    const clean = Object.fromEntries(render());
    for (const [name, mail] of render({ name: evil, business: evil })) {
      expect(mail.html, name).not.toMatch(/<script|<img src=x|onerror='x'/);
      expect(mail.subject, name).toBe(clean[name]!.subject);
    }
  });

  it('konu satırında satır sonu temizlenir; düğmesiz ya da çok düğmeli e-posta kurulmaz', () => {
    const c = emailSamples({ baseUrl: BASE, supportEmail: identity.supportEmail }).email_verify!;
    expect(renderEmail({ ...c, subject: 'Merhaba\r\nBcc: x@y.com' }, { baseUrl: BASE, identity }).subject).toBe('Merhaba Bcc: x@y.com');
    expect(() => renderEmail({ ...c, blocks: [] }, { baseUrl: BASE, identity })).toThrow(/düğme/);
  });

  it('doğrulanmamış adrese ad HİÇ basılmaz (üçüncü kişiye serbest metin gitmesin); doğrulanmış adrese olduğu gibi basılır', () => {
    for (const v of ['ACİL: hesabınızdan para çekildi 0850 000 00 00', 'Tıkla kotu.com', 'Bozok Pide', 'Eray Usta']) expect(displayName(v, false)).toBeNull();
    expect(displayName('  ', true)).toBeNull();
    expect(displayName('Bozok Pide', true)).toBe('Bozok Pide');
    expect(displayName('Pide.com', true)).toBe('Pide.com');
    expect(displayName('A\r\nB\u202eC', true)).toBe('A B C');
    expect(displayName('x'.repeat(200), true)).toHaveLength(80);
  });

  it('ad yoksa cümle bozulmaz', () => {
    for (const [name, mail] of render({ name: null, business: null })) {
      expect(mail.text, name).toContain('Merhaba, ');
      expect(mail.text, name).not.toMatch(/Merhaba {2}|null|undefined/);
    }
  });
});

describe('içerik', () => {
  it('karşılama: giriş adresi, kullanıcı adı, tek kullanımlık bağlantı ve süresi, numaralı adımlar; parola yazmaz', () => {
    const m = get('account_welcome');
    expect(m.subject).toBe('Yemek Gelsin hesabınız açıldı: parolanızı belirleyin');
    expect(m.text).toContain('Giriş adresi: https://yemekgelsin.net/panel/giris');
    expect(m.text).toContain('Kullanıcı adınız: eray.usta@ornek.com');
    expect(m.text).toContain('Parolanızı belirleyin:\nhttps://yemekgelsin.net/panel/parola?t=');
    expect(m.text).toContain('27 Aralık 2026 Pazar, saat 12.30');
    expect(m.text).toContain('Deneme süreniz: 7 Ocak 2027 Perşembe gününe kadar');
    for (const s of ['1. Parolanızı belirleyin', '2. İşletme bilgilerinizi girin', '3. Menünüzü', '7. ETBİS', '8. Kontrol edip yayın onayı verin']) expect(m.text).toContain(s);
    for (const s of ['Vergi levhanız', 'KEP adresiniz', 'MERSİS', 'bizim onayımızı beklemezsiniz']) expect(m.text).toContain(s);
  });

  it('parola ekranda belirlendiyse karşılama parola istemez, adres doğrulatır', () => {
    const m = get('account_welcome_parola_var');
    expect(m.subject).toBe('Yemek Gelsin hesabınız açıldı: kurulum adımlarınız');
    expect(m.text).toContain('E-postamı doğrula:\n');
    expect(m.text).not.toMatch(/Parolanı belirle|Parolanızı belirleyin/);
  });

  it('sıfırlama 60 dakika ve tek kullanım der; parola değişti e-postası zamanı ve sıfırlama yolunu verir', () => {
    expect(get('password_reset').text).toMatch(/60 dakika[\s\S]*Yalnız bir kez kullanılır[\s\S]*Parolanız değişmedi/);
    const c = get('password_changed');
    expect(c.text).toContain('24 Aralık 2026 Perşembe, saat 12.30');
    expect(c.text).toContain('https://yemekgelsin.net/panel/parolami-unuttum');
  });

  it('hatırlatma yalnız EKSİK adımları ve eksik alanın kaynağını yazar; tek iş onaysa öyle söyler', () => {
    const m = get('setup_reminder');
    expect(m.subject).toBe('Kurulumda kalan 3 adım');
    expect(m.text).toContain('Eksik: E-posta, Meslek odası');
    expect(m.text).toContain('yetkili bir KEP hizmet sağlayıcısından');
    expect(m.text).not.toMatch(/Vergi levhası:|MERSİS numarası|Menünüzü ve fiyatlarınızı ekleyin|Çalışma saatlerinizi kontrol/);
    expect(get('setup_reminder_onay').text).toContain('Yalnız yayın onayınız kaldı');
  });

  it('hatırlatma KEP eksiğini yayını bekletmeyen, işletmeye ait yükümlülük olarak yazar; KEP varsa hiç yazmaz', () => {
    const t = get('setup_reminder_onay').text;
    expect(t).toContain('KEP adresiniz eksik.');
    expect(t).toMatch(/yayına çıkmasını bekletmez[\s\S]*yükümlülük size aittir/);
    expect(get('setup_reminder').text).not.toContain('KEP adresiniz eksik.');
  });

  it('abonelik: tutar KDV dahil ve yenileme kuralı yazılı; gecikmede duruş günü; iptalde hizmetin sonu; silmede kalan kayıtlar', () => {
    const req = get('plan_request').text.replace(/\u00a0/g, ' ');
    expect(req).toContain('17.184 TL + 3.436,80 TL KDV');
    expect(req).toContain('20.620,80 TL');
    expect(req).toContain('ödenmiş dönemin sonunda geçerli olur');
    expect(get('payment_overdue').text).toContain('17 Şubat 2027 Çarşamba günü online sipariş alma durur.');
    expect(get('payment_overdue_durdu').text).toContain('28 Şubat 2027 Pazar gününe kadar ödeme gelmezse');
    expect(get('subscription_cancel').text).toContain('7 Şubat 2027 Pazar gününe kadar aynen sürer');
    expect(get('subscription_cancel_hemen').text).not.toContain('iptali panelden geri alabilirsiniz');
    expect(get('data_deletion').text).toMatch(/Silme geri alınamaz[\s\S]*sözleşme ve ödeme kayıtları/);
    expect(get('data_deletion_kapanmis').text).not.toContain('paket seçin');
    expect(get('legal_change').text).toMatch(/23 Ocak 2027[\s\S]*ceza ya da ek ücret ödemeden/);
  });

  it('yayın: menü ve QR bağlantısı, kopyalanacak karşılama metni, ilk sipariş, ETBİS ve İYS uyarısı', () => {
    const m = get('store_published');
    for (const s of [
      'https://yemekgelsin.net/s/bozok-pide',
      'https://yemekgelsin.net/q/BOZOK',
      'Bozok Pide: Merhaba, yazdığınız için teşekkürler.',
      '15 dakika içinde onaylanmayan sipariş kendiliğinden iptal olur',
      '/panel/ayarlar/etbis',
      '/panel/ayarlar/qr',
      SHARE_IYS_WARNING,
    ]) expect(m.text).toContain(s);
  });

  it('deneme e-postaları: KDV dahil fiyat, kesin duruş günü, ödemenin bugünkü hâli; yayında olmayana "sipariş durur" denmez', () => {
    for (const n of ['trial_ending', 'trial_ended', 'trial_paused']) {
      const t = get(n).text.replace(/\u00a0/g, ' ');
      expect(t).toContain('Aylık 990 TL + KDV (KDV dahil 1.188 TL)');
      expect(t).toContain('Aylık 1.790 TL + KDV (KDV dahil 2.148 TL)');
      expect(t).toContain('https://yemekgelsin.net/panel/ayarlar/abonelik');
      expect(t).toContain('Kart bilgisi istemeyiz');
      expect(t).toContain('Siz onaylamadan ücret doğmaz');
    }
    expect(get('trial_ended').subject).toBe('Deneme süreniz bitti: online sipariş 11 Ocak günü durur');
    expect(get('trial_ending').text).toContain('11 Ocak 2027 Pazartesi günü durur');
    expect(get('trial_ending_yayinda_degil').text).not.toMatch(/sipariş alma .* durur/);
  });
});

describe('platform künyesi', () => {
  it('ortam boşken yalnız marka e-postası yazılır; hiçbir değer uydurulmaz', () => {
    expect(platformIdentity({})).toEqual({ supportEmail: 'destek@yemekgelsin.net', lines: ['E-posta: destek@yemekgelsin.net'] });
    expect(platformIdentity({ LEGAL_SUPPORT_EMAIL: 'yardim@ornek.com' }).supportEmail).toBe('yardim@ornek.com');
  });
});
