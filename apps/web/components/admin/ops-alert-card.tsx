'use client';

// "Kritik uyarılar" (/admin/guvenlik; yalnız platform sahibi, docs/18 §5): uyarıların gittiği yer ve adres doğrulama.

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AdminOpsAlertStatus } from '@siparis/core/admin/ops-alerts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { apiFetch, useApiQuery } from '@/lib/api';
import { InfoRow, QueryError } from './common';
import { ActionError, useAction } from './whatsapp-setup';

const STATUS_KEY = ['admin', 'ops-alerts'] as const;

export function OpsAlertView({ status: s, onVerify, loading = false }: { status: AdminOpsAlertStatus; onVerify?: () => void; loading?: boolean }) {
  const emailOk = s.emailAvailable && s.recipientMasked !== null;
  return (
    <>
      {!s.webhookSet && !emailOk ? (
        <Alert variant="danger" title="Kritik uyarılar şu an kimseye ulaşmıyor">
          Site çökse ya da yedek alınamasa haberiniz olmaz. {s.emailAvailable ? 'E-posta adresinizi doğrulayın.' : 'Uyarı kanalı tanımlayın (docs/18 §5).'}
        </Alert>
      ) : null}
      <dl>
        <InfoRow label="Anlık uyarı kanalı">{s.webhookSet ? 'Tanımlı' : 'Tanımlı değil (ALERT_WEBHOOK_URL, docs/18 §5)'}</InfoRow>
        <InfoRow label="E-posta">
          {!s.emailAvailable ? 'Bu ortamda gönderilemiyor' : s.recipientMasked ? `${s.recipientMasked} adresine gider` : 'Doğrulanmış adres yok'}
        </InfoRow>
        <InfoRow label="Sizin adresiniz">{s.myEmailMasked ? `${s.myEmailMasked} (${s.myEmailVerified ? 'doğrulandı' : 'doğrulanmadı'})` : 'Yok'}</InfoRow>
      </dl>
      {s.myEmailMasked && !s.myEmailVerified ? (
        <div className="flex flex-col items-start gap-2">
          {s.verificationPending ? <p className="text-sm text-fg-muted">Doğrulama e-postası istendi. Gelen kutunuzu ve spam klasörünü kontrol edin.</p> : null}
          <Button variant="secondary" onClick={onVerify} loading={loading}>
            {s.verificationPending ? 'Bağlantıyı yeniden gönder' : 'Adresimi doğrula'}
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function OpsAlertCard() {
  const qc = useQueryClient();
  const q = useApiQuery<AdminOpsAlertStatus>(STATUS_KEY, '/admin/ops-alerts');
  const verify = useAction<AdminOpsAlertStatus>();

  const send = async () => {
    const next = await verify.run(() => apiFetch<AdminOpsAlertStatus>('/admin/ops-alerts/verify-email', { method: 'POST' }));
    if (!next) return;
    qc.setQueryData(STATUS_KEY, next);
    toast.success('Doğrulama e-postası istendi.');
  };

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>Kritik uyarılar</CardTitle>
        <CardDescription>Site, veritabanı ya da yedek arızası gibi acil durumların size ulaştığı yer. E-postalar sıkıştırılır: aynı uyarı 6 saatte bir gelir.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {q.isPending ? <Spinner /> : q.data ? <OpsAlertView status={q.data} onVerify={() => void send()} loading={verify.loading} /> : <QueryError error={q.error} onRetry={() => void q.refetch()} />}
        {verify.error ? <ActionError error={verify.error} /> : null}
      </CardContent>
    </Card>
  );
}
