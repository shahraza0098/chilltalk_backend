import 'server-only';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { cache } from 'react';
import { requireClerkSession } from '@/lib/auth';
import type { AdminAccessDeps } from '@/server/admin/admin-access';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { resolveConsoleAccess, type ConsoleAdmin } from '@/server/admin/console-access';
import { adminSignInPath } from '@/server/admin/console-paths';
import { prismaUserStore } from '@/server/users/user-store';

/** The same production dependencies the `/api/admin/*` handlers use for `requireAdmin`. */
const deps: AdminAccessDeps = { store: prismaUserStore, audit: prismaAdminAuditStore, requireSession: requireClerkSession };

/**
 * One access decision per request, shared by the layout gate and every page gate (React `cache` is
 * scoped to a single server request), so `requireAdmin` reads the database once per request.
 */
const consoleAccess = cache(async () => {
  // Request-time only: keeps the database lookup out of any prerender (see invokeAdminRead).
  await connection();
  return resolveConsoleAccess(deps);
});

/**
 * Gate for console pages and layouts. Runs `requireAdmin` against the current request's Clerk
 * session: a signed-out visitor is sent to sign-in, and anyone who is not an active administrator
 * gets the ordinary 404 page, identical to any unknown URL.
 *
 * Call it inside a `<Suspense>` boundary: it reads the request, which Cache Components does not
 * allow in the static shell.
 */
export async function requireConsoleAdmin(returnPath?: string): Promise<ConsoleAdmin> {
  const access = await consoleAccess();
  if (access.kind === 'signed-out') redirect(adminSignInPath(returnPath));
  if (access.kind === 'forbidden') notFound();
  return access.admin;
}
