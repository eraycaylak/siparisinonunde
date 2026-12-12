// Altbilgideki "İletişim" (08 §4.7; 00 §12a madde 11 hukuki araştırması, 11.12.2026): ana sayfa dahil her pazarlama
// sayfasında künyenin iletişim alanları — e-posta, telefon, KEP, unvan ya da ad-soyad, MERSİS ya da VKN, adres —
// kapalı bir kutuda değil, "İletişim" başlığı altında doğrudan görünür. Değerler istek anındaki ortamdan okunur.

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_ENTITY_ENV } from '@/lib/legal-entity-env';
import { SiteFooter } from './site-footer';

vi.mock('next/server', () => ({ connection: vi.fn(async () => {}) }));

const KEYS = Object.values(LEGAL_ENTITY_ENV);
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function render(): Promise<string> {
  return renderToStaticMarkup(await SiteFooter());
}

function contactLabels(html: string): string[] {
  const section = /<section aria-labelledby="altbilgi-iletisim"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  return [...section.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((m) => m[1]!);
}

describe('altbilgi "İletişim"', () => {
  it('esnaf/şahısta e-posta, telefon, KEP, ad-soyad, vergi kimlik no ve adres görünür', async () => {
    process.env.LEGAL_ENTITY_TYPE = 'Şahıs şirketi';
    process.env.LEGAL_ENTITY_KEP = 'ornek@hs01.kep.tr';
    const html = await render();
    expect(html).toMatch(/<h2 id="altbilgi-iletisim"[^>]*>İletişim<\/h2>/);
    expect(contactLabels(html)).toEqual(['E-posta', 'Telefon', 'KEP adresi', 'Ad-soyad', 'Vergi / T.C. kimlik no', 'Adres']);
    expect(html).toContain('ornek@hs01.kep.tr');
    expect(html).not.toContain('<details');
    expect(html).toContain('href="/kunye"');
  });

  it('tacirde unvan ve MERSİS görünür; eksik değer uydurulmaz', async () => {
    process.env.LEGAL_ENTITY_TYPE = 'Limited şirket';
    const html = await render();
    expect(contactLabels(html)).toEqual(['E-posta', 'Telefon', 'KEP adresi', 'Unvan', 'MERSİS no', 'Adres']);
    expect(html).toContain('Eksik yapılandırma: LEGAL_ENTITY_MERSIS');
    expect(html).toContain('Eksik yapılandırma: LEGAL_ENTITY_KEP');
  });
});
