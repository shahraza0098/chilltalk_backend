/**
 * Paths of the admin console (`src/app/admin`). Pure functions shared by `src/proxy.ts`, the console
 * gate and the sign-in page.
 *
 * The proxy uses these only to send signed-out visitors to the sign-in page. They are a convenience,
 * not the access control: the console layout and every admin API handler run `requireAdmin`.
 */

export const ADMIN_HOME_PATH = '/admin';
export const ADMIN_SIGN_IN_PATH = '/admin/sign-in';

const RETURN_PATH_MAX_LENGTH = 512;

/** The sign-in page and its sub-steps (Clerk's path routing), which must never redirect to sign-in. */
export function isAdminSignInPath(pathname: string): boolean {
  return pathname === ADMIN_SIGN_IN_PATH || pathname.startsWith(`${ADMIN_SIGN_IN_PATH}/`);
}

/** Console pages that need a signed-in user: everything under `/admin` except sign-in. */
export function isAdminConsolePath(pathname: string): boolean {
  const underAdmin = pathname === ADMIN_HOME_PATH || pathname.startsWith(`${ADMIN_HOME_PATH}/`);
  return underAdmin && !isAdminSignInPath(pathname);
}

/**
 * Where to go after signing in: a console path on this origin, else the console home. Rejects
 * absolute and protocol-relative URLs, backslash tricks, control characters, the sign-in page
 * itself (no loops) and anything outside `/admin`, so the parameter cannot be used as an open
 * redirect.
 */
export function safeAdminReturnPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > RETURN_PATH_MAX_LENGTH) return ADMIN_HOME_PATH;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return ADMIN_HOME_PATH;
  if (/[\u0000-\u001f\u007f]/.test(value)) return ADMIN_HOME_PATH;

  const base = 'http://console.invalid';
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return ADMIN_HOME_PATH;
  }
  if (url.origin !== base || !isAdminConsolePath(url.pathname)) return ADMIN_HOME_PATH;
  return `${url.pathname}${url.search}`;
}

/** The sign-in page URL (path and query) that returns to `returnPath` afterwards. */
export function adminSignInPath(returnPath?: string): string {
  const target = safeAdminReturnPath(returnPath);
  if (target === ADMIN_HOME_PATH) return ADMIN_SIGN_IN_PATH;
  return `${ADMIN_SIGN_IN_PATH}?${new URLSearchParams({ redirect_url: target }).toString()}`;
}
