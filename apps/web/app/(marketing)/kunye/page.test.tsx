// /kunye (6563 m.3): başlık "İletişim" (08 §4.7); satırlar site.ts `legalEntityRows` tek sırasından gelir — DPA ile
// aynı 10 alan, KEP dahil (zorunlu), tacir/esnaf sırası türe göre —
// ve değerler istek anındaki ortamdan (getLegalEntity) okunur. Eskiden sayfa kendi 9 alanlık listesini tutuyordu:
// vars'a KEP girildiğinde /yasal/dpa gösteriyor, künye sayfası göstermiyordu.

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_ENTITY_ENV } from '@/lib/legal-entity-env';
import { legalEntityRows, resolveLegalEntity } from '@/lib/site';
import ImprintPage from './page';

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
  return renderToStaticMarkup(await ImprintPage());
}

describe('/kunye', () => {
  it('KEP dahil künyenin bütün alanlarını DPA ile aynı sırada gösterir', async () => {
    process.env.LEGAL_ENTITY_NAME = 'Çalışma Zamanı Unvanı';
    process.env.LEGAL_ENTITY_KEP = 'ornek@hs01.kep.tr';
    const html = await render();
    expect(html).toContain('KEP adresi');
    expect(html).toContain('ornek@hs01.kep.tr');
    expect(html).toContain('Çalışma Zamanı Unvanı');

    const labels = [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((m) => m[1]);
    expect(labels).toEqual(legalEntityRows(resolveLegalEntity({})).map((row) => row.label));
    expect(labels).toHaveLength(10);
  });

  it('künye boşsa eksik değişkeni yazar, uydurmaz; KEP de zorunludur', async () => {
    const html = await render();
    expect(html).toContain('Eksik yapılandırma: LEGAL_ENTITY_NAME');
    expect(html).toContain('Eksik yapılandırma: LEGAL_ENTITY_TAX_NO');
    expect(html).toContain('Eksik yapılandırma: LEGAL_ENTITY_KEP');
  });

  it('başlık "İletişim"; bilgiler kapalı kutuda değil (08 §4.7)', async () => {
    const html = await render();
    expect(html).toMatch(/<h1[^>]*>İletişim<\/h1>/);
    expect(html).not.toContain('<details');
  });

  it('tacirde unvan + MERSİS (MERSİS zorunlu), esnaf/şahısta ad-soyad + vergi kimlik no', async () => {
    process.env.LEGAL_ENTITY_TYPE = 'Limited şirket';
    let html = await render();
    let labels = [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((m) => m[1]);
    expect(labels.slice(0, 6)).toEqual(['E-posta', 'Telefon', 'KEP adresi', 'Unvan', 'MERSİS no', 'Vergi / T.C. kimlik no']);
    expect(html).toContain('Eksik yapılandırma: LEGAL_ENTITY_MERSIS');

    process.env.LEGAL_ENTITY_TYPE = 'Şahıs şirketi';
    html = await render();
    labels = [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((m) => m[1]);
    expect(labels.slice(0, 5)).toEqual(['E-posta', 'Telefon', 'KEP adresi', 'Ad-soyad', 'Vergi / T.C. kimlik no']);
    expect(html).not.toContain('Eksik yapılandırma: LEGAL_ENTITY_MERSIS');
  });
});
