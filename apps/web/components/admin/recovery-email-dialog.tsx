'use client';

import { useState, type FormEvent } from 'react';
import { MailPlus } from 'lucide-react';
import type { AdminRecoveryEmailRequest, AdminRecoveryEmailResponse } from '@siparis/core/admin/support-access';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, errorMessage, fieldErrorsOf, isApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type { PasswordResetTarget } from './password-reset-dialog';

const REASON_MIN = 10;

/**
 * "E-posta ekle" (00 §4): e-postası olmayan kişi "Parolamı unuttum"u kullanamaz, başkasının verdiği parolayla da davet kabul
 * edemez. Kişinin kendi adresi eklenir ve parola bağlantısı oraya gider; destek ekibi parolayı görmez.
 */
export function RecoveryEmailDialog({ tenantId, target, onClose }: { tenantId: string; target: PasswordResetTarget; onClose: (saved: boolean) => void }) {
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [identity, setIdentity] = useState(false);
  const [replace, setReplace] = useState<{ message: string; ok: boolean } | null>(null);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AdminRecoveryEmailResponse | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) local.email = 'Kişinin kendi e-posta adresini yazın.';
    if (reason.trim().length < REASON_MIN) local.reason = `Gerekçe en az ${REASON_MIN} karakter olmalı.`;
    if (!identity) local.identity = 'Önce kimliği doğrulayın.';
    setErrors(local);
    setError(null);
    if (Object.keys(local).length) return;
    setLoading(true);
    try {
      const body: AdminRecoveryEmailRequest = { email: email.trim(), reason: reason.trim(), identityConfirmed: true, ...(replace?.ok ? { replaceUnverified: true } : {}) };
      setResult(await apiFetch<AdminRecoveryEmailResponse>(`/admin/tenants/${tenantId}/members/${target.userId}/recovery-email`, { method: 'POST', body }));
    } catch (err) {
      if (isApiError(err) && err.code === 'unverified_email_confirm') setReplace({ message: err.message, ok: false });
      else {
        setErrors(fieldErrorsOf(err));
        setError(errorMessage(err, 'E-posta eklenemedi.'));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !loading && onClose(result !== null)}
      dismissible={!loading}
      title={result ? 'E-posta eklendi' : `${target.name} için e-posta ekle`}
      description={result ? undefined : `${target.roleLabel} · Parola bağlantısı bu adrese gider; parolayı kişi kendisi belirler.`}
      footer={
        result ? (
          <Button onClick={() => onClose(true)}>Kapat</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => onClose(false)} disabled={loading}>
              Vazgeç
            </Button>
            <Button type="submit" form="recovery-email-form" loading={loading} disabled={replace !== null && !replace.ok}>
              <MailPlus aria-hidden />
              Ekle ve bağlantı gönder
            </Button>
          </>
        )
      }
    >
      {result ? (
        result.emailChannel === 'not_ready' ? (
          <Alert variant="warning" title="E-posta kanalı şu an kapalı">
            {result.emailMasked} adresi kaydedildi ama bağlantı gitmeyebilir. Kanal açılınca kişi giriş ekranından “Parolamı unuttum” desin.
          </Alert>
        ) : (
          <Alert variant="success">
            Parola bağlantısı {result.emailMasked} adresine gönderiliyor. {formatDateTime(result.expiresAt)} saatine kadar geçerlidir.
          </Alert>
        )
      ) : (
        <form id="recovery-email-form" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Alert variant="warning">
            Adresi işletmeden değil kişinin kendisinden alın. Adres, çalıştığı işletmenin personel listesinde de görünür; bunu kişiye söyleyin.
          </Alert>
          <Field label="Kişinin e-postası" required error={errors.email}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" autoFocus />
          </Field>
          <Field label="Gerekçe" required error={errors.reason} hint={`En az ${REASON_MIN} karakter. Ör. “Kişi aradı, kayıtlı telefonundan geri arandı, DST-131”.`}>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />
          </Field>
          <Checkbox label="Kişinin kimliğini kayıtlı telefonundan geri arayarak doğruladım" checked={identity} onChange={(e) => setIdentity(e.target.checked)} />
          {errors.identity ? <p className="text-sm font-medium text-destructive">{errors.identity}</p> : null}
          {replace ? (
            <Alert variant="warning" title="Hesapta kayıtlı bir adres var">
              <p>{replace.message}</p>
              <Checkbox label="Adresi değiştir" checked={replace.ok} onChange={(e) => setReplace({ ...replace, ok: e.target.checked })} />
            </Alert>
          ) : null}
          {error ? <Alert variant="danger">{error}</Alert> : null}
        </form>
      )}
    </Dialog>
  );
}
