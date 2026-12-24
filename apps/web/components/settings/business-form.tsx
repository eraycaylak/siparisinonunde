'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { TriangleAlert } from 'lucide-react';
import { LEGAL_ENTITY_KINDS, type LegalEntityKind } from '@siparis/core/enums';
import { LEGAL_ENTITY_KIND_LABELS } from '@siparis/core/settings/imprint';
import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage } from '@/lib/api';
import { logoBrandColor } from '@/lib/dominant-color';
import { currentRole, useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { RadioGroup } from '@/components/ui/radio-group';
import { imprintAlertModel } from '@/lib/imprint-panel';
import { useTenantSettings, useUpdateTenant } from './api';
import { parseCommissionRate } from './commission-rate';
import {
  businessFormFromTenant as fromTenant,
  businessFormPatch as toPatch,
  imprintFieldLabels,
  type BusinessFormState as FormState,
} from './business-form-model';
import { BrandColorPicker } from './brand-color-picker';
import { ImageField } from './image-field';
import { SaveBar, Section, SettingsError, SettingsLoading, issuesOf } from './settings-shell';
import { publicStorefrontUrl } from './urls';

const COMMISSION_CHIPS = [15, 25, 35];

/** İşletme bilgileri, marka görünümü, künye, mağaza adresi ve tasarruf oranı (04 §7.2, P-26). */
export function BusinessForm({ embedded = false, onSaved }: { embedded?: boolean; onSaved?: () => void }) {
  const q = useTenantSettings();
  const me = useMe();
  const isOwner = currentRole(me.data) === 'owner';
  const update = useUpdateTenant();
  const [form, setForm] = useState<FormState | null>(null);

  useEffect(() => {
    if (q.data && !form) setForm(fromTenant(q.data));
  }, [q.data, form]);

  const patch = useMemo(() => (form && q.data ? toPatch(form, q.data) : {}), [form, q.data]);
  const dirty = Object.keys(patch).length > 0;
  const errors = issuesOf(update.error);

  if (q.isPending) return <SettingsLoading />;
  if (q.isError) return <SettingsError error={q.error} onRetry={() => void q.refetch()} />;
  if (!form) return <SettingsLoading />;

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const commissionRate = parseCommissionRate(form.commissionPct);
  const pctInvalid = commissionRate.kind === 'invalid';

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!dirty || pctInvalid) return;
    try {
      const saved = await update.mutateAsync(patch);
      setForm(fromTenant(saved));
      toast.success('İşletme bilgileri kaydedildi.');
      onSaved?.();
    } catch (err) {
      toast.error(errorMessage(err, 'Kaydedilemedi.'));
    }
  }

  const labels = imprintFieldLabels(form.legalEntityKind);
  const imprintAlert = imprintAlertModel(q.data);
  const slugChanged = form.slug.trim().toLowerCase() !== q.data.slug;
  const brandSection = (
      <Section title="Marka görünümü" description="Ana renk, logo ve kapak görseli mağazanızda ve baskılarda kullanılır.">
        <BrandColorPicker value={form.brandColor} onChange={(v) => set('brandColor', v)} businessName={form.name} logoUrl={form.logoUrl} error={errors.brandColor} />
        <div className="grid gap-4 md:grid-cols-2">
          <ImageField
            label="Logo"
            hint="Önerilen 1024×1024 px kare; PNG, JPEG ya da WebP, en çok 5 MB."
            value={form.logoUrl}
            onChange={(v) => {
              set('logoUrl', v);
              // Renk henüz seçilmediyse logonun baskın rengi önerilir (12 §5.1); işletme değiştirebilir
              if (v && !form.brandColor) {
                void logoBrandColor(v).then((c) => {
                  if (!c) return;
                  setForm((f) => (f && !f.brandColor ? { ...f, brandColor: c } : f));
                  toast.info('Marka rengi logonuzdan seçildi; dilerseniz aşağıdan değiştirebilirsiniz.');
                });
              }
            }}
            minWidth={256}
            minHeight={256}
            error={errors.logoUrl}
          />
          <ImageField
            label="Kapak görseli"
            hint="Önerilen 1200×630 px; görselde yazı olmasın."
            value={form.coverUrl}
            onChange={(v) => set('coverUrl', v)}
            minWidth={800}
            minHeight={420}
            aspect="wide"
            error={errors.coverUrl}
          />
        </div>
      </Section>
  );
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      {imprintAlert ? (
        <Alert variant={imprintAlert.variant} title={imprintAlert.title}>
          {imprintAlert.message}
        </Alert>
      ) : null}

      <Section title="Genel bilgiler" description="Müşterinin mağazada ve mesajlarda göreceği bilgiler.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Görünen ad" required error={errors.name}>
            <Input value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={80} autoComplete="organization" />
          </Field>
          <Field label="Müşteriye gösterilecek telefon" hint="Sabit hat ya da cep" error={errors.phone}>
            <Input value={form.phone} onChange={(e) => set('phone', e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0354 212 00 00" />
          </Field>
          <Field label="E-posta" required hint="Künyede gösterilir; yasal olarak zorunludur." error={errors.email} className="sm:col-span-2">
            <Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} autoComplete="email" />
          </Field>
        </div>
      </Section>

      {embedded ? null : brandSection}

      <Section
        title="Künye (İletişim)"
        description="Satıcı sizsiniz: mesafeli satış mevzuatı (6563 s. Kanun m.3) gereği bu bilgiler mağazanızın altında “İletişim” başlığıyla gösterilir. Belgelerinizdeki bilgileri girin; zorunlu alanlar eksikken mağazanız yayına alınmaz."
      >
        <RadioGroup<LegalEntityKind>
          legend="İşletme türü"
          variant="chips"
          options={LEGAL_ENTITY_KINDS.map((k) => ({ value: k, label: LEGAL_ENTITY_KIND_LABELS[k] }))}
          value={form.legalEntityKind}
          onValueChange={(v) => set('legalEntityKind', v)}
          error={errors.legalEntityKind}
        />
        <p className="text-sm text-fg-muted">
          Ticaret siciline kayıtlıysanız (şahıs tacir, Ltd, AŞ) “Tacir”i seçin: unvan ve MERSİS no gerekir. Esnaf ve sanatkârlar siciline
          kayıtlıysanız “Esnaf”ı seçin: ad-soyad ve vergi kimlik no yeterlidir.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={labels.name} required error={errors.legalName}>
            <Input value={form.legalName} onChange={(e) => set('legalName', e.target.value)} maxLength={160} />
          </Field>
          <Field label="VKN / T.C. kimlik no" required hint="Vergi kimlik no 10, T.C. kimlik no 11 hane" error={errors.taxNo}>
            <Input value={form.taxNo} onChange={(e) => set('taxNo', e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" maxLength={11} />
          </Field>
          <Field label="MERSİS no" required={labels.mersisRequired} hint={labels.mersisRequired ? '16 hane' : '16 hane; varsa girin'} error={errors.mersisNo}>
            <Input value={form.mersisNo} onChange={(e) => set('mersisNo', e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" maxLength={16} />
          </Field>
          <Field label="Vergi dairesi" error={errors.taxOffice}>
            <Input value={form.taxOffice} onChange={(e) => set('taxOffice', e.target.value)} maxLength={80} />
          </Field>
          <Field label="KEP adresi" hint="Yasal olarak zorunlu, yayını bekletmez. Ör. ad.soyad@hs01.kep.tr" error={errors.kepAddress}>
            <Input type="email" value={form.kepAddress} onChange={(e) => set('kepAddress', e.target.value)} maxLength={254} spellCheck={false} />
          </Field>
          <Field label="Meslek odası" required hint="Kayıtlı olduğunuz oda, ör. Yozgat Ticaret ve Sanayi Odası" error={errors.professionalChamber}>
            <Input value={form.professionalChamber} onChange={(e) => set('professionalChamber', e.target.value)} maxLength={160} />
          </Field>
          <Field label="Adres" required hint="Boş bırakırsanız şube adresi kullanılır." error={errors.address} className="sm:col-span-2">
            <Textarea value={form.address} onChange={(e) => set('address', e.target.value)} rows={2} maxLength={300} />
          </Field>
          <Field label="Meslek ve davranış kuralları bağlantısı" hint="İsteğe bağlı; https:// ile başlamalı." error={errors.codeOfConductUrl}>
            <Input type="url" value={form.codeOfConductUrl} onChange={(e) => set('codeOfConductUrl', e.target.value)} maxLength={300} spellCheck={false} />
          </Field>
          <Field label="Gıda işletmesi kayıt/onay no" hint="İsteğe bağlı." error={errors.foodRegistrationNo}>
            <Input value={form.foodRegistrationNo} onChange={(e) => set('foodRegistrationNo', e.target.value)} maxLength={40} />
          </Field>
        </div>
        <p className="text-sm text-fg-muted">
          Web siparişi aldığınız için ETBİS kaydı da yapmanız gerekir.{' '}
          <Link href="/panel/ayarlar/etbis" className="font-semibold text-fg underline underline-offset-4">
            ETBİS kaydı rehberi
          </Link>
        </p>
      </Section>

      {/* Sihirbazda yalnız yayın için gereken bölümler: gerisi Ayarlar › İşletme bilgileri'nde */}
      {embedded ? (
        <>
          {brandSection}
          <p className="text-sm text-fg-muted">
            Marka görünümü isteğe bağlıdır. Mağaza adresi kısaltması ve tasarruf raporu oranı yayından sonra da Ayarlar › İşletme bilgileri sayfasında
            değiştirilir.
          </p>
        </>
      ) : (
        <>
      <Section title="Mağaza adresi" description="Müşterilerin sipariş verdiği bağlantı.">
        <Field
          label="Adres kısaltması"
          hint={isOwner ? publicStorefrontUrl(form.slug || q.data.slug) : 'Yalnız işletme sahibi değiştirebilir.'}
          error={errors.slug}
        >
          <Input
            value={form.slug}
            onChange={(e) => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            disabled={!isOwner}
            maxLength={40}
            spellCheck={false}
          />
        </Field>
        {slugChanged ? (
          <p className="flex items-start gap-2 rounded-md bg-warning-bg p-3 text-sm text-fg">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
            Adresiniz değişecek; basılı QR kodlar ve paylaştığınız bağlantılar eski adrese gider. Yeni QR ve afişleri yeniden yazdırın.
          </p>
        ) : null}
      </Section>

      <Section
        title="Tasarruf raporu oranı"
        description="Pazaryerinin sizden aldığı ortalama kesinti (KDV hariç). Raporlardaki tasarruf hesabı bu oranı kullanır. Boş bırakırsanız tasarruf tutarı hesaplanmaz; rapor oranı sizden ister — varsayılan bir oran uydurulmaz."
      >
        <div className="flex flex-wrap items-end gap-2">
          {COMMISSION_CHIPS.map((c) => {
            const active = commissionRate.kind === 'valid' && commissionRate.bp === c * 100;
            return (
              <button
                key={c}
                type="button"
                onClick={() => set('commissionPct', String(c))}
                aria-pressed={active}
                className={cn(
                  'min-h-hit min-w-16 rounded-full border px-4 text-base font-semibold',
                  active ? 'border-primary bg-primary text-primary-fg' : 'border-border-strong bg-surface-raised text-fg hover:bg-accent',
                )}
              >
                %{c}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => set('commissionPct', '')}
            aria-pressed={commissionRate.kind === 'empty'}
            className={cn(
              'min-h-hit rounded-full border px-4 text-base font-semibold',
              commissionRate.kind === 'empty' ? 'border-primary bg-primary text-primary-fg' : 'border-border-strong bg-surface-raised text-fg hover:bg-accent',
            )}
          >
            Bilmiyorum
          </button>
          <Field
            label="Diğer (%)"
            className="w-32"
            hint="Pazaryeri panelinizdeki aylık kesinti toplamı ÷ ciro"
            error={pctInvalid ? '0–60 arası bir oran yazın ya da boş bırakın' : errors.marketplaceCommissionBp}
          >
            <Input value={form.commissionPct} onChange={(e) => set('commissionPct', e.target.value.replace(/[^\d,.]/g, ''))} inputMode="decimal" />
          </Field>
        </div>
      </Section>
        </>
      )}

      <SaveBar dirty={dirty} saving={update.isPending} onReset={embedded ? undefined : () => setForm(fromTenant(q.data))} />
    </form>
  );
}
