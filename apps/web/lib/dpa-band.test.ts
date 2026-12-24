// Panel DPA bandının kararı ve admin rozeti (00 §9 "DPA kabul kaydı").

import { describe, expect, it } from 'vitest';
import type { PanelDpaStatusResponse } from '@siparis/core';
import { dpaAdminBadge, dpaBandModel } from './dpa-band';

const base: PanelDpaStatusResponse = {
  currentVersion: '2026-12-11-taslak',
  accepted: false,
  acceptedVersion: null,
  acceptedAt: null,
  acceptedByName: null,
  textDigest: null,
  canAccept: true,
  upcoming: null,
};

describe('dpaBandModel', () => {
  it('yürürlükteki sürüm kabul edildiyse bant yok', () => {
    expect(dpaBandModel({ ...base, accepted: true, acceptedVersion: base.currentVersion })).toBeNull();
    expect(dpaBandModel(null)).toBeNull();
    expect(dpaBandModel(undefined)).toBeNull();
  });

  it('hiç kabul yoksa "henüz kabul etmediniz"', () => {
    const m = dpaBandModel(base);
    expect(m?.kind).toBe('missing');
    expect(m?.message).toMatch(/henüz kabul etmediniz/);
  });

  it('eski sürüm kabul edildiyse (yeni sürüm yayını) bant geri gelir: "yeni sürüm"', () => {
    const m = dpaBandModel({ ...base, acceptedVersion: '2026-09-28-taslak', acceptedAt: '2026-10-01T09:00:00.000Z' });
    expect(m?.kind).toBe('new_version');
    expect(m?.message).toMatch(/Yasal metinlerimizin yeni sürümü yayımlandı/);
    // Yalnız DPA değişmiş gibi yazılmaz; hizmetin duracağı ima edilmez (küresel sürüm)
    expect(m?.message).not.toMatch(/sözleşmesinin \(DPA\) yeni sürümü|devam edebilmemiz/);
    expect(m?.message).toContain('Değişiklikler');
  });
});

describe('dpaAdminBadge', () => {
  it('kabul, yeni sürüm bekliyor, kabul yok', () => {
    expect(dpaAdminBadge({ ...base, accepted: true, acceptedVersion: base.currentVersion })).toEqual({ label: 'Kabul edildi', variant: 'success' });
    expect(dpaAdminBadge({ ...base, acceptedVersion: '2026-09-28-taslak' })).toEqual({ label: 'Yeni sürüm bekliyor', variant: 'warning' });
    expect(dpaAdminBadge(base)).toEqual({ label: 'Kabul edilmedi', variant: 'danger' });
  });
});
