import type { Metadata } from 'next';
import Link from 'next/link';
import { OrderContract } from '@/components/orders/order-contract';

// "Onayladığınız sözleşme" (03 §7.6). Süresi dolmuş takip bağlantısında API 410 döner.
export const metadata: Metadata = { title: { absolute: 'Onayladığınız sözleşme' }, robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <div className="flex flex-col gap-2">
      <Link href={`/t/${token}`} className="inline-flex min-h-hit items-center font-semibold underline underline-offset-4 print:hidden">
        Sipariş takibine dön
      </Link>
      <OrderContract path={`/store/track/${token}/contract`} />
    </div>
  );
}
