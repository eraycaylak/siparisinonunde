import type { Metadata } from 'next';
import { EtbisGuide } from '@/components/settings/etbis-guide';
import { SettingsShell } from '@/components/settings/settings-shell';

// ETBİS kaydı rehberi (00 §9 "İşletme künyesi" madde 3; 08 §4.3): kaydı işletme yapar, biz bilgileri hazır veririz.
export const metadata: Metadata = { title: 'ETBİS kaydı' };

export default function Page() {
  return (
    <SettingsShell title="ETBİS kaydı" description="Web siparişi aldığınız için Ticaret Bakanlığının ETBİS sistemine kaydolmanız gerekir.">
      <EtbisGuide />
    </SettingsShell>
  );
}
