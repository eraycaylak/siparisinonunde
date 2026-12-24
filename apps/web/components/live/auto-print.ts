'use client';

// "Onayda fiş yazdır" tercihi (04 §4.14): cihaz başına. Cihazda seçim yapılmamışsa şubenin fiş ayarı geçerlidir;
// telefonda ise kapalı başlar: telefona fiş yazıcısı bağlı değildir ve her onayda açılan sekme sipariş ekranını örter.

import { useCallback, useEffect, useState } from 'react';

const AUTO_PRINT_KEY = 'siparisinonunde:auto-print';

export function resolveAutoPrint(pref: string | null, branchDefault: boolean | undefined, phone: boolean): boolean {
  if (pref === '1' || pref === '0') return pref === '1';
  return phone ? false : (branchDefault ?? true);
}

/** Dar dokunmatik ekran (telefon). Tablet ve bilgisayarda false. */
export function isPhoneScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse) and (max-width: 767px)').matches;
}

export function useAutoPrint(branchDefault: boolean | undefined): [boolean, (v: boolean) => void] {
  const [device, setDevice] = useState<{ pref: string | null; phone: boolean }>({ pref: null, phone: false });
  useEffect(() => {
    let pref: string | null = null;
    try {
      pref = window.localStorage.getItem(AUTO_PRINT_KEY);
    } catch {
      /* depo kapalı */
    }
    setDevice({ pref, phone: isPhoneScreen() });
  }, []);
  const set = useCallback((v: boolean) => {
    const pref = v ? '1' : '0';
    setDevice((d) => ({ ...d, pref }));
    try {
      window.localStorage.setItem(AUTO_PRINT_KEY, pref);
    } catch {
      /* yok say */
    }
  }, []);
  return [resolveAutoPrint(device.pref, branchDefault, device.phone), set];
}
