import type { ReactNode } from 'react';
import { Icon } from '../icons';

/** Building blocks for review pages: notes about what a decision does, checklists and progress. */

type CalloutTone = 'info' | 'warning' | 'danger';

const CALLOUT: Record<CalloutTone, string> = {
  info: 'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900/50 dark:bg-sky-950/30 dark:text-sky-100',
  warning: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100',
  danger: 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-100',
};

export function Callout({ tone = 'info', title, children }: { tone?: CalloutTone; title: string; children?: ReactNode }) {
  return (
    <div role={tone === 'info' ? 'note' : 'status'} className={`flex gap-3 rounded-xl border p-4 text-sm ${CALLOUT[tone]}`}>
      <Icon name={tone === 'info' ? 'shield' : 'alert'} className="mt-0.5 size-4 shrink-0 opacity-70" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {children ? <div className="mt-1 opacity-90">{children}</div> : null}
      </div>
    </div>
  );
}

export type CheckItem = { label: string; ok: boolean; detail?: ReactNode };

/** Conditions as reported by the server, each marked met or not met. */
export function CheckList({ items }: { items: CheckItem[] }) {
  return (
    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
      {items.map((item) => (
        <li key={item.label} className="flex items-start gap-3 px-5 py-3 text-sm">
          <span
            className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full ${
              item.ok ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300'
            }`}
          >
            <Icon name={item.ok ? 'check' : 'close'} className="size-3" />
            <span className="sr-only">{item.ok ? 'Met' : 'Not met'}</span>
          </span>
          <div className="min-w-0">
            <p className="text-zinc-900 dark:text-zinc-100">{item.label}</p>
            {item.detail ? <p className="mt-0.5 text-zinc-500 dark:text-zinc-400">{item.detail}</p> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} className="h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
      <div className={`h-full rounded-full ${value >= 100 ? 'bg-emerald-500' : 'bg-indigo-500'}`} style={{ width: `${value}%` }} />
    </div>
  );
}

/** The action area of a review page; explains why no action is offered when none is. */
export function DecisionPanel({ title = 'Decision', description, children, unavailable }: { title?: string; description?: ReactNode; children?: ReactNode; unavailable?: string | null }) {
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h2>
      {description ? <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{description}</p> : null}
      {unavailable ? <p className="mt-3 rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-600 dark:bg-zinc-950/60 dark:text-zinc-400">{unavailable}</p> : null}
      {children ? <div className="mt-4 flex flex-wrap gap-2">{children}</div> : null}
    </section>
  );
}
