// Çerez politikası, API'nin gerçekten yazdığı çerezleri listeler (adlar API kaynağından okunur; yeni çerez eklenip sayfa
// güncellenmezse bu test düşer).

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CookiePage from './page';

const API_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../api/src');

function cookieNames(): string[] {
  const names = new Set<string>();
  for (const f of readdirSync(API_SRC, { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.ts')) continue;
    const src = readFileSync(join(API_SRC, f), 'utf8');
    for (const m of src.matchAll(/_COOKIE = '([^']+)'/g)) names.add(m[1]!);
    for (const m of src.matchAll(/CookieName = \(slug: string\) => `([^$`]+)\$\{slug\}`/g)) names.add(m[1]!);
  }
  return [...names].sort();
}

describe('çerez politikası', () => {
  const html = renderToStaticMarkup(<CookiePage />);

  it('kullanılan her çerez adıyla yazılı', () => {
    const names = cookieNames();
    expect(names).toEqual(['sf_cust_', 'sf_link_', 'sid', 'sid_admin']);
    for (const n of names) expect(html, n).toContain(`<strong>${n}${n.endsWith('_') ? '…' : ''}</strong>`);
    expect(html).not.toContain('sfs');
  });

  it('90 günlük hatırlama çerezi zorunlu diye geçmez; süresi ve silme yolu yazılı', () => {
    const optional = html.slice(html.indexOf('Sizin seçiminizle'), html.indexOf('Tarayıcı depolaması'));
    expect(optional).toMatch(/sf_cust_[\s\S]*90 gün[\s\S]*Bu cihazı unut/);
    expect(html.slice(0, html.indexOf('Sizin seçiminizle'))).not.toContain('sf_cust_');
  });
});
