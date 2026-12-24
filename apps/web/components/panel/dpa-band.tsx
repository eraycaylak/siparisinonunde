'use client';

import Link from 'next/link';
import { FileSignature } from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { DpaAcceptRequest, PanelDpaStatusResponse } from '@siparis/core';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { apiFetch, errorMessage, isApiError, useApiQuery } from '@/lib/api';
import { hasRole, type Me } from '@/lib/auth';
import { DPA_BAND_READ_ONLY_NOTE, DPA_QUERY_KEY, dpaBandModel } from '@/lib/dpa-band';

/** Kabul düğmesi iki belgeyi birlikte kapsar; ikisinin de bağlantısı yanında durur. */
const DOCS = [
  { href: '/yasal/kullanim-kosullari', label: 'Koşullar' },
  { href: '/yasal/dpa', label: 'DPA' },
] as const;

/** Bandın görünümü (saf; testte statik olarak çizilir). */
export function DpaBandView({
  status,
  pending = false,
  onAccept,
}: {
  status: PanelDpaStatusResponse | null | undefined;
  pending?: boolean;
  onAccept?: () => void;
}) {
  const model = dpaBandModel(status);
  if (!status || !model) return null;
  return (
    <Banner
      tone="warn"
      icon={FileSignature}
      action={
        <>
          {DOCS.map((d) => (
            <Link key={d.href} href={d.href} target="_blank" className="inline-flex min-h-hit items-center rounded-md px-2 font-semibold underline underline-offset-4">
              {d.label}
            </Link>
          ))}
          {status.canAccept ? (
            <Button variant="secondary" size="sm" loading={pending} onClick={onAccept}>
              İkisini de okudum, kabul ediyorum
            </Button>
          ) : null}
        </>
      }
    >
      {model.message}
      {status.canAccept ? null : ` ${DPA_BAND_READ_ONLY_NOTE}`}
    </Banner>
  );
}

/**
 * Kullanım koşulları ve veri işleme sözleşmesi (DPA) bandı (00 §9 "DPA kabul kaydı"). Yalnız işletme sahibine gösterilir ve KAPATILAMAZ:
 * yürürlükteki sürüm kabul edilene kadar durur. Yeni sürüm yayımlanınca (LEGAL_DOCUMENT_VERSION) geri gelir.
 */
export function DpaBand({ me }: { me: Me }) {
  const enabled = Boolean(me.tenant) && hasRole(me, ['owner']);
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const q = useApiQuery<PanelDpaStatusResponse>([...DPA_QUERY_KEY, me.tenant?.id ?? null], '/panel/legal/dpa', {
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  if (!enabled) return null;

  const accept = async () => {
    if (!q.data) return;
    setPending(true);
    try {
      const next = await apiFetch<PanelDpaStatusResponse>('/panel/legal/dpa/accept', {
        method: 'POST',
        body: { version: q.data.currentVersion, accept: true, acceptTerms: true } satisfies DpaAcceptRequest,
      });
      qc.setQueryData([...DPA_QUERY_KEY, me.tenant?.id ?? null], next);
      toast.success('Kullanım koşullarını ve veri işleme sözleşmesini kabul ettiniz.');
    } catch (err) {
      if (isApiError(err) && err.code === 'legal_version_changed') await qc.invalidateQueries({ queryKey: DPA_QUERY_KEY });
      toast.error(errorMessage(err, 'Kabul kaydedilemedi.'));
    } finally {
      setPending(false);
    }
  };

  return <DpaBandView status={q.data} pending={pending} onAccept={accept} />;
}
