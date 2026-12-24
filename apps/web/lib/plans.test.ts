import { PLAN_LIMITS, SELECTABLE_PLANS, planPrice } from '@siparis/core/plans';
import { describe, expect, it } from 'vitest';
import { PLANS, PLAN_MATRIX, founderMonthly, getPlan, withVat, yearlyMonthly, yearlyTotal } from './plans';

// 00 §8 ve 05 C.3.3 tablosu.
describe('paket fiyatları', () => {
  it('Esnaf', () => {
    const p = getPlan('esnaf');
    expect(withVat(p.monthlyTl)).toBe(1188);
    expect(yearlyTotal(p)).toBe(9504);
    expect(withVat(yearlyTotal(p))).toBe(11404.8);
    expect(yearlyMonthly(p)).toBe(792);
    expect(founderMonthly(p)).toBe(693);
    expect(withVat(founderMonthly(p))).toBe(831.6);
  });
  it('Pro', () => {
    const p = getPlan('pro');
    expect(withVat(p.monthlyTl)).toBe(2148);
    expect(yearlyTotal(p)).toBe(17184);
    expect(withVat(yearlyTotal(p))).toBe(20620.8);
    expect(yearlyMonthly(p)).toBe(1432);
    expect(founderMonthly(p)).toBe(1253);
    expect(withVat(founderMonthly(p))).toBe(1503.6);
  });
  it('Zincir', () => {
    const p = getPlan('zincir');
    expect(withVat(p.monthlyTl)).toBe(3588);
    expect(yearlyTotal(p)).toBe(28704);
    expect(withVat(yearlyTotal(p))).toBe(34444.8);
    expect(yearlyMonthly(p)).toBe(2392);
    expect(founderMonthly(p)).toBe(2093);
    expect(withVat(founderMonthly(p))).toBe(2511.6);
  });
});

describe('site ile panel aynı şeyi söyler', () => {
  it('panelde ödenecek tutar sitede yazan KDV dahil tutardır', () => {
    for (const code of SELECTABLE_PLANS) {
      const p = getPlan(code);
      expect(planPrice(code, 'monthly').grossKurus, code).toBe(Math.round(withVat(p.monthlyTl) * 100));
      expect(planPrice(code, 'yearly').grossKurus, code).toBe(Math.round(withVat(yearlyTotal(p)) * 100));
      expect(planPrice(code, 'monthly', 3000).grossKurus, code).toBe(Math.round(withVat(founderMonthly(p)) * 100));
    }
    expect(PLANS.filter((p) => p.availableNow).map((p) => p.code)).toEqual([...SELECTABLE_PLANS]);
  });

  it('paket sınırları API ile aynı tablodan yazılır', () => {
    const { maxZones, maxUsers } = PLAN_LIMITS.esnaf;
    expect(getPlan('esnaf').highlights).toContain(`En fazla ${maxZones} teslimat bölgesi, ${maxUsers} kullanıcı`);
    const rows = PLAN_MATRIX.flatMap((g) => g.rows);
    expect(rows.find((r) => r.label.startsWith('Teslimat bölgeleri'))?.esnaf).toBe('En fazla 3');
    expect(rows.find((r) => r.label === 'Kullanıcılar ve roller')?.esnaf).toBe('2 kullanıcı');
    expect(rows.find((r) => r.label.startsWith('Kurye ekranı'))).toMatchObject({ esnaf: false, pro: true });
  });
});
