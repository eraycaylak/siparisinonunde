import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());

describe('panelde yeni sürüm uyarısı', () => {
  it('ilk görülen sürüm uyarı çıkarmaz, sonraki farklı sürüm çıkarır; yayın geri alınırsa kalkar', async () => {
    const v = await import('./app-version');
    v.noteServerVersion('a1');
    v.noteServerVersion('a1');
    expect(v.isNewVersionReady()).toBe(false);
    v.noteServerVersion('b2');
    expect(v.isNewVersionReady()).toBe(true);
    v.noteServerVersion('a1');
    expect(v.isNewVersionReady()).toBe(false);
  });

  it('sürüm taşımayan ping (eski sunucu, yerel geliştirme) yok sayılır', async () => {
    const v = await import('./app-version');
    for (const x of [undefined, null, '', 3]) v.noteServerVersion(x);
    v.noteServerVersion('a1');
    v.noteServerVersion(undefined);
    expect(v.isNewVersionReady()).toBe(false);
  });
});
