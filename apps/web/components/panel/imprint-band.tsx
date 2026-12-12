'use client';

import Link from 'next/link';
import { IdCard } from 'lucide-react';
import type { TenantSettings } from '@siparis/core/settings/contracts';
import { Banner } from '@/components/ui/banner';
import { useApiQuery } from '@/lib/api';
import { hasRole, type Me } from '@/lib/auth';
import { imprintAlertModel } from '@/lib/imprint-panel';
import { SETTINGS_KEYS } from '@/components/settings/api';

/** Bandın görünümü (saf; testte statik olarak çizilir). Yalnız vitrini açık işletmede ve künye eksikken çizilir. */
export function ImprintBandView({ tenant }: { tenant: Pick<TenantSettings, 'imprintMissing' | 'webLiveAt'> | null | undefined }) {
  const model = imprintAlertModel(tenant);
  if (!model || model.variant !== 'danger') return null;
  return (
    <Banner
      tone="alarm"
      icon={IdCard}
      live="polite"
      action={
        <Link href="/panel/ayarlar/isletme" className="rounded-md px-2 py-1 font-semibold underline underline-offset-4">
          Künyeyi tamamla
        </Link>
      }
    >
      {model.message}
    </Banner>
  );
}

/**
 * Künye bandı (00 §9 "İşletme künyesi" madde 2): vitrini zaten açık işletmede künyede zorunlu alan eksikse kırmızı,
 * kapatılamayan uyarı. Sipariş alma kesilmez. Vitrini açılmamış işletmede uyarı kurulum ekranında ve işletme bilgileri
 * formunda durur (Kapı 1 açılmaz), burada tekrar edilmez. Ayarları görebilen roller (owner, manager) görür.
 */
export function ImprintBand({ me }: { me: Me }) {
  const enabled = Boolean(me.tenant) && hasRole(me, ['owner', 'manager']);
  const q = useApiQuery<TenantSettings>(SETTINGS_KEYS.tenant, '/panel/tenant', { enabled, staleTime: 5 * 60_000, retry: false });
  if (!enabled) return null;
  return <ImprintBandView tenant={q.data} />;
}
