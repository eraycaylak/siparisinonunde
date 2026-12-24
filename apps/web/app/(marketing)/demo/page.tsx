import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import Link from 'next/link';
import { connection } from 'next/server';
import { ArrowRight, MessageCircle, ShieldCheck, Store } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { DemoForm } from '@/components/marketing/demo-form';
import { Section } from '@/components/marketing/section';
import { TRIAL_DAYS } from '@/lib/plans';
import { probeSignupStatus } from '@/lib/signup-status';
import { demoStoreSlug, isLeadFormEnabled, supportWhatsappHref } from '@/lib/site';

export const metadata: Metadata = pageMetadata({
  title: 'Kendin dene',
  description: `Hesabını kendin aç, menünü ekle, test siparişi ver ve sesi duy. ${TRIAL_DAYS} gün ücretsiz, onay beklemezsin.`,
  path: '/demo',
});

// Demo işletmenin vitrini: canlı ortamda demo işletme yoktur (00 §12a madde 10), NEXT_PUBLIC_DEMO_STORE_SLUG boş derlenir
// ve "Demo menüye göz at" kartı gösterilmez
const DEMO_STORE_SLUG = demoStoreSlug();

// İletişim formu yalnız yeni kayıt kapalıyken gösterilir (00 §12a madde 12). Operatör onu da kapatırsa
// (NEXT_PUBLIC_LEAD_FORM=0) bilgi kartı ve (tanımlıysa) destek hattının WhatsApp bağlantısı gösterilir; bilgi saklanmaz.
const LEAD_FORM = isLeadFormEnabled();
const SUPPORT_WA = supportWhatsappHref('Merhaba, Yemek Gelsin hakkında bilgi almak istiyorum. İşletme adı: ');

const STEPS = [
  { title: 'Hesabını aç', text: 'İşletme adın, telefonun ve e-postanla. Onay beklemezsin, parolanı kendin belirlersin.' },
  { title: 'Bir ürün ekle', text: 'Menüne bir kategori ve bir ürün girmen denemek için yeterli.' },
  { title: 'Test siparişi oluştur', text: 'Panelde sesi duy, “Onayla”ya bas. Test siparişi raporlarına girmez.' },
  { title: 'Hazır olunca yayına çık', text: 'Künyeni ve teslimat bilgilerini tamamla, yayın onayını ver. Sayfan kendiliğinden yayına çıkar.' },
];

function LeadsPausedCard() {
  return (
    <div className="flex flex-col items-start gap-4 rounded-xl border border-border bg-surface-raised p-5 sm:p-6">
      <ShieldCheck aria-hidden className="size-8 text-fg" />
      <h2 className="text-2xl font-bold text-fg">İletişim formu kısa bir süre kapalı</h2>
      <p className="text-lg text-fg-muted">Bu sayfadan şu an bilgi toplamıyoruz. Kayıtlar açılınca hesabını buradan kendin açabilirsin.</p>
      {SUPPORT_WA ? (
        <a href={SUPPORT_WA} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'primary' })}>
          <MessageCircle aria-hidden /> WhatsApp’tan yaz
        </a>
      ) : null}
    </div>
  );
}

function DemoStoreCard() {
  if (!DEMO_STORE_SLUG) return null;
  return (
    <div className="rounded-xl border border-border bg-surface-raised p-6">
      <Store aria-hidden className="size-7 text-fg" />
      <h2 className="mt-2 text-lg font-bold text-fg">Demo menüye göz at</h2>
      <p className="mt-1 text-base text-fg-muted">Bu bir demo işletmedir, sipariş teslim edilmez.</p>
      <Link href={`/s/${DEMO_STORE_SLUG}`} className={`${buttonVariants({ variant: 'secondary' })} mt-4`}>
        Demo menüyü aç
      </Link>
    </div>
  );
}

export default async function DemoPage() {
  await connection();
  const closed = (await probeSignupStatus()) === 'closed';

  if (closed) {
    return (
      <Section
        as="h1"
        id="demo"
        eyebrow="İletişim"
        title="Yeni kayıtlar kısa bir süre kapalı"
        lead="Bilgilerini bırakabilirsin. Kayıtlar açılınca hesabını bu siteden kendin açarsın."
      >
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start">
          {LEAD_FORM ? <DemoForm /> : <LeadsPausedCard />}
          <DemoStoreCard />
        </div>
      </Section>
    );
  }

  return (
    <Section
      as="h1"
      id="demo"
      eyebrow="Dene"
      title="Kendi hesabında dene, kimseyi bekleme."
      lead={`Tanıtım randevusu gerekmez: hesabını açıp gerçek paneli kullanırsın. ${TRIAL_DAYS} gün ücretsiz, kart istemeyiz.`}
    >
      <ol className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map(({ title, text }, i) => (
          <li key={title} className="flex flex-col gap-2 rounded-xl border border-border bg-surface-raised p-5">
            <span className="text-sm font-bold text-fg-muted">Adım {i + 1}</span>
            <h2 className="text-lg font-bold text-fg">{title}</h2>
            <p className="text-base leading-7 text-fg-muted">{text}</p>
          </li>
        ))}
      </ol>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <Link href="/panel/kayit" className={buttonVariants({ variant: 'primary', size: 'lg' })}>
          Hesabını aç
          <ArrowRight aria-hidden />
        </Link>
        <Link href="/nasil-calisir" className={buttonVariants({ variant: 'secondary', size: 'lg' })}>
          Nasıl çalışır?
        </Link>
      </div>
      {DEMO_STORE_SLUG ? (
        <div className="mt-10 max-w-md">
          <DemoStoreCard />
        </div>
      ) : null}
    </Section>
  );
}
