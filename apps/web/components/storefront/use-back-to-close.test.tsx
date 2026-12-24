/** @vitest-environment jsdom */

// MK-03: telefonda "Geri" açık çekmeceyi kapatır; başka yolla kapanan çekmece geçmişte fazladan kayıt bırakmaz.

import { StrictMode, act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderForAudit } from '@/test/a11y';
import { useBackToClose } from './use-back-to-close';

let set: { a: (v: boolean) => void; b: (v: boolean) => void };
let closed: string[] = [];
function Screen() {
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  set = { a: setA, b: setB };
  useBackToClose(a, () => (closed.push('a'), setA(false)));
  useBackToClose(b, () => (closed.push('b'), setB(false)));
  return <p>{`${a ? 'A' : ''}${b ? 'B' : ''}`}</p>;
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
const marker = () => (window.history.state as { sfSheet?: string } | null)?.sfSheet;

beforeEach(() => {
  closed = [];
  window.history.pushState({ __NA: true }, '', '/s/x');
});
afterEach(() => document.body.replaceChildren());

describe('useBackToClose', () => {
  it('geri tuşu yalnız çekmeceyi kapatır; adres ve Next durumu durur', async () => {
    const s = renderForAudit(<Screen />);
    act(() => set.a(true));
    expect(marker()).toBeTruthy();
    expect(window.history.state).toMatchObject({ __NA: true });
    window.history.back();
    await settle();
    expect(s.container.textContent).toBe('');
    expect(closed).toEqual(['a']);
    expect(window.location.pathname).toBe('/s/x');
    expect(marker()).toBeUndefined();
    s.unmount();
  });

  it('✕ ile kapanınca kayıt geri alınır; hemen açılan ikinci çekmece kapanmaz', async () => {
    const s = renderForAudit(<Screen />);
    act(() => set.a(true));
    act(() => {
      set.a(false);
      set.b(true);
    });
    await settle();
    expect(s.container.textContent).toBe('B');
    expect(marker()).toBeTruthy();
    window.history.back();
    await settle();
    expect(s.container.textContent).toBe('');
    expect(closed).toEqual(['b']);
    expect(marker()).toBeUndefined();
    s.unmount();
  });

  it('StrictMode çift kurulumunda çekmece açık kalır ve tek geri yeter', async () => {
    const s = renderForAudit(
      <StrictMode>
        <Screen />
      </StrictMode>,
    );
    act(() => set.a(true));
    await settle();
    expect(s.container.textContent).toBe('A');
    window.history.back();
    await settle();
    expect(s.container.textContent).toBe('');
    expect(marker()).toBeUndefined();
    s.unmount();
  });

  it('sayfa değiştiyse (kayıt yeni sayfaya dönüştü) kapanış geri gitmez', async () => {
    const s = renderForAudit(<Screen />);
    act(() => set.a(true));
    window.history.replaceState({ __NA: true }, '', '/s/x/siparis');
    s.unmount();
    await settle();
    expect(window.location.pathname).toBe('/s/x/siparis');
  });
});
