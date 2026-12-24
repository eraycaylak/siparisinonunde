/** @vitest-environment jsdom */

// İşletme yönetim formu (05 A-04): "%25" indirimi silmez; arka plan yenilemesi yazılanı ezmez.

import { act, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AdminTenantDetail } from '@siparis/core/admin/contracts';
import { auditA11y, formatViolations, renderForAudit, type RenderedScreen } from '@/test/a11y';
import { TenantManageForm } from './tenant-manage-form';

vi.mock('./common', () => ({ useAdminAccess: () => ({ role: 'platform_owner', can: () => true }) }));

const detail = (over: { trialEndsAt?: string; orderingEnabled?: boolean; founderDiscountBp?: number | null; name?: string } = {}) =>
  ({
    tenant: {
      id: 't1',
      name: over.name ?? 'Bozok Pide',
      lifecycleStage: 'trial',
      suspensionReason: null,
      planCode: 'pro',
      orderingEnabled: over.orderingEnabled ?? true,
      trialEndsAt: over.trialEndsAt ?? '2027-01-07T20:59:00.000Z',
    },
    subscription: { status: 'trialing', founderDiscountBp: over.founderDiscountBp === undefined ? 3000 : over.founderDiscountBp, currentPeriodEnd: null },
    allowedLifecycleTransitions: ['active'],
  }) as unknown as AdminTenantDetail;

let bodies: Record<string, unknown>[];
let reply: AdminTenantDetail;
let screen: RenderedScreen;
/** Arka plandaki sorgu yenilemesi */
let refresh: (d: AdminTenantDetail) => void;
function Host() {
  const [d, setD] = useState(detail);
  refresh = setD;
  return <TenantManageForm detail={d} />;
}

beforeEach(() => {
  bodies = [];
  reply = detail();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  screen = renderForAudit(<Host />);
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});

const field = (label: string) => {
  const l = [...screen.container.querySelectorAll('label')].find((x) => x.textContent!.startsWith(label))!;
  return document.getElementById(l.htmlFor) as HTMLInputElement;
};
const type = (label: string, value: string) =>
  act(async () => {
    const el = field(label);
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => [...screen.container.querySelectorAll('button')].find((b) => b.textContent === 'Kaydet')!;
const submit = () =>
  act(async () => {
    save().click();
    await new Promise((r) => setTimeout(r, 10));
  });

it('"%25" indirimi 25 yapar, silmez', async () => {
  await type('Kurucu üye indirimi', '%25');
  await type('Gerekçe', 'kurucu üye oranı değişti');
  reply = detail({ founderDiscountBp: 2500 });
  await submit();
  expect(bodies).toEqual([{ reason: 'kurucu üye oranı değişti', subscription: { founderDiscountBp: 2500 } }]);
});

it('sayı olmayan ya da 100 üstü yüzde gönderilmez; hata alanın altında yazar', async () => {
  await type('Gerekçe', 'kurucu üye oranı değişti');
  for (const bad of ['abc', '120']) {
    await type('Kurucu üye indirimi', bad);
    expect(save().disabled).toBe(false);
    await submit();
    expect(screen.container.textContent).toContain('0 ile 100 arasında bir sayı yazın.');
    expect(field('Kurucu üye indirimi').value).toBe(bad);
  }
  expect(bodies).toEqual([]);
  const violations = await auditA11y(screen.container);
  expect(violations, formatViolations(violations)).toEqual([]);
});

it('arka plan yenilemesi yazılan alanı korur, dokunulmayanı günceller; kayıttan sonra sunucu değeri görünür', async () => {
  await type('Deneme bitişi', '2027-02-15');
  act(() => refresh(detail({ founderDiscountBp: 2000, name: 'Yeni ad' })));
  expect(field('Deneme bitişi').value).toBe('2027-02-15');
  expect(field('Kurucu üye indirimi').value).toBe('20');
  expect(save().disabled).toBe(false);

  await type('Gerekçe', 'işletme süre istedi');
  reply = detail({ founderDiscountBp: 2000, trialEndsAt: '2027-02-14T20:59:00.000Z' });
  await submit();
  expect(bodies[0]).toMatchObject({ trialEndsAt: '2027-02-15T23:59:00+03:00' });
  expect(field('Deneme bitişi').value).toBe('2027-02-14');
});
