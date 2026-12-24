'use client';

import { useState, type FormEvent } from 'react';
import { MailPlus, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { accountEmailModel, useChangeAccountEmail, useResendAccountEmail, type AccountStatus } from '@/lib/account';
import { errorMessage } from '@/lib/api';

/**
 * Hesap e-postasının durumu + "yeniden gönder" ve "adresi düzelt" (14 §12.5, §12.6). Kayıt sonu ekranı ve kurulum sihirbazı
 * kullanır. Adres AÇIK gösterilir: kullanıcının kendi oturumudur ve yazım hatasını ancak böyle görür.
 */
export function AccountEmailCard({ account, email }: { account: AccountStatus; email: string | null }) {
  const resend = useResendAccountEmail();
  const change = useChangeAccountEmail();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const model = accountEmailModel(account, email);
  if (!model) return null;

  const onResend = () =>
    resend.mutate(undefined, {
      // "Gönderdik" demez: istek kutuya yazıldı, durum satırı kendiliğinden güncellenir
      onSuccess: () => toast.success('Yeni e-posta istendi. Gidince bu ekranda yazar.'),
      onError: (err) => toast.error(errorMessage(err, 'E-posta istenemedi.')),
    });

  const onChange = (e: FormEvent) => {
    e.preventDefault();
    const next = value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) {
      setError('Geçerli bir e-posta adresi yazın.');
      return;
    }
    setError(null);
    change.mutate(
      { email: next },
      {
        onSuccess: () => {
          setEditing(false);
          toast.success('E-posta adresiniz değişti. Yeni adrese bağlantı gidecek.');
        },
        onError: (err) => setError(errorMessage(err, 'Adres değiştirilemedi.')),
      },
    );
  };

  return (
    <Alert
      variant={model.variant}
      assertive={false}
      title={<span className="break-words">{model.title}</span>}
      action={
        editing ? undefined : (
          <>
            {model.canResend ? (
              <Button variant="secondary" onClick={onResend} loading={resend.isPending}>
                <MailPlus aria-hidden />
                Yeniden gönder
              </Button>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => {
                setValue(email ?? '');
                setError(null);
                setEditing(true);
              }}
            >
              <Pencil aria-hidden />
              Adresi düzelt
            </Button>
          </>
        )
      }
    >
      <p>{model.body}</p>
      {editing ? (
        <form noValidate onSubmit={onChange} className="mt-3 flex flex-col gap-3">
          <Field label="Doğru e-posta adresiniz" required error={error}>
            <Input
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              maxLength={254}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={change.isPending}>
              Adresi kaydet
            </Button>
            <Button variant="secondary" onClick={() => setEditing(false)} disabled={change.isPending}>
              Vazgeç
            </Button>
          </div>
        </form>
      ) : null}
    </Alert>
  );
}
