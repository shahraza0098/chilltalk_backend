import Link from 'next/link';
import { formatCount } from '../../_lib/format';
import { hrefWith } from '../../_lib/query';
import { Icon } from '../icons';

/** Previous / next links for an `AdminPage` result, preserving the current filters. */
export function Pagination({
  basePath,
  query,
  page,
  totalPages,
  total,
  pageSize,
}: {
  basePath: string;
  query: Record<string, string>;
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
}) {
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const hasPrevious = page > 1;
  const hasNext = page < totalPages;
  const linkClass = 'inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-sm font-medium text-zinc-700 shadow-xs transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800';
  const disabledClass = 'inline-flex cursor-not-allowed items-center gap-1 rounded-lg border border-zinc-100 px-2.5 py-1.5 text-sm text-zinc-300 dark:border-zinc-800 dark:text-zinc-600';

  return (
    <nav aria-label="Pagination" className="flex flex-col items-center justify-between gap-3 border-t border-zinc-100 px-5 py-3 text-sm sm:flex-row dark:border-zinc-800">
      <p className="text-zinc-500 dark:text-zinc-400">
        {total === 0 ? 'No results' : (
          <>
            Showing <span className="font-medium text-zinc-900 dark:text-zinc-100">{formatCount(first)}–{formatCount(last)}</span> of{' '}
            <span className="font-medium text-zinc-900 dark:text-zinc-100">{formatCount(total)}</span>
          </>
        )}
      </p>
      <div className="flex items-center gap-2">
        {hasPrevious ? (
          <Link href={hrefWith(basePath, query, { page: page - 1 })} className={linkClass} rel="prev">
            <Icon name="chevronLeft" className="size-3.5" /> Previous
          </Link>
        ) : (
          <span className={disabledClass} aria-disabled="true">
            <Icon name="chevronLeft" className="size-3.5" /> Previous
          </span>
        )}
        <span className="px-1 text-zinc-500 tabular-nums dark:text-zinc-400">
          {totalPages === 0 ? '0 / 0' : `${page} / ${totalPages}`}
        </span>
        {hasNext ? (
          <Link href={hrefWith(basePath, query, { page: page + 1 })} className={linkClass} rel="next">
            Next <Icon name="chevronRight" className="size-3.5" />
          </Link>
        ) : (
          <span className={disabledClass} aria-disabled="true">
            Next <Icon name="chevronRight" className="size-3.5" />
          </span>
        )}
      </div>
    </nav>
  );
}
