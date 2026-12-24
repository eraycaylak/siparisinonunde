'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { MailCheck, Send } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useForgotPassword } from '@/lib/account';
import { errorMessage } from '@/lib/api';
import { SUPPORT_EMAIL } from '@/lib/site';

/**
 * "Parolamı unuttum" (14 §12.5): sonuç metni hesabın var olup olmadığını SÖYLEMEZ. `emailChannel` yalnız kanalın genel
 * durumudur: kapalıyken başka yol gösterilir, bilinmiyorken (yakın zamanda gönderim yok) "gelir" diye söz verilmez.
 */
export function ForgotPasswordForm() {
  const forgot = useForgotPassword();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError('Kayıtlı e-posta adresinizi yazın.');
      return;
    }
    setError(null);
    forgot.mutate({ email: value });
  };

  if (forgot.data) {
    return (
      <div className="flex flex-col gap-4">
        {forgot.data.emailChannel === 'ready' ? (
          <Alert variant="success" title="İsteğinizi aldık">
            <strong className="break-all">{email.trim()}</strong> adresine kayıtlı bir hesap varsa sıfırlama bağlantısı birkaç dakika içinde gelir. Bağlantı 60
            dakika geçerlidir ve bir kez kullanılır. Gelmediyse istenmeyen (spam) klasörüne bakın.
          </Alert>
        ) : forgot.data.emailChannel === 'unknown' ? (
          <Alert variant="info" title="İsteğinizi aldık">
            <strong className="break-all">{email.trim()}</strong> adresine kayıtlı bir hesap varsa sıfırlama bağlantısını göndermeyi deniyoruz. 15 dakika içinde
            gelmediyse istenmeyen (spam) klasörüne bakın. Orada da yoksa: personelseniz parolanızı işletme sahibiniz panelden sıfırlayabilir; işletme
            sahibiyseniz kayıtlı e-postanızdan <MailLink /> adresine yazın.
          </Alert>
        ) : (
          <Alert variant="warning" title="Şu an e-posta gönderemiyoruz">
            Bağlantı kısa süre içinde gitmeyebilir. Personelseniz parolanızı işletme sahibiniz panelden sıfırlayabilir. İşletme sahibiyseniz kayıtlı
            e-postanızdan <MailLink /> adresine yazın.
          </Alert>
        )}
        <Link href="/panel/giris" className={buttonVariants({ size: 'lg', block: true })}>
          Girişe dön
        </Link>
        <Button variant="ghost" onClick={() => forgot.reset()}>
          Başka bir adres dene
        </Button>
      </div>
    );
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-5">
      <Field label="E-posta" required error={error} hint="Kayıt olurken yazdığınız adres.">
        <Input
          name="email"
          type="email"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      {forgot.isError ? <Alert variant="danger">{errorMessage(forgot.error, 'İstek gönderilemedi. Tekrar deneyin.')}</Alert> : null}
      <Button type="submit" size="lg" block loading={forgot.isPending}>
        <Send aria-hidden />
        Bağlantı gönder
      </Button>
      <div className="flex flex-col gap-2 text-sm text-fg-muted">
        <p className="flex items-start gap-2">
          <MailCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          Yeni parolanızı e-postadaki bağlantıda belirlersiniz. Parolanızı e-postayla göndermeyiz ve sizden istemeyiz.
        </p>
        <p>
          E-postanız yoksa ya da ona ulaşamıyorsanız: personelseniz işletme sahibinizden parolanızı sıfırlamasını isteyin; işletme sahibiyseniz{' '}
          <MailLink /> adresine yazın.
        </p>
      </div>
    </form>
  );
}

function MailLink() {
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className="font-semibold text-fg underline underline-offset-4">
      {SUPPORT_EMAIL}
    </a>
  );
}
