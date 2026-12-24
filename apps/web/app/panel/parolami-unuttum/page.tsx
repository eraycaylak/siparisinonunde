import type { Metadata } from 'next';
import { AuthLayout } from '@/components/auth/auth-layout';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';

export const metadata: Metadata = { title: 'Parolamı unuttum' };

export default function Page() {
  return (
    <AuthLayout title="Parolamı unuttum" description="E-posta adresinizi yazın; hesabınız varsa yeni parola belirleme bağlantısı gelir.">
      <ForgotPasswordForm />
    </AuthLayout>
  );
}
