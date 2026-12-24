import type { Metadata } from 'next';
import { OrderContract } from '@/components/orders/order-contract';

// "Sözleşme örneği" (04 §4.11): müşteriye ya da tüketici hakem heyetine verilecek kopya. Panel oturumu gerekir.
export const metadata: Metadata = { title: 'Sözleşme örneği', robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <OrderContract path={`/panel/orders/${orderId}/contract`} />;
}
