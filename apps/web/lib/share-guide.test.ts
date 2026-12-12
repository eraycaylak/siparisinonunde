import { describe, expect, it } from 'vitest';
import { SHARE_IYS_WARNING, containsPromotion, shareTexts } from './share-guide';

describe('menü linki paylaşım rehberi (00 §9 "Kırmızı çizgi korumaları" madde 2)', () => {
  const url = 'https://yemekgelsin.net/q/ABC123';
  const t = shareTexts('Yozgat Pide', url);

  it('her hazır metin menü bağlantısını taşır', () => {
    for (const text of [t.welcome, t.quickReply, t.instagramBio]) expect(text).toContain(url);
    expect(t.welcome).toContain('Yozgat Pide');
    expect(t.quickReplyShortcut).toBe('menu');
  });

  it('hazır metinler tanıtım içermez (düz menü linki ticari ileti değildir)', () => {
    for (const text of [t.welcome, t.quickReply, t.instagramBio]) expect(containsPromotion(text)).toBe(false);
    expect(containsPromotion('Bu hafta %20 indirim')).toBe(true);
    expect(containsPromotion('Kampanyamızı kaçırmayın')).toBe(true);
  });

  it('İYS uyarısı onay ve İYS kaydını, toplu gönderim yapılmadığını söyler', () => {
    expect(SHARE_IYS_WARNING).toMatch(/İYS/);
    expect(SHARE_IYS_WARNING).toMatch(/onay/);
    expect(SHARE_IYS_WARNING).toMatch(/toplu gönderim yapmaz/);
  });

  it('işletme adı boşsa genel ad kullanılır', () => {
    expect(shareTexts('  ', url).welcome).toContain('İşletmemiz');
  });
});
