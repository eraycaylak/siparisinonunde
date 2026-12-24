'use client';

/**
 * Telefonda "Geri" açık çekmeceyi kapatır, müşteri siteden çıkmaz (MK-03). Çekmece açılınca aynı adrese işaretli bir
 * geçmiş kaydı eklenir: geri tuşu o kaydı harcar ve çekmece kapanır. Çekmece başka yolla kapanırsa (✕, "Sepete ekle")
 * kayıt geri alınır; sayfa değiştiyse kayıt zaten yerini yeni sayfaya bırakmıştır, dokunulmaz.
 */
import { useEffect, useRef } from 'react';

const marker = (): unknown => (window.history.state as { sfSheet?: unknown } | null)?.sfSheet;

let seq = 0;
/** Bizim başlattığımız geri adımı sürerken dolu: `history.back()` gecikmelidir, yeni kayıt onu beklemeden eklenmez. */
let pendingBack: Promise<void> | null = null;

function stepBack(): void {
  pendingBack = new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('popstate', done);
      pendingBack = null;
      resolve();
    };
    const timer = setTimeout(done, 500);
    window.addEventListener('popstate', done);
  });
  window.history.back();
}

export function useBackToClose(open: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const id = `sheet-${++seq}`;
    let active = true;
    let pushed = false;
    const push = () => {
      if (!active) return;
      // Next'in kendi durumu korunur (geri dönüşte aynı sayfa ağacı); adres değişmez
      window.history.pushState({ ...(window.history.state as object | null), sfSheet: id }, '');
      pushed = true;
    };
    if (pendingBack) void pendingBack.then(push);
    else push();
    const onPop = () => {
      if (!pushed || marker() === id) return;
      pushed = false;
      close.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      active = false;
      window.removeEventListener('popstate', onPop);
      if (pushed && marker() === id) stepBack();
    };
  }, [open]);
}
