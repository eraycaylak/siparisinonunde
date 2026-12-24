'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight,
  BellRing,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock,
  ClipboardList,
  ExternalLink,
  MessageCircle,
  MessageCircleOff,
  QrCode,
  Rocket,
  ShoppingBag,
  UtensilsCrossed,
} from 'lucide-react';
import { ONBOARDING_STEPS, type OnboardingStatus, type OnboardingStepCode } from '@siparis/core/settings/contracts';
import { AccountEmailCard } from '@/components/auth/account-email-card';
import { BusinessForm } from '@/components/settings/business-form';
import { HoursEditor } from '@/components/settings/hours-editor';
import { PaymentForm } from '@/components/settings/branch-options';
import { ZonesManager } from '@/components/settings/zones-manager';
import { SETTINGS_KEYS, useBranchId, useBranchSettings, useOnboarding, useUpdateBranch } from '@/components/settings/api';
import { LocationPicker, type LatLng } from '@/components/settings/map/location-picker';
import { Section, SettingsError, SettingsLoading } from '@/components/settings/settings-shell';
import { UnsavedChangesProvider, useReportDirty, useUnsavedChanges } from '@/components/settings/unsaved-changes';
import { QrDownloadLinks, qrDownloadHref } from '@/components/whatsapp/shop-qr';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { SIGNUP_DONE_PATH, mustSetPassword } from '@/lib/account';
import { apiFetch, errorMessage } from '@/lib/api';
import { currentRole, ME_QUERY_KEY, useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatPhone } from '@/lib/format';
import { nextStep, publishState } from '@/lib/setup-progress';
import { PublishStep } from './publish-step';
import { Published } from './published';
import { StepGuide } from './step-guide';

const STEP_ICONS: Record<OnboardingStepCode, typeof Check> = {
  business_info: ClipboardList,
  menu: UtensilsCrossed,
  hours: Clock,
  zones: ShoppingBag,
  whatsapp: MessageCircle,
  test_order: BellRing,
  go_live: Rocket,
};

/** Adrese yazılan adım (?adim=menu): yardım sayfası ve geri dönüşler doğru adımı açar. */
function stepFromUrl(): OnboardingStepCode | null {
  const v = new URLSearchParams(window.location.search).get('adim');
  return (ONBOARDING_STEPS as readonly string[]).includes(v ?? '') ? (v as OnboardingStepCode) : null;
}

/**
 * Kurulum sihirbazı (04 §3, P-38; 14 §12.1 satır 4–7): her adımda "bu ne / neden / nasıl / nereden", sıradaki TEK adım,
 * sonda sahibin yayın onayı ve "yayındasınız" ekranı. Hiçbir adım platform ekibini beklemez.
 */
export function OnboardingWizard() {
  return (
    <UnsavedChangesProvider>
      <Wizard />
    </UnsavedChangesProvider>
  );
}

