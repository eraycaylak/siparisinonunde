import Link from 'next/link';
import { Logo } from '@/components/brand/logo';
import { getLegalEntity } from '@/lib/legal-entity';
import { LEGAL_ENTITY_HEADING, LEGAL_NAV, MARKETING_NAV, PILOT_AREA, SITE_NAME, SITE_TAGLINE, legalEntityContactRows } from '@/lib/site';

/**
 * Altbilgi: ürün ve yasal bağlantılar, "İletişim" başlığıyla künye özeti, Meta ücreti notu (05 C.3.1). Ana sayfa da
 * dahil her pazarlama sayfasında künyenin iletişim alanları (e-posta, telefon, KEP, unvan ya da ad-soyad, MERSİS ya da
 * VKN, adres) kapalı bir kutuda değil, doğrudan görünür (08 §4.7); tamamı /kunye'dedir. Künye istek anında okunur
 * (`getLegalEntity`, 15 §4): bu yüzden altbilgiyi taşıyan pazarlama sayfaları dinamik çizilir.
 */
export async function SiteFooter() {
  const entity = await getLegalEntity();
  const year = 2026;
  return (
    <footer className="border-t border-border bg-surface print:hidden">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 md:grid-cols-2 lg:grid-cols-[1.3fr_0.8fr_1fr_1.4fr]">
        <div className="flex flex-col gap-3">
          <Logo />
          <p className="max-w-sm text-sm text-fg-muted">
            {SITE_TAGLINE} Komisyonsuz, WhatsApp’tan. Pilot bölge: {PILOT_AREA.city} / {PILOT_AREA.district}.
          </p>
          <p className="max-w-sm text-sm text-fg-muted">
            Menü bağlantını ve QR’ını kendi WhatsApp Business’ından paylaşırsın; siparişler senin sipariş sayfana gelir. Kendi numaranı
            resmi API’ye bağlarsan WhatsApp (Meta) mesaj ücretleri kendi Meta hesabından tahsil edilir. Geçiş döneminde bazı dükkanlar
            ortak {SITE_NAME} numarasını kullanmaya devam eder.
          </p>
        </div>
        <nav aria-label="Ürün" className="flex flex-col gap-1">
          <h2 className="mb-1 text-sm font-bold text-fg">Ürün</h2>
          {MARKETING_NAV.map((item) => (
            <Link key={item.href} href={item.href} className="inline-flex min-h-hit items-center text-sm text-fg-muted hover:text-fg hover:underline">
              {item.label}
            </Link>
          ))}
          <Link href="/panel/giris" className="inline-flex min-h-hit items-center text-sm text-fg-muted hover:text-fg hover:underline">
            İşletme girişi
          </Link>
        </nav>
        <nav aria-label="Yasal" className="flex flex-col gap-1">
          <h2 className="mb-1 text-sm font-bold text-fg">Yasal</h2>
          {LEGAL_NAV.map((item) => (
            <Link key={item.href} href={item.href} className="inline-flex min-h-hit items-center text-sm text-fg-muted hover:text-fg hover:underline">
              {item.label}
            </Link>
          ))}
        </nav>
        <section aria-labelledby="altbilgi-iletisim" className="flex min-w-0 flex-col gap-1">
          <h2 id="altbilgi-iletisim" className="mb-1 text-sm font-bold text-fg">
            {LEGAL_ENTITY_HEADING}
          </h2>
          <dl className="flex flex-col gap-1.5 text-sm">
            {legalEntityContactRows(entity).map((row) => (
              <div key={row.label} className="min-w-0">
                <dt className="text-xs font-semibold text-fg-muted">{row.label}</dt>
                <dd className="break-words text-fg">{row.value}</dd>
              </div>
            ))}
          </dl>
          <Link href="/kunye" className="inline-flex min-h-hit items-center text-sm text-fg-muted hover:text-fg hover:underline">
            Künyenin tamamı
          </Link>
        </section>
      </div>
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-6 text-xs text-fg-muted sm:flex-row sm:items-center sm:justify-between">
          <p>
            © {year} {entity.title} · {entity.address}
          </p>
          <p>Bu sitede yalnız zorunlu çerezler kullanılır.</p>
        </div>
      </div>
    </footer>
  );
}
