'use client';

import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { AdminCancellation, AdminPayment, AdminPaymentCreate, AdminTenantDetail } from '@siparis/core/admin/contracts';
import { CANCELLABLE_STAGES } from '@siparis/core/admin/lifecycle';
import { PLAN_CODES, SUBSCRIPTION_PAYMENT_METHODS, SUBSCRIPTION_PAYMENT_METHOD_LABELS, type PlanCode, type SubscriptionPaymentMethod } from '@siparis/core/enums';
import { BILLING_PERIODS, BILLING_PERIOD_LABELS, planPrice, type BillingPeriod } from '@siparis/core/plans';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch, errorMessage, fieldErrorsOf } from '@/lib/api';
import { dayEnd, dayStart, suggestedPeriod } from '@/lib/billing-period';
import { formatDateLong, formatMoney, parseTlToKurus, toIstanbulDateKey } from '@/lib/format';
import { PLAN_CODE_LABELS } from '@/lib/labels';
import { useAdminAccess } from './common';

/** adminReasonSchema ile aynı alt sınır */
const REASON_MIN = 10;

type Action = { kind: 'payment' } | { kind: 'void'; payment: AdminPayment } | { kind: 'cancel' } | { kind: 'undo' } | { kind: 'postpone' } | { kind: 'close_request' };

