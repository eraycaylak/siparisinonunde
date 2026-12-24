'use client';

// Sözleşme örneği (03 §7.6, 04 §4.11): müşteri takip sayfasından, işletme sipariş detayından açar; yazdırılır ya da
// PDF olarak kaydedilir. Metin sipariş anında saklanan örnektir, güncel metin DEĞİLDİR; örnek yoksa bu açıkça yazılır.

import { useQuery } from '@tanstack/react-query';
import { removedItemsText } from '@siparis/core/orders/item-reduction';
import type { OrderContractView as OrderContractData } from '@siparis/core/orders/order-contract-view';
import { LegalBlockView } from '@/components/storefront/legal/store-legal-document';
import { StoreLegalLinks } from '@/components/storefront/legal/store-legal-links';
import { PrintButton } from '@/components/storefront/legal/print-button';
import { Alert, Spinner } from '@/components/ui';
import { apiFetch, errorMessage, type ApiError } from '@/lib/api';
import { formatDateTime, formatMoney } from '@/lib/format';

/** `path`: `/store/track/<token>/contract` ya da `/panel/orders/<id>/contract`. */
export function OrderContract({ path }: { path: string }) {
  const q = useQuery<OrderContractData, ApiError>({ queryKey: ['order-contract', path], queryFn: () => apiFetch<OrderContractData>(path), retry: false });
  if (q.isPending) return <Spinner label="Sözleşme yükleniyor" />;
  if (q.isError) return <Alert variant="danger">{errorMessage(q.error, 'Sözleşme yüklenemedi.')}</Alert>;
  return <OrderContractView data={q.data} />;
}

export function OrderContractView({ data: d }: { data: OrderContractData }) {
  return (
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-5 bg-white p-4 text-black print:gap-3 print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold leading-8">Onayladığınız sözleşme</h1>
          <p className="break-words">
            {d.business.name} · Sipariş #{d.number}
          </p>
          {d.acceptance ? (
            <p className="text-sm">
              Onay: {formatDateTime(d.acceptance.acceptedAt)} · Metin sürümü {d.acceptance.version}
            </p>
          ) : null}
        </div>
        {d.contract ? <PrintButton /> : null}
      </header>

      {!d.contract ? (
        <Alert variant="info" title="Bu siparişin saklanmış sözleşme örneği yok">
          {d.acceptance
            ? `Sipariş, örnekler saklanmaya başlamadan önce verildi. Kayıtta yalnız onay zamanı ve metin sürümü (${d.acceptance.version}) var. Aşağıdaki bağlantılar bugünkü metinleri açar; onaylanan metinden farklı olabilir.`
            : 'Bu sipariş telefonla alındı ya da panelden girildi; web sayfasında sözleşme onayı alınmadı. Aşağıdaki bağlantılar bugünkü metinleri açar.'}
        </Alert>
      ) : null}

      {d.itemsChange ? (
        <Alert variant="warning" title="Sipariş onaydan sonra değişti">
          İşletme {formatDateTime(d.itemsChange.at)} tarihinde siparişten şunu çıkardı: {removedItemsText(d.itemsChange.removed)}.
          {d.itemsChange.totalKurus != null ? ` Güncel tutar ${formatMoney(d.itemsChange.totalKurus)}.` : ''}
          {d.contract ? ' Aşağıdaki metin onayladığınız ilk hâlidir, değiştirilmedi.' : ''}
        </Alert>
      ) : null}

      {d.buyer.length ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-bold">Alıcı</h2>
          <LegalBlockView block={{ kind: 'facts', rows: d.buyer }} />
        </section>
      ) : null}

      {d.contract ? (
        <>
          {d.contract.documents.map((doc) => (
            <section key={doc.title} className="flex flex-col gap-4 border-t border-border pt-4 print:gap-2">
              <h2 className="text-xl font-bold">{doc.title}</h2>
              {doc.intro.map((t) => (
                <p key={t}>{t}</p>
              ))}
              {doc.sections.map((s, i) => (
                <div key={s.title} className="flex flex-col gap-2 print:break-inside-avoid-page">
                  <h3 className="text-base font-bold">
                    {i + 1}. {s.title}
                  </h3>
                  {s.blocks.map((b, j) => (
                    <LegalBlockView key={j} block={b} />
                  ))}
                </div>
              ))}
            </section>
          ))}
          <p className="break-all border-t border-border pt-3 text-xs">
            Kayıt: {formatDateTime(d.contract.createdAt)} · Sürüm {d.contract.version} · Belge özeti (SHA-256): {d.contract.sha256}
          </p>
        </>
      ) : (
        <StoreLegalLinks slug={d.business.slug} label="Satıcının bugünkü yasal metinleri" />
      )}
    </article>
  );
}
