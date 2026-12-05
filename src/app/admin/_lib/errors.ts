import type { AdminApiError } from './admin-api';
import { formatCount, formatPaise } from './format';

/**
 * Turns an API error into copy for the console. The server's own message is kept where it explains
 * the specific problem; a few codes get a clearer headline and a next step.
 */

export type ErrorPresentation = { title: string; message: string; retryable: boolean };

export function presentAdminError(error: AdminApiError): ErrorPresentation {
  const code = error.code;
  if (code === 'UNAUTHENTICATED') return { title: 'Your session has ended', message: 'Sign in again to continue.', retryable: false };
  if (code === 'ADMIN_REQUIRED') return { title: 'Administrator access required', message: 'Your account no longer has administrator access.', retryable: false };
  if (code === 'ORIGIN_REJECTED') return { title: 'Request blocked', message: 'This action must be made from the admin console itself. Reload the page and try again.', retryable: false };
  if (code === 'NETWORK_ERROR') return { title: 'Connection problem', message: error.message, retryable: true };
  if (code === 'RATE_LIMITED') return { title: 'Too many requests', message: 'Wait a moment, then try again.', retryable: true };
  if (code === 'VALIDATION_FAILED') return { title: 'Check the details', message: validationSummary(error) ?? error.message, retryable: false };
  if (code === 'PAYMENTS_DISABLED') return { title: 'Payments are not available', message: error.message, retryable: false };
  if (code === 'REFUND_NOT_ALLOWED') return { title: 'Refund not allowed', message: withRefundable(error), retryable: false };
  if (code.endsWith('_CONFLICT')) {
    return { title: 'This record changed', message: `${error.message} Reload to see the latest version before deciding again.`, retryable: false };
  }
  if (code.endsWith('_NOT_FOUND')) return { title: 'Not found', message: error.message, retryable: false };
  if (error.status >= 500 || error.status === 0) return { title: 'Something went wrong', message: error.message, retryable: true };
  return { title: 'Request not completed', message: error.message, retryable: false };
}

/** The first field and form messages from a zod `flattenError` payload, when present. */
function validationSummary(error: AdminApiError): string | null {
  const details = error.details as { formErrors?: unknown; fieldErrors?: Record<string, unknown> } | undefined;
  if (!details || typeof details !== 'object') return null;
  const messages: string[] = [];
  if (Array.isArray(details.formErrors)) messages.push(...details.formErrors.filter((m): m is string => typeof m === 'string'));
  for (const [field, list] of Object.entries(details.fieldErrors ?? {})) {
    if (Array.isArray(list) && typeof list[0] === 'string') messages.push(`${field}: ${list[0]}`);
  }
  return messages.length > 0 ? messages.slice(0, 3).join(' · ') : null;
}

/** The server's refund refusal, plus the maximum it reports as refundable now (never computed here). */
function withRefundable(error: AdminApiError): string {
  const details = error.details as { maxRefundablePaise?: unknown; unspentCoins?: unknown } | undefined;
  if (typeof details?.maxRefundablePaise !== 'number') return error.message;
  const coins = typeof details.unspentCoins === 'number' ? ` (${formatCount(details.unspentCoins)} unspent paid coins)` : '';
  return `${error.message} Refundable now: ${formatPaise(details.maxRefundablePaise)}${coins}.`;
}
