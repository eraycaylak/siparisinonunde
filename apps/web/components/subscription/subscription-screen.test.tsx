// Abonelik ekranı (04 §7.13): durum, fiyat (KDV hariç ve dahil), yetki ve iptal görünürlüğü. Etkileşim sözleşmesi API
// testindedir (apps/api/test/subscription.test.ts); burada gösterilen metin ve düğmeler kanıtlanır.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PanelSubscription } from '@siparis/core/contracts/subscription';
import { planPrice } from '@siparis/core/plans';
import { cancelConsequences, subscriptionStatusView } from '@/lib/subscription-view';
import { PlanConfirmDialog, SubscriptionView } from './subscription-screen';

const NOW = new Date('2026-12-24T09:00:00.000Z');
const sub = (over: Partial<PanelSubscription> = {}): PanelSubscription => ({
  lifecycleStage: 'trial',
  suspensionReason: null,
  planCode: 'pro',
  billingPeriod: null,
  trialEndsAt: '2026-12-30T20:59:00.000Z',
  currentPeriodEnd: null,
  cancelRequestedAt: null,
  cancelAt: null,
  dataDeletionAt: null,
  sms: null,
  plans: (['esnaf', 'pro'] as const).map((code) => ({ code, monthly: planPrice(code, 'monthly'), yearly: planPrice(code, 'yearly') })),
  documentVersion: 'v',
  pendingRequest: null,
  payments: [],
  canRequestPlan: true,
  canCancel: true,
  canUndoCancel: false,
  ...over,
});
const noop = async () => true;
const html = (s: PanelSubscription) =>
  renderToStaticMarkup(<SubscriptionView data={s} now={NOW} onRequest={noop} onCancel={noop} onWithdraw={() => {}} onUndoCancel={() => {}} />).replace(/\u00a0/g, ' ');
const status = (over: Partial<PanelSubscription>) => {
  const v = subscriptionStatusView(sub(over), NOW);
  return `${v.title} | ${v.lines.join(' ')}`;
};

describe('SubscriptionView', () => {
  it('denemede iki paket, KDV hariç ve dahil tutar; kart istenmediği yazar', () => {
    const h = html(sub());
    for (const t of ['990 TL', '1.188 TL', '1.790 TL', '2.148 TL', 'Esnaf paketini seç', 'Pro paketini seç', 'Kart bilgisi istemeyiz', 'Aboneliği iptal et', '30 Aralık 2026 günü bitiyor']) expect(h).toContain(t);
    expect(h).not.toMatch(/IBAN|kart numara/i);
    // SMS kanalı kapalıyken kota bölümü hiç yok
    expect(h).not.toContain('Bu ayki SMS');
    expect(html(sub({ sms: { used: 12, quota: 300 } }))).toContain('12 / 300 SMS');
  });

  it('bekleyen talep: aynı paket yeniden seçilemez, geri çekilebilir', () => {
    const h = html(sub({ pendingRequest: { id: 'r', planCode: 'esnaf', billingPeriod: 'monthly', netKurus: 99000, grossKurus: 118800, createdAt: NOW.toISOString() } }));
    expect(h).toContain('Paket talebiniz bize ulaştı');
    expect(h).toContain('Bu paketi seçtiniz');
    expect(h).toContain('Talebi geri çek');
  });

  it('seçemeyen oturumda (destek görünümü, ödeme dışı askı) düğme yok', () => {
    const h = html(sub({ canRequestPlan: false, canCancel: false }));
    expect(h).not.toMatch(/paketini seç|Aboneliği iptal et/);
    expect(h).toContain('destek@yemekgelsin.net');
  });

  it('iptal beklerken paket seçimi: iptalin geri alınacağı onaydan ÖNCE yazar', () => {
    const dialog = (cancelPending: boolean) =>
      renderToStaticMarkup(
        <PlanConfirmDialog code="pro" period="monthly" price={planPrice('pro', 'monthly')} cancelPending={cancelPending} busy={false} onClose={() => {}} onConfirm={() => {}} />,
      );
    expect(dialog(true)).toContain('Paketi seçerseniz iptal talebiniz geri alınır.');
    expect(dialog(false)).not.toContain('geri alınır');
  });

  it('iptal bekliyorsa hizmetin süreceği gün yazar ve vazgeçilebilir', () => {
    const h = html(sub({ cancelRequestedAt: NOW.toISOString(), cancelAt: '2026-12-30T20:59:00.000Z', canCancel: false, canUndoCancel: true }));
    expect(h).toContain('İptal talebiniz alındı');
    expect(h).toContain('O güne kadar hizmetiniz aynen sürer');
    expect(h).toContain('İptalden vazgeç');
    expect(h).not.toContain('Aboneliği iptal et');
  });
});

describe('durum cümleleri', () => {
  it('gecikmede online siparişin duracağı gün (dönem sonu + 10) yazar', () => {
    expect(status({ lifecycleStage: 'past_due', currentPeriodEnd: '2026-12-20T20:59:00.000Z' })).toContain('30 Aralık 2026 gününe kadar ulaşmazsa online sipariş alma durur');
  });
  it('durmuş hesapta sipariş aldığı ima edilmez; silme günü yazar', () => {
    const s = status({ lifecycleStage: 'read_only', trialEndsAt: '2026-12-01T20:59:00.000Z', dataDeletionAt: '2027-03-01T20:59:00.000Z' });
    expect(s).toContain('Online sipariş alma durdu');
    expect(s).toContain('Verileriniz 1 Mart 2027 gününden sonra silinir');
    expect(status({ lifecycleStage: 'read_only', cancelRequestedAt: NOW.toISOString(), cancelAt: '2027-01-05T09:00:00.000Z' })).not.toContain('hizmetiniz aynen sürer');
    expect(status({ lifecycleStage: 'suspended', canRequestPlan: false })).toContain('Nedenini öğrenmek');
  });
  it('iptal sonuçları onaydan önce: süren dönem ya da hemen kapanış', () => {
    expect(cancelConsequences(sub(), NOW)[0]).toContain('30 Aralık 2026 gününe kadar sürer');
    expect(cancelConsequences(sub({ trialEndsAt: '2026-12-01T00:00:00.000Z' }), NOW)[0]).toContain('en geç yarın kapanır');
  });
});
