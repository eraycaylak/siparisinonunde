import { ChevronDown, Lightbulb } from 'lucide-react';
import { SETUP_GUIDE, guideSources, type SetupGuideCode } from '@siparis/core/onboarding/guide';

/**
 * Adımın "ne / neden / nasıl / nereden" anlatımı (14 §12.8). Metin tek kaynaktan gelir (packages/core onboarding/guide):
 * karşılama ve hatırlatma e-postalarıyla aynıdır. Eksik adımda açık, tamamlananda kapalı başlar.
 */
export function StepGuide({ code, done, missing = [] }: { code: SetupGuideCode; done: boolean; missing?: readonly string[] }) {
  const g = SETUP_GUIDE[code];
  const sources = guideSources(code, missing);
  return (
    <section aria-label={`${g.title}: nasıl yapılır`} className="rounded-lg border border-border bg-surface-raised p-4 sm:p-5">
      <p className="flex items-start gap-2 text-lg font-bold text-fg">
        <Lightbulb aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-muted" />
        {g.title}
      </p>
      <dl className="mt-2 flex flex-col gap-1.5 text-base leading-6">
        <div>
          <dt className="inline font-semibold text-fg">Bu ne? </dt>
          <dd className="inline text-fg-muted">{g.what}</dd>
        </div>
        <div>
          <dt className="inline font-semibold text-fg">Neden? </dt>
          <dd className="inline text-fg-muted">{g.why}</dd>
        </div>
      </dl>
      <details key={`${code}-${done}`} open={!done} className="group mt-2 border-t border-border">
        <summary className="flex min-h-hit cursor-pointer list-none items-center justify-between gap-3 font-semibold text-fg [&::-webkit-details-marker]:hidden">
          Nasıl yapılır?
          <ChevronDown aria-hidden className="size-5 shrink-0 text-fg-muted transition-transform group-open:rotate-180" />
        </summary>
        <ol className="flex list-decimal flex-col gap-1.5 ps-5 text-base leading-6 text-fg">
          {g.how.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        {sources.length ? (
          <>
            <p className="mt-3 font-semibold text-fg">Nereden bulurum?</p>
            <ul className="mt-1 flex list-disc flex-col gap-1.5 ps-5 text-base leading-6 text-fg">
              {sources.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </>
        ) : null}
      </details>
    </section>
  );
}
