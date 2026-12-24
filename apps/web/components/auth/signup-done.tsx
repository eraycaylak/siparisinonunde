'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, CircleCheck } from 'lucide-react';
import { SETUP_CHECKLIST } from '@siparis/core/onboarding/guide';
import { ScreenError, ScreenLoading } from '@/components/common/screen-state';
import { useOnboarding } from '@/components/settings/api';
import { buttonVariants } from '@/components/ui/button';
import { FORGOT_PATH, canPostponePassword, useSetFirstPassword } from '@/lib/account';
import { errorMessage } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { AccountEmailCard } from './account-email-card';
import { AuthLayout } from './auth-layout';
import { NewPasswordForm } from './new-password-form';
import { PhoneVerifyCard } from './phone-verify-card';

const SETUP_PATH = '/panel/kurulum';
/** Bekleyen e-posta varken durum yenileme aralığı */
const POLL_MS = 5_000;

/**
 * Kayıttan sonraki ekran (14 §12.1 satır 3): e-posta gerçekten gittiyse ne yapılacağı, gitmediyse parolanın burada
 * belirlenmesi. E-posta kanalı kapalıyken de kimse kilitlenmez; parola adımı yalnız e-posta GİTTİYSE atlanabilir.
 */
export function SignupDone() {
  const router = useRouter();
  const me = useMe();
  const q = useOnboarding(Boolean(me.data?.tenant), {
    refetchOnMount: 'always',
    refetchInterval: (query) => (query.state.data?.account?.welcomeEmail === 'pending' ? POLL_MS : false),
  });
  const first = useSetFirstPassword();

  if (me.isPending || (me.data?.tenant && q.isPending)) return <ScreenLoading />;
  if (me.isError && me.data === undefined) return <ScreenError error={me.error} onRetry={() => void me.refetch()} />;
  if (!me.data?.tenant) return <SignedOut />;
  if (q.isError && !q.data) return <ScreenError error={q.error} onRetry={() => void q.refetch()} />;
  const account = q.data?.account ?? null;
  // Destek görünümü gibi hesabı olmayan oturum: burada yapılacak iş yok
  if (!account) return <SignedOut signedIn />;

  const email = me.data.user.email;
  return (
    <AuthLayout
      wide
      title={account.hasPassword ? 'Hesabınız hazır' : 'Hesabınız açıldı, şimdi parolanızı belirleyin'}
      description={
        account.hasPassword
          ? `${me.data.tenant.name} için sıradaki iş kurulum: işletme bilgileri, menü, saatler, teslimat. Her adımda ne yapacağınızı yazdık.`
          : `${me.data.tenant.name} hesabı açıldı. Onay beklemezsiniz; parolanızı yazınca kuruluma geçersiniz.`
      }
    >
      <div className="flex flex-col gap-6">
        {account.hasPassword ? (
          <>
            <p className="flex items-center gap-2 text-base font-semibold text-fg">
              <CircleCheck aria-hidden className="size-6 shrink-0 text-status-ready-fg" />
              Parolanız kayıtlı.
            </p>
            <Link href={SETUP_PATH} className={buttonVariants({ size: 'lg', block: true })}>
              Kuruluma başla
              <ArrowRight aria-hidden />
            </Link>
          </>
        ) : (
          <>
            <p className="text-base text-fg">
              Kullanıcı adınız: <strong className="break-all">{email}</strong>
            </p>
            <NewPasswordForm
              username={email}
              submitLabel="Kaydet, kuruluma geç"
              pending={first.isPending || first.isSuccess}
              error={first.isError ? errorMessage(first.error, 'Parola kaydedilemedi. Tekrar deneyin.') : null}
              onSubmit={(password) => first.mutate({ password }, { onSuccess: () => router.push(SETUP_PATH) })}
            />
            {canPostponePassword(account) ? (
              <Link
                href={SETUP_PATH}
                className="inline-flex min-h-hit items-center self-start text-base font-semibold text-fg underline underline-offset-4"
              >
                E-postadaki bağlantıyla sonra belirleyeceğim
              </Link>
            ) : null}
          </>
        )}
        <AccountEmailCard account={account} email={email} />
        <PhoneVerifyCard />
        <section aria-labelledby="hazirlik" className="border-t border-border pt-5">
          <h2 id="hazirlik" className="text-lg font-bold text-fg">
            Kurulumda yanınızda olsun
          </h2>
          <ul className="mt-2 flex list-disc flex-col gap-1.5 ps-5 text-base text-fg">
            {SETUP_CHECKLIST.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-fg-muted">Eksik olan varsa durmayın: diğer adımları tamamlayın, kaldığınız yerden sonra devam edin.</p>
        </section>
      </div>
    </AuthLayout>
  );
}

function SignedOut({ signedIn = false }: { signedIn?: boolean }) {
  return (
    <AuthLayout
      title={signedIn ? 'Burada yapılacak bir iş yok' : 'Oturumunuz açık değil'}
      description={
        signedIn
          ? 'Bu ekran yalnız yeni açılan hesabın parolasını belirlemek içindir.'
          : 'Parolanızı belirlediyseniz giriş yapın. Belirlemediyseniz e-postanıza yeni bir bağlantı isteyin.'
      }
    >
      <div className="flex flex-col gap-3">
        <Link href={signedIn ? '/panel' : '/panel/giris'} className={buttonVariants({ size: 'lg', block: true })}>
          {signedIn ? 'Panele git' : 'Giriş yap'}
        </Link>
        {signedIn ? null : (
          <Link href={FORGOT_PATH} className={buttonVariants({ variant: 'secondary', size: 'lg', block: true })}>
            Parola bağlantısı iste
          </Link>
        )}
      </div>
    </AuthLayout>
  );
}
