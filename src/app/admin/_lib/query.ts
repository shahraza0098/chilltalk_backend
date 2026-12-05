/**
 * URL state for console lists. Filters and pages live in the query string, so views can be shared,
 * reloaded and navigated with the back button. Values are passed to the API unchanged; the API's own
 * zod schema is the validator, and its 422 is shown if a hand-edited URL is invalid.
 */

export type SearchParamsRecord = Record<string, string | string[] | undefined>;

/** The first value of a query parameter, trimmed; `undefined` when absent or blank. */
export function firstParam(params: SearchParamsRecord, key: string): string | undefined {
  const raw = params[key];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value ? value : undefined;
}

/** Picks the given keys from the page's search params, dropping blanks. */
export function pickParams(params: SearchParamsRecord, keys: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const key of keys) {
    const value = firstParam(params, key);
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}

/**
 * `basePath` with `current` query values updated by `changes` (`null` removes a key). Changing any
 * filter resets `page`, so a narrower filter never lands on an empty page.
 */
export function hrefWith(basePath: string, current: Record<string, string>, changes: Record<string, string | number | null>): string {
  const next = new URLSearchParams(current);
  const changesPage = Object.prototype.hasOwnProperty.call(changes, 'page');
  if (!changesPage) next.delete('page');
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === '') next.delete(key);
    else next.set(key, String(value));
  }
  if (next.get('page') === '1') next.delete('page');
  const query = next.toString();
  return query ? `${basePath}?${query}` : basePath;
}
