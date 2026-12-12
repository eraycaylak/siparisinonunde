import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/cn';
import { STORE_LEGAL_DOCS, STORE_LEGAL_LINK_LABELS, storeLegalHref, type ComplaintContact, type ImprintRow } from './store-legal';

/**
 * İşletmenin yasal metinlerine bağlantılar (S-10): aydınlatma, ön bilgilendirme, mesafeli satış, işlem rehberi. Vitrin altbilgisi ve
 * takip sayfası kullanır. Her bağlantı ≥ 48 px dokunma hedefi.
 */
export function StoreLegalLinks({ slug, label = 'Yasal metinler', className }: { slug: string; label?: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn('flex flex-wrap items-center justify-center gap-x-3', className)}>
      {STORE_LEGAL_DOCS.map((doc) => (
        <Link
          key={doc}
          href={storeLegalHref(slug, doc)}
          prefetch={false}
          className="inline-flex min-h-hit items-center rounded-md px-1 text-sm font-semibold text-fg underline underline-offset-4 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {STORE_LEGAL_LINK_LABELS[doc]}
        </Link>
      ))}
    </nav>
  );
}

/**
 * Satıcı künyesi (6563 m.3 / Yönetmelik m.5; 00 §9 "İşletme künyesi"): kapalı kutu değil, "İletişim" başlığı altında
 * doğrudan görünür. Yalnız dolu alanlar; tacir/esnaf sırası `availableImprintRows`'tan gelir. Bağlantı yalnız
 * doğrulanmış https adresinde çizilir.
 */
export function ImprintSection({
  rows,
  etbisUrl = null,
  complaint = null,
  className,
}: {
  rows: ImprintRow[];
  etbisUrl?: string | null;
  /** Şikâyet yolu: satıcının telefonu ve e-postası (00 §9 "Kırmızı çizgi korumaları" madde 5). */
  complaint?: ComplaintContact | null;
  className?: string;
}) {
  if (!rows.length && !etbisUrl && !complaint) return null;
  return (
    <section aria-labelledby="satici-iletisim" className={cn('w-full max-w-md text-start text-sm text-fg-muted', className)}>
      <h2 id="satici-iletisim" className="mb-2 text-center text-base font-semibold text-fg">
        İletişim
      </h2>
      {rows.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-surface p-3">
          {rows.map((r) => (
            <div key={r.label} className="contents">
              <dt className="font-semibold text-fg">{r.label}</dt>
              <dd className="min-w-0 break-words">
                {r.href && r.href.startsWith('https://') ? (
                  <a href={r.href} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-4">
                    {r.value}
                  </a>
                ) : (
                  r.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {complaint ? (
        <div className="mt-2 rounded-md bg-surface p-3">
          <h3 className="font-semibold text-fg">Talep ve şikâyet</h3>
          <p className="mt-1">{complaint.text}</p>
          <p className="mt-1 flex flex-wrap gap-x-3">
            {complaint.phone ? (
              <a href={complaint.phone.href} className="inline-flex min-h-hit items-center font-semibold text-fg underline underline-offset-4">
                Ara: {complaint.phone.label}
              </a>
            ) : null}
            {complaint.email ? (
              <a href={complaint.email.href} className="inline-flex min-h-hit items-center break-all font-semibold text-fg underline underline-offset-4">
                E-posta: {complaint.email.label}
              </a>
            ) : null}
          </p>
        </div>
      ) : null}
      {etbisUrl ? <EtbisBadge url={etbisUrl} className="mt-2" /> : null}
    </section>
  );
}

/**
 * ETBİS rozeti (08 §4.3): işletmenin yapıştırdığı HTML DEĞİL, doğrulama kimliğinden bizim ürettiğimiz bağlantı
 * (`etbisVerificationUrl`, yalnız etbis.eticaret.gov.tr). Görsel ya da betik yüklenmez.
 */
export function EtbisBadge({ url, className }: { url: string; className?: string }) {
  if (!url.startsWith('https://etbis.eticaret.gov.tr/sitedogrulama/')) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={cn(
        'mx-auto flex min-h-hit w-fit items-center gap-2 rounded-md border border-border bg-surface-raised px-3 text-sm font-semibold text-fg hover:bg-accent',
        className,
      )}
    >
      <ShieldCheck aria-hidden className="size-4 shrink-0" />
      ETBİS&apos;e kayıtlıdır · Doğrula
    </a>
  );
}