/** Abonelik işlemleri (05 A-08): paket talebi, elle ödeme kaydı, dönem sonunda iptal ve veri silme tarihi. Hepsi gerekçeli. */
export function TenantBillingCard({ detail }: { detail: AdminTenantDetail }) {
  const { can } = useAdminAccess();
  const [action, setAction] = useState<Action | null>(null);
  const { tenant: t, subscription: sub, billing, dataDeletion } = detail;
  const canSub = can('tenants:subscription') && !dataDeletion.deletedAt;
  const request = billing.pendingRequest;
  const cancelPending = Boolean(sub?.cancelRequestedAt) && t.lifecycleStage !== 'churned';

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ödeme ve iptal</CardTitle>
        <CardDescription>Tahsilat elledir. Ödeme kaydedilince paket başlar, dönem ilerler ve işletmeye e-posta gider.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {dataDeletion.deletedAt ? (
            <Alert variant="danger" title="Bu işletmenin verisi silindi" assertive={false}>
              {formatDateLong(dataDeletion.deletedAt)} günü silindi. Yalnız sözleşme ve ödeme kayıtları duruyor.
            </Alert>
          ) : dataDeletion.at ? (
            <Alert
              variant="warning"
              title={`Verisi ${formatDateLong(dataDeletion.at)} gününden sonra silinecek`}
              action={
                can('tenants:lifecycle') ? (
                  <Button variant="secondary" size="sm" onClick={() => setAction({ kind: 'postpone' })}>
                    Silmeyi ertele
                  </Button>
                ) : undefined
              }
            >
              {dataDeletion.postponed ? 'Tarih daha önce ertelendi. ' : ''}
              {dataDeletion.enabled
                ? 'Silme geri alınamaz. İşletmeye en az 30 gün önce haber verilmeden silinmez.'
                : 'Gerçek silme şu an kapalı: günlük iş yalnız ne yapacağını yazar (TENANT_DELETION_ENABLED).'}
            </Alert>
          ) : null}

          {cancelPending ? (
            <Alert
              variant="warning"
              title="İşletme iptal istedi"
              action={
                canSub ? (
                  <Button variant="secondary" size="sm" onClick={() => setAction({ kind: 'undo' })}>
                    İptali geri al
                  </Button>
                ) : undefined
              }
            >
              {sub?.cancelAt ? `${formatDateLong(sub.cancelAt)} günü kapanır. O güne kadar hizmet sürer.` : 'Bu gece kapanır.'}
            </Alert>
          ) : null}

          {request ? (
            <Alert
              variant="info"
              title={`Paket talebi: ${PLAN_CODE_LABELS[request.planCode]}, ${BILLING_PERIOD_LABELS[request.billingPeriod].toLocaleLowerCase('tr-TR')}`}
              action={
                canSub ? (
                  <Button variant="secondary" size="sm" onClick={() => setAction({ kind: 'close_request' })}>
                    Talebi kapat
                  </Button>
                ) : undefined
              }
            >
              {formatMoney(request.netKurus)} + KDV = {formatMoney(request.grossKurus)}. {request.requestedByName ?? 'İşletme sahibi'}, {formatDateLong(request.createdAt)}. Ödeme bilgisini
              kayıtlı e-postasına yazılı gönderin; para gelince ödemeyi kaydedin.
              {dataDeletion.at ? ' Talep açık kaldıkça verisi silinmez.' : ''}
            </Alert>
          ) : null}

          {canSub ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setAction({ kind: 'payment' })} disabled={cancelPending || t.lifecycleStage === 'churned'}>
                Ödeme kaydet
              </Button>
              {!cancelPending && CANCELLABLE_STAGES.includes(t.lifecycleStage) ? (
                <Button variant="secondary" onClick={() => setAction({ kind: 'cancel' })}>
                  Dönem sonunda iptal
                </Button>
              ) : null}
            </div>
          ) : null}

          {billing.payments.length ? (
            <ul className="flex flex-col divide-y divide-border">
              {billing.payments.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="flex min-w-0 flex-col">
                    <span className="font-semibold tabular-nums">
                      {formatMoney(p.amountKurus)} · {PLAN_CODE_LABELS[p.planCode]}, {BILLING_PERIOD_LABELS[p.billingPeriod].toLocaleLowerCase('tr-TR')}
                    </span>
                    <span className="text-sm text-fg-muted">
                      {formatDateLong(p.periodStart)} – {formatDateLong(p.periodEnd)} · {SUBSCRIPTION_PAYMENT_METHOD_LABELS[p.method]}, {formatDateLong(p.paidAt)}
                      {p.invoiceNo ? ` · Fatura ${p.invoiceNo}` : ''}
                      {p.recordedByName ? ` · ${p.recordedByName}` : ''}
                    </span>
                    {p.voidReason ? <span className="text-sm text-fg-muted">Geri alma gerekçesi: {p.voidReason}</span> : null}
                  </div>
                  {p.voidedAt ? (
                    <Badge variant="neutral">Geri alındı</Badge>
                  ) : canSub && p.canVoid ? (
                    <Button variant="ghost" size="sm" onClick={() => setAction({ kind: 'void', payment: p })}>
                      Geri al
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-fg-muted">Kayıtlı ödeme yok.</p>
          )}
        </div>
      </CardContent>
      {action?.kind === 'payment' ? <PaymentDialog detail={detail} onClose={() => setAction(null)} /> : null}
      {action && action.kind !== 'payment' ? <ReasonDialog detail={detail} action={action} onClose={() => setAction(null)} /> : null}
    </Card>
  );
}

/** Uçların hepsi güncel detayı döner: önbellek yazılır, listeler ve özet tazelenir. */
function useBillingCall(detail: AdminTenantDetail, onDone: () => void) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const call = async (path: string, body: unknown, done: string) => {
    setSaving(true);
    setErrors({});
    try {
      const next = await apiFetch<AdminTenantDetail>(`/admin/tenants/${detail.tenant.id}/${path}`, { method: 'POST', body });
      qc.setQueryData(['admin', 'tenant', detail.tenant.id], next);
      void qc.invalidateQueries({ queryKey: ['admin', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'overview'] });
      toast.success(done);
      onDone();
    } catch (err) {
      setErrors(fieldErrorsOf(err));
      toast.error(errorMessage(err, 'Kaydedilemedi.'));
    } finally {
      setSaving(false);
    }
  };
  return { saving, errors, setErrors, call };
}

