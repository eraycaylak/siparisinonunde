import type { Metadata } from 'next';
import { SettingsShell } from '@/components/settings/settings-shell';
import { SubscriptionScreen } from '@/components/subscription/subscription-screen';

// P-27: abonelik (04 §7.13): paket seçimi, ödenmiş dönem, iptal. Yalnız işletme sahibi (API de owner-only).
export const metadata: Metadata = { title: 'Abonelik' };

export default function Page() {
  return (
    <SettingsShell title="Abonelik" description="Paketiniz, ödeme döneminiz ve iptal.">
      <SubscriptionScreen />
    </SettingsShell>
  );
}
