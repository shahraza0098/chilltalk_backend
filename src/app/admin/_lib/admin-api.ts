/**
 * Shapes shared by console reads (server) and mutations (browser). Every admin API answers with the
 * envelope from `src/lib/api/response.ts`: `{ data }` or `{ error: { code, message, details? } }`.
 */

export type AdminApiError = {
  /** HTTP status; 0 when the request never reached the server. */
  status: number;
  code: string;
  message: string;
  details?: unknown;
};

export type AdminApiResult<T> = { ok: true; data: T } | { ok: false; error: AdminApiError };

/** A page of results, as every admin list endpoint returns it. */
export type AdminPage<T> = { items: T[]; page: number; pageSize: number; total: number; totalPages: number };

export const ADMIN_API_PREFIX = '/api/admin/';

/** Converts an API response into a result without throwing. */
export async function readAdminEnvelope<T>(response: Response): Promise<AdminApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: reported below as an unexpected response.
  }
  if (response.ok && typeof body === 'object' && body !== null && 'data' in body) {
    return { ok: true, data: (body as { data: T }).data };
  }
  const error = typeof body === 'object' && body !== null && 'error' in body ? (body as { error: Partial<AdminApiError> }).error : undefined;
  return {
    ok: false,
    error: {
      status: response.status,
      code: typeof error?.code === 'string' ? error.code : 'UNEXPECTED_RESPONSE',
      message: typeof error?.message === 'string' ? error.message : 'The server returned an unexpected response.',
      ...(error?.details === undefined ? {} : { details: error.details }),
    },
  };
}
