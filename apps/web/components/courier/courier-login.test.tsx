/** @vitest-environment jsdom */

// Kurye giriş linki zayıf bağlantıda (denetim KY-03): "Giriş linki eksik" yerine aynı kodla "Tekrar dene".

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderForAudit, type RenderedScreen } from '@/test/a11y';

const replace = vi.fn();
let search = 't=kod-1';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), useSearchParams: () => new URLSearchParams(search) }));

import { createQueryClient } from '@/lib/api';
import { CourierLogin } from './courier-login';

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let answer: () => Promise<Response>;
let tokens: string[];
let screen: RenderedScreen;
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const text = () => screen.container.textContent ?? '';
const ui = () => <QueryClientProvider client={createQueryClient()}><CourierLogin /></QueryClientProvider>;

beforeEach(() => {
  tokens = [];
  replace.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.includes('/courier/exchange')) return res(200, {});
    tokens.push(JSON.parse(String(init!.body)).token);
    return answer();
  }));
});
afterEach(() => {
  screen.unmount();
  vi.unstubAllGlobals();
});

it('ağ hatasında aynı kodla yeniden denenir ve giriş tamamlanır', async () => {
  search = 't=kod-1';
  answer = async () => { throw new TypeError('ağ yok'); };
  screen = renderForAudit(ui());
  // Next, adres çubuğundan silinen kodu useSearchParams'a da yansıtır
  search = '';
  await wait();
  expect(text()).toContain('İnternet bağlantınızı kontrol edip tekrar deneyin.');
  expect(text()).not.toContain('Giriş linki eksik');
  answer = async () => res(200, { user: { id: 'u1' } });
  await act(async () => [...screen.container.querySelectorAll('button')].find((b) => b.textContent === 'Tekrar dene')!.click());
  await wait();
  expect(tokens).toEqual(['kod-1', 'kod-1']);
  expect(replace).toHaveBeenCalledWith('/kurye');
});

it('geçersiz linkte yeniden deneme önerilmez', async () => {
  search = 't=kod-2';
  answer = async () => res(401, { error: { code: 'invalid_link', message: 'x' } });
  screen = renderForAudit(ui());
  await wait();
  expect(text()).toContain('geçersiz ya da süresi dolmuş');
  expect(text()).not.toContain('Tekrar dene');
});