function PaymentDialog({ detail, onClose }: { detail: AdminTenantDetail; onClose: () => void }) {
  const { saving, errors, setErrors, call } = useBillingCall(detail, onClose);
  const { tenant: t, subscription: sub, billing } = detail;
  const founderBp = sub?.founderDiscountBp ?? null;
  const [opened] = useState(() => new Date());
  const today = toIstanbulDateKey(opened);
  const gross = (plan: PlanCode, period: BillingPeriod) => (planPrice(plan, period, founderBp).grossKurus / 100).toFixed(2).replace('.', ',');
  const periodFor = (period: BillingPeriod) => suggestedPeriod({ currentPeriodEnd: sub?.currentPeriodEnd ?? null, trialEndsAt: t.trialEndsAt }, period, opened);

  const [planCode, setPlanCode] = useState<PlanCode>(billing.pendingRequest?.planCode ?? t.planCode);
  const [period, setPeriod] = useState<BillingPeriod>(billing.pendingRequest?.billingPeriod ?? 'monthly');
  const [amount, setAmount] = useState(() => (billing.pendingRequest ? (billing.pendingRequest.grossKurus / 100).toFixed(2).replace('.', ',') : gross(planCode, period)));
  const [method, setMethod] = useState<SubscriptionPaymentMethod>('bank_transfer');
  const [paidAt, setPaidAt] = useState(today);
  const [range, setRange] = useState(() => periodFor(period));
  const [invoiceNo, setInvoiceNo] = useState('');
  const [reason, setReason] = useState('');

  const pick = (plan: PlanCode, p: BillingPeriod) => {
    setPlanCode(plan);
    setPeriod(p);
    setAmount(gross(plan, p));
    setRange(periodFor(p));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const amountKurus = parseTlToKurus(amount);
    const next: Record<string, string> = {};
    if (!amountKurus) next.amountKurus = 'Tutarı TL olarak yazın.';
    if (!paidAt) next.paidAt = 'Ödeme gününü seçin.';
    if (!range.start) next.periodStart = 'Başlangıç gününü seçin.';
    if (!range.end) next.periodEnd = 'Bitiş gününü seçin.';
    if (reason.trim().length < REASON_MIN) next.reason = `Gerekçe en az ${REASON_MIN} karakter olmalı.`;
    setErrors(next);
    if (Object.keys(next).length || !amountKurus) return;
    void call(
      'payments',
      {
        planCode,
        billingPeriod: period,
        amountKurus,
        method,
        paidAt: `${paidAt}T12:00:00+03:00`,
        periodStart: dayStart(range.start),
        periodEnd: dayEnd(range.end),
        invoiceNo: invoiceNo.trim() || null,
        reason: reason.trim(),
      } satisfies AdminPaymentCreate,
      'Ödeme kaydedildi.',
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      dismissible={!saving}
      title="Ödeme kaydet"
      description="Hesaba geçen ödemeyi yazın. Paket ve dönem bu kayıtla başlar."
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={onClose} disabled={saving}>
            Vazgeç
          </Button>
          <Button type="submit" form="payment-form" size="lg" loading={saving}>
            Ödemeyi kaydet
          </Button>
        </>
      }
    >
      <form id="payment-form" onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Paket" error={errors.planCode}>
          <Select value={planCode} onChange={(e) => pick(e.target.value as PlanCode, period)} options={PLAN_CODES.map((c) => ({ value: c, label: PLAN_CODE_LABELS[c] }))} />
        </Field>
        <Field label="Dönem" error={errors.billingPeriod}>
          <Select value={period} onChange={(e) => pick(planCode, e.target.value as BillingPeriod)} options={BILLING_PERIODS.map((p) => ({ value: p, label: BILLING_PERIOD_LABELS[p] }))} />
        </Field>
        <Field label="Alınan tutar (TL, KDV dahil)" required error={errors.amountKurus} hint={`Liste: ${gross(planCode, period)} TL`}>
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Ödeme günü" required error={errors.paidAt}>
          <Input type="date" max={today} value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
        </Field>
        <Field label="Dönem başlangıcı" required error={errors.periodStart}>
          <Input type="date" value={range.start} onChange={(e) => setRange((r) => ({ ...r, start: e.target.value }))} />
        </Field>
        <Field label="Dönem bitişi (bu gün dahil)" required error={errors.periodEnd}>
          <Input type="date" value={range.end} onChange={(e) => setRange((r) => ({ ...r, end: e.target.value }))} />
        </Field>
        <Field label="Yöntem" error={errors.method}>
          <Select
            value={method}
            onChange={(e) => setMethod(e.target.value as SubscriptionPaymentMethod)}
            options={SUBSCRIPTION_PAYMENT_METHODS.map((m) => ({ value: m, label: SUBSCRIPTION_PAYMENT_METHOD_LABELS[m] }))}
          />
        </Field>
        <Field label="Fatura no" error={errors.invoiceNo} hint="Fatura kesildiyse yazın.">
          <Input value={invoiceNo} maxLength={60} onChange={(e) => setInvoiceNo(e.target.value)} />
        </Field>
        <Field label="Gerekçe" required error={errors.reason} hint="Dekont numarası gibi. Kart numarası yazmayın." className="sm:col-span-2">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />
        </Field>
      </form>
    </Dialog>
  );
}

