'use client';

// Açık kalan panel eski kodla çalışmasın (denetim 24.12.2026 ISL-12). Sunucu sürümü SSE `ping`iyle gelir. Derleme sürümüyle
// DEĞİL, sayfa açıldığından beri görülen İLK sürümle karşılaştırılır: yayın sırasında etiket kısa süre eski kalabilir ve
// sahte uyarı çıkarırdı. Kendiliğinden yenileme bilerek YOK: yenilenen sayfada ses izni düşer ve sipariş alarmı susar.

import { useSyncExternalStore } from 'react';

let firstSeen: string | null = null;
let ready = false;
const listeners = new Set<() => void>();

/** Akıştan gelen sürüm; ilk görülenden farklıysa "yeni sürüm hazır" olur, geri dönerse (yayın geri alındı) kalkar. */
export function noteServerVersion(version: unknown): void {
  if (typeof version !== 'string' || !version) return;
  firstSeen ??= version;
  const next = version !== firstSeen;
  if (next === ready) return;
  ready = next;
  for (const l of listeners) l();
}

export const isNewVersionReady = (): boolean => ready;

export function useNewVersionReady(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    isNewVersionReady,
    () => false,
  );
}
