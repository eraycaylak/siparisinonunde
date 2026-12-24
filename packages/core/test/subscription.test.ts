// Abonelik takvimi (00 §9; 05 §A.2.1; 08 §2.8, §6): ödeme gecikmesi, iptal, veri silme tarihi, paket sınırları ve
// fiyat, yasal sürüm takvimi. Hepsi saf; veritabanı tarafı apps/api/test/subscription.test.ts ve offboarding.test.ts'te.

import { describe, expect, it } from 'vitest';
import {
  CANCELLABLE_STAGES,
  canTransitionLifecycle,
  cancellationDue,
  dataDeletionAt,
  defaultCancelAt,
  dunningTarget,
  heldByAdmin,
  type DataDeletionInput,
} from '../src/admin/lifecycle';
import { LEGAL_DOCUMENT_VERSION, LIFECYCLE_STAGES, SUSPENSION_REASONS, type LifecycleStage } from '../src/enums';
import { LEGAL_VERSIONS, legalEffectiveAt, legalVersionProblems, legalVersionsSince, type LegalVersion } from '../src/legal/versions';
import { PLAN_LIMITS, planLimitProblem, planLimitsFor, planPrice } from '../src/plans';

const DAY = 86_400_000;
const now = new Date('2027-03-01T01:15:00Z');
const ago = (d: number) => new Date(now.getTime() - d * DAY);
const ahead = (d: number) => ago(-d);

describe('ödeme gecikmesi (dunningTarget)', () => {
  const rows: [LifecycleStage, Date | null, LifecycleStage | null][] = [
    ['active', ahead(1), null],
    ['active', now, 'past_due'],
    // Her çağrı bir basamak: iş 60 gün durmuş olsa bile doğrudan askı yok
    ['active', ago(60), 'past_due'],
    ['past_due', ago(9), null],
    ['past_due', ago(10), 'read_only'],
    ['past_due', ago(60), 'read_only'],
    ['read_only', ago(20), null],
    ['read_only', ago(21), 'suspended'],
    ['suspended', ago(60), null],
    // Bu işin işletmesi değil
    ['pilot', ago(60), null],
    ['trial', ago(60), null],
    ['onboarding', ago(60), null],
    ['churned', ago(60), null],
    // Dönemi hiç kaydedilmemiş işletmeye dokunulmaz
    ['active', null, null],
    ['past_due', null, null],
    ['read_only', null, null],
  ];
  it.each(rows)('%s, dönem sonu %s → %s', (lifecycleStage, currentPeriodEnd, want) => {
    const got = dunningTarget({ lifecycleStage, suspensionReason: null, currentPeriodEnd, now });
    expect(got).toBe(want);
    if (got) expect(canTransitionLifecycle(lifecycleStage, got)).toBe(true);
  });
});

describe('iptal', () => {
  it('sahibin iptal edebildiği her aşamadan kapanışa geçiş vardır; pilot ve kurulumda yoktur', () => {
    for (const s of CANCELLABLE_STAGES) expect(canTransitionLifecycle(s, 'churned'), s).toBe(true);
    for (const s of ['pilot', 'onboarding', 'lead'] as const) expect(canTransitionLifecycle(s, 'churned'), s).toBe(false);
  });
  it('ödenmiş dönemin, yoksa denemenin sonunda; ikisi de geçtiyse hemen geçerli olur', () => {
    expect(defaultCancelAt({ currentPeriodEnd: ahead(12), trialEndsAt: ago(30) }, now)).toEqual(ahead(12));
    expect(defaultCancelAt({ currentPeriodEnd: null, trialEndsAt: ahead(5) }, now)).toEqual(ahead(5));
    expect(defaultCancelAt({ currentPeriodEnd: ago(3), trialEndsAt: ago(40) }, now)).toEqual(now);
    expect(defaultCancelAt({ currentPeriodEnd: null, trialEndsAt: null }, now)).toEqual(now);
  });
  it('vadesi gelmeden kapatmaz; kapanmış işletmede yeniden çalışmaz', () => {
    expect(cancellationDue({ lifecycleStage: 'active', suspensionReason: null, cancelAt: ahead(1) }, now)).toBe(false);
    expect(cancellationDue({ lifecycleStage: 'active', suspensionReason: null, cancelAt: null }, now)).toBe(false);
    expect(cancellationDue({ lifecycleStage: 'active', suspensionReason: null, cancelAt: now }, now)).toBe(true);
    expect(cancellationDue({ lifecycleStage: 'churned', suspensionReason: null, cancelAt: ago(5) }, now)).toBe(false);
  });
});

