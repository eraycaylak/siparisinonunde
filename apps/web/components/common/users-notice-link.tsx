import Link from 'next/link';
import { PANEL_USERS_NOTICE_PATH } from '@/lib/legal-paths';

/** Personel ve kurye aydınlatmasının bağlantısı (KVKK m.10): giriş ve bildirim izni ekranlarında. */
export function UsersNoticeLink({ className }: { className?: string }) {
  return (
    <Link href={PANEL_USERS_NOTICE_PATH} target="_blank" className={className ?? 'font-semibold underline underline-offset-4'}>
      Bilgilerinizi nasıl kullanıyoruz?
    </Link>
  );
}
