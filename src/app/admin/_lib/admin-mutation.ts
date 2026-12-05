import { ADMIN_API_PREFIX, readAdminEnvelope, type AdminApiResult } from './admin-api';

/**
 * Browser-side admin writes. Every console action goes to an existing `/api/admin/*` route, so the
 * route's own checks apply unchanged (`requireAdmin`, role re-check under lock, self-review rules,
 * `expectedVersion`, idempotency, audit). Requests are same-origin and cookie-authenticated, so the
 * browser sends `Origin` and `Sec-Fetch-Site`, which the proxy's origin guard verifies.
 */

export type AdminMutationMethod = 'POST' | 'PATCH';

export async function adminMutation<T>(path: string, options: { method?: AdminMutationMethod; body?: unknown } = {}): Promise<AdminApiResult<T>> {
  if (!path.startsWith(ADMIN_API_PREFIX)) throw new Error(`adminMutation only calls admin API paths, got ${path}`);
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(options.body ?? {}),
    });
  } catch {
    return { ok: false, error: { status: 0, code: 'NETWORK_ERROR', message: 'Could not reach the server. Check your connection and try again.' } };
  }
  return readAdminEnvelope<T>(response);
}

/** A fresh key for endpoints that deduplicate retries (refunds). Create one per dialog, not per click. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
