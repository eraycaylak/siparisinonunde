'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { isApiError } from '@/lib/api';
import { useCourierExchange } from '@/lib/auth';

// Tek kullanımlık link: React geliştirme modunda efekt iki kez çalışsa da istek bir kez gider.
const exchanged = new Set<string>();

/** /kurye/giris?t=… → POST /api/v1/auth/courier/exchange → /kurye (00 §4: 15 dk, tek kullanım). */
export function CourierLogin() {
  const router = useRouter();
  const params = useSearchParams();
  // Adres çubuğundan silinen kod yeniden okunamaz: ilk değer saklanır, yoksa "Giriş linki eksik" çıkar ve deneme yapılamazdı
  const [token] = useState(() => params.get('t'));
  const exchange = useCourierExchange();
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);

  // exchange nesnesi her render'da değişir; işlev yalnız token'a bağlı kalır.
  const start = useCallback(() => {
    if (!token) {
      setError('Giriş linki eksik. İşletmenizden yeni giriş linki isteyin.');
      return;
    }
    if (exchanged.has(token)) return;
    exchanged.add(token);
    setError(null);
    exchange.mutate(token, {
      onSuccess: () => router.replace('/kurye'),
      onError: (err) => {
        if (isApiError(err) && (err.status === 400 || err.status === 401 || err.status === 404 || err.status === 410 || err.code === 'invalid_link')) {
          setRetryable(false);
          setError('Bu giriş linki geçersiz ya da süresi dolmuş. İşletmenizden yeni giriş linki isteyin.');
        } else {
          // Kod kullanılmamış olabilir: aynı kodla yeniden denenir
          exchanged.delete(token);
          setRetryable(true);
          setError('İnternet bağlantınızı kontrol edip tekrar deneyin.');
        }
      },
    });
  }, [token]);

  useEffect(() => {
    // Token adres çubuğunda kalmasın.
    window.history.replaceState(null, '', '/kurye/giris');
    start();
  }, [start]);

  if (error) {
    return (
      <Alert
        variant="danger"
        title="Giriş yapılamadı"
        action={retryable ? <Button onClick={start}>Tekrar dene</Button> : undefined}
      >
        {error}
      </Alert>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-fg-muted" role="status">
      <KeyRound aria-hidden className="size-8" />
      <Spinner size="lg" />
      <p className="text-base">Giriş yapılıyor…</p>
    </div>
  );
}
