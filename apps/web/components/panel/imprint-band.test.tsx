// Panel künye bandı (00 §9 "İşletme künyesi" madde 2): yalnız vitrini açık işletmede ve künye eksikken; kısa ve sarı
// (kırmızı yalnız sipariş ve bağlantı alarmıdır), kapatma düğmesi yok, işletme bilgilerine bağlantı var.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ImprintBandView } from './imprint-band';

const KEP = 'a@hs01.kep.tr';

describe('ImprintBandView', () => {
  it('vitrin açık + eksik künye: kısa sarı bant, eksik sayısı yazılır (liste ayar sayfasında)', () => {
    const html = renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: ['Meslek odası', 'Vergi numarası'], kepAddress: KEP, webLiveAt: '2026-12-01T10:00:00.000Z' }} />);
    expect(html).toContain('Künyenizde 2 eksik alan var');
    expect(html).not.toContain('Meslek odası');
    expect(html).toContain('bg-band-warn');
    expect(html).toContain('href="/panel/ayarlar/isletme"');
    expect(html).not.toMatch(/Kapat/);
  });
  it('yalnız KEP eksikse sarı bant: yasal zorunluluk söylenir, alarm değildir', () => {
    const html = renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: [], kepAddress: null, webLiveAt: '2026-12-01T10:00:00.000Z' }} />);
    expect(html).toContain('KEP yasal olarak zorunludur');
    expect(html).not.toContain('bg-band-alarm');
  });
  it('vitrin açılmamışsa bant yok (uyarı kurulum ekranında)', () => {
    expect(renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: ['Meslek odası'], kepAddress: null, webLiveAt: null }} />)).toBe('');
  });
  it('künye tamsa ya da veri yoksa bant yok', () => {
    expect(renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: [], kepAddress: KEP, webLiveAt: '2026-12-01T10:00:00.000Z' }} />)).toBe('');
    expect(renderToStaticMarkup(<ImprintBandView tenant={undefined} />)).toBe('');
  });
});
