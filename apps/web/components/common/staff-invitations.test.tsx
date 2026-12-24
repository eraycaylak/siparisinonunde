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
let respond: (url: string) => [number, unknown];
const show = (invitations?: (typeof invitation)[], email?: string | null) => {
  screen = renderForAudit(<QueryClientProvider client={createQueryClient()}><StaffInvitations me={{ invitations, ...(email === undefined ? {} : { user: { email } }) }} /></QueryClientProvider>);
};
beforeEach(() => {
  calls = [];
  respond = () => [200, {}];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url}`);
    const [status, body] = respond(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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

const ownPassword = (forgot: unknown = { ok: true, emailChannel: 'ready' }) => (url: string): [number, unknown] =>
  url.endsWith('/accept') ? [409, { error: { code: 'own_password_required', message: 'x' } }] : [200, forgot];

it('parolayı işveren belirlediyse kişi kendi adresine bağlantı ister; davet kutuda kalır', async () => {
  respond = ownPassword();
  show([invitation], 'ayse@ornek.com');
  await press('Kabul et');
  expect(screen.container.textContent).toContain('Önce kendi parolanızı belirleyin');
  const violations = await auditA11y(screen.container);
  expect(violations, formatViolations(violations)).toEqual([]);
  await press('Bana parola bağlantısı gönder');
  expect(calls).toEqual(['POST /api/v1/auth/invitations/t9/accept', 'POST /api/v1/auth/password/forgot']);
  expect(screen.container.textContent).toContain('ayse@ornek.com adresine gelir');
  expect(screen.container.textContent).not.toContain('Bana parola bağlantısı gönder');
  expect(screen.container.textContent).toContain('Bozok Pide');
});

it('adresi başka işletme yazdıysa iki çıkış yolu gösterilir: aynı e-postayla yeniden davet ya da destek', async () => {
  respond = () => [409, { error: { code: 'own_email_required', message: 'x' } }];
  show([invitation], 'ayse@ornek.com');
  await press('Kabul et');
  expect(screen.container.textContent).toContain('E-postanızın size ait olduğunu doğrulayamadık');
  expect(screen.container.textContent).toMatch(/ayse@ornek\.com.*Adres sizinse Bozok Pide işletmesinden sizi bu e-postayla yeniden davet etmesini isteyin/);
  expect(screen.container.textContent).toContain('destek@');
  expect(screen.container.textContent).not.toContain('Bana parola bağlantısı gönder');
  const violations = await auditA11y(screen.container);
  expect(violations, formatViolations(violations)).toEqual([]);
});

it('davet doğrulanmamış iletişime geldiyse e-posta doğrulama bağlantısı ve yeniden davet yolu gösterilir', async () => {
  respond = (url) => (url.endsWith('/accept') ? [409, { error: { code: 'contact_not_verified', message: 'x' } }] : [200, { ok: true, emailChannel: 'ready' }]);
  show([invitation], 'ayse@ornek.com');
  await press('Kabul et');
  expect(screen.container.textContent).toMatch(/ayse@ornek\.com.*size ait olduğunu.*Bozok Pide işletmesinden sizi telefonla değil bu e-postayla davet etmesini isteyin/);
  const violations = await auditA11y(screen.container);
  expect(violations, formatViolations(violations)).toEqual([]);
  await press('E-postama bağlantı gönder');
  expect(calls).toEqual(['POST /api/v1/auth/invitations/t9/accept', 'POST /api/v1/auth/password/forgot']);
  expect(screen.container.textContent).toContain('ayse@ornek.com adresine gelir');
});

it('e-posta kanalı kapalıyken "gelir" diye söz verilmez', async () => {
  respond = ownPassword({ ok: true, emailChannel: 'not_ready' });
  show([invitation], 'ayse@ornek.com');
  await press('Kabul et');
  await press('Bana parola bağlantısı gönder');
  expect(screen.container.textContent).toContain('Şu an e-posta gönderemiyoruz');
  expect(screen.container.textContent).not.toContain('adresine gelir');
});

it('e-postası olmayan kişiye destek yolu gösterilir, çalışmayan düğme değil', async () => {
  respond = ownPassword();
  show([invitation], null);
  await press('Kabul et');
  expect(screen.container.textContent).toContain('hesabınızda e-posta yok');
  expect(screen.container.textContent).not.toContain('Bana parola bağlantısı gönder');
});
