import type { ReactNode } from 'react';
import { EmptyState } from './states';

export type Column<Row> = {
  key: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  align?: 'left' | 'right';
  /** Hide below this breakpoint to keep small screens readable. */
  hideBelow?: 'sm' | 'md' | 'lg';
  className?: string;
};

const HIDE: Record<NonNullable<Column<unknown>['hideBelow']>, string> = {
  sm: 'hidden sm:table-cell',
  md: 'hidden md:table-cell',
  lg: 'hidden lg:table-cell',
};

/** A dense, horizontally scrollable table for server-rendered lists. */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  empty,
}: {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** Accessible description of the table (visually hidden). */
  caption: string;
  empty?: { title: string; description?: ReactNode };
}) {
  if (rows.length === 0) return <EmptyState title={empty?.title ?? 'Nothing here yet'} description={empty?.description} />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-zinc-200 text-xs font-medium uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={`whitespace-nowrap px-5 py-2.5 font-medium ${column.align === 'right' ? 'text-right' : ''} ${column.hideBelow ? HIDE[column.hideBelow] : ''}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rows.map((row) => (
            <tr key={rowKey(row)} className="transition-colors hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40">
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`px-5 py-3 align-middle text-zinc-700 dark:text-zinc-300 ${column.align === 'right' ? 'text-right tabular-nums' : ''} ${column.hideBelow ? HIDE[column.hideBelow] : ''} ${column.className ?? ''}`}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
