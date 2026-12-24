import { describe, expect, it } from 'vitest';
import {
  CANCEL_REASONS,
  REJECTION_REASONS,
  cancelReasonText,
  containsLink,
  chooseSmsEncoding,
  rejectionReasonText,
  smsLatin,
  smsLength,
  smsOtpText,
  smsParts,
  smsSafeText,
  stripLinks,
  sms01Otp,
  sms02Accepted,
  sms03aRejected,
  sms03bCancelled,
  smsAdminTest,
  smsOwnerAlarm,
  smsPlatformOtp,
  SMS_OTP_MAX_LENGTH,
} from '../src/index';

const LONG = 'Yozgat Meşhur Çamlık Tesisleri Ocakbaşı ve Şömine Restoran Kafe İşletmeleri Limited Şirketi';
/** Gerçek takip bağlantısı uzunluğu (65 karakter; apps/api/src/lib/tracking.ts) */
const LINK = `https://yemekgelsin.net/t/${'A'.repeat(22)}.${'B'.repeat(16)}`;

describe('SMS karakter kuralları (Netgsm belgesi)', () => {
  it('uzunluk: başlık 5 karakter yer; TURKISH\'te "çğışĞİŞ" iki sayılır', () => {
    // POST /length örneği: "Merhaba, şifreniz 123456" + alfanümerik başlık, TURKISH → 30
    expect(smsLength('Merhaba, şifreniz 123456', 'TURKISH')).toBe(30);
    expect(smsLength('çğışĞİŞ', 'TURKISH', false)).toBe(14);
    expect(smsLength('öüÇÖÜ', 'TURKISH', false)).toBe(5);
    expect(smsLength('çğışĞİŞ', 'DEFAULT', false)).toBe(7);
  });

  it('parça sınırı: DEFAULT 160, TURKISH 155 (başlık payı dahil)', () => {
    expect(smsParts('a'.repeat(155), 'DEFAULT')).toBe(1);
    expect(smsParts('a'.repeat(156), 'DEFAULT')).toBe(2);
    expect(smsParts('a'.repeat(150), 'TURKISH')).toBe(1);
    expect(smsParts('a'.repeat(151), 'TURKISH')).toBe(2);
    expect(smsParts('', 'DEFAULT')).toBe(0);
  });

  it('Türkçe harf yalnız ek SMS harcatmıyorsa korunur', () => {
    expect(chooseSmsEncoding('Siparişiniz onaylandı')).toBe('TURKISH');
    expect(chooseSmsEncoding('ş'.repeat(100))).toBe('DEFAULT');
  });

  it('OTP metni: ASCII, tek satır, desteklenmeyen karakter "?" olmaz', () => {
    expect(smsOtpText('Köşk “Pide” 🍕 kod: 123456\n@a.b #1 [x] {y} 5₺ é')).toBe('Kosk "Pide" kod: 123456 @a.b #1 (x) (y) 5TL e');
    expect(smsOtpText('A£B§C 123456')).toBe('ABC 123456');
    expect(smsLatin('çğıöşüÇĞİÖŞÜ')).toBe('cgiosuCGIOSU');
    expect(smsSafeText('Çay • “demli” – 5₺…')).toBe('Çay - "demli" - 5TL...');
  });
});

