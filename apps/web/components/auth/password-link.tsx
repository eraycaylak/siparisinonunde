'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MailCheck } from 'lucide-react';
import { ScreenLoading } from '@/components/common/screen-state';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { FORGOT_PATH, inspectAccountToken, isAccessReviewRequired, isTokenInvalid, useCompletePassword, useVerifyEmail, type TokenInspectResponse } from '@/lib/account';
import { errorMessage } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { TENANT_ROLE_LABELS } from '@/lib/labels';
import { AuthLayout } from './auth-layout';
import { NewPasswordForm } from './new-password-form';

type View =
  | { step: 'loading' }
  | { step: 'missing' }
  | { step: 'invalid' }
  | { step: 'error'; message: string }
  | { step: 'ready'; info: TokenInspectResponse }
  | { step: 'verified' }
  | { step: 'saved' };

/**
 * E-postadaki tek kullanımlık bağlantının sayfası (14 §12.4): parola belirleme, sıfırlama ve e-posta doğrulama. Sayfayı
 * açmak HİÇBİR ŞEYİ tüketmez (e-posta tarayıcıları bağlantıyı önden açar); işi kullanıcının bastığı düğme yapar. Belirteç
 * adres çubuğundan hemen silinir, yalnız bellekte kalır.
 */
