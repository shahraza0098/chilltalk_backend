import type { z } from 'zod';

/**
 * Turning form text into API input, and the API's own validation errors back into field messages.
 * No amounts are computed here: numbers are passed through exactly as typed (or rejected), and the
 * server's zod schema decides whether they are acceptable.
 */

/** A number field: blank → undefined (the field is omitted or "required"), anything else → Number (NaN when not numeric). */
export function numberInput(raw: string): number | undefined {
  const value = raw.trim();
  if (value === '') return undefined;
  // Number('1e3') and Number('0x10') are numbers; a whole-number field only accepts plain digits.
  return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
}

/** `<input type="datetime-local">` value in the browser's time zone for an ISO instant; '' for none. */
export function toDateTimeLocal(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** An ISO instant (UTC) for a `datetime-local` value read in the browser's time zone; null for blank, undefined when invalid. */
export function fromDateTimeLocal(value: string): string | null | undefined {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export type FieldErrors = Partial<Record<string, string>>;

/** The first message for each top-level field, worded for the console. */
export function fieldErrorsFrom(error: z.ZodError): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    const field = typeof issue.path[0] === 'string' ? issue.path[0] : '_form';
    if (errors[field] === undefined) errors[field] = issueMessage(issue);
  }
  return errors;
}

function issueMessage(issue: z.core.$ZodIssue): string {
  if (issue.code === 'too_small' && issue.origin === 'number') return `Must be at least ${formatLimit(issue.minimum)}.`;
  if (issue.code === 'too_big' && issue.origin === 'number') return `Must be at most ${formatLimit(issue.maximum)}.`;
  if (issue.code === 'too_small' && issue.origin === 'string') return 'Required.';
  if (issue.code === 'too_big' && issue.origin === 'string') return `Keep it under ${formatLimit(issue.maximum)} characters.`;
  if (issue.code === 'invalid_type') {
    // zod omits the input from issues; its message says what was received.
    if (/received undefined/.test(issue.message)) return 'Required.';
    if (issue.expected === 'int' || issue.expected === 'number') return 'Enter a whole number.';
  }
  if (issue.code === 'invalid_format') return 'Enter a valid date and time.';
  return issue.message;
}

function formatLimit(value: number | bigint): string {
  return new Intl.NumberFormat('en-IN').format(value);
}
