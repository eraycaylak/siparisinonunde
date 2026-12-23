import type { Metadata } from 'next';
import { SmsSetupScreen } from '@/components/admin/sms-setup';

// "SMS (Netgsm) kurulumu" (docs/18 §2): yalnız platform sahibi.
export const metadata: Metadata = { title: 'SMS kurulumu' };

export default function Page() {
  return <SmsSetupScreen />;
}
