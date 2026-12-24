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

  it('duyurusu beklenmeyen yeni sürümde de neyin değiştiği yazar; esaslı değişiklik yoksa hak kaybı ima edilmez', () => {
    const m = dpaBandModel({ ...base, currentVersion: '2026-12-26', acceptedVersion: '2026-12-25' });
    expect(m?.message).toMatch(/Değişen: .*Gmail.*Bu değişiklik haklarınızı ve yükümlülüklerinizi etkilemez\./);
    expect(m?.message).not.toMatch(/paketinizi panelden|fesih/);
  });

  it('esaslı değişiklik birikmişse hepsi yazar ve "değişmedi/etkilemez" denmez (24 → 26)', () => {
    const old = dpaBandModel({ ...base, currentVersion: '2026-12-26', acceptedVersion: '2026-12-24' });
    expect(old?.message).toMatch(/Gmail.*paketinizi panelden seçip iptal edebilirsiniz/);
    expect(old?.message).toMatch(/ceza ödemeden fesih hakkınız/);
    expect(old?.message).not.toMatch(/değişmedi|etkilemez/);
  });

  it('ön bildirimde erken kabul, araya giren esaslı olmayan sürümü de kapsar: o da yazar, tarih yalnız esaslı değişikliğe bağlıdır', () => {
    const upcoming = { effectiveAt: '2027-01-24T21:00:00.000Z', summary: 'paketinizi panelden seçip iptal edebilirsiniz' };
    const m = dpaBandModel({ ...base, currentVersion: '2026-12-26', acceptedVersion: '2026-12-24', upcoming });
    expect(m?.kind).toBe('upcoming');
    expect(m?.message).toMatch(/değişiyor: paketinizi panelden seçip iptal edebilirsiniz\. .*Ayrıca yasal metinlerde güncellenenler: .*Gmail.*ürün çıkarma eklendi\.$/);
    // Esaslı sürümün özeti iki kez yazılmaz
    expect(m?.message).not.toContain('veri silme takvimi');
    expect(dpaBandModel({ ...base, currentVersion: '2026-12-25', acceptedVersion: '2026-12-24', upcoming })?.message).not.toContain('Ayrıca');
  });
});

describe('dpaAdminBadge', () => {
  it('kabul, yeni sürüm bekliyor, kabul yok', () => {
    expect(dpaAdminBadge({ ...base, accepted: true, acceptedVersion: base.currentVersion })).toEqual({ label: 'Kabul edildi', variant: 'success' });
    expect(dpaAdminBadge({ ...base, acceptedVersion: '2026-09-28-taslak' })).toEqual({ label: 'Yeni sürüm bekliyor', variant: 'warning' });
    expect(dpaAdminBadge(base)).toEqual({ label: 'Kabul edilmedi', variant: 'danger' });
  });
});
