import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatDateTime, formatRelative } from '../../_lib/format';

/** A headline number with an optional link to the list behind it. */
export function StatTile({ label, value, hint, href, tone = 'neutral' }: { label: string; value: ReactNode; hint?: ReactNode; href?: string; tone?: 'neutral' | 'attention' }) {
  const body = (
    <>
      <p className="text-sm text-zinc-500 dark:text-zinc-400">{label}</p>
      <p className={`mt-2 text-3xl font-semibold tracking-tight tabular-nums ${tone === 'attention' ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-900 dark:text-zinc-50'}`}>{value}</p>
      {hint ? <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{hint}</p> : null}
    </>
  );
  const className = 'block rounded-2xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900';
  return href ? (
    <Link href={href} className={`${className} transition hover:border-zinc-300 hover:shadow-sm dark:hover:border-zinc-700`}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** Label / value pairs for detail pages. */
export function KeyValueList({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-zinc-100 dark:divide-zinc-800">
      {items.map((item) => (
        <div key={item.label} className="grid grid-cols-1 gap-1 px-5 py-3 sm:grid-cols-3 sm:gap-4">
          <dt className="text-sm text-zinc-500 dark:text-zinc-400">{item.label}</dt>
          <dd className="text-sm text-zinc-900 sm:col-span-2 dark:text-zinc-100">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type ActivityItem = {
  id: string;
  at: string;
  /** Who acted: an administrator's name, "System", or a provisioning operator. */
  actor: string;
  action: string;
  detail?: ReactNode;
};

/** Audit history for a record, newest first. */
export function ActivityTimeline({ items, emptyLabel = 'No recorded activity.' }: { items: ActivityItem[]; emptyLabel?: string }) {
  if (items.length === 0) return <p className="px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">{emptyLabel}</p>;
  return (
    <ol className="px-5 py-4">
      {items.map((item, index) => (
        <li key={item.id} className="relative flex gap-3 pb-5 last:pb-0">
          {index < items.length - 1 ? <span aria-hidden="true" className="absolute left-[5px] top-4 h-full w-px bg-zinc-200 dark:bg-zinc-800" /> : null}
          <span aria-hidden="true" className="relative mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-white bg-indigo-500 ring-1 ring-zinc-200 dark:border-zinc-900 dark:ring-zinc-700" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="text-zinc-900 dark:text-zinc-100">
              <span className="font-medium">{item.action}</span>
              <span className="text-zinc-500 dark:text-zinc-400"> by {item.actor}</span>
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              <time dateTime={item.at} title={formatDateTime(item.at)}>
                {formatRelative(item.at)}
              </time>
            </p>
            {item.detail ? <div className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-300">{item.detail}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
