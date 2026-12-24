'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronDown, Search } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { currentRole, useMe } from '@/lib/auth';
import { HELP_GROUPS, helpTopicsFor, type HelpGroup, type HelpTopic } from '@/lib/help';
import { SUPPORT_EMAIL } from '@/lib/site';

/** Kalıcı "Yardım / Nasıl yapılır" sayfası (P-39; 14 §12.8): rol neyi yapabiliyorsa onun adım adım anlatımı. */
export function HelpPage() {
  const me = useMe();
  const role = currentRole(me.data);
  const [q, setQ] = useState('');
  const [hash, setHash] = useState('');
  const topics = useMemo(() => helpTopicsFor(role, q), [role, q]);

  // /panel/yardim#etbis: konu açık gelir ve ekrana kaydırılır
  useEffect(() => {
    const read = () => setHash(decodeURIComponent(window.location.hash.slice(1)));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  useEffect(() => {
    if (hash) document.getElementById(hash)?.scrollIntoView({ block: 'start' });
  }, [hash]);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader title="Yardım" description="Ne yapacağınız ve nasıl yapacağınız, adım adım." />
      <div className="relative mb-6">
        <Search aria-hidden className="pointer-events-none absolute start-4 top-1/2 size-5 -translate-y-1/2 text-fg-muted" />
        <Input type="search" aria-label="Yardımda ara" placeholder="Ne arıyorsunuz? (ör. ses, bölge, QR)" className="ps-12" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <p className="sr-only" role="status">
        {q ? `${topics.length} konu bulundu` : ''}
      </p>
      {topics.length === 0 ? (
        <EmptyState icon={Search} title="Bu aramayla konu bulunamadı" description={`Başka bir kelime deneyin ya da ${SUPPORT_EMAIL} adresine yazın.`} />
      ) : (
        <div className="flex flex-col gap-8">
          {(Object.keys(HELP_GROUPS) as HelpGroup[]).map((g) => {
            const list = topics.filter((t) => t.group === g);
            if (!list.length) return null;
            return (
              <section key={g} aria-labelledby={`grup-${g}`}>
                <h2 id={`grup-${g}`} className="mb-3 text-xl font-bold text-fg">
                  {HELP_GROUPS[g]}
                </h2>
                <div className="divide-y divide-border rounded-lg border border-border bg-surface-raised">
                  {list.map((t) => (
                    <Topic key={t.id} topic={t} open={hash === t.id || (Boolean(q) && topics.length === 1)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Topic({ topic, open }: { topic: HelpTopic; open: boolean }) {
  const external = topic.link?.href.startsWith('mailto:');
  return (
    // key: hedef konu değişince açık/kapalı durumu yeniden kurulur
    <details key={String(open)} id={topic.id} open={open || undefined} className="group scroll-mt-40">
      <summary className="flex min-h-hit cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <h3 className="text-base font-semibold text-fg sm:text-lg">{topic.title}</h3>
        <ChevronDown aria-hidden className="size-5 shrink-0 text-fg-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-5 sm:px-5">
        <p className="text-base leading-7 text-fg-muted">{topic.intro}</p>
        <ol className="flex list-decimal flex-col gap-2 ps-5 text-base leading-7 text-fg">
          {topic.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        {topic.notes?.length ? (
          <ul className="flex list-disc flex-col gap-1.5 rounded-md bg-surface py-3 pe-3 ps-8 text-sm leading-6 text-fg">
            {topic.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
        {topic.link ? (
          external ? (
            <a href={topic.link.href} className={`${buttonVariants({ variant: 'secondary' })} self-start`}>
              {topic.link.label}
            </a>
          ) : (
            <Link href={topic.link.href} className={`${buttonVariants({ variant: 'secondary' })} self-start`}>
              {topic.link.label}
              <ArrowRight aria-hidden />
            </Link>
          )
        ) : null}
      </div>
    </details>
  );
}
