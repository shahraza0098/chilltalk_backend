/**
 * Cross-site request forgery guard for admin mutations, applied in `src/proxy.ts`.
 *
 * The admin console runs in a browser and authenticates with Clerk's session cookie, which the
 * browser attaches to every request to this origin, including requests a hostile site triggers.
 * So every state-changing `/api/admin/*` request that relies on that ambient cookie (that is, one
 * without an `Authorization` header) must prove it was sent by a page on this origin:
 *
 *  1. `Sec-Fetch-Site`, when the browser sends it, must be `same-origin`.
 *  2. `Origin` must be present and its host must equal the host the request was sent to
 *     (`X-Forwarded-Host` when behind a proxy, else `Host`), or be listed in
 *     `ADMIN_ALLOWED_ORIGINS`. This is the same rule Next.js applies to Server Actions.
 *
 * Requests with an `Authorization` header (the mobile app's Clerk Bearer token, scripts) carry no
 * ambient credential: a cross-site page cannot set that header without a CORS preflight, which this
 * API never grants. They pass through to the usual `requireAdmin` checks unchanged.
 *
 * This guard only adds a rejection. It never grants access: `requireAdmin` still runs in every
 * handler.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type OriginRejection = 'CROSS_SITE_FETCH' | 'MISSING_ORIGIN' | 'INVALID_ORIGIN' | 'ORIGIN_MISMATCH';

export type OriginCheckResult = { ok: true } | { ok: false; reason: OriginRejection };

export type OriginCheckInput = {
  method: string;
  /** The request pathname as received (may be percent-encoded). */
  pathname: string;
  headers: Headers;
  /** Extra trusted origins (scheme://host[:port]), from `ADMIN_ALLOWED_ORIGINS`. */
  allowedOrigins?: readonly string[];
};

/**
 * True when `pathname` addresses the admin API. Matching is deliberately broad so encoding tricks
 * cannot dodge the guard: the path is percent-decoded, repeated slashes are collapsed and case is
 * ignored. A path that cannot be decoded is treated as an admin path (fail closed).
 */
export function isAdminApiPath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  const normalized = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase();
  return normalized === '/api/admin' || normalized.startsWith('/api/admin/');
}

/** Parses a comma-separated origin list, keeping only valid http(s) origins in canonical form. */
export function parseAllowedOrigins(value: string | undefined): string[] {
  if (!value) return [];
  const origins: string[] = [];
  for (const raw of value.split(',')) {
    const candidate = raw.trim();
    if (candidate === '') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:' || url.protocol === 'https:') origins.push(url.origin);
    } catch {
      // Ignore malformed entries rather than trusting them.
    }
  }
  return origins;
}

function firstHeaderValue(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  if (value === null) return null;
  const first = value.split(',')[0]?.trim().toLowerCase();
  return first ? first : null;
}

export function checkAdminMutationOrigin(input: OriginCheckInput): OriginCheckResult {
  if (SAFE_METHODS.has(input.method.toUpperCase())) return { ok: true };
  if (!isAdminApiPath(input.pathname)) return { ok: true };
  // Header-authenticated (Bearer) requests carry no ambient browser credential.
  if (input.headers.has('authorization')) return { ok: true };

  const fetchSite = input.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite.toLowerCase() !== 'same-origin') return { ok: false, reason: 'CROSS_SITE_FETCH' };

  const origin = input.headers.get('origin');
  if (origin === null || origin === '' || origin === 'null') return { ok: false, reason: 'MISSING_ORIGIN' };

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return { ok: false, reason: 'INVALID_ORIGIN' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, reason: 'INVALID_ORIGIN' };

  const targetHosts = [firstHeaderValue(input.headers, 'x-forwarded-host'), firstHeaderValue(input.headers, 'host')].filter(
    (host): host is string => host !== null,
  );
  if (targetHosts.includes(parsed.host.toLowerCase())) return { ok: true };
  if ((input.allowedOrigins ?? []).includes(parsed.origin)) return { ok: true };
  return { ok: false, reason: 'ORIGIN_MISMATCH' };
}