describe('yönetici askısı (heldByAdmin)', () => {
  it('politika, kötüye kullanım ve hukuk askısında vadesi gelen iptal işlemez; ödeme ve deneme kaynaklı askıda işler', () => {
    const self = ['payment', 'trial_ended', 'pilot_ended'];
    for (const suspensionReason of SUSPENSION_REASONS) {
      const held = !self.includes(suspensionReason);
      expect(heldByAdmin({ lifecycleStage: 'suspended', suspensionReason }), suspensionReason).toBe(held);
      expect(cancellationDue({ lifecycleStage: 'suspended', suspensionReason, cancelAt: ago(5) }, now), suspensionReason).toBe(!held);
    }
    expect(heldByAdmin({ lifecycleStage: 'active', suspensionReason: 'legal' })).toBe(false);
    expect(cancellationDue({ lifecycleStage: 'suspended', suspensionReason: null, cancelAt: ago(5) }, now)).toBe(true);
  });
});

describe('veri silme tarihi (dataDeletionAt)', () => {
  const base: DataDeletionInput = { lifecycleStage: 'read_only', suspensionReason: null, isDemo: false, trialEndsAt: null, currentPeriodEnd: null, cancelAt: null, now };
  const at = (o: Partial<DataDeletionInput>) => dataDeletionAt({ ...base, ...o });

  it('hizmet alan işletmede HİÇBİR girdiyle dolmaz', () => {
    for (const lifecycleStage of LIFECYCLE_STAGES.filter((s) => !['read_only', 'suspended', 'churned'].includes(s))) {
      expect(at({ lifecycleStage, trialEndsAt: ago(400), currentPeriodEnd: ago(400), cancelAt: ago(400) }), lifecycleStage).toBeNull();
    }
  });
  it('politika, kötüye kullanım ve hukuk askısında dolmaz; demo işletmede hiç dolmaz', () => {
    for (const suspensionReason of SUSPENSION_REASONS.filter((r) => r !== 'payment' && r !== 'trial_ended')) {
      expect(at({ lifecycleStage: 'suspended', suspensionReason, trialEndsAt: ago(400), currentPeriodEnd: ago(400) }), suspensionReason).toBeNull();
    }
    expect(at({ lifecycleStage: 'churned', isDemo: true })).toBeNull();
  });
  it('deneme bitişi + 90, ödenmemiş dönem + 75, iptal + 30 gün; geçmiş tarih yerine en erken 30 gün sonrası', () => {
    expect(at({ trialEndsAt: ago(3) })).toEqual(ahead(87));
    expect(at({ lifecycleStage: 'suspended', suspensionReason: 'payment', currentPeriodEnd: ago(21), trialEndsAt: ago(200) })).toEqual(ahead(54));
    expect(at({ lifecycleStage: 'churned', cancelAt: now })).toEqual(ahead(30));
    expect(at({ trialEndsAt: ago(300) })).toEqual(ahead(30));
    expect(at({ lifecycleStage: 'churned', cancelAt: ago(100) })).toEqual(ahead(30));
  });
  it('ödemesi geciktiği için duran (henüz askıda olmayan) işletmede tarih yoktur', () => {
    expect(at({ currentPeriodEnd: ago(12), trialEndsAt: ago(60) })).toBeNull();
  });
});

