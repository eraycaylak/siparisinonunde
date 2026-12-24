import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AuthLayout } from '@/components/auth/auth-layout';
import { LoginForm } from '@/components/auth/login-form';
import { ScreenLoading } from '@/components/common/screen-state';
import { UsersNoticeLink } from '@/components/common/users-notice-link';

export const metadata: Metadata = { title: 'İşletme girişi' };

export default function PanelLoginPage() {
  return (
    <AuthLayout title="İşletme girişi" description="Siparişlerinizi yönetmek için giriş yapın." footer={<UsersNoticeLink />}>
      <Suspense fallback={<ScreenLoading />}>
        <LoginForm variant="panel" />
      </Suspense>
    </AuthLayout>
  );
}
