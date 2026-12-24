import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { OrderContractView as OrderContractResponse } from '@siparis/core/orders/order-contract-view';

vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={String(href)} {...r}>{children}</a> }));
import { OrderContractView } from './order-contract';

const base: OrderContractResponse = { number: 12, business: { name: 'Bozok Pide', slug: 'bozok' }, buyer: [], acceptance: { version: '2026-12-24', acceptedAt: '2026-12-24T10:00:00Z' }, contract: null };
const text = (d: OrderContractResponse) => renderToStaticMarkup(<OrderContractView data={d} />);

it('saklanan örnek çizilir ve yazdırılabilir', () => {
  const html = text({
    ...base,
    contract: { version: '2026-12-24', sha256: 'abc', createdAt: '2026-12-24T10:00:00Z', documents: [{ title: 'Sipariş özeti', intro: [], sections: [{ title: 'Ürünler', blocks: [{ kind: 'list', items: ['2 × Lahmacun'] }] }] }] },
  });
  expect(html).toContain('2 × Lahmacun');
  expect(html).toContain('Yazdır');
});

it('örneği olmayan eski siparişte güncel metin onaylanmış gibi gösterilmez', () => {
  const html = text(base);
  expect(html).toContain('saklanmış sözleşme örneği yok');
  expect(html).toContain('onaylanan metinden farklı olabilir');
  expect(html).not.toContain('Yazdır');
  expect(text({ ...base, acceptance: null })).toContain('telefonla alındı');
});

it('sonradan ürün çıkarıldıysa değişiklik yazılır, saklanan metin olduğu gibi kalır', () => {
  const contract = { version: '2026-12-24', sha256: 'abc', createdAt: '2026-12-24T10:00:00Z', documents: [{ title: 'Sipariş özeti', intro: [], sections: [{ title: 'Ürünler', blocks: [{ kind: 'list' as const, items: ['1 × Ayran'] }] }] }] };
  const itemsChange = { at: '2026-12-24T10:20:00Z', reason: 'item_unavailable' as const, removed: [{ name: 'Ayran', options: [], quantity: 1 }], previousTotalKurus: 30000, totalKurus: 27500 };
  const html = text({ ...base, contract, itemsChange });
  expect(html).toContain('Sipariş onaydan sonra değişti');
  expect(html).toMatch(/şunu çıkardı: 1× Ayran\. Güncel tutar ₺?275,00/);
  expect(html).toContain('onayladığınız ilk hâlidir');
  expect(html).toContain('1 × Ayran');
  expect(text({ ...base, contract })).not.toContain('sonra değişti');
});
