'use client';

import Link from 'next/link';
import { Rocket } from 'lucide-react';
import { useOnboarding } from '@/components/settings/api';
import { buttonVariants } from '@/components/ui/button';
import { currentRole, useMe } from '@/lib/auth';
import { nextStep } from '@/lib/setup-progress';

/** Kurulum tamamlanmadıysa ayarlarda "Kuruluma devam et" kartı (04 §3.7: kalınan adımdan devam). */
export function OnboardingBanner() {
  const me = useMe();
  const role = currentRole(me.data);
  const allowed = role === 'owner' || role === 'manager';
  const q = useOnboarding(allowed, { refetchOnMount: 'always' });
  // Yayından sonra kart kalkar: kalan tek iş önerilen test siparişidir, "Sayfanız yayında" ekranı onu zaten gösterir
  if (!allowed || !q.data || q.data.webLiveAt) return null;
  const next = nextStep(q.data);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-raised p-4">
      <Rocket aria-hidden className="size-6 text-fg" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold text-fg">
          Kurulum: {q.data.doneCount}/{q.data.totalCount} adım tamam
        </span>
        <span className="text-sm text-fg-muted">
          {next ? `Sıradaki: ${next.title}` : q.data.publish.approvedAt ? 'Yayın onayınız alındı; sayfanız kendiliğinden yayına çıkacak.' : 'Sayfanız yayında değil.'}
        </span>
      </div>
      <Link href="/panel/kurulum" className={buttonVariants({ variant: 'primary' })}>
        Kuruluma devam et
      </Link>
    </div>
  );
}
