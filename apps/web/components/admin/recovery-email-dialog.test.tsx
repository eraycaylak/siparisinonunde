/** @vitest-environment jsdom */

// "E-posta ekle" (00 §4): kimlik doğrulanmadan ve gerekçesiz istek gitmez; doğrulanmamış adres ayrı onayla değişir.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditA11y, formatViolations, renderForAudit, type RenderedScreen } from '@/test/a11y';
import { RecoveryEmailDialog } from './recovery-email-dialog';

let bodies: Record<string, unknown>[];
let replies: [number, unknown][];
let screen: RenderedScreen;
const saved = { ok: true, userId: 'u1', userName: 'Usta', emailMasked: 'us***@ornek.com', expiresAt: '2026-10-05T10:00:00.000Z', emailChannel: 'ready' };

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  bodies = [];
  replies = [[200, saved]];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const [status, body] = replies.shift()!;
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
  screen = renderForAudit(<RecoveryEmailDialog tenantId="t1" target={{ userId: 'u1', name: 'Usta', roleLabel: 'Mutfak' }} onClose={() => {}} />);
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});
const type = (selector: string, value: string) =>
  act(async () => {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const click = (el: HTMLElement) =>
  act(async () => {
    el.click();
    await new Promise((r) => setTimeout(r, 10));
  });
const button = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Ekle ve bağlantı gönder'))!;
const boxes = () => document.querySelectorAll<HTMLInputElement>('input[type=checkbox]');

it('eksik formda istek gitmez; kimlik onayı ve gerekçeyle gider', async () => {
  const violations = await auditA11y(document.body);
  expect(violations, formatViolations(violations)).toEqual([]);
  await type('input[type=email]', 'usta@ornek.com');
  await type('textarea', 'Kişi arandı, DST-131');
  await click(button());
  expect(bodies).toEqual([]);
  expect(document.body.textContent).toContain('Önce kimliği doğrulayın.');
  await click(boxes()[0]!);
  await click(button());
  expect(bodies).toEqual([{ email: 'usta@ornek.com', reason: 'Kişi arandı, DST-131', identityConfirmed: true }]);
  expect(document.body.textContent).toContain('us***@ornek.com adresine gönderiliyor');
});

it('doğrulanmamış adres varken ayrı onay istenir', async () => {
  replies = [[409, { error: { code: 'unverified_email_confirm', message: 'Kayıtlı adres: es***@ornek.com' } }], [200, saved]];
  await type('input[type=email]', 'usta@ornek.com');
  await type('textarea', 'Kişi arandı, DST-131');
  await click(boxes()[0]!);
  await click(button());
  expect(document.body.textContent).toContain('es***@ornek.com');
  expect(button().disabled).toBe(true);
  await click(boxes()[1]!);
  await click(button());
  expect(bodies[1]).toMatchObject({ replaceUnverified: true });
});
