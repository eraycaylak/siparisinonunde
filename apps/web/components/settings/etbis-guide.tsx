'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Copy, ShieldAlert } from 'lucide-react';
import type { PaymentMethod } from '@siparis/core/enums';
import { etbisVerificationUrl } from '@siparis/core/settings/imprint';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { EtbisBadge } from '@/components/storefront/legal/store-legal-links';
import { errorMessage } from '@/lib/api';
import {
  ETBIS_INTRO,
  ETBIS_NOT_ON_YOUR_BEHALF,
  ETBIS_STEPS,
  branchImprintAddress,
  etbisRegistrationFacts,
  parseEtbisInput,
  type CopyableFact,
} from '@/lib/imprint-panel';
import { useBranchId, useBranchSettings, useTenantSettings, useUpdateTenant } from './api';
import { Section, SettingsError, SettingsLoading, issuesOf } from './settings-shell';
import { publicStorefrontUrl } from './urls';

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Kopyalandı.');
  } catch {
    toast.error('Kopyalanamadı.');
  }
}

/** Kopyalanabilir bilgi listesi (saf görünüm; testte statik çizilir). Değer yoksa "işletme bilgilerinden doldurun". */
export function EtbisFactsList({ facts }: { facts: CopyableFact[] }) {
  return (
    <dl className="divide-y divide-border rounded-md border border-border">
      {facts.map((f) => (
        <div key={f.label} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
          <div className="min-w-0 flex-1">
            <dt className="text-sm font-semibold text-fg">{f.label}</dt>
            <dd className="break-words text-base text-fg">
              {f.value ?? (
                <Link href="/panel/ayarlar/isletme" className="text-sm font-semibold text-destructive underline underline-offset-4">
                  Önce işletme bilgilerinden doldurun
                </Link>
              )}
            </dd>
            {f.hint ? <p className="text-sm text-fg-muted">{f.hint}</p> : null}
          </div>
          {f.value ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void copy(f.value!)} aria-label={`${f.label}: kopyala`}>
              <Copy aria-hidden className="size-4" />
              Kopyala
            </Button>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

/**
 * ETBİS kaydı rehberi (00 §9 "İşletme künyesi" madde 3; 08 §4.3). Kaydı işletme yapar; biz bilgileri kopyalanabilir
 * veririz ve doğrulama kimliğini güvenli biçimde saklarız. Yapıştırılan HTML çizilmez ve sunucuya gönderilmez.
 */
export function EtbisGuide() {
  const q = useTenantSettings();
  const branchId = useBranchId();
  const branch = useBranchSettings(branchId);
  const update = useUpdateTenant();
  const [input, setInput] = useState('');

  if (q.isPending) return <SettingsLoading />;
  if (q.isError) return <SettingsError error={q.error} onRetry={() => void q.refetch()} />;
  const t = q.data;
  const facts = etbisRegistrationFacts({
    tenant: t,
    storefrontUrl: publicStorefrontUrl(t.slug),
    paymentMethods: branch.data ? (branch.data.paymentMethods as PaymentMethod[]) : null,
    branchAddress: branchImprintAddress(branch.data),
  });
  const parsed = parseEtbisInput(input);
  const currentUrl = etbisVerificationUrl(t.etbisVerificationId);
  const serverError = issuesOf(update.error).etbisVerificationId;

  async function save(value: string | null) {
    try {
      await update.mutateAsync({ etbisVerificationId: value });
      setInput('');
      toast.success(value ? 'ETBİS doğrulaması kaydedildi; vitrininizde görünür.' : 'ETBİS doğrulaması kaldırıldı.');
    } catch (err) {
      toast.error(errorMessage(err, 'Kaydedilemedi.'));
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Yalnız doğrulanmış kimlik gönderilir; yapıştırılan metnin kendisi asla gönderilmez
    if (parsed.kind === 'ok') void save(parsed.id);
  }

  return (
    <div className="flex flex-col gap-4">
      <Section title="ETBİS kaydı neden gerekli?">
        {ETBIS_INTRO.map((line) => (
          <p key={line} className="text-base text-fg">
            {line}
          </p>
        ))}
        <Alert variant="warning" title="Kaydı siz yaparsınız">
          {ETBIS_NOT_ON_YOUR_BEHALF}
        </Alert>
        {t.imprintMissing.length ? (
          <Alert variant="danger" title="Önce künyenizi tamamlayın">
            ETBİS formunda sorulan bazı bilgiler eksik: {t.imprintMissing.join(', ')}.{' '}
            <Link href="/panel/ayarlar/isletme" className="font-semibold underline underline-offset-4">
              İşletme bilgileri
            </Link>
          </Alert>
        ) : null}
      </Section>

      <Section title="Adımlar">
        <ol className="list-decimal space-y-2 ps-5 text-base text-fg">
          {ETBIS_STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </Section>

      <Section title="Formda girilecek bilgiler" description="Her satırı kopyalayıp ETBİS formundaki karşılığına yapıştırın.">
        <EtbisFactsList facts={facts} />
      </Section>

      <Section
        title="ETBİS doğrulaması"
        description="Kaydınız tamamlanınca ETBİS'in verdiği kodu ya da içindeki doğrulama bağlantısını buraya yapıştırın. Kodun kendisi vitrine eklenmez; yalnız doğrulama kimliği saklanır."
      >
        {currentUrl ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-base text-fg">Vitrininizde görünen bağlantı:</p>
            <EtbisBadge url={currentUrl} className="mx-0" />
            <Button type="button" variant="secondary" size="sm" loading={update.isPending} onClick={() => void save(null)}>
              Kaldır
            </Button>
          </div>
        ) : (
          <p className="flex items-start gap-2 text-sm text-fg-muted">
            <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            Henüz ETBİS doğrulaması girilmedi.
          </p>
        )}
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
          <Field
            label={currentUrl ? 'Yeni doğrulama kodu ya da bağlantısı' : 'Doğrulama kodu ya da bağlantısı'}
            error={parsed.kind === 'invalid' ? parsed.message : serverError}
            hint={parsed.kind === 'ok' ? `Bulunan doğrulama kimliği: ${parsed.id}` : undefined}
          >
            <Input value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} autoComplete="off" maxLength={5000} />
          </Field>
          <div>
            <Button type="submit" disabled={parsed.kind !== 'ok'} loading={update.isPending}>
              Doğrulamayı kaydet
            </Button>
          </div>
        </form>
      </Section>
    </div>
  );
}
