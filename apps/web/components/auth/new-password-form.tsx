'use client';

import { useRef, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { PASSWORD_MIN, passwordError } from '@/lib/account';
import { PasswordInput } from './password-input';

/** Yeni parola alanı: ilk belirleme, bağlantıyla belirleme ve sıfırlama. Tek alan + göster/gizle (tekrar yazdırılmaz). */
export function NewPasswordForm({
  submitLabel,
  pending,
  error,
  onSubmit,
  username,
}: {
  submitLabel: string;
  pending: boolean;
  /** Sunucudan dönen hata (alan hatası istemcide denetlenir) */
  error?: string | null;
  onSubmit: (password: string) => void;
  /** Parola yöneticisi doğru hesaba kaydetsin diye gizli kullanıcı adı alanı */
  username?: string | null;
}) {
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const err = passwordError(password);
    setFieldError(err);
    if (err) {
      ref.current?.focus();
      return;
    }
    onSubmit(password);
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      {username ? <input type="text" name="username" autoComplete="username" value={username} readOnly hidden /> : null}
      <Field label="Yeni parola" required error={fieldError} hint={`En az ${PASSWORD_MIN} karakter. Göz simgesine basıp yazdığınızı kontrol edin.`}>
        <PasswordInput
          ref={ref}
          name="new-password"
          autoComplete="new-password"
          maxLength={200}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (fieldError) setFieldError(passwordError(e.target.value));
          }}
        />
      </Field>
      {error ? <Alert variant="danger">{error}</Alert> : null}
      <Button type="submit" size="lg" block loading={pending}>
        <KeyRound aria-hidden />
        {submitLabel}
      </Button>
    </form>
  );
}