function Wizard() {
  const router = useRouter();
  const unsaved = useUnsavedChanges();
  const me = useMe();
  // Bekleyen iş varken (e-posta gidecek ya da onaylı sayfa yayına çıkacak) durum kendiliğinden yenilenir
  const q = useOnboarding(true, {
    // Menü gibi ayrı sayfada tamamlanan adım dönüşte hemen görünsün (önbellek eski olabilir)
    refetchOnMount: 'always',
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && (d.account?.welcomeEmail === 'pending' || publishState(d) === 'waiting') ? 10_000 : false;
    },
  });
  const qc = useQueryClient();
  const [current, setCurrent] = useState<OnboardingStepCode | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const wasLive = useRef<boolean | null>(null);
  const [celebrate, setCelebrate] = useState(false);

  const needsPassword = mustSetPassword(q.data?.account);
  const live = q.data ? q.data.webLiveAt !== null : null;

  // Parola ne ekranda ne e-postayla belirlenebildiyse önce o (14 §12.1 satır 3): kimse parolasız kalıp kilitlenmesin
  useEffect(() => {
    if (needsPassword) router.replace(SIGNUP_DONE_PATH);
  }, [needsPassword, router]);

  // İlk açılış: adreste adım varsa o, yoksa sıradaki tek adım
  useEffect(() => {
    if (q.data && q.isFetchedAfterMount && !current) setCurrent(stepFromUrl() ?? nextStep(q.data)?.step ?? 'go_live');
  }, [q.data, q.isFetchedAfterMount, current]);

  // Sayfa bu ekran açıkken yayına çıktıysa (onayla ya da kendiliğinden) "yayındasınız" ekranı
  useEffect(() => {
    if (live === null) return;
    if (wasLive.current === false && live) {
      // Kendiliğinden yayın yazının ortasında gelebilir: yazılan silinmesin, ekran değişmesin
      if (unsaved.isDirty()) toast.success('Sipariş sayfanız yayına çıktı.');
      else {
        setCelebrate(true);
        setCurrent('go_live');
        window.scrollTo({ top: 0 });
      }
      void qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
    }
    wasLive.current = live;
  }, [live, qc, unsaved]);

  // Dar ekranda adım şeridi kaydırılır: etkin adım görünür kalsın
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="step"]');
    if (nav && active) nav.scrollTo({ left: active.offsetLeft - 16 });
  }, [current]);

  const refresh = () => void qc.invalidateQueries({ queryKey: SETTINGS_KEYS.onboarding });

  if (q.isError && !q.data) return <SettingsError error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data || needsPassword || !current) return <SettingsLoading rows={3} />;
  const status = q.data;
  const idx = Math.max(0, status.steps.findIndex((s) => s.code === current));
  const step = status.steps[idx]!;
  const next = nextStep(status);
  const pct = Math.round((status.doneCount / status.totalCount) * 100);

  const goTo = (code: OnboardingStepCode) => {
    if (code === current && !celebrate) return;
    unsaved.guard(() => {
      setCelebrate(false);
      setCurrent(code);
      // Adım değişince okuma yeri başa döner; ekran okuyucu yeni başlığı duyar
      window.requestAnimationFrame(() => {
        headingRef.current?.scrollIntoView({ block: 'start' });
        headingRef.current?.focus({ preventScroll: true });
      });
    });
  };
  /** Sihirbazdan çıkan bağlantı da yazılanı siler: önce sorulur. Yeni sekmede açma etkilenmez. */
  const leave = (href: string) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || !unsaved.isDirty()) return;
    e.preventDefault();
    unsaved.guard(() => router.push(href));
  };

  if (celebrate) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <Published status={status} as="h1" onTestOrder={() => goTo('test_order')} />
      </div>
    );
  }

  const emailCard = status.account ? <AccountEmailCard account={status.account} email={me.data?.user.email ?? null} /> : null;
  const emailFailed = status.account?.welcomeEmail === 'failed' && !status.account.emailVerified;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold text-fg sm:text-3xl">İşletmenizi hazırlayalım</h1>
            <p className="text-base text-fg-muted">Adımları istediğiniz sırayla yapabilirsiniz. Kaydettikleriniz durur, kaldığınız yerden devam edersiniz.</p>
          </div>
          <div className="-ms-4 flex flex-wrap gap-1 sm:ms-0">
            <Link href="/panel/yardim" onClick={leave('/panel/yardim')} className={buttonVariants({ variant: 'ghost' })}>
              <CircleHelp aria-hidden />
              Yardım
            </Link>
            <Link href="/panel" onClick={leave('/panel')} className={buttonVariants({ variant: 'ghost' })}>
              Sonra devam et
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div
            className="h-3 flex-1 overflow-hidden rounded-full border border-border bg-surface-raised"
            role="progressbar"
            aria-label="Kurulum ilerlemesi"
            aria-valuemin={0}
            aria-valuemax={status.totalCount}
            aria-valuenow={status.doneCount}
          >
            <div className="h-full rounded-full bg-success transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <span className="text-sm font-semibold text-fg">
            {status.doneCount}/{status.totalCount}
          </span>
        </div>
      </div>

      <NextStepBar status={status} current={step.code} onGo={goTo} />
      {emailFailed ? emailCard : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <nav
          ref={navRef}
          aria-label="Kurulum adımları"
          className="relative flex min-w-0 gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible"
        >
          {status.steps.map((s, i) => {
            const Icon = STEP_ICONS[s.code];
            const active = s.code === step.code;
            return (
              <button
                key={s.code}
                type="button"
                onClick={() => goTo(s.code)}
                aria-current={active ? 'step' : undefined}
                className={cn(
                  'flex min-h-hit shrink-0 items-center gap-3 rounded-md border px-3 text-start text-sm font-semibold transition-colors lg:w-full',
                  active ? 'border-primary bg-primary text-primary-fg' : 'border-border bg-surface-raised text-fg hover:bg-accent',
                )}
              >
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-full border',
                    s.done ? 'border-success bg-success text-success-fg' : active ? 'border-primary-fg' : 'border-border-strong',
                  )}
                >
                  {s.done ? <Check aria-hidden className="size-4" /> : <span className="text-xs">{i + 1}</span>}
                </span>
                <Icon aria-hidden className="hidden size-4 lg:block" />
                <span className="whitespace-nowrap">{s.label}</span>
                <span className="sr-only">{s.done ? '(tamamlandı)' : '(eksik)'}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 ref={headingRef} tabIndex={-1} className="scroll-mt-48 text-xl font-bold text-fg outline-none">
              {idx + 1}. {step.label}
            </h2>
            {step.done ? <Badge variant="success">Tamam</Badge> : step.requiredForWeb || step.code === 'go_live' ? <Badge variant="warning">Gerekli</Badge> : <Badge variant="neutral">Önerilir</Badge>}
            {step.detail ? <span className="text-sm text-fg-muted">{step.detail}</span> : null}
          </div>

          <StepBody code={step.code} status={status} onChanged={refresh} onGo={goTo} />

          <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
            <Button variant="secondary" onClick={() => goTo(status.steps[idx - 1]!.code)} disabled={idx === 0}>
              <ChevronLeft aria-hidden />
              Geri
            </Button>
            {step.done && next && next.step !== step.code ? (
              <Button onClick={() => goTo(next.step)}>
                Sıradaki: {status.steps.find((s) => s.code === next.step)?.label}
                <ChevronRight aria-hidden />
              </Button>
            ) : idx < status.steps.length - 1 ? (
              <Button variant={step.done ? 'primary' : 'secondary'} onClick={() => goTo(status.steps[idx + 1]!.code)}>
                {step.done ? 'Sonraki adım' : 'Şimdilik geç'}
                <ChevronRight aria-hidden />
              </Button>
            ) : null}
          </div>
          {/* Yayın adımında kart zaten içeriktedir */}
          {!emailFailed && step.code !== 'go_live' ? emailCard : null}
        </div>
      </div>
    </div>
  );
}

/** "Şu an yapılacak tek iş" (14 §12.8): başka adımdaysanız oraya götürür, doğru adımdaysanız onu söyler. */
function NextStepBar({ status, current, onGo }: { status: OnboardingStatus; current: OnboardingStepCode; onGo: (code: OnboardingStepCode) => void }) {
  const next = nextStep(status);
  const state = publishState(status);
  const here = next?.step === current;
  const title = next
    ? `Sıradaki adım: ${next.title}`
    : state === 'live'
      ? 'Sayfanız yayında, kurulum tamam'
      : state === 'blocked'
        ? 'Hesabınız şu an sipariş alamıyor'
        : 'Onayınız tamam, sayfanız birazdan yayına çıkar';
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border-2 border-primary bg-surface-raised p-4">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <p className="text-base font-bold text-fg sm:text-lg">{title}</p>
        {next && !here ? <p className="text-sm text-fg-muted">{next.text}</p> : null}
        {next && here ? <p className="text-sm text-fg-muted">Bu adımdasınız. Nasıl yapılacağı aşağıda yazıyor.</p> : null}
      </div>
      {next && !here ? (
        <Button onClick={() => onGo(next.step)}>
          Bu adıma git
          <ArrowRight aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

function StepBody({
  code,
  status,
  onChanged,
  onGo,
}: {
  code: OnboardingStepCode;
  status: OnboardingStatus;
  onChanged: () => void;
  onGo: (code: OnboardingStepCode) => void;
}) {
  const step = status.steps.find((s) => s.code === code)!;
  const guide = code === 'go_live' ? null : <StepGuide code={code} done={step.done} missing={step.missing} />;
  switch (code) {
    case 'business_info':
      return (
        <>
          {guide}
          <BranchAddressMini onSaved={onChanged} />
          <BusinessForm embedded onSaved={onChanged} />
        </>
      );
    case 'menu':
      return (
        <>
          {guide}
          <MenuStep status={status} onRefresh={onChanged} />
        </>
      );
    case 'hours':
      return (
        <>
          {guide}
          <HoursEditor onSaved={onChanged} />
        </>
      );
    case 'zones':
      return (
        <>
          {guide}
          <ZonesManager />
          <PaymentForm onSaved={onChanged} />
        </>
      );
    case 'whatsapp':
      return (
        <>
          {status.whatsapp.mode === 'shared' ? guide : null}
          <WhatsappStep status={status} onChanged={onChanged} />
        </>
      );
    case 'test_order':
      return (
        <>
          {guide}
          <TestOrderStep status={status} onChanged={onChanged} />
        </>
      );
    case 'go_live':
      if (publishState(status) === 'live') return <Published status={status} onTestOrder={() => onGo('test_order')} />;
      return (
        <>
          {publishState(status) === 'blocked' ? null : <StepGuide code="approval" done={status.publish.approvedAt !== null} />}
          <PublishStep status={status} onGo={onGo} />
        </>
      );
  }
}

/** İşletme adımı için şube adresi + konum (künyede adres gerekir). */
function BranchAddressMini({ onSaved }: { onSaved: () => void }) {
  const branchId = useBranchId();
  const q = useBranchSettings(branchId);
  const update = useUpdateBranch(branchId);
  const [address, setAddress] = useState<string | null>(null);
  const [neighborhood, setNeighborhood] = useState<string | null>(null);
  const [loc, setLoc] = useState<LatLng | null | undefined>(undefined);
  const b = q.data;
  const a = address ?? b?.addressLine ?? '';
  const n = neighborhood ?? b?.neighborhood ?? '';
  const l = loc === undefined ? (b?.lat != null && b.lng != null ? { lat: b.lat, lng: b.lng } : null) : loc;
  const dirty = Boolean(b) && (a !== (b?.addressLine ?? '') || n !== (b?.neighborhood ?? '') || l?.lat !== (b?.lat ?? undefined) || l?.lng !== (b?.lng ?? undefined));
  useReportDirty(dirty);
  if (!b) return null;
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await update.mutateAsync({
        addressLine: a.trim() || null,
        neighborhood: n.trim() || null,
        ...(l ? { lat: l.lat, lng: l.lng } : {}),
      });
      // Kayıtlı değere dönülür: sunucu boşlukları kırpar, form "değişti" kalmasın
      setAddress(null);
      setNeighborhood(null);
      setLoc(undefined);
      toast.success('Şube adresi kaydedildi.');
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err, 'Adres kaydedilemedi.'));
    }
  }
  return (
    <form onSubmit={save} noValidate>
      <Section title="Şube adresi ve konumu" description="Müşteri ve kurye için; haritadan pin seçin.">
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Field label="Açık adres">
            <Input value={a} onChange={(e) => setAddress(e.target.value)} maxLength={300} placeholder="Cadde, sokak, bina no" />
          </Field>
          <Field label="Mahalle">
            <Input value={n} onChange={(e) => setNeighborhood(e.target.value)} maxLength={60} />
          </Field>
        </div>
        <LocationPicker value={l} onChange={setLoc} />
        <div>
          <Button type="submit" loading={update.isPending} disabled={!dirty}>
            Adresi kaydet
          </Button>
        </div>
      </Section>
    </form>
  );
}

