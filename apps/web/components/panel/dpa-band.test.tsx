// Panel DPA bandının görünümü (00 §9 "DPA kabul kaydı"): kapatma düğmesi yok, metne bağlantı var, kabul düğmesi
// yalnız kabul edebilen oturumda (owner + kişisel oturum) görünür.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PanelDpaStatusResponse } from '@siparis/core';
import { DpaBandView } from './dpa-band';

const status = (over: Partial<PanelDpaStatusResponse> = {}): PanelDpaStatusResponse => ({
  currentVersion: '2026-12-11-taslak',
  accepted: false,
  acceptedVersion: null,
  acceptedAt: null,
  acceptedByName: null,
  textDigest: null,
  canAccept: true,
  upcoming: null,
  ...over,
});

describe('DpaBandView', () => {
  it('kabul yoksa kapatılamayan bant: metin bağlantısı + kabul düğmesi', () => {
    const html = renderToStaticMarkup(<DpaBandView status={status()} />);
    expect(html).toContain('henüz kabul etmediniz');
    expect(html).toContain('href="/yasal/dpa"');
    expect(html).toContain('href="/yasal/kullanim-kosullari"');
    expect(html).toContain('İkisini de okudum, kabul ediyorum');
    expect(html).not.toMatch(/Kapat|aria-label="Kapat"/);
  });

  it('kabul edildiyse hiçbir şey çizilmez', () => {
    expect(renderToStaticMarkup(<DpaBandView status={status({ accepted: true, acceptedVersion: '2026-12-11-taslak' })} />)).toBe('');
  });

  it('yeni sürümde bant geri gelir', () => {
    const html = renderToStaticMarkup(<DpaBandView status={status({ acceptedVersion: '2026-09-28-taslak' })} />);
    expect(html).toContain('yeni sürümü yayımlandı');
  });

  it('yürürlüğe girmemiş değişiklikte tarih ve özet yazar (30 gün ön bildirim)', () => {
    const html = renderToStaticMarkup(
      <DpaBandView status={status({ acceptedVersion: 'eski', upcoming: { effectiveAt: '2027-02-01T09:00:00.000Z', summary: 'yeni alt işleyen eklendi' } })} />,
    );
    expect(html).toContain('Koşullar 1 Şubat 2027 tarihinde değişiyor: yeni alt işleyen eklendi.');
    expect(html).toContain('eski koşullar geçerlidir');
  });

  it('destek görünümünde kabul düğmesi yok, not var', () => {
    const html = renderToStaticMarkup(<DpaBandView status={status({ canAccept: false })} />);
    expect(html).not.toContain('okudum, kabul ediyorum');
    expect(html).toContain('yalnız işletme sahibi kendi hesabıyla');
  });
});
