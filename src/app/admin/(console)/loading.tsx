import { Skeleton, TableSkeleton } from '../_components/ui/states';

/** Shown inside the console shell while a page's server work is in progress. */
export default function ConsoleLoading() {
  return (
    <div>
      <Skeleton className="mb-2 h-7 w-48" />
      <Skeleton className="mb-8 h-4 w-80 max-w-full" />
      <div className="rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <TableSkeleton />
      </div>
    </div>
  );
}
