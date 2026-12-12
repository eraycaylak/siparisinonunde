import type { Metadata } from 'next';
import { QrTools } from '@/components/settings/qr-tools';
import { SettingsShell } from '@/components/settings/settings-shell';

// P-36: QR, A5 afiş, paket içi kart (04 §12.1, 12 §7) ve menü linki paylaşım rehberi (00 §9 "Kırmızı çizgi korumaları" madde 2).
export const metadata: Metadata = { title: 'QR ve paylaşım' };

export default function Page() {
  return (
    <SettingsShell title="QR ve paylaşım" description="Menü ve WhatsApp bağlantıları için QR kod, A5 afiş, paket içi kart ve menü linkini paylaşma rehberi." className="max-w-5xl">
      <QrTools />
    </SettingsShell>
  );
}
