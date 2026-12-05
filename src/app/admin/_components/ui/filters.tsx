import Form from 'next/form';
import Link from 'next/link';
import { hrefWith } from '../../_lib/query';
import { Icon } from '../icons';

export type FilterOption = { value: string | null; label: string };

/** Segmented status filter as links; the active option is marked with `aria-current`. */
export function FilterTabs({
  basePath,
  query,
  param,
  options,
  label,
}: {
  basePath: string;
  query: Record<string, string>;
  param: string;
  options: FilterOption[];
  label: string;
}) {
  const current = query[param] ?? null;
  return (
    <nav aria-label={label} className="-mx-1 overflow-x-auto px-1">
      <ul className="inline-flex gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800/70">
        {options.map((option) => {
          const active = option.value === current;
          return (
            <li key={option.value ?? 'default'}>
              <Link
                href={hrefWith(basePath, query, { [param]: option.value })}
                aria-current={active ? 'true' : undefined}
                className={`block whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  active
                    ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-50'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                {option.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * Search box that submits as a GET navigation (client-side via `next/form`), keeping the other
 * filters and resetting to page 1.
 */
export function SearchForm({
  basePath,
  query,
  param = 'q',
  placeholder,
  label,
}: {
  basePath: string;
  query: Record<string, string>;
  param?: string;
  placeholder: string;
  label: string;
}) {
  const preserved = Object.entries(query).filter(([key]) => key !== param && key !== 'page');
  return (
    <Form action={basePath} role="search" className="relative w-full sm:w-72">
      {preserved.map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <label htmlFor={`search-${param}`} className="sr-only">
        {label}
      </label>
      <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" />
      <input
        id={`search-${param}`}
        type="search"
        name={param}
        defaultValue={query[param] ?? ''}
        placeholder={placeholder}
        maxLength={100}
        className="w-full rounded-lg border border-zinc-200 bg-white py-2 pl-9 pr-3 text-sm shadow-xs outline-none transition placeholder:text-zinc-400 focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 dark:border-zinc-700 dark:bg-zinc-900 dark:focus:border-indigo-500"
      />
    </Form>
  );
}

/** A link that clears every filter. */
export function ClearFilters({ basePath }: { basePath: string }) {
  return (
    <Link href={basePath} className="text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
      Clear filters
    </Link>
  );
}