describe('paketler', () => {
  it('fiyat: Esnaf 990, Pro 1.790 TL + %20 KDV; yıllık %20 indirim kurucu indirimiyle birleşmez', () => {
    expect(planPrice('esnaf', 'monthly')).toEqual({ netKurus: 99_000, vatKurus: 19_800, grossKurus: 118_800, discountBp: 0 });
    expect(planPrice('pro', 'monthly').grossKurus).toBe(214_800);
    expect(planPrice('esnaf', 'yearly')).toEqual({ netKurus: 950_400, vatKurus: 190_080, grossKurus: 1_140_480, discountBp: 2000 });
    expect(planPrice('pro', 'yearly', 3000).discountBp).toBe(3000);
    expect(planPrice('pro', 'yearly', 1000).discountBp).toBe(2000);
    expect(planPrice('pro', 'monthly', 1000).netKurus).toBe(161_100);
  });
  it('deneme, kurulum ve pilotta Pro hakları; ücretli dönemde paketin kendi sınırı', () => {
    for (const lifecycleStage of ['onboarding', 'pilot', 'trial'] as const) expect(planLimitsFor({ planCode: 'esnaf', lifecycleStage })).toBe(PLAN_LIMITS.pro);
    for (const lifecycleStage of ['active', 'past_due', 'read_only'] as const) expect(planLimitsFor({ planCode: 'esnaf', lifecycleStage })).toBe(PLAN_LIMITS.esnaf);
  });
  it.each([
    ['esnaf', 'zone', 2, false],
    ['esnaf', 'zone', 3, true],
    ['esnaf', 'user', 1, false],
    ['esnaf', 'user', 2, true],
    ['esnaf', 'courier', 0, true],
    ['pro', 'zone', 50, false],
    ['pro', 'user', 50, false],
    ['pro', 'courier', 50, false],
  ] as const)('%s paketinde %s, mevcut %i → takılır: %s', (plan, resource, existing, blocked) => {
    expect(planLimitProblem(PLAN_LIMITS[plan], resource, existing) !== null).toBe(blocked);
  });
});

describe('yasal sürüm takvimi', () => {
  const v = (o: Partial<LegalVersion>): LegalVersion => ({ version: 'x', publishedAt: '2027-01-01', effectiveAt: '2027-01-31', summary: 'özet', material: true, ...o });

  it('yürürlükteki sürüm listede ve kurallara uygun', () => {
    expect(legalVersionProblems(LEGAL_DOCUMENT_VERSION)).toEqual([]);
    for (const x of LEGAL_VERSIONS) expect(x.summary).not.toMatch(/\.$/);
  });
  it('listede olmayan sürüm, 30 günden kısa esaslı değişiklik, geriye yürürlük ve boş özet reddedilir', () => {
    expect(legalVersionProblems('y', [v({})])).toHaveLength(1);
    expect(legalVersionProblems('x', [v({ effectiveAt: '2027-01-30' })])[0]).toContain('en az 30 gün');
    expect(legalVersionProblems('x', [v({ effectiveAt: '2027-01-30', material: false })])).toEqual([]);
    expect(legalVersionProblems('x', [v({ effectiveAt: '2026-12-31', material: false })])[0]).toContain('yayımlanmadan');
    expect(legalVersionProblems('x', [v({ summary: ' ' })])).toHaveLength(1);
    expect(legalVersionProblems('x', [v({}), v({})])).toHaveLength(1);
  });
  it('yeni sürüm, içinde taşıdığı eski sürümden önce yürürlüğe giremez', () => {
    const older = v({ version: 'eski', effectiveAt: '2027-02-05' });
    expect(legalVersionProblems('x', [v({ material: false, effectiveAt: '2027-02-04' }), older])[0]).toContain('"eski"');
    expect(legalVersionProblems('x', [v({ material: false, effectiveAt: '2027-02-05' }), older])).toEqual([]);
  });
  it('kabul edilen sürümden sonra gelenler; bilinmeyen sürümde boş', () => {
    const list = [v({ version: 'c' }), v({ version: 'b', material: false }), v({ version: 'a' })];
    expect(legalVersionsSince('a', 'c', list).map((x) => x.version)).toEqual(['c', 'b']);
    expect(legalVersionsSince('a', 'b', list).map((x) => x.version)).toEqual(['b']);
    expect(legalVersionsSince('c', 'c', list)).toEqual([]);
    expect(legalVersionsSince('yok', 'c', list)).toEqual([]);
  });
  it('geç bildirilen işletmede yürürlük bildirimden 30 gün sonraya kayar', () => {
    expect(legalEffectiveAt(v({}), new Date('2027-01-01T08:00:00Z'))).toEqual(new Date('2027-01-31T08:00:00Z'));
    expect(legalEffectiveAt(v({}), new Date('2026-12-20T08:00:00Z'))).toEqual(new Date('2027-01-30T21:00:00Z'));
    expect(legalEffectiveAt(v({ material: false }), new Date('2027-01-20T08:00:00Z'))).toEqual(new Date('2027-01-30T21:00:00Z'));
  });
});
