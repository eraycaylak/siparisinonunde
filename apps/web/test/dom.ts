// jsdom bileşen testlerinin ortak el işleri: <dialog> taklidi, alana yazma, düğmeye basma, sahte API.

import { act } from 'react';
import { vi } from 'vitest';

/** jsdom <dialog> için showModal/close tanımlamaz. */
export function stubDialog(): void {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

/** Sorgular ve bekleyen sözler otursun. */
export const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

/** React denetimli alana kullanıcı gibi yazar. */
export function typeInto(el: Element | null | undefined, value: string): void {
  if (!el) throw new Error('Alan bulunamadı');
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}

/** Etiketi (ya da erişilebilir adı) bu metinle başlayan alan. */
export function field(label: string): HTMLInputElement | null {
  const byLabel = [...document.querySelectorAll('label')].find((l) => l.textContent?.trim().startsWith(label));
  const target = byLabel?.htmlFor ? document.getElementById(byLabel.htmlFor) : byLabel?.querySelector('input,textarea,select');
  return (target ?? document.querySelector(`[aria-label^="${label}"]`)) as HTMLInputElement | null;
}

export const button = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find((b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text);

export async function press(text: string): Promise<void> {
  const el = button(text);
  if (!el) throw new Error(`Düğme yok: ${text}`);
  await act(async () => el.click());
  await settle(10);
}

export const pageText = () => document.body.textContent ?? '';

export interface ApiCall {
  method: string;
  path: string;
  body: any;
}

/** `/api/v1` altındaki istekleri yol → yanıt tablosundan karşılar; çağrıları kaydeder. */
export function stubApi(routes: Record<string, unknown | ((call: ApiCall) => unknown)>): ApiCall[] {
  const calls: ApiCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^.*\/api\/v1/, '').split('?')[0]!;
      const call: ApiCall = { method: init?.method ?? 'GET', path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const key = `${call.method} ${path}` in routes ? `${call.method} ${path}` : path;
      if (!(key in routes)) return new Response(JSON.stringify({ error: { code: 'not_found', message: `yok: ${path}` } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      const r = routes[key];
      const body = typeof r === 'function' ? await (r as (c: ApiCall) => unknown)(call) : r;
      if (body instanceof Response) return body;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  return calls;
}