export function PasswordLink() {
  const router = useRouter();
  const me = useMe();
  // undefined: adres henüz okunmadı (etki iki kez koşsa da belirteç kaybolmaz)
  const token = useRef<string | undefined>(undefined);
  const [view, setView] = useState<View>({ step: 'loading' });
  const [members, setMembers] = useState<'keep' | 'remove' | null>(null);
  const [membersError, setMembersError] = useState(false);
  const complete = useCompletePassword();
  const verify = useVerifyEmail();

  const inspect = useCallback(async () => {
    if (!token.current) {
      setView({ step: 'missing' });
      return;
    }
    setView({ step: 'loading' });
    try {
      const info = await inspectAccountToken(token.current);
      setView(info.valid && info.mode ? { step: 'ready', info } : { step: 'invalid' });
    } catch (err) {
      setView(isTokenInvalid(err) ? { step: 'invalid' } : { step: 'error', message: errorMessage(err, 'Bağlantı denetlenemedi.') });
    }
  }, []);

  useEffect(() => {
    if (token.current === undefined) {
      token.current = new URLSearchParams(window.location.search).get('t')?.trim() ?? '';
      if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    }
    void inspect();
  }, [inspect]);

  if (view.step === 'loading') return <ScreenLoading label="Bağlantı denetleniyor…" />;

  if (view.step === 'error') {
    return (
      <AuthLayout title="Bağlantı denetlenemedi" description={view.message}>
        <Button size="lg" block onClick={() => void inspect()}>
          Tekrar dene
        </Button>
      </AuthLayout>
    );
  }

  if (view.step === 'missing' || view.step === 'invalid') {
    return (
      <AuthLayout
        title={view.step === 'missing' ? 'Bağlantı eksik' : 'Bu bağlantı artık geçerli değil'}
        description={
          view.step === 'missing'
            ? 'E-postadaki düğmeye yeniden basın. Sayfayı yenilediyseniz bağlantı güvenlik için adresten silinmiştir.'
            : 'Bağlantı bir kez kullanılır ve süresi sınırlıdır. Kullanılmış, süresi dolmuş ya da yerine yenisi istenmiş olabilir.'
        }
      >
        <div className="flex flex-col gap-3">
          <Link href={FORGOT_PATH} className={buttonVariants({ size: 'lg', block: true })}>
            Yeni parola bağlantısı iste
          </Link>
          <Link href="/panel/giris" className={buttonVariants({ variant: 'secondary', size: 'lg', block: true })}>
            Giriş yap
          </Link>
          <p className="text-sm text-fg-muted">
            Parolanız varsa ve yalnız e-postanızı doğrulayacaksanız giriş yapıp Kurulum sayfasından yeni bağlantı isteyin.
          </p>
        </div>
      </AuthLayout>
    );
  }

  if (view.step === 'verified') {
    // Platform yöneticisinin parolası e-postayla sıfırlanamaz; doğruladığı adres kritik uyarıları alır (18 §5)
    if (me.data?.isPlatformAdmin) {
      return (
        <AuthLayout title="E-postanız doğrulandı" description="Kritik uyarılar en geç bir saat içinde bu adrese gelmeye başlar.">
          <Link href="/admin/guvenlik" className={buttonVariants({ size: 'lg', block: true })}>
            Yönetim paneline dön
          </Link>
        </AuthLayout>
      );
    }
    const signedIn = Boolean(me.data);
    return (
      <AuthLayout title="E-postanız doğrulandı" description={signedIn ? 'Parolanızı unutursanız yeni bağlantı bu adrese gelir.' : undefined}>
        <Link href={signedIn ? '/panel/kurulum' : '/panel/giris?next=%2Fpanel%2Fkurulum'} className={buttonVariants({ size: 'lg', block: true })}>
          {signedIn ? 'Kuruluma dön' : 'Giriş yap'}
        </Link>
      </AuthLayout>
    );
  }

  if (view.step === 'saved') {
    return (
      <AuthLayout title="Yeni parolanız kaydedildi" description="Yeni parolanızla giriş yapın. İki adımlı doğrulama açıksa uygulamanızdaki kodu da isteriz.">
        <Link href="/panel/giris" className={buttonVariants({ size: 'lg', block: true })}>
          Giriş yap
        </Link>
      </AuthLayout>
    );
  }

  const { mode, emailMasked } = view.info;

  if (mode === 'verify_email') {
    return (
      <AuthLayout
        title="E-postanızı doğrulayın"
        description={
          <>
            <strong className="break-all text-fg">{emailMasked}</strong> adresinin size ait olduğunu onaylayın.
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {verify.isError && !isTokenInvalid(verify.error) ? <Alert variant="danger">{errorMessage(verify.error)}</Alert> : null}
          <Button
            size="lg"
            block
            loading={verify.isPending}
            onClick={() =>
              verify.mutate(
                { token: token.current! },
                {
                  onSuccess: () => setView({ step: 'verified' }),
                  onError: (err) => isTokenInvalid(err) && setView({ step: 'invalid' }),
                },
              )
            }
          >
            <MailCheck aria-hidden />
            E-postamı doğrula
          </Button>
          <p className="text-sm text-fg-muted">Bu hesabı siz açmadıysanız hiçbir şey yapmayın, sayfayı kapatın.</p>
        </div>
      </AuthLayout>
    );
  }

  const reset = mode === 'reset_password';
  const { otherMembers } = view.info;
  return (
    <AuthLayout
      title={reset ? 'Yeni parola belirleyin' : 'Parolanızı belirleyin'}
      description={
        <>
          Hesap: <strong className="break-all text-fg">{emailMasked}</strong>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {otherMembers.length ? (
          <fieldset
            aria-describedby={membersError ? 'erisim-hata' : undefined}
            className="flex flex-col gap-3 rounded-lg border-2 border-warning bg-warning-bg p-4 text-fg"
          >
            <legend className="px-1 text-base font-bold">Bu hesapta başka kişiler de var</legend>
            <p className="text-base">E-posta adresiniz ilk kez doğrulanıyor. Bu işletmenin paneline şu kişiler de girebiliyor:</p>
            <ul className="flex list-disc flex-col gap-1 ps-5 text-base font-semibold">
              {otherMembers.map((m, i) => (
                <li key={i} className="break-words">
                  {m.name} ({TENANT_ROLE_LABELS[m.role]})
                </li>
              ))}
            </ul>
            {(
              [
                ['remove', 'Tanımıyorum: erişimlerini kapat', 'Oturumları kapanır, panele giremezler. Sonra Personel sayfasından yeniden açabilirsiniz.'],
                ['keep', 'Tanıyorum: erişimleri kalsın', 'Bu kişileri ben ekledim ya da ekiptenler.'],
              ] as const
            ).map(([value, label, hint]) => (
              <label key={value} className="flex min-h-hit items-start gap-3 rounded-md border border-border bg-surface-raised p-3">
                <input
                  type="radio"
                  name="otherMembers"
                  value={value}
                  checked={members === value}
                  onChange={() => {
                    setMembers(value);
                    setMembersError(false);
                  }}
                  className="mt-1 size-5 shrink-0 accent-[var(--primary)]"
                />
                <span className="flex flex-col">
                  <span className="text-base font-semibold">{label}</span>
                  <span className="text-sm text-fg-muted">{hint}</span>
                </span>
              </label>
            ))}
            {membersError ? (
              <p id="erisim-hata" role="alert" className="text-sm font-semibold text-destructive">
                Kaydetmeden önce birini seçin.
              </p>
            ) : null}
          </fieldset>
        ) : null}
        <NewPasswordForm
          submitLabel={reset ? 'Yeni parolamı kaydet' : 'Kaydet, paneli aç'}
          pending={complete.isPending}
          error={complete.isError && !isTokenInvalid(complete.error) && !isAccessReviewRequired(complete.error) ? errorMessage(complete.error, 'Parola kaydedilemedi. Tekrar deneyin.') : null}
          onSubmit={(password) => {
            if (otherMembers.length && !members) {
              setMembersError(true);
              return;
            }
            complete.mutate(
              { token: token.current!, password, ...(otherMembers.length && members ? { otherMembers: members } : {}) },
              {
                onSuccess: (r) => (r.signedIn ? router.replace(reset ? '/panel' : '/panel/kurulum') : setView({ step: 'saved' })),
                onError: (err) => {
                  if (isTokenInvalid(err)) setView({ step: 'invalid' });
                  // Sayfa açıkken kişi eklenmiş: liste yeniden istenir
                  else if (isAccessReviewRequired(err)) void inspect();
                },
              },
            );
          }}
        />
        {reset ? <p className="text-sm text-fg-muted">Kaydedince bütün cihazlardaki oturumlarınız kapanır; diğer cihazlarda yeni parolayla girersiniz.</p> : null}
      </div>
    </AuthLayout>
  );
}
