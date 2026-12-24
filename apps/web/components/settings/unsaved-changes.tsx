'use client';

// Kaydedilmemiş değişiklik takibi (04 §3): formlar `dirty` durumunu bildirir, sihirbaz adım değiştirmeden önce sorar.
// Sağlayıcı olmayan sayfada (Ayarlar) bildirim etkisizdir.

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ui/dialog';

interface UnsavedChanges {
  report: (id: string, dirty: boolean) => void;
  isDirty: () => boolean;
  /** Kaydedilmemiş yazı varsa önce sorar, yoksa hemen çalıştırır. */
  guard: (action: () => void) => void;
}

const Ctx = createContext<UnsavedChanges | null>(null);

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const dirtyForms = useRef(new Set<string>());
  const [pending, setPending] = useState<{ run: () => void } | null>(null);

  const isDirty = useCallback(() => dirtyForms.current.size > 0, []);
  const report = useCallback((id: string, dirty: boolean) => {
    if (dirty) dirtyForms.current.add(id);
    else dirtyForms.current.delete(id);
  }, []);
  const guard = useCallback((action: () => void) => (dirtyForms.current.size ? setPending({ run: action }) : action()), []);

  // Sekme kapatma, yenileme: tarayıcının kendi sorusu
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (dirtyForms.current.size) e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, []);

  const value = useMemo(() => ({ report, isDirty, guard }), [report, isDirty, guard]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title="Kaydetmeden geçilsin mi?"
        description="Kaydedilmemiş değişiklikler silinecek."
        cancelLabel="Kal"
        confirmLabel="Kaydetmeden geç"
        onConfirm={() => {
          setPending(null);
          pending?.run();
        }}
      />
    </Ctx.Provider>
  );
}

/** Form kendi durumunu bildirir; ekrandan kalkınca bildirimi düşer. */
export function useReportDirty(dirty: boolean): void {
  const report = useContext(Ctx)?.report;
  const id = useId();
  useEffect(() => {
    if (!report) return;
    report(id, dirty);
    return () => report(id, false);
  }, [report, id, dirty]);
}

export function useUnsavedChanges(): UnsavedChanges {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('UnsavedChangesProvider yok');
  return ctx;
}
