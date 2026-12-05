import { formatDateTime } from './format';

/** The sale window as text; whether a package is on sale now is decided by the server, not here. */
export function saleWindowLabel(from: string | null, until: string | null): string {
  if (from === null && until === null) return 'No time limit';
  if (from !== null && until !== null) return `${formatDateTime(from)} – ${formatDateTime(until)}`;
  return from !== null ? `From ${formatDateTime(from)}` : `Until ${formatDateTime(until)}`;
}
