import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AdminApiError } from '../../_lib/admin-api';
import { presentAdminError } from '../../_lib/errors';
import { Icon } from '../icons';

export function EmptyState({ title, description, action }: { title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <span className="mb-3 flex size-10 items-center justify-center rounded-full bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500">
        <Icon name="inbox" className="size-5" />
      </span>
      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-sm text-zinc-500 dark:text-zinc-400">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** An API error rendered in place of the content that failed to load. */
export function ErrorState({ error, retryHref, compact = false }: { error: AdminApiError; retryHref?: string; compact?: boolean }) {
  const view = presentAdminError(error);
  return (
    <div role="alert" className={`flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 text-red-900 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-100 ${compact ? 'p-3' : 'p-4'}`}>
      <Icon name="alert" className="mt-0.5 size-4 shrink-0 text-red-500" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">{view.title}</p>
        <p className="mt-0.5 text-red-800/90 dark:text-red-200/80">{view.message}</p>
        {error.code === 'UNAUTHENTICATED' ? (
          <Link href="/admin/sign-in" className="mt-2 inline-block font-medium underline underline-offset-2">
            Sign in
          </Link>
        ) : view.retryable && retryHref ? (
          <Link href={retryHref} className="mt-2 inline-block font-medium underline underline-offset-2">
            Try again
          </Link>
        ) : null}
      </div>
      {!compact ? <code className="hidden shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-[11px] text-red-700 sm:block dark:bg-red-900/40 dark:text-red-300">{error.code}</code> : null}
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-md bg-zinc-200/70 dark:bg-zinc-800 ${className}`} />;
}

export function TableSkeleton({ rows = 6, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div role="status" aria-label="Loading" className="divide-y divide-zinc-100 dark:divide-zinc-800">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-4 px-5 py-3.5">
          {Array.from({ length: columns }, (_, col) => (
            <Skeleton key={col} className={`h-4 ${col === 0 ? 'w-40' : 'flex-1'}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Placeholder for a list page's filter bar and table while it loads. */
export function ListPanelSkeleton() {
  return (
    <div className="rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      <div className="border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <Skeleton className="h-9 w-80 max-w-full rounded-xl" />
      </div>
      <TableSkeleton />
    </div>
  );
}

/** Placeholder for a detail page's two-column layout while it loads. */
export function DetailSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        {[0, 1].map((i) => (
          <div key={i} className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="mt-4 h-4 w-full" />
            <Skeleton className="mt-3 h-4 w-5/6" />
            <Skeleton className="mt-3 h-4 w-2/3" />
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-4 h-9 w-full" />
      </div>
    </div>
  );
}

/** A page title placeholder with no text, safe to send before the admin gate has run. */
export function PageHeaderSkeleton() {
  return (
    <div className="mb-6" aria-hidden="true">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="mt-2 h-4 w-80 max-w-full" />
    </div>
  );
}
