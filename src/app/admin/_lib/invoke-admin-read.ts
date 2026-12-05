import 'server-only';
import { connection } from 'next/server';
import { ADMIN_API_PREFIX, readAdminEnvelope, type AdminApiResult } from './admin-api';

/**
 * Reads admin data for a Server Component by calling an existing `/api/admin/*` GET handler
 * in-process, instead of re-implementing it or making an HTTP round trip to ourselves.
 *
 * Why this keeps authorization intact:
 *  - The handler runs `requireAdmin` first, exactly as it does for an HTTP request.
 *  - `requireAdmin` resolves the caller with Clerk's `auth()`, which reads the *current page
 *    request* through `next/headers` (already authenticated by `clerkMiddleware` in the proxy). It
 *    never looks at the `Request` object built here, so that object cannot carry or forge identity.
 *  - The `Request` built here holds only the URL (path and query). It has no cookies, headers or
 *    body, and only GET handlers are invoked, so no mutation can run through this path.
 *
 * The result is the handler's own JSON envelope, so the console sees exactly what the API returns:
 * same validation, same field filtering, same error codes.
 */

/**
 * A GET route handler as exported by the `src/server/**\/*-routes.ts` wiring modules. Declared as a
 * method so handlers with specific params (`{ hostId: string }`) are accepted; the caller supplies
 * those params in `options.params`.
 */
export type AdminReadHandler = {
  handle(request: Request, context: { params: Promise<Record<string, string>> }): Promise<Response>;
}['handle'];

export type AdminReadOptions = {
  /** The API path the handler serves, e.g. `/api/admin/kyc`; must be an admin API path. */
  path: string;
  /** Query parameters; `undefined` and empty values are omitted. */
  query?: Record<string, string | number | undefined>;
  /** Dynamic route parameters, e.g. `{ applicationId }`. */
  params?: Record<string, string>;
};

/** Origin for the synthetic URL. Never contacted: the handler only parses its search params. */
const IN_PROCESS_ORIGIN = 'http://in-process.invalid';

export async function invokeAdminRead<T>(handler: AdminReadHandler, options: AdminReadOptions): Promise<AdminApiResult<T>> {
  if (!options.path.startsWith(ADMIN_API_PREFIX)) throw new Error(`invokeAdminRead only serves admin API paths, got ${options.path}`);

  // Admin data is per request and never prerendered. Without this, Next's runtime prerender (which
  // has the request's cookies) can reach the database, whose client draws random ids
  // (`crypto.randomUUID()`): a Cache Components error. Must run inside a request.
  await connection();

  const url = new URL(options.path, IN_PROCESS_ORIGIN);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }

  const response = await handler(new Request(url, { method: 'GET' }), { params: Promise.resolve({ ...options.params }) });
  return readAdminEnvelope<T>(response);
}
