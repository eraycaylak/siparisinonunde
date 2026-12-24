import type { Metadata } from 'next';
import { PasswordLink } from '@/components/auth/password-link';

// E-postadaki tek kullanımlık bağlantı (/panel/parola?t=…; 14 §12.4). Belirteç adreste olduğu için başka hiçbir siteye
// yönlendiren (referrer) bilgisi gitmez; aynı kural next.config.ts'te yanıt başlığıyla da verilir.
export const metadata: Metadata = { title: 'Parola ve e-posta doğrulama', referrer: 'no-referrer', robots: { index: false, follow: false } };

export default function Page() {
  return <PasswordLink />;
}
