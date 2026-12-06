import 'server-only';
import { startOfIstDay } from '@/server/earnings/earnings';
import type { FilterOption } from '../_components/ui/filters';
import { formatDate } from './format';

/**
 * Date ranges and wording for the earnings pages. Day boundaries use the backend's own convention
 * (`startOfIstDay`: India Standard Time midnight), so "today" and "last 7 days" here are exactly
 * what the host app shows. Nothing here adds up money: every total comes from the earnings API.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const RANGE_FILTERS: FilterOption[] = [
  { value: null, label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

export type EarningsRange = { from?: string; to?: string; label: string; invalid?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const istMidnight = (day: string) => new Date(`${day}T00:00:00+05:30`);

/**
 * The API range (`from` inclusive, `to` exclusive, ISO instants) for a preset, or for custom IST
 * days (`fromDay` / `toDay`, both inclusive). An invalid custom range is reported, not guessed.
 */
export function earningsRange(input: { range?: string; fromDay?: string; toDay?: string }, now: Date = new Date()): EarningsRange {
  if (input.fromDay !== undefined || input.toDay !== undefined) {
    if ((input.fromDay !== undefined && !DAY.test(input.fromDay)) || (input.toDay !== undefined && !DAY.test(input.toDay))) {
      return { label: 'Custom range', invalid: 'Dates must be in the form YYYY-MM-DD.' };
    }
    const from = input.fromDay === undefined ? undefined : istMidnight(input.fromDay);
    const to = input.toDay === undefined ? undefined : new Date(istMidnight(input.toDay).getTime() + DAY_MS);
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) return { label: 'Custom range', invalid: 'Not a real date.' };
    if (from && to && from >= to) return { label: 'Custom range', invalid: '"To" must not be before "From".' };
    const label = `${from ? formatDate(from) : 'Start'} – ${to ? formatDate(new Date(to.getTime() - DAY_MS)) : 'today'} (IST)`;
    return { from: from?.toISOString(), to: to?.toISOString(), label };
  }
  const today = startOfIstDay(now);
  switch (input.range) {
    case 'today':
      return { from: today.toISOString(), label: 'Today (IST)' };
    case '7d':
      return { from: new Date(today.getTime() - 6 * DAY_MS).toISOString(), label: 'Last 7 days (IST)' };
    case '30d':
      return { from: new Date(today.getTime() - 29 * DAY_MS).toISOString(), label: 'Last 30 days (IST)' };
    default:
      return { label: 'All time' };
  }
}

const ISSUES: Record<string, { label: string; meaning: string }> = {
  EARNING_MISSING: { label: 'Earning missing', meaning: 'A settled paid call has charges but no earning row.' },
  EARNING_ON_FREE_CALL: { label: 'Earning on a free call', meaning: 'An earning exists for a call that was not billed as paid.' },
  EARNING_HOST_MISMATCH: { label: 'Wrong host', meaning: 'The earning belongs to a different host than the call.' },
  EARNING_CHARGES_MISMATCH: { label: 'Earning ≠ charges', meaning: "The earning's gross or host share differs from the sum of the call's per-interval charges." },
  EARNING_SPLIT_INVALID: { label: 'Invalid split', meaning: 'Commission is not gross minus host share, or an amount is negative.' },
  EARNING_CALL_MISMATCH: { label: 'Earning ≠ call totals', meaning: 'The totals stored on the call differ from its earning.' },
  LEDGER_MISMATCH: { label: 'Ledger ≠ charges', meaning: "The host share posted to the ledger for the call differs from the call's charges." },
};

export function issueLabel(kind: string): string {
  return ISSUES[kind]?.label ?? kind;
}

export function issueMeaning(kind: string): string | null {
  return ISSUES[kind]?.meaning ?? null;
}

export const ISSUE_KINDS = Object.keys(ISSUES);
