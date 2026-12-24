'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Clock, KeyRound, Lock, Rocket, ShieldAlert } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { apiFetch, errorMessage } from '@/lib/api';
import { SIGNUP_DONE_PATH } from '@/lib/account';
import { currentRole, ME_QUERY_KEY, type Me } from '@/lib/auth';
import { formatTime } from '@/lib/format';
import { accountBand, showsSetupBand } from '@/lib/panel-bands';
import { DpaBand } from './dpa-band';
import { ImprintBand } from './imprint-band';
import { SupportAccessBand } from './support-access-band';

const LINK = 'inline-flex min-h-hit items-center rounded-md px-2 font-semibold underline underline-offset-4';

/**
 * Üst bantlar: salt-okunur destek oturumu, işletmeye destek erişimi bildirimi, veri işleme sözleşmesi (DPA; yalnız
 * owner, kapatılamaz), vitrini açık işletmede eksik künye (owner/manager, kırmızı), abonelik durumu ve deneme bitişi
 * (lib/panel-bands), parolası olmayan hesap, henüz yayında olmayan sayfa (UI-09).
 */
export function PanelBands({ me }: { me: Me }) {
  const router = useRouter();
  const pathname = usePathname() ?? '/panel';
  const qc = useQueryClient();

  const endImpersonation = async () => {
    try {
      await apiFetch('/admin/impersonation/end', { method: 'POST', body: {} });
      await qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
      router.push('/admin');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const band = accountBand(me.tenant, new Date());

  return (
    <>
      {/* İşletmenin kendi gözüyle destek erişimi kaydı (destek oturumunda kendini gizler) */}
      <SupportAccessBand me={me} />
      {me.readOnly ? (
        <Banner
          tone="alarm"
          icon={ShieldAlert}
          action={
            me.impersonating ? (
              <Button variant="secondary" size="sm" onClick={endImpersonation}>
                Oturumu bitir
              </Button>
            ) : undefined
          }
        >
          Destek oturumu: salt-okunur, değişiklik yapılamaz.
          {me.impersonating?.expiresAt ? ` Bitiş ${formatTime(me.impersonating.expiresAt)}.` : ''}
        </Banner>
      ) : null}
      <DpaBand me={me} />
      <ImprintBand me={me} />
      {band ? (
        <Banner
          tone={band.tone}
          icon={band.tone === 'alarm' ? Lock : Clock}
          live="polite"
          action={
            <a href={band.action.href} className={LINK}>
              {band.action.label}
            </a>
          }
        >
          {band.text}
        </Banner>
      ) : null}
      {me.hasPassword === false ? (
        <Banner
          tone="warn"
          icon={KeyRound}
          action={
            <Link href={SIGNUP_DONE_PATH} className={LINK}>
              Parola belirle
            </Link>
          }
        >
          Parolanızı henüz belirlemediniz. Çıkış yapmadan önce belirleyin.
        </Banner>
      ) : null}
      {showsSetupBand(me.tenant, currentRole(me), pathname) ? (
        <Banner
          tone="info"
          icon={Rocket}
          action={
            <Link href="/panel/kurulum" className={LINK}>
              Kuruluma devam et
            </Link>
          }
        >
          Sipariş sayfanız henüz yayında değil.
        </Banner>
      ) : null}
    </>
  );
}
