/** @vitest-environment jsdom */

// Personel daveti kutusu (G1-02): kişi kabul ya da reddetmeden üyelik doğmaz; yanıt doğru uca gider.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { auditA11y, formatViolations, renderForAudit, type RenderedScreen } from '@/test/a11y';
import { createQueryClient } from '@/lib/api';
import { StaffInvitations } from './staff-invitations';

const invitation = { tenantId: 't9', tenantName: 'Bozok Pide', role: 'cashier' as const, invitedAt: '2026-10-05T10:00:00.000Z' };
let calls: string[];
let screen: RenderedScreen;
const show = (invitations?: (typeof invitation)[]) => {
  screen = renderForAudit(<QueryClientProvider client={createQueryClient()}><StaffInvitations me={{ invitations }} /></QueryClientProvider>);
};
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url}`);
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});
const press = (name: string) =>
  act(async () => {
    [...screen.container.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    await new Promise((r) => setTimeout(r, 10));
  });

it('davet yokken hiçbir şey çizilmez', () => {
  show();
  expect(screen.container.textContent).toBe('');
});

it.each([['Kabul et', 'accept'], ['Reddet', 'reject']])('%s kendi ucuna gider', async (label, path) => {
  show([invitation]);
  expect(screen.container.textContent).toContain('Bozok Pide sizi personel olarak eklemek istiyor');
  const violations = await auditA11y(screen.container);
  expect(violations, formatViolations(violations)).toEqual([]);
  await press(label);
  expect(calls).toEqual([`POST /api/v1/auth/invitations/t9/${path}`]);
});
