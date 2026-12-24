'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Smartphone } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { PhoneVerificationStarted, PhoneVerificationStatus } from '@siparis/core/contracts/subscription';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { apiFetch, errorMessage, isApiError, useApiQuery } from '@/lib/api';
import { useMe } from '@/lib/auth';

const KEY = ['auth', 'phone-verification'] as const;
const PATH = '/auth/phone/verification';

/**
 * Sahibin cep telefonunu doğrulaması (18 §2): kayıttan SONRA, isteğe bağlı. SMS kanalı kapalıyken, numara yokken ya da
 * doğrulanmışken HİÇ çizilmez; hiçbir adımı bekletmez. Kod yalnız hesapta kayıtlı numaraya gider (alan yoktur).
 */
export function PhoneVerifyCard() {
  const me = useMe();
  const q = useApiQuery<PhoneVerificationStatus>([...KEY, me.data?.user.id ?? null], PATH, {
    enabled: me.data?.role === 'owner' && !me.data.readOnly,
    staleTime: 60_000,
    retry: false,
  });
  if (!q.data?.available) return null;
  return <PhoneVerifyForm phoneMasked={q.data.phoneMasked} />;
}

function PhoneVerifyForm({ phoneMasked }: { phoneMasked: string | null }) {
  const qc = useQueryClient();
  const [sent, setSent] = useState<PhoneVerificationStarted | null>(null);
  const [wait, setWait] = useState(0);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'start' | 'confirm' | null>(null);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const start = async () => {
    setBusy('start');
    setError(null);
    try {
      const res = await apiFetch<PhoneVerificationStarted>(`${PATH}/start`, { method: 'POST', body: {} });
      setSent(res);
      setCode('');
      setWait(res.resendAfterSec);
    } catch (err) {
      // Kanal bu arada kapandıysa kart kendiliğinden kalkar
      if (isApiError(err) && err.status === 409) void qc.invalidateQueries({ queryKey: KEY });
      setError(errorMessage(err, 'Kod gönderilemedi.'));
    } finally {
      setBusy(null);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!sent) return;
    if (!/^\d{6}$/.test(code)) {
      setError('6 haneli kodu yazın.');
      return;
    }
    setBusy('confirm');
    setError(null);
    try {
      await apiFetch<PhoneVerificationStatus>(`${PATH}/confirm`, { method: 'POST', body: { verificationId: sent.verificationId, code } });
      toast.success('Telefon numaranız doğrulandı.');
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (err) {
      setError(errorMessage(err, 'Kod doğrulanamadı.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Alert variant="info" title="Telefon numaranızı doğrulayın (isteğe bağlı)">
      <div className="flex flex-col gap-3">
        <p>
          {sent
            ? `${sent.phoneMasked} numarasına SMS ile 6 haneli kod ${sent.confirmed ? 'gönderdik' : 'göndermeye çalıştık; birkaç dakika içinde gelmezse yeniden isteyin'}.`
            : `${phoneMasked ?? 'Kayıtlı'} numarasına ücretsiz bir kod göndeririz. Böylece size bu numaradan ulaşabildiğimizi biliriz. Şimdi yapmasanız da kuruluma devam edebilirsiniz.`}
        </p>
        {sent ? (
          <form noValidate onSubmit={confirm} className="flex flex-col gap-3">
            <Field label="SMS kodu" required error={error}>
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={busy === 'confirm'}>
                Doğrula
              </Button>
              <Button variant="secondary" onClick={() => void start()} disabled={wait > 0} loading={busy === 'start'}>
                {wait > 0 ? `Yeni kod (${wait} sn)` : 'Yeni kod iste'}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {error ? <p className="font-semibold text-destructive">{error}</p> : null}
            <Button variant="secondary" className="self-start" onClick={() => void start()} loading={busy === 'start'}>
              <Smartphone aria-hidden />
              Kod gönder
            </Button>
          </>
        )}
      </div>
    </Alert>
  );
}
