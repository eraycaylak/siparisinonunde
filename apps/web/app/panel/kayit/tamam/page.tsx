import type { Metadata } from 'next';
import { SignupDone } from '@/components/auth/signup-done';

// Kayıttan sonra: e-posta durumu ve parolayı ekranda belirleme (14 §12.1 satır 3)
export const metadata: Metadata = { title: 'Hesabınız açıldı' };

export default function Page() {
  return <SignupDone />;
}
