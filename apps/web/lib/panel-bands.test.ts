import { describe, expect, it } from 'vitest';
import { accountBand, supportMailto, showsSetupBand } from './panel-bands';

const NOW = new Date('2026-12-23T09:00:00.000Z');
const tenant = (lifecycleStage: string, trialEndsAt: string | null = null) =>
  ({ name: 'Bozok & Oğulları', lifecycleStage, trialEndsAt, webLiveAt: null }) as Parameters<typeof accountBand>[0] & Parameters<typeof showsSetupBand>[0];

describe('hesap bandı (14 §12.9)', () => {
  it('sipariş almanın durduğu aşamalarda bunu söyler; "alınmaya devam ediyor" demez', () => {
    for (const stage of ['read_only', 'suspended', 'churned']) {
      const b = accountBand(tenant(stage), 'owner', NOW);
      expect(b?.tone, stage).toBe('alarm');
      expect(b?.text, stage).toMatch(/sipariş alma durdu|sipariş alınmıyor/);
      expect(b?.text, stage).not.toMatch(/devam ediyor|dakikalar içinde/);
    }
  });

  it('deneme bitmeden önceki 3 gün, bittikten sonraki 3 gün ve sonrası', () => {
    expect(accountBand(tenant('trial', '2026-12-30T09:00:00.000Z'), 'owner', NOW)).toBeNull();
    expect(accountBand(tenant('trial', '2026-12-25T09:00:00.000Z'), 'owner', NOW)?.id).toBe('trial_ending');
    const ended = accountBand(tenant('trial', '2026-12-22T09:00:00.000Z'), 'owner', NOW);
    expect(ended).toMatchObject({ id: 'trial_ended', tone: 'alarm' });
    expect(ended?.text).toMatch(/22 Ara.* günü bitti\. 25 Ara.* gününe kadar/);
    expect(accountBand(tenant('trial', '2026-12-20T08:00:00.000Z'), 'owner', NOW)?.text).toMatch(/bu gece durur/);
    for (const at of ['2026-12-25T09:00:00.000Z', '2026-12-22T09:00:00.000Z', '2026-12-20T08:00:00.000Z']) {
      const b = accountBand(tenant('trial', at), 'owner', NOW);
      expect(b?.text).toContain('Ayarlar > Abonelik');
      expect(b?.action).toEqual({ label: 'Paket seçin', href: '/panel/ayarlar/abonelik' });
      // Abonelik ekranı yalnız sahibindir: diğer role ölü bağlantı verilmez
      const other = accountBand(tenant('trial', at), 'manager', NOW);
      expect(other?.action).toBeNull();
      expect(other?.text).toContain('işletme sahibi');
    }
  });

  it('ödeme gecikince: sipariş sürüyor, gecikirse duracağı söylenir', () => {
    const b = accountBand(tenant('past_due'), 'owner', NOW);
    expect(b).toMatchObject({ id: 'past_due', tone: 'warn', action: { href: '/panel/ayarlar/abonelik' } });
    expect(b?.text).toMatch(/ulaşmadı\. Sipariş almaya devam ediyorsunuz; ödeme gecikirse online sipariş alma durur/);
  });

  it('ödeyen, pilot ve kurulumdaki işletmede bant yok', () => {
    for (const stage of ['active', 'pilot', 'onboarding']) expect(accountBand(tenant(stage, '2026-12-01T00:00:00.000Z'), 'owner', NOW), stage).toBeNull();
    expect(accountBand(null, 'owner', NOW)).toBeNull();
  });

  it('paket düğmesi hazır konulu e-postadır; işletme adı kaçırılır', () => {
    expect(supportMailto('Paket seçimi', 'Bozok & Oğulları')).toBe('mailto:destek@yemekgelsin.net?subject=Paket%20se%C3%A7imi%3A%20Bozok%20%26%20O%C4%9Fullar%C4%B1');
  });
});

describe('"sayfanız yayında değil" bandı', () => {
  it('yalnız sahip ve yöneticide, yayından önce, kurulum sayfası dışında', () => {
    const t = tenant('trial');
    expect(showsSetupBand(t, 'owner', '/panel')).toBe(true);
    expect(showsSetupBand(t, 'manager', '/panel/menu')).toBe(true);
    expect(showsSetupBand(t, 'cashier', '/panel')).toBe(false);
    expect(showsSetupBand(t, 'owner', '/panel/kurulum')).toBe(false);
    expect(showsSetupBand({ ...t!, webLiveAt: NOW.toISOString() }, 'owner', '/panel')).toBe(false);
    expect(showsSetupBand(tenant('read_only'), 'owner', '/panel')).toBe(false);
  });
});
