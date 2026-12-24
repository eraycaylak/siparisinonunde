'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { PanelSubscription, PlanRequestInput, SubscriptionCancelInput } from '@siparis/core/contracts/subscription';
import { PLAN_CODE_LABELS } from '@siparis/core/enums';
import { BILLING_PERIODS, BILLING_PERIOD_LABELS, RENEWAL_RULES, type BillingPeriod, type PlanPrice, type SelectablePlan } from '@siparis/core/plans';
import { Section, SettingsError, SettingsLoading } from '@/components/settings/settings-shell';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { RadioGroup } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, errorMessage, isApiError, useApiQuery } from '@/lib/api';
import { ME_QUERY_KEY, useMe } from '@/lib/auth';
import { formatDateLong, formatMoney, formatPercent } from '@/lib/format';
import { getPlan } from '@/lib/plans';
import { supportMailto } from '@/lib/panel-bands';
import { SUPPORT_EMAIL } from '@/lib/site';
import { cancelConsequences, subscriptionStatusView } from '@/lib/subscription-view';

const LINK = 'font-semibold underline underline-offset-4';
/** Bu kodlarda ekrandaki bilgi eskidir: yeniden yüklenir, kullanıcı güncel tutarı ve metni görür. */
const STALE = ['price_changed', 'legal_version_changed', 'already_cancelled', 'not_cancelled', 'no_pending_request'];

export interface SubscriptionViewProps {
  data: PanelSubscription;
  now: Date;
  businessName?: string | null;
  busy?: boolean;
  onRequest: (input: PlanRequestInput) => Promise<boolean>;
  onWithdraw: () => void;
  onCancel: (input: SubscriptionCancelInput) => Promise<boolean>;
  onUndoCancel: () => void;
}

