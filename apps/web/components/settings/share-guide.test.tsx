// "Menü linkini nasıl paylaşırım" bölümü (00 §9 "Kırmızı çizgi korumaları" madde 2).

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShareGuide } from './share-guide';

describe('ShareGuide', () => {
  const html = renderToStaticMarkup(<ShareGuide businessName="Yozgat Pide" menuUrl="https://yemekgelsin.net/q/ABC123" />);

  it('dört müşteri başlatmalı yolu ve İYS uyarısını gösterir', () => {
    expect(html).toContain('Menü linkini nasıl paylaşırım?');
    for (const title of ['QR kod', 'karşılama mesajı', 'Hızlı yanıt', 'Instagram biyografisi']) expect(html).toContain(title);
    expect(html).toContain('İYS');
    expect(html).toContain('toplu gönderim yapmaz');
    expect(html).toContain('https://yemekgelsin.net/q/ABC123');
  });

  it('toplu gönderim düğmesi ya da müşteri listesine gönderim yolu yoktur', () => {
    expect(html).not.toMatch(/tüm müşteri|herkese gönder|toplu gönder(?!im yapmaz)/i);
    expect(html).not.toContain('<form');
  });

  it('bağlantı yoksa bölüm çizilmez; işletme adı metin olarak basılır', () => {
    expect(renderToStaticMarkup(<ShareGuide businessName="x" menuUrl={null} />)).toBe('');
    const xss = renderToStaticMarkup(<ShareGuide businessName="<b>x</b>" menuUrl="https://yemekgelsin.net/q/A" />);
    expect(xss).not.toContain('<b>x</b>');
  });
});