describe('SMS metinleri tek SMS\'e sığar', () => {
  const one = (t: string) => {
    expect(smsParts(t, 'DEFAULT'), `${t.length}: ${t}`).toBe(1);
    expect(t).not.toMatch(/\n/);
    return t;
  };

  it('uzun işletme adı kısalır; kod, no, saat, bağlantı ve telefon hiç kesilmez', () => {
    const otp = one(sms01Otp({ isletme: LONG, kod: '123456' }));
    expect(otp).toMatch(/^Yozgat Meşhur .*doğrulama kodunuz: 123456\./);
    expect(smsOtpText(otp).length).toBeLessThanOrEqual(SMS_OTP_MAX_LENGTH);
    expect(smsOtpText(otp)).toMatch(/^Yozgat Meshur [\x20-\x7e]*: 123456\. /);
    const ok = one(sms02Accepted({ isletme: LONG, no: '#10482', saat: '35 dk içinde', takipLink: LINK }));
    expect(ok).toContain('#10482');
    expect(ok).toContain('35 dk içinde');
    expect(ok.endsWith(LINK)).toBe(true);
    one(smsOwnerAlarm({ isletme: LONG, no: '#10482', tutar: '1.234,56 TL' }));
    one(smsPlatformOtp({ kod: '123456', dakika: 5 }));
    one(smsAdminTest({ saat: '14.05' }));
    expect(sms01Otp({ isletme: 'Bozok Pide', kod: '654321' })).toBe('Bozok Pide sipariş doğrulama kodunuz: 654321. 5 dakika geçerlidir, kimseyle paylaşmayın.');
  });

  it('her ret/iptal sebebi (uzun serbest not dahil) tek SMS; telefon tam', () => {
    const tel = '0354 212 00 00';
    const note = 'Ustamız rahatsızlandığı için bugün fırını yakamadık, çok özür dileriz, yarın tekrar bekleriz efendim teşekkürler';
    for (const r of REJECTION_REASONS) expect(one(sms03aRejected({ isletme: LONG, no: '#10482', sebep: rejectionReasonText(r, note), subeTel: tel }))).toContain(tel);
    for (const r of CANCEL_REASONS) expect(one(sms03bCancelled({ isletme: LONG, no: '#10482', sebep: cancelReasonText(r, note), subeTel: tel, reason: r }))).toContain(tel);
  });
});

describe('SMS metninde işletmenin yazdığı bağlantı bulunmaz (onaylı başlıkla oltalama)', () => {
  it.each([
    ['E-Devlet iade edvlt-iade.co/a7', 'E-Devlet iade'],
    ['Ödül https://kotu.example/x?y=1 kazandınız', 'Ödül kazandınız'],
    ['www.kotu.qq hediye', 'hediye'],
    ['iade.çom', ''],
    ['KAMPANYA.INFO', ''],
    ['iade.\u200bcom/a', ''],
    ['odul.qwerty/a', ''],
    ['1.2.3.4/giris', ''],
    ['wa.me/905321112233', ''],
    ['aa.cobb.com.co', ''],
  ])('%s → "%s"', (name, clean) => {
    expect(containsLink(name)).toBe(true);
    expect(stripLinks(name)).toBe(clean);
  });

  it.each(['No.1 Döner', 'Dr.Döner', 'Pide 66', 'Mr.Pizza', 'Usta Gıda San.ve Tic.Ltd.Şti.', 'A.Ş. Ocakbaşı', '1/2 Ekmek Döner', 'Paşa&Co Burger', 'Saat 10.30/12.00', 'Kebapçı M.Ali'])(
    'meşru ad değişmez: %s',
    (name) => {
      expect(containsLink(name)).toBe(false);
      expect(stripLinks(name)).toBe(name);
    },
  );

  it('ad ve ret/iptal notundaki bağlantı SMS\'e girmez; bizim takip bağlantımız kalır', () => {
    expect(sms01Otp({ isletme: 'E-Devlet iade edvlt-iade.co/a7', kod: '123456' })).toMatch(/^E-Devlet iade sipariş doğrulama kodunuz: 123456/);
    expect(sms01Otp({ isletme: 'edvlt-iade.co/a7', kod: '123456' })).toMatch(/^İşletme sipariş/);
    expect(sms03aRejected({ isletme: 'Dr.Döner', no: 'A-1', sebep: 'İade için iade.co/a7 adresine girin', subeTel: '0354 212 34 56' } as never)).toMatch(/^Dr\.Döner: .*Sebep: İade için adresine girin/);
    expect(sms02Accepted({ isletme: 'x.com/a Pide', no: 'A-1', saat: '19.30', takipLink: LINK } as never)).toBe(`Pide: A-1 numaralı siparişiniz onaylandı. Tahmini teslim 19.30. Takip: ${LINK}`);
  });
});
