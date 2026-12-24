'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { BellRing, CircleCheck, CircleHelp, Landmark, QrCode, ReceiptText } from 'lucide-react';
import type { OnboardingStatus } from '@siparis/core/settings/contracts';
import { Section } from '@/components/settings/settings-shell';
import { ShareGuide } from '@/components/settings/share-guide';
import { publicQrUrl, publicStorefrontUrl } from '@/components/settings/urls';
import { buttonVariants } from '@/components/ui/button';
import { CustomerLinkField, QrDownloadLinks } from '@/components/whatsapp/shop-qr';
import { useMe } from '@/lib/auth';

/** "Yayındasınız" ekranı (14 §12.1 satır 7): menü bağlantısı, QR ve ilk siparişten önce yapılacaklar, sırayla. */
export function Published({ status, as: Heading = 'h2', onTestOrder }: { status: OnboardingStatus; as?: 'h1' | 'h2'; onTestOrder: () => void }) {
  const me = useMe();
  const [url, setUrl] = useState('');
  // Hazır metinlerde QR'daki kısa bağlantı: kalıcıdır, vitrin adresi değişse de çalışır (QR ve paylaşım sayfası ve e-posta gibi)
  const [shareUrl, setShareUrl] = useState('');
  const { code } = status.whatsapp;
  useEffect(() => {
    const store = publicStorefrontUrl(status.slug);
    setUrl(store);
    setShareUrl(code ? publicQrUrl(code) : store);
  }, [status.slug, code]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-lg border border-border bg-surface-raised p-4 sm:p-6">
        <div className="flex items-start gap-3">
          <CircleCheck aria-hidden className="mt-0.5 size-9 shrink-0 text-status-ready-fg" />
          <div className="flex min-w-0 flex-col gap-1">
            <Heading className="text-2xl font-bold text-fg sm:text-3xl">Sipariş sayfanız yayında</Heading>
            <p className="text-base text-fg-muted">Müşteriniz menünüzü açıp sipariş verebilir; sipariş panelinize düşer. Ödemeyi doğrudan siz alırsınız.</p>
          </div>
        </div>
        {url ? <CustomerLinkField link={url} label="Menü bağlantınız" openLabel="Menüyü aç" /> : null}
      </div>

      <Section title="Şimdi sırayla bunları yapın">
        <ol className="flex flex-col divide-y divide-border">
          <Todo
            icon={<BellRing aria-hidden className="size-5" />}
            title="1. Canlı ekranı açık bırakın, sesi açın"
            text="Sipariş alacağınız bilgisayar, tablet ya da telefonda Canlı ekranı açın ve “Siparişleri almaya başla”ya dokunun. Sipariş gelince ses çalar."
          >
            <Link href="/panel" className={buttonVariants({})}>
              Canlı ekranı aç
            </Link>
          </Todo>
          <Todo
            icon={<ReceiptText aria-hidden className="size-5" />}
            title={status.testOrder ? '2. Test siparişini denediniz' : '2. Bir test siparişi verin'}
            text={
              status.testOrder
                ? 'Gerçek sipariş de aynı ekrana, aynı sesle düşer.'
                : 'Sesi duyun, “Onayla”ya basın. İlk gerçek siparişte ne yapacağınızı bilirsiniz; raporlarınıza girmez.'
            }
          >
            {status.testOrder ? null : (
              <button type="button" onClick={onTestOrder} className={buttonVariants({ variant: 'secondary' })}>
                Test siparişine git
              </button>
            )}
          </Todo>
          <Todo
            icon={<QrCode aria-hidden className="size-5" />}
            title="3. QR’ınızı yazdırın"
            text="Kapıya, kasaya, masalara ve paketlere koyun. Afiş ve paket kartı da “QR ve paylaşım” sayfasında hazır."
          >
            <QrDownloadLinks />
            <Link href="/panel/ayarlar/qr" className={buttonVariants({ variant: 'secondary' })}>
              QR ve paylaşım
            </Link>
          </Todo>
          <Todo
            icon={<Landmark aria-hidden className="size-5" />}
            title="4. ETBİS kaydınızı yapın"
            text="Yapmadıysanız şimdi yapın: internetten satış yapan işletme satışa başlamadan önce Ticaret Bakanlığının ETBİS sistemine kaydolur. Kaydı siz yaparsınız; formda sorulanlar panelde hazır."
          >
            <Link href="/panel/ayarlar/etbis" className={buttonVariants({ variant: 'secondary' })}>
              ETBİS rehberi
            </Link>
          </Todo>
        </ol>
      </Section>

      <ShareGuide businessName={me.data?.tenant?.name ?? ''} menuUrl={shareUrl || null} />

      <p className="flex items-center gap-2 text-base text-fg-muted">
        <CircleHelp aria-hidden className="size-5 shrink-0" />
        <span>
          Bu adımların hepsi{' '}
          <Link href="/panel/yardim" className="font-semibold text-fg underline underline-offset-4">
            Yardım
          </Link>{' '}
          sayfasında da durur.
        </span>
      </p>
    </div>
  );
}

function Todo({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3 py-4 first:pt-0 last:pb-0">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-surface text-fg">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h3 className="text-base font-bold text-fg">{title}</h3>
        <p className="text-base leading-6 text-fg-muted">{text}</p>
        {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
      </div>
    </li>
  );
}