/** Abonelik ekranının görünümü (veri dışarıdan gelir; testte statik çizilir). */
export function SubscriptionView({ data, now, businessName, busy = false, onRequest, onWithdraw, onCancel, onUndoCancel }: SubscriptionViewProps) {
  const [period, setPeriod] = useState<BillingPeriod>(data.pendingRequest?.billingPeriod ?? data.billingPeriod ?? 'monthly');
  const [choice, setChoice] = useState<SelectablePlan | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const status = subscriptionStatusView(data, now);
  const pending = data.pendingRequest;
  const cancelPending = data.cancelRequestedAt !== null && data.lifecycleStage !== 'churned';
  const chosen = choice ? data.plans.find((p) => p.code === choice) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <Alert
        variant={status.variant}
        title={status.title}
        assertive={false}
        action={
          data.canUndoCancel ? (
            <Button variant="secondary" loading={busy} onClick={onUndoCancel}>
              İptalden vazgeç
            </Button>
          ) : undefined
        }
      >
        {status.lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
      </Alert>

      {data.sms ? (
        <Section title="Bu ayki SMS">
          <p className="tabular-nums">
            {data.sms.used} / {data.sms.quota} SMS kullanıldı.
          </p>
          <p className="text-sm text-fg-muted">SMS yalnız sipariş doğrulama ve önemli durum bilgisi için gider. Hak dolarsa SMS’ler kesilmez; size haber veririz.</p>
        </Section>
      ) : null}

      {pending ? (
        <Section title="Paket talebiniz bize ulaştı">
          <p>
            <strong>
              {PLAN_CODE_LABELS[pending.planCode]}, {BILLING_PERIOD_LABELS[pending.billingPeriod].toLocaleLowerCase('tr-TR')}
            </strong>
            {' · '}
            {formatMoney(pending.grossKurus, 'short')} (KDV dahil)
          </p>
          <p className="text-sm text-fg-muted">
            {formatDateLong(pending.createdAt)} günü seçtiniz. Ödeme bilgisini kayıtlı e-postanıza yazılı göndeririz. Paketiniz ödemeniz ulaşınca başlar.
          </p>
          {data.canRequestPlan ? (
            <Button variant="secondary" className="self-start" loading={busy} onClick={onWithdraw}>
              Talebi geri çek
            </Button>
          ) : null}
        </Section>
      ) : null}

      <Section title={pending ? 'Paketi değiştirin' : 'Paketinizi seçin'} description="Komisyon yok. Kart bilgisi istemeyiz; ödeme bilgisini size e-postayla yazarız.">
        <RadioGroup
          legend="Ödeme dönemi"
          variant="chips"
          options={BILLING_PERIODS.map((p) => ({ value: p, label: BILLING_PERIOD_LABELS[p] }))}
          value={period}
          onValueChange={setPeriod}
        />
        <div className="grid gap-4 md:grid-cols-2">
          {data.plans.map((p) => (
            <PlanCard
              key={p.code}
              code={p.code}
              price={p[period]}
              period={period}
              current={data.lifecycleStage === 'active' && data.planCode === p.code}
              pending={pending?.planCode === p.code && pending.billingPeriod === period}
              canSelect={data.canRequestPlan}
              onSelect={() => setChoice(p.code)}
            />
          ))}
        </div>
        {!data.canRequestPlan ? (
          <p className="text-sm text-fg-muted">
            Bu hesapta paket buradan seçilemiyor. Sorunuz için{' '}
            <a href={supportMailto('Paket seçimi', businessName)} className={LINK}>
              {SUPPORT_EMAIL}
            </a>{' '}
            adresine yazın.
          </p>
        ) : null}
      </Section>

      {data.payments.length ? (
        <Section title="Ödemeleriniz">
          <ul className="flex flex-col divide-y divide-border">
            {data.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                <span>
                  <span className="font-semibold">{PLAN_CODE_LABELS[p.planCode]}</span>
                  <span className="text-sm text-fg-muted">
                    {' · '}
                    {formatDateLong(p.periodStart)} – {formatDateLong(p.periodEnd)}
                    {p.invoiceNo ? ` · Fatura ${p.invoiceNo}` : ''}
                  </span>
                </span>
                <span className="font-semibold tabular-nums">{formatMoney(p.amountKurus)}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {data.canCancel ? (
        <Section title="Aboneliği iptal et" description="İstediğiniz zaman iptal edebilirsiniz. Ceza ya da ek ücret yoktur.">
          <Button variant="secondary" className="self-start" onClick={() => setCancelling(true)}>
            Aboneliği iptal et
          </Button>
          <p className="text-sm text-fg-muted">
            Kayıtlı e-postanızdan{' '}
            <a href={supportMailto('Abonelik iptali', businessName)} className={LINK}>
              {SUPPORT_EMAIL}
            </a>{' '}
            adresine yazarak da iptal edebilirsiniz.
          </p>
        </Section>
      ) : null}

      {chosen ? (
        <PlanConfirmDialog
          key={`${chosen.code}:${period}`}
          code={chosen.code}
          period={period}
          price={chosen[period]}
          cancelPending={cancelPending}
          busy={busy}
          onClose={() => setChoice(null)}
          onConfirm={async () => {
            const ok = await onRequest({
              planCode: chosen.code,
              billingPeriod: period,
              shownGrossKurus: chosen[period].grossKurus,
              documentVersion: data.documentVersion,
              acceptTerms: true,
            });
            if (ok) setChoice(null);
          }}
        />
      ) : null}
      {cancelling ? (
        <CancelDialog
          consequences={cancelConsequences(data, now)}
          busy={busy}
          onClose={() => setCancelling(false)}
          onConfirm={async (reason) => {
            if (await onCancel({ confirm: true, ...(reason ? { reason } : {}) })) setCancelling(false);
          }}
        />
      ) : null}
    </div>
  );
}

const periodUnit = (p: BillingPeriod) => (p === 'yearly' ? 'yıl' : 'ay');

function PlanCard({
  code,
  price,
  period,
  current,
  pending,
  canSelect,
  onSelect,
}: {
  code: SelectablePlan;
  price: PlanPrice;
  period: BillingPeriod;
  current: boolean;
  pending: boolean;
  canSelect: boolean;
  onSelect: () => void;
}) {
  const plan = getPlan(code);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border-strong p-4">
      <div>
        <h3 className="text-lg font-bold">
          {plan.name}
          {current ? <span className="ms-2 text-sm font-normal text-fg-muted">Şu anki paketiniz</span> : null}
        </h3>
        <p className="text-sm text-fg-muted">{plan.audience}</p>
      </div>
      <p>
        <span className="text-xl font-bold tabular-nums">{formatMoney(price.netKurus, 'short')}</span>
        <span className="text-sm text-fg-muted"> / {periodUnit(period)} + KDV</span>
        <span className="block text-sm">
          KDV dahil <strong className="tabular-nums">{formatMoney(price.grossKurus, 'short')}</strong>
          {price.discountBp ? ` (${formatPercent(price.discountBp / 10_000)} indirimli)` : ''}
        </span>
      </p>
      <ul className="list-disc ps-5 text-sm">
        {plan.highlights.map((h) => (
          <li key={h}>{h}</li>
        ))}
      </ul>
      {canSelect ? (
        <Button className="mt-auto" variant={pending ? 'secondary' : 'primary'} disabled={pending} onClick={onSelect}>
          {pending ? 'Bu paketi seçtiniz' : `${plan.name} paketini seç`}
        </Button>
      ) : null}
    </div>
  );
}

/** Yenileme kuralı ve tutar onaydan ÖNCE görünür (00 §9 "Abonelik sözleşmesi kuralları"). Kutu önceden işaretli gelmez. */
export function PlanConfirmDialog({
  code,
  period,
  price,
  cancelPending,
  busy,
  onClose,
  onConfirm,
}: {
  code: SelectablePlan;
  period: BillingPeriod;
  price: PlanPrice;
  /** İptal bekliyor: paket seçmek onu geri alır; bu, onaydan önce yazılır */
  cancelPending: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      dismissible={!busy}
      title={`${PLAN_CODE_LABELS[code]}, ${BILLING_PERIOD_LABELS[period].toLocaleLowerCase('tr-TR')}`}
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          <Button size="lg" disabled={!accepted} loading={busy} onClick={onConfirm}>
            Paketi seç
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p>
          {formatMoney(price.netKurus, 'short')} + {formatMoney(price.vatKurus, 'short')} KDV ={' '}
          <strong>
            {formatMoney(price.grossKurus, 'short')} / {periodUnit(period)}
          </strong>
        </p>
        <p>{RENEWAL_RULES[period]}</p>
        {cancelPending ? <Alert variant="info">Paketi seçerseniz iptal talebiniz geri alınır.</Alert> : null}
        <p className="text-sm text-fg-muted">Şimdi ödeme alınmaz. Ödeme bilgisini e-postayla göndeririz; paketiniz ödemeniz ulaşınca başlar.</p>
        <Checkbox
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          label={
            <>
              Tutarı, yenileme kuralını ve{' '}
              <Link href="/yasal/kullanim-kosullari" target="_blank" className={LINK}>
                kullanım koşullarını
              </Link>{' '}
              okudum, kabul ediyorum.
            </>
          }
        />
      </div>
    </Dialog>
  );
}

/** İki adımlı iptal: önce sonuçlar, sonra kesin onay. Sebep sorulur ama zorunlu değildir. */
function CancelDialog({ consequences, busy, onClose, onConfirm }: { consequences: string[]; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [reason, setReason] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      dismissible={!busy}
      title={step === 1 ? 'İptal edince ne olur?' : 'Aboneliği iptal ediyor musunuz?'}
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={onClose} disabled={busy}>
            Vazgeç
          </Button>
          {step === 1 ? (
            <Button size="lg" onClick={() => setStep(2)}>
              Devam et
            </Button>
          ) : (
            <Button variant="danger" size="lg" loading={busy} onClick={() => onConfirm(reason.trim())}>
              Evet, iptal et
            </Button>
          )}
        </>
      }
    >
      {step === 1 ? (
        <ul className="flex list-disc flex-col gap-2 ps-5">
          {consequences.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-col gap-3">
          <p>Talebinizin alındığını e-postayla da yazarız.</p>
          <Field label="Neden ayrılıyorsunuz? (isteğe bağlı)">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />
          </Field>
        </div>
      )}
    </Dialog>
  );
}

const QUERY_KEY = ['panel', 'subscription'] as const;

export function SubscriptionScreen() {
  const me = useMe();
  const qc = useQueryClient();
  const tenantId = me.data?.tenant?.id ?? null;
  const key = [...QUERY_KEY, tenantId];
  const q = useApiQuery<PanelSubscription>(key, '/panel/subscription', { enabled: tenantId !== null });
  const [busy, setBusy] = useState(false);

  const send = async (path: string, body: unknown, done: string): Promise<boolean> => {
    setBusy(true);
    try {
      const next = await apiFetch<PanelSubscription>(`/panel/subscription/${path}`, { method: 'POST', body });
      qc.setQueryData(key, next);
      void qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
      toast.success(done);
      return true;
    } catch (err) {
      if (isApiError(err) && STALE.includes(err.code)) await qc.invalidateQueries({ queryKey: key });
      toast.error(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (q.isPending) return <SettingsLoading rows={3} />;
  if (q.isError) return <SettingsError error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <SubscriptionView
      data={q.data}
      now={new Date()}
      businessName={me.data?.tenant?.name}
      busy={busy}
      onRequest={(input) => send('plan-request', input, `Paket talebinizi aldık. ${q.data.canUndoCancel ? 'İptal talebiniz geri alındı. ' : ''}Ödeme bilgisini e-postayla göndereceğiz.`)}
      onWithdraw={() => void send('plan-request/withdraw', {}, 'Paket talebiniz geri çekildi.')}
      onCancel={(input) => send('cancel', input, 'İptal talebiniz alındı. Size e-postayla da yazdık.')}
      onUndoCancel={() => void send('cancel/undo', {}, 'İptalden vazgeçtiniz; aboneliğiniz sürüyor.')}
    />
  );
}
