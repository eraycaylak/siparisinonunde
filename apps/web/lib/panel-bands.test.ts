import { describe, expect, it } from 'vitest';
import { accountBand, planMailto, showsSetupBand } from './panel-bands';

const NOW = new Date('2026-12-23T09:00:00.000Z');
const tenant = (lifecycleStage: string, trialEndsAt: string | null = null) =>
  ({ name: 'Bozok & Oğulları', lifecycleStage, trialEndsAt, webLiveAt: null }) as Parameters<typeof accountBand>[0] & Parameters<typeof showsSetupBand>[0];

describe('hesap bandı (14 §12.9)', () => {
  it('sipariş almanın durduğu aşamalarda bunu söyler; "alınmaya devam ediyor" demez', () => {
    for (const stage of ['read_only', 'suspended', 'churned']) {
      const b = accountBand(tenant(stage), NOW);
      expect(b?.tone, stage).toBe('alarm');
      expect(b?.text, stage).toMatch(/sipariş alma durdu|sipariş alınmıyor/);
      expect(b?.text, stage).not.toMatch(/devam ediyor|dakikalar içinde/);
    }
  });

  it('deneme bitmeden önceki 3 gün, bittikten sonraki 3 gün ve sonrası', () => {
    expect(accountBand(tenant('trial', '2026-12-30T09:00:00.000Z'), NOW)).toBeNull();
    expect(accountBand(tenant('trial', '2026-12-25T09:00:00.000Z'), NOW)?.id).toBe('trial_ending');
    const ended = accountBand(tenant('trial', '2026-12-22T09:00:00.000Z'), NOW);
    expect(ended).toMatchObject({ id: 'trial_ended', tone: 'alarm' });
    expect(ended?.text).toMatch(/22 Ara.* günü bitti\. 25 Ara.* gününe kadar/);
    expect(accountBand(tenant('trial', '2026-12-20T08:00:00.000Z'), NOW)?.text).toMatch(/bu gece durur/);
    // Panelde paket ekranı yok: metin nasıl seçileceğini ve adresi söyler
    for (const at of ['2026-12-25T09:00:00.000Z', '2026-12-22T09:00:00.000Z', '2026-12-20T08:00:00.000Z']) {
      const b = accountBand(tenant('trial', at), NOW);
      expect(b?.text).toContain('destek@yemekgelsin.net adresine yazarak');
      expect(b?.action.label).toBe('Paket için yazın');
    }
  });

  it('ödeyen, pilot ve kurulumdaki işletmede bant yok', () => {
    for (const stage of ['active', 'pilot', 'onboarding', 'past_due']) expect(accountBand(tenant(stage, '2026-12-01T00:00:00.000Z'), NOW), stage).toBeNull();
    expect(accountBand(null, NOW)).toBeNull();
  });

  it('paket düğmesi hazır konulu e-postadır; işletme adı kaçırılır', () => {
    expect(planMailto('Bozok & Oğulları')).toBe('mailto:destek@yemekgelsin.net?subject=Paket%20se%C3%A7imi%3A%20Bozok%20%26%20O%C4%9Fullar%C4%B1');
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
