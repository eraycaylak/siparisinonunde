import type { Metadata } from 'next';
import { HelpPage } from '@/components/panel/help-page';

// P-39: kalıcı yardım sayfası (14 §12.8). İçerik lib/help.ts.
export const metadata: Metadata = { title: 'Yardım' };

export default function Page() {
  return <HelpPage />;
}
