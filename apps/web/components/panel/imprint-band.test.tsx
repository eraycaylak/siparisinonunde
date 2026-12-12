// Panel künye bandı (00 §9 "İşletme künyesi" madde 2): yalnız vitrini açık işletmede ve künye eksikken; kırmızı,
// kapatma düğmesi yok, işletme bilgilerine bağlantı var.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ImprintBandView } from './imprint-band';

describe('ImprintBandView', () => {
  it('vitrin açık + eksik künye: kırmızı bant, eksikler listelenir', () => {
    const html = renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: ['KEP adresi'], webLiveAt: '2026-12-01T10:00:00.000Z' }} />);
    expect(html).toContain('KEP adresi');
    expect(html).toContain('bg-band-alarm');
    expect(html).toContain('href="/panel/ayarlar/isletme"');
    expect(html).not.toMatch(/Kapat/);
  });
  it('vitrin açılmamışsa bant yok (uyarı kurulum ekranında)', () => {
    expect(renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: ['KEP adresi'], webLiveAt: null }} />)).toBe('');
  });
  it('künye tamsa ya da veri yoksa bant yok', () => {
    expect(renderToStaticMarkup(<ImprintBandView tenant={{ imprintMissing: [], webLiveAt: '2026-12-01T10:00:00.000Z' }} />)).toBe('');
    expect(renderToStaticMarkup(<ImprintBandView tenant={undefined} />)).toBe('');
  });
});
