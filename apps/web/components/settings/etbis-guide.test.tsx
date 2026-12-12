// ETBİS rehberinin kopyalanabilir bilgi listesi (00 §9 "İşletme künyesi" madde 3).

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EtbisFactsList } from './etbis-guide';

describe('EtbisFactsList', () => {
  it('dolu değerde kopyala düğmesi, boş değerde işletme bilgilerine bağlantı', () => {
    const html = renderToStaticMarkup(
      <EtbisFactsList
        facts={[
          { label: 'E-ticaret altyapı sağlayıcısı', value: 'Yemek Gelsin' },
          { label: 'KEP adresi', value: null },
        ]}
      />,
    );
    expect(html).toContain('Yemek Gelsin');
    expect(html).toContain('aria-label="E-ticaret altyapı sağlayıcısı: kopyala"');
    expect(html).toContain('Önce işletme bilgilerinden doldurun');
    expect(html).toContain('href="/panel/ayarlar/isletme"');
  });

  it('değerler metin olarak basılır (HTML yorumlanmaz)', () => {
    const html = renderToStaticMarkup(<EtbisFactsList facts={[{ label: 'Unvan', value: '<script>alert(1)</script>' }]} />);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
