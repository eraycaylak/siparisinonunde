'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Circle, ExternalLink, Rocket, TriangleAlert, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import type { OnboardingStatus, OnboardingStepCode } from '@siparis/core/settings/contracts';
import { AccountEmailCard } from '@/components/auth/account-email-card';
import { PhoneVerifyCard } from '@/components/auth/phone-verify-card';
import { SETTINGS_KEYS } from '@/components/settings/api';
import { Section } from '@/components/settings/settings-shell';
import { publicStorefrontUrl } from '@/components/settings/urls';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { apiFetch, errorMessage } from '@/lib/api';
import { currentRole, ME_QUERY_KEY, useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { SUBSCRIPTION_PATH } from '@/lib/panel-bands';
import { publishBlockers, publishState } from '@/lib/setup-progress';

/**
 * Sihirbazın son adımı (00 §12a madde 12): sahibin tek seferlik yayın onayı. Platform onayı YOKTUR; onay varken son eksik
 * tamamlanınca sayfa kendiliğinden yayınlanır (`cron.onboarding_publish`).
 */
export function PublishStep({ status, onGo }: { status: OnboardingStatus; onGo: (code: OnboardingStepCode) => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const isOwner = currentRole(me.data) === 'owner';
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');
  useEffect(() => setPreviewUrl(publicStorefrontUrl(status.slug)), [status.slug]);

  const state = publishState(status);
  const blockers = publishBlockers(status);
  const hasMenu = status.steps.some((s) => s.code === 'menu' && s.done);

  async function send(approve: boolean) {
    setBusy(true);
    try {
      const next = await apiFetch<OnboardingStatus>('/panel/onboarding/approve-publish', { method: 'POST', body: { approve } });
      qc.setQueryData(SETTINGS_KEYS.onboarding, next);
      void qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
      setChecked(false);
      if (!approve) toast.success('Yayın onayınız geri alındı.');
      else if (!next.webLiveAt) toast.success('Yayın onayınız alındı.');
    } catch (err) {
      toast.error(errorMessage(err, approve ? 'Yayın onayı kaydedilemedi.' : 'Onay geri alınamadı.'));
    } finally {
      setBusy(false);
    }
  }

  if (state === 'blocked') {
    return (
      <Alert
        variant="danger"
        title={status.webLiveAt ? 'Online sipariş alma durdu' : 'Sayfanız şu an yayına alınamaz'}
        action={
          isOwner ? (
            <Link href={SUBSCRIPTION_PATH} className={buttonVariants({ variant: 'secondary' })}>
              Aboneliği aç
            </Link>
          ) : undefined
        }
      >
        {status.webLiveAt ? 'Müşterileriniz sayfanızı açabilir ama sipariş veremez. ' : ''}
        Deneme süreniz bitmiş ya da hesabınız askıda. Bilgileriniz duruyor.{' '}
        {isOwner ? 'Paketinizi Abonelik ekranından seçin.' : 'Paketi işletme sahibi Abonelik ekranından seçer.'}
      </Alert>
    );
  }

  return (
    <>
      <Section title="Son kontrol" description="Müşterinizin göreceği bilgileri bir kez daha gözden geçirin.">
        <ul className="flex flex-col divide-y divide-border">
          {status.steps
            .filter((s) => s.requiredForWeb || s.code === 'test_order')
            .map((s) => (
              <li key={s.code} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-full border',
                    s.done
                      ? 'border-success bg-success text-success-fg'
                      : s.requiredForWeb
                        ? 'border-destructive text-destructive'
                        : 'border-border-strong text-fg-muted',
                  )}
                >
                  {s.done ? <Check aria-hidden className="size-4" /> : s.requiredForWeb ? <TriangleAlert aria-hidden className="size-4" /> : <Circle aria-hidden className="size-3" />}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold text-fg">
                    {s.label}
                    <span className="ms-2 text-sm font-normal text-fg-muted">{s.done ? 'Tamam' : s.requiredForWeb ? 'Eksik' : 'Önerilir'}</span>
                  </span>
                  <span className="break-words text-sm text-fg-muted">{s.done ? s.detail : s.missing.join(', ')}</span>
                </span>
                <Button variant="secondary" size="sm" onClick={() => onGo(s.code)} aria-label={`${s.done ? 'İncele' : 'Tamamla'}: ${s.label}`}>
                  {s.done ? 'İncele' : 'Tamamla'}
                </Button>
              </li>
            ))}
        </ul>
        {previewUrl ? (
          <a href={previewUrl} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: 'secondary' }), 'self-start')}>
            <ExternalLink aria-hidden />
            Sayfanızı müşteri gibi görün
          </a>
        ) : null}
        <p className="text-sm text-fg-muted">Yayına çıkana kadar menünüzü ve bilgilerinizi yalnız siz görürsünüz; başkaları “yakında” yazısını görür ve sipariş alınmaz.</p>
      </Section>

      {status.account ? <AccountEmailCard account={status.account} email={me.data?.user.email ?? null} /> : null}
      <PhoneVerifyCard />

      {state === 'waiting' ? (
        <Alert
          variant="success"
          title="Yayın onayınızı aldık"
          action={
            isOwner ? (
              <Button variant="secondary" onClick={() => void send(false)} loading={busy}>
                <Undo2 aria-hidden />
                Onayı geri al
              </Button>
            ) : undefined
          }
        >
          {blockers.length ? (
            <>
              <p>Şunlar tamamlanınca sayfanız kendiliğinden yayına çıkar; bizim onayımızı beklemezsiniz:</p>
              <ul className="mt-1 flex list-disc flex-col gap-1 ps-5 font-semibold">
                {blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>Eksik kalmadı. Sayfanız bir dakika içinde yayına çıkar; bu ekran kendiliğinden yenilenir.</p>
          )}
        </Alert>
      ) : (
        <Section title="Yayın onayı" description="Onayı bir kez verirsiniz. Eksik varsa şimdiden onaylayabilirsiniz; tamamlanınca sayfanız kendiliğinden yayına çıkar.">
          {!isOwner ? (
            <p className="font-semibold text-fg">Yayın onayını yalnız işletme sahibi kendi hesabıyla verir.</p>
          ) : hasMenu ? (
            <>
              {/* Engel değil: kaydı devlet sisteminde işletme yapar, biz doğrulayamayız (00 §12a madde 11) */}
              <Alert
                variant="info"
                assertive={false}
                title="ETBİS kaydınızı satışa başlamadan yapın"
                action={
                  <Link href="/panel/ayarlar/etbis" className={buttonVariants({ variant: 'secondary' })}>
                    ETBİS rehberini aç
                  </Link>
                }
              >
                Onaydan sonra sayfanız siparişe açılır. İnternetten satış yapan işletme satışa başlamadan önce Ticaret Bakanlığının ETBİS sistemine
                kaydolur. Kaydı siz yaparsınız; formda sorulanlar panelde hazır.
              </Alert>
              <Checkbox
                name="publishApproval"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                label="Menümü, fiyatlarımı ve çalışma saatlerimi kontrol ettim; eksikler tamamlanınca sayfam yayına alınsın."
              />
              <Button size="xl" onClick={() => void send(true)} loading={busy} disabled={!checked}>
                <Rocket aria-hidden />
                Yayın onayı ver
              </Button>
            </>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <p className="text-base text-fg">Onaydan önce menüye en az bir aktif ürün ekleyin.</p>
              <Link href="/panel/menu" className={buttonVariants({ variant: 'primary' })}>
                Menüyü aç
              </Link>
            </div>
          )}
        </Section>
      )}
    </>
  );
}
