'use client';

import { Icon } from '../_components/icons';

/**
 * Unexpected failures inside a console page. API errors are shown in place by each page; this only
 * catches what escaped (bugs, infrastructure failures). No error detail is shown: server errors
 * reach the client redacted, and the digest is enough to find the server log entry.
 */
export default function ConsoleError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = typeof error === 'object' && error !== null && 'digest' in error && typeof error.digest === 'string' ? error.digest : null;
  return (
    <div role="alert" className="mx-auto mt-12 max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      <span className="mx-auto mb-4 flex size-10 items-center justify-center rounded-full bg-red-50 text-red-500 dark:bg-red-500/10">
        <Icon name="alert" className="size-5" />
      </span>
      <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">This page could not be loaded</h1>
      <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">Something went wrong on our side. Nothing was changed.</p>
      {digest ? <p className="mt-3 font-mono text-xs text-zinc-400">Reference: {digest}</p> : null}
      <button
        type="button"
        onClick={() => retry()}
        className="mt-6 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-500"
      >
        <Icon name="refresh" /> Try again
      </button>
    </div>
  );
}