function MenuStep({ status, onRefresh }: { status: OnboardingStatus; onRefresh: () => void }) {
  const step = status.steps.find((s) => s.code === 'menu')!;
  return (
    <Section title="Menünüz" description="Menü ayrı sayfada düzenlenir; bitince üstteki “Kuruluma devam et” ile buraya dönersiniz.">
      <p className="text-base text-fg">{step.done ? `${step.detail}. İstediğiniz zaman değiştirebilirsiniz.` : 'Henüz aktif ürün yok.'}</p>
      <div className="flex flex-wrap gap-2">
        <Link href="/panel/menu" className={buttonVariants({ variant: step.done ? 'secondary' : 'primary', size: 'lg' })}>
          <UtensilsCrossed aria-hidden />
          {step.done ? 'Menüyü düzenle' : 'Menüye ürün ekle'}
        </Link>
        <Button variant="ghost" size="lg" onClick={onRefresh}>
          Kontrol et
        </Button>
      </div>
    </Section>
  );
}

function WhatsappStep({ status, onChanged }: { status: OnboardingStatus; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const me = useMe();
  const isOwner = currentRole(me.data) === 'owner';
  async function setWhatsappless(enabled: boolean) {
    setBusy(true);
    try {
      await apiFetch('/panel/onboarding/whatsappless', { method: 'POST', body: { enabled } });
      toast.success(enabled ? 'WhatsApp’sız başlıyorsunuz. Siparişler web ve SMS doğrulamasıyla gelir.' : 'Seçim geri alındı.');
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  // Ortak numara (00 §12a madde 8): kayıtta hazırdır, adım kendiliğinden tamamdır; QR kodu burada da gösterilir
  if (status.whatsapp.connected && status.whatsapp.mode === 'shared') {
    return <SharedWhatsappReady code={status.whatsapp.code ?? null} displayPhone={status.whatsapp.displayPhone} isOwner={isOwner} />;
  }
  if (status.whatsapp.connected) {
    return (
      <Section title="WhatsApp bağlı">
        <p className="text-base text-fg">Numaranız bağlı: {status.whatsapp.displayPhone}. Müşterileriniz WhatsApp’tan yazınca menü bağlantısı otomatik gider.</p>
      </Section>
    );
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Section title="WhatsApp’ı bağla (önerilen)" description="Müşteri yazınca menü bağlantısı ve durum mesajları otomatik gider.">
        <p className="text-sm text-fg-muted">
          Numaranızı aracı firmanın ekranından bağlarsınız; aldığınız anahtarı WhatsApp ayarlarına girersiniz. Bağlantıyı yalnız işletme sahibi yapar.
        </p>
        {isOwner ? (
          <Link href="/panel/ayarlar/whatsapp" className={buttonVariants({ size: 'lg' })}>
            <MessageCircle aria-hidden />
            WhatsApp ayarlarına git
          </Link>
        ) : (
          <p className="text-sm font-semibold text-fg">İşletme sahibinden bu adımı tamamlamasını isteyin.</p>
        )}
      </Section>
      <Section title="WhatsApp’sız başla" description="Meta adımları bitmeden bugün web siparişi almaya başlayın.">
        <ul className="flex list-disc flex-col gap-1 ps-5 text-sm text-fg">
          <li>Müşteri siparişini SMS koduyla doğrular.</li>
          <li>Onaylandı, ret ve iptal bilgisi SMS ile gider; diğer durumlar takip sayfasında.</li>
          <li>Telefon siparişi normal çalışır. WhatsApp’ı sonra bağlayınca mod kendiliğinden kapanır.</li>
        </ul>
        {status.whatsapp.whatsappless ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">Seçildi</Badge>
            <Button variant="ghost" onClick={() => void setWhatsappless(false)} loading={busy}>
              Geri al
            </Button>
          </div>
        ) : (
          <Button variant="secondary" size="lg" onClick={() => void setWhatsappless(true)} loading={busy}>
            <MessageCircleOff aria-hidden />
            WhatsApp’sız başla
          </Button>
        )}
      </Section>
    </div>
  );
}

/**
 * Ortak numarada WhatsApp adımı: yapılacak bir şey yok; dükkan kodu ve QR (GET /panel/whatsapp/qr, owner + manager). QR
 * menüye açılan QR kısa bağlantısını (/q/<KOD>; 00 §12a madde 11, O4) kodlar.
 */
function SharedWhatsappReady({ code, displayPhone, isOwner }: { code: string | null; displayPhone: string | null; isOwner: boolean }) {
  const [qrFailed, setQrFailed] = useState(false);
  return (
    <Section
      title={
        <span className="flex flex-wrap items-center gap-2">
          WhatsApp hazır
          <Badge variant="success" size="sm">
            <Check aria-hidden />
            Tamam
          </Badge>
        </span>
      }
      description="QR kodunuz menünüzü açar, siparişleriniz oradan gelir; WhatsApp mesajları ortak Yemek Gelsin numarasından gider, ayrıca numara bağlamanız gerekmez."
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        {!qrFailed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={qrDownloadHref('svg')}
            alt={code ? `Dükkan QR kodu (#${code})` : 'Dükkan QR kodu'}
            width={176}
            height={176}
            onError={() => setQrFailed(true)}
            className="size-44 shrink-0 self-center rounded-md border border-border bg-white sm:self-start"
          />
        ) : null}
        <div className="flex min-w-0 flex-col gap-3">
          <p className="text-base text-fg">
            Dükkan kodunuz <span className="font-mono text-xl font-bold tracking-wide">{code ? `#${code}` : '—'}</span>
            {displayPhone ? (
              <>
                {' '}
                · WhatsApp numarası <span className="whitespace-nowrap font-semibold">{formatPhone(displayPhone)}</span>
              </>
            ) : null}
          </p>
          <ul className="flex list-disc flex-col gap-1 ps-5 text-sm text-fg">
            <li>Müşteri QR kodunuzu okutunca menünüz açılır ve siparişini oradan verir; WhatsApp ayarınız değişse de QR aynı kalır.</li>
            <li>Her mesajda dükkanınızın adı görünür; siparişler bu panele düşer, başka dükkanlarla karışmaz.</li>
            <li>QR’ı masaya, kapıya ve paketlere koyun; afiş ve masa kartı hazır.</li>
          </ul>
          <div className="flex flex-wrap gap-2">
            <QrDownloadLinks />
            <Link href={isOwner ? '/panel/ayarlar/whatsapp' : '/panel/ayarlar/qr'} className={buttonVariants({ variant: 'ghost' })}>
              <QrCode aria-hidden />
              {isOwner ? 'Bağlantı ve masa kartı' : 'QR ve paylaşım'}
            </Link>
          </div>
        </div>
      </div>
    </Section>
  );
}

function TestOrderStep({ status, onChanged }: { status: OnboardingStatus; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const open = status.testOrder && ['new', 'accepted', 'preparing', 'ready', 'on_the_way'].includes(status.testOrder.status);

  // Test siparişi açıkken durumunu 5 sn'de bir tazele
  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => void qc.invalidateQueries({ queryKey: SETTINGS_KEYS.onboarding }), 5000);
    return () => window.clearInterval(t);
  }, [open, qc]);

  async function create() {
    setBusy(true);
    try {
      await apiFetch('/panel/onboarding/test-order', { method: 'POST' });
      toast.success('Test siparişi oluşturuldu. Canlı ekranda görün ve onaylayın.');
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err, 'Test siparişi oluşturulamadı.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="İlk siparişi deneyin" description="Test siparişi raporlara, müşteri listesine ve faturaya girmez.">
      <ol className="grid gap-3 sm:grid-cols-3">
        {[
          { n: 1, t: 'Test siparişi oluştur', d: 'Menünüzdeki ilk üründen bir sipariş.' },
          { n: 2, t: 'Sesi duy', d: 'Canlı ekranda “Siparişleri almaya başla”ya dokunun.' },
          { n: 3, t: '“Onayla”ya bas', d: 'Kartta süre yazar (ör. “Onayla · 30 dk”).' },
        ].map((s) => (
          <li key={s.n} className="flex flex-col gap-1 rounded-md bg-surface p-3">
            <span className="flex size-8 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-fg">{s.n}</span>
            <span className="font-semibold text-fg">{s.t}</span>
            <span className="text-sm text-fg-muted">{s.d}</span>
          </li>
        ))}
      </ol>
      {status.testOrder ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3">
          <span className="font-semibold text-fg">Test siparişi #{status.testOrder.number}</span>
          <StatusBadge status={status.testOrder.status} />
          <Badge variant="ink" size="sm">
            TEST
          </Badge>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="lg" onClick={() => void create()} loading={busy} disabled={Boolean(open)}>
          <BellRing aria-hidden />
          {status.testOrder ? 'Yeni test siparişi' : 'Test siparişi oluştur'}
        </Button>
        {status.testOrder ? (
          <Link href="/panel" className={buttonVariants({ variant: open ? 'primary' : 'secondary', size: 'lg' })}>
            Canlı ekranda görün ve onaylayın
            <ExternalLink aria-hidden />
          </Link>
        ) : null}
      </div>
    </Section>
  );
}