const REASON_COPY = {
  void: { title: 'Ödeme kaydı geri alınsın mı?', confirm: 'Kaydı geri al', done: 'Ödeme kaydı geri alındı.' },
  cancel: { title: 'Dönem sonunda iptal', confirm: 'İptali kaydet', done: 'İptal kaydedildi; işletmeye e-posta gidiyor.' },
  undo: { title: 'İptal geri alınsın mı?', confirm: 'İptali geri al', done: 'İptal geri alındı.' },
  close_request: { title: 'Paket talebi kapatılsın mı?', confirm: 'Talebi kapat', done: 'Paket talebi kapatıldı.' },
  postpone: { title: 'Silmeyi ertele', confirm: 'Ertele', done: 'Silme tarihi ertelendi.' },
} as const;

function ReasonDialog({ detail, action, onClose }: { detail: AdminTenantDetail; action: Exclude<Action, { kind: 'payment' }>; onClose: () => void }) {
  const { saving, errors, setErrors, call } = useBillingCall(detail, onClose);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const copy = REASON_COPY[action.kind];
  const { currentPeriodEnd = null } = detail.subscription ?? {};
  const end = currentPeriodEnd ?? detail.tenant.trialEndsAt;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (reason.trim().length < REASON_MIN) next.reason = `Gerekçe en az ${REASON_MIN} karakter olmalı.`;
    if (action.kind === 'postpone' && !date) next.until = 'Yeni silme gününü seçin.';
    setErrors(next);
    if (Object.keys(next).length) return;
    const why = reason.trim();
    if (action.kind === 'void') void call(`payments/${action.payment.id}/void`, { reason: why }, copy.done);
    else if (action.kind === 'postpone') void call('data-deletion/postpone', { until: dayEnd(date), reason: why }, copy.done);
    else if (action.kind === 'close_request') void call('plan-request/close', { reason: why }, copy.done);
    else if (action.kind === 'undo') void call('cancellation', { action: 'undo', reason: why } satisfies AdminCancellation, copy.done);
    else void call('cancellation', { action: 'schedule', reason: why, ...(date ? { cancelAt: dayEnd(date) } : {}) } satisfies AdminCancellation, copy.done);
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      dismissible={!saving}
      title={copy.title}
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={onClose} disabled={saving}>
            Vazgeç
          </Button>
          <Button type="submit" form="billing-reason-form" size="lg" variant={action.kind === 'void' ? 'danger' : 'primary'} loading={saving}>
            {copy.confirm}
          </Button>
        </>
      }
    >
      <form id="billing-reason-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
        {action.kind === 'void' ? <p>İşletme bu kayıttan önceki aşamasına, paketine ve dönem sonuna döner. Kaydın tamamladığı paket talebi yeniden bekler.</p> : null}
        {action.kind === 'close_request' ? <p>Ödemesi gelmeyecek talebi kapatır. İşletme isterse panelden yeniden paket seçer. Silme günü yakınsa 30 gün ileri alınır.</p> : null}
        {action.kind === 'cancel' ? (
          <>
            <p>
              {end && new Date(end) > new Date()
                ? `Hizmet ${formatDateLong(end)} gününe kadar sürer, sonra hesap kapanır.`
                : 'Ödenmiş dönem ya da süren deneme yok: hesap bu gece kapanır.'}
            </p>
            <Field label="Başka bir kapanış günü" hint="Boş bırakırsanız yukarıdaki gün geçerlidir." error={errors.cancelAt}>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </>
        ) : null}
        {action.kind === 'postpone' ? (
          <Field label="Yeni silme günü" required hint="En az 30 gün, en çok 1 yıl ileri. Öne çekilemez." error={errors.until}>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        ) : null}
        <Field label="Gerekçe" required error={errors.reason} hint="En az 10 karakter. Denetim kaydında görünür.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />
        </Field>
      </form>
    </Dialog>
  );
}
