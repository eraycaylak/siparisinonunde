'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { LogIn, Store } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { FORGOT_PATH, SIGNUP_DONE_PATH } from '@/lib/account';
import { containsLink } from '@siparis/core/sms-text';
import { errorMessage, fieldErrorsOf, isApiError } from '@/lib/api';
import { useSignup } from '@/lib/auth';
import { PLAN_CODE_LABELS } from '@/lib/labels';
import { PILOT_AREA } from '@/lib/site';
import { TRIAL_DAYS } from '@/lib/plans';
import { SIGNUP_SOON } from '@/lib/signup-status';

interface Values {
  businessName: string;
  ownerName: string;
  phone: string;
  email: string;
  city: string;
  district: string;
  acceptTerms: boolean;
  acceptDpa: boolean;
  commercePolicy: boolean;
  /** Bal küpü: insan görmez */
  website: string;
}

type Errors = Partial<Record<keyof Values, string>>;

const INITIAL: Values = {
  businessName: '',
  ownerName: '',
  phone: '',
  email: '',
  city: PILOT_AREA.city,
  district: '',
  acceptTerms: false,
  acceptDpa: false,
  commercePolicy: false,
  website: '',
};

/** Sunucudaki kuralla aynı (contracts/auth signupNameSchema): adda bağlantı ve "@" olmaz. */
const nameHasLink = (v: string) => v.includes('@') || containsLink(v);
const LINK_IN_NAME_ERROR = 'Yalnız adı yazın; bağlantı ve “@” işareti olmaz.';

export function validateSignup(v: Values): Errors {
  const e: Errors = {};
  if (v.businessName.trim().length < 2) e.businessName = 'İşletmenin adını yazın.';
  else if (nameHasLink(v.businessName)) e.businessName = LINK_IN_NAME_ERROR;
  if (v.ownerName.trim().length < 2) e.ownerName = 'Adınızı ve soyadınızı yazın.';
  else if (nameHasLink(v.ownerName)) e.ownerName = LINK_IN_NAME_ERROR;
  const digits = v.phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 12) e.phone = 'Cep telefonunu 0 (5xx) xxx xx xx biçiminde yazın.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) e.email = 'Geçerli bir e-posta adresi yazın.';
  if (v.city.trim().length < 2) e.city = 'İli yazın.';
  if (v.district.trim().length < 2) e.district = 'İlçeyi yazın.';
  if (!v.acceptTerms) e.acceptTerms = 'Devam etmek için kullanım koşullarını kabul edin.';
  if (!v.acceptDpa) e.acceptDpa = 'Devam etmek için veri işleme sözleşmesini kabul edin.';
  if (!v.commercePolicy) e.commercePolicy = 'Devam etmek için bu beyanı onaylayın.';
  return e;
}

/**
 * Başvuru formu (14 §12.2) → POST /api/v1/auth/signup → /panel/kayit/tamam. Hesap anında açılır, onay beklenmez. Parola
 * burada istenmez (sonraki ekranda belirlenir); künye belge istediği için kurulum sihirbazındadır.
 */
