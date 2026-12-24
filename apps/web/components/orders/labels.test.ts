import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mapAddress, mapLinks, telHref } from './labels';

describe('harita bağlantısı', () => {
  it('adres şubenin ilçe ve ilini taşır (KY-05); açık adres yoksa bağlantı metni yoktur', () => {
    expect(mapAddress({ neighborhood: 'Medrese', addressLine: 'Lise Cad. No 4', district: 'Sorgun', city: 'Yozgat' })).toBe('Medrese Mah., Lise Cad. No 4, Sorgun, Yozgat');
    expect(mapAddress({ neighborhood: null, addressLine: 'Lise Cad. No 4', district: 'Çankaya', city: 'Ankara' })).toBe('Lise Cad. No 4, Çankaya, Ankara');
    expect(mapAddress({ neighborhood: null, addressLine: null, district: 'Merkez', city: 'Yozgat' })).toBeNull();
  });

  it('konum varsa konumla, yoksa adresle arar', () => {
    expect(mapLinks({ lat: 39.8, lng: 34.8, address: 'x' }).google).toBe('https://www.google.com/maps/search/?api=1&query=39.8,34.8');
    expect(mapLinks({ address: 'Lise Cad. & 4' }).google).toContain('query=Lise%20Cad.%20%26%204');
  });

  it('adresin gittiği her harita sağlayıcısı aydınlatma metinlerinde yazılıdır (KAN-01)', () => {
    const names: Record<string, string> = { 'www.google.com': 'Google LLC (Google Haritalar' };
    const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
    const texts = [read('../../app/(marketing)/yasal/alt-isleyenler/page.tsx'), read('../../../../packages/core/src/legal/store-legal.ts')];
    for (const url of Object.values(mapLinks({ address: 'x' }))) {
      const name = names[new URL(url).host];
      expect(name, `${url} için sağlayıcı adı yok`).toBeTruthy();
      for (const t of texts) expect(t).toContain(name);
    }
  });
});

describe('telefon bağlantısı', () => {
  it('maskeli numara aranamaz (destek görünümü)', () => {
    expect(telHref('+90 532 123 45 67')).toBe('tel:+905321234567');
    expect(telHref('+90 5** *** 45 67')).toBeUndefined();
    expect(telHref(null)).toBeUndefined();
  });
});
