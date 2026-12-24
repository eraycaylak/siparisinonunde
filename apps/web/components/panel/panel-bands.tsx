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

/** Salt-okunur destek oturumu: üst barla birlikte yapışkan durur, hangi hesabın içinde olunduğu hiç gözden kaybolmaz. */
export function SupportSessionBand({ me }: { me: Me }) {
  const router = useRouter();
  const qc = useQueryClient();
  if (!me.readOnly) return null;
  const endImpersonation = async () => {
    try {
      await apiFetch('/admin/impersonation/end', { method: 'POST', body: {} });
      await qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
      router.push('/admin');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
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
  );
}

/**
 * Hesap bantları: işletmeye destek erişimi bildirimi, veri işleme sözleşmesi (DPA; yalnız
 * owner, kapatılamaz), vitrini açık işletmede eksik künye (owner/manager), abonelik durumu ve deneme bitişi
 * (lib/panel-bands), parolası olmayan hesap, henüz yayında olmayan sayfa (UI-09). Sayfa akışındadır, YAPIŞKAN DEĞİLDİR:
 * telefonda birkaç bant üst üste gelince sipariş kartına yer kalmıyordu (04 §2.2).
 */
export function PanelBands({ me }: { me: Me }) {
  const pathname = usePathname() ?? '/panel';
  const band = accountBand(me.tenant, currentRole(me), new Date());

  return (
    <>
      {/* İşletmenin kendi gözüyle destek erişimi kaydı (destek oturumunda kendini gizler) */}
      <SupportAccessBand me={me} />
      <DpaBand me={me} />
      <ImprintBand me={me} />
      {band ? (
        <Banner
          tone={band.tone}
          icon={band.tone === 'alarm' ? Lock : Clock}
          live="polite"
          action={
            band.action && !pathname.startsWith(band.action.href) ? (
              <Link href={band.action.href} className={LINK}>
                {band.action.label}
              </Link>
            ) : undefined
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