export function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const signup = useSignup();
  const [values, setValues] = useState<Values>(INITIAL);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  /** Yinelenen kayıt: kullanıcıya ne yapacağı iki düğmeyle gösterilir (14 §12.2) */
  const [taken, setTaken] = useState<'email' | 'phone' | null>(null);
  const plan = params.get('paket');
  const planLabel = plan === 'esnaf' || plan === 'pro' ? PLAN_CODE_LABELS[plan] : null;

  const set = <K extends keyof Values>(key: K, value: Values[K]) => setValues((v) => ({ ...v, [key]: value }));

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setTaken(null);
    const v = validateSignup(values);
    setErrors(v);
    if (Object.keys(v).length > 0) {
      const first = Object.keys(v)[0];
      if (first) document.getElementsByName(first)[0]?.focus();
      return;
    }
    try {
      await signup.mutateAsync({
        businessName: values.businessName.trim(),
        ownerName: values.ownerName.trim(),
        phone: values.phone.trim(),
        email: values.email.trim(),
        city: values.city.trim(),
        district: values.district.trim(),
        acceptTerms: true,
        acceptDpa: true,
        acceptProductPolicy: true,
        ...(values.website ? { website: values.website } : {}),
      });
      router.push(SIGNUP_DONE_PATH);
    } catch (err) {
      if (isApiError(err)) {
        if (err.code === 'email_taken') {
          setErrors({ email: 'Bu e-posta ile kayıtlı bir hesap var.' });
          setTaken('email');
          return;
        }
        if (err.code === 'phone_taken') {
          setErrors({ phone: 'Bu telefon ile kayıtlı bir hesap var.' });
          setTaken('phone');
          return;
        }
        if (err.code === 'signup_closed') {
          setFormError(`${SIGNUP_SOON.title}. İletişim sayfasından (${SIGNUP_SOON.href}) bize ulaşın.`);
          return;
        }
        const fe = fieldErrorsOf(err) as Errors;
        if (Object.keys(fe).length > 0) {
          setErrors(fe);
          document.getElementsByName(Object.keys(fe)[0]!)[0]?.focus();
          return;
        }
      }
      setFormError(`${errorMessage(err, 'Kayıt tamamlanamadı.')} Bilgileriniz bu sayfada duruyor.`);
    }
  };

  return (
    <form noValidate onSubmit={onSubmit} className="relative flex flex-col gap-5">
      {planLabel ? (
        <Alert variant="info" title={`Seçtiğiniz paket: ${planLabel}`}>
          {TRIAL_DAYS} günlük deneme boyunca bize kart vermezsiniz. Paketi istediğiniz zaman panelden seçersiniz; siz onaylamadan ücret doğmaz.
        </Alert>
      ) : null}
      <Field label="İşletme adı" required error={errors.businessName}>
        <Input
          name="businessName"
          autoComplete="organization"
          value={values.businessName}
          onChange={(e) => set('businessName', e.target.value)}
        />
      </Field>
      <Field label="Adınız soyadınız" required error={errors.ownerName}>
        <Input name="ownerName" autoComplete="name" value={values.ownerName} onChange={(e) => set('ownerName', e.target.value)} />
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Cep telefonu" required error={errors.phone} hint="Kaçan sipariş uyarıları bu numaraya gelir.">
          <Input
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="0 (5__) ___ __ __"
            value={values.phone}
            onChange={(e) => set('phone', e.target.value)}
          />
        </Field>
        <Field label="E-posta" required error={errors.email} hint="Kullanıcı adınız olur; bağlantı ve talimatlar buraya gelir.">
          <Input
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={values.email}
            onChange={(e) => set('email', e.target.value)}
          />
        </Field>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="İl" required error={errors.city}>
          <Input name="city" autoComplete="address-level1" maxLength={40} value={values.city} onChange={(e) => set('city', e.target.value)} />
        </Field>
        <Field label="İlçe" required error={errors.district}>
          <Input name="district" autoComplete="address-level2" maxLength={60} value={values.district} onChange={(e) => set('district', e.target.value)} />
        </Field>
      </div>
      {/* Bal küpü: insanlar görmez, botlar doldurur (14 §12.2) */}
      <div aria-hidden className="absolute -start-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Web sitesi
          <input tabIndex={-1} autoComplete="off" name="website" value={values.website} onChange={(e) => set('website', e.target.value)} />
        </label>
      </div>
      <div className="flex flex-col gap-1 rounded-lg border border-border p-3">
        <Checkbox
          name="acceptTerms"
          checked={values.acceptTerms}
          onChange={(e) => set('acceptTerms', e.target.checked)}
          error={errors.acceptTerms}
          label={
            <>
              <Link href="/yasal/kullanim-kosullari" target="_blank" className="font-semibold underline underline-offset-4">
                Kullanım koşullarını ve abonelik şartlarını
              </Link>{' '}
              okudum, kabul ediyorum.
            </>
          }
        />
        {/* DPA kullanım koşullarından AYRI onay kutusudur ve ayrı kabul kaydı yazar (00 §9 "DPA kabul kaydı") */}
        <Checkbox
          name="acceptDpa"
          checked={values.acceptDpa}
          onChange={(e) => set('acceptDpa', e.target.checked)}
          error={errors.acceptDpa}
          label={
            <>
              <Link href="/yasal/dpa" target="_blank" className="font-semibold underline underline-offset-4">
                Veri işleme sözleşmesini (DPA)
              </Link>{' '}
              okudum, müşterilerimin kişisel verileri için kabul ediyorum.
            </>
          }
        />
        <Checkbox
          name="commercePolicy"
          checked={values.commercePolicy}
          onChange={(e) => set('commercePolicy', e.target.checked)}
          error={errors.commercePolicy}
          label="Alkol, tütün, ilaç ve tüp gazı WhatsApp ve web üzerinden satmayacağımı beyan ederim."
        />
        {/* Aydınlatma bilgilendirmedir, onay kutusu değildir (08 §7.4 satır 3, 03 §4.4) */}
        <p className="pt-1 text-sm text-fg-muted">
          Kişisel verileriniz{' '}
          <Link href="/yasal/kvkk-aydinlatma" target="_blank" className="font-semibold text-fg underline underline-offset-4">
            KVKK aydınlatma metnine
          </Link>{' '}
          uygun olarak işlenir.
        </p>
        {/* İşlem rehberi (08 §4.7): sözleşmenin adımları, saklanması ve hataların düzeltilmesi */}
        <p className="text-sm text-fg-muted">
          Sözleşmenin adımları, saklanması ve bilgileri düzeltme yolları{' '}
          <Link href="/yasal/islem-rehberi" target="_blank" className="font-semibold text-fg underline underline-offset-4">
            işlem rehberinde
          </Link>{' '}
          anlatılır.
        </p>
      </div>
      {formError ? <Alert variant="danger">{formError}</Alert> : null}
      {taken ? (
        <Alert
          variant="warning"
          assertive
          title={taken === 'email' ? 'Bu e-posta ile zaten bir hesap var' : 'Bu telefon ile zaten bir hesap var'}
          action={
            <>
              <Link href="/panel/giris" className={buttonVariants({ variant: 'primary' })}>
                <LogIn aria-hidden />
                Giriş yap
              </Link>
              <Link href={FORGOT_PATH} className={buttonVariants({ variant: 'secondary' })}>
                Parolamı unuttum
              </Link>
            </>
          }
        >
          Yeni hesap açmanıza gerek yok. Hesap sizin değilse {taken === 'email' ? 'başka bir e-posta' : 'başka bir telefon'} yazın.
        </Alert>
      ) : null}
      <div className="flex flex-col gap-2">
        <Button type="submit" size="lg" block loading={signup.isPending || signup.isSuccess}>
          <Store aria-hidden />
          Hesabımı aç
        </Button>
        <p className="text-sm text-fg-muted">Hesabınız hemen açılır, onay beklemezsiniz. Parolanızı bir sonraki ekranda belirlersiniz.</p>
      </div>
      <p className="text-sm text-fg-muted">
        Zaten hesabınız var mı?{' '}
        <Link href="/panel/giris" className="font-semibold text-fg underline underline-offset-4">
          Giriş yapın
        </Link>
      </p>
    </form>
  );
}
