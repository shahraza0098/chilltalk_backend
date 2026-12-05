import { ApiError } from '@/lib/api/response';
import { requireAdmin, type AdminAccessDeps } from './admin-access';

/**
 * Access decision for the admin console pages. It is `requireAdmin`, unchanged, mapped to what a
 * page should do: render for an active administrator, send a signed-out visitor to sign-in, and
 * answer "not found" to everyone else so ordinary users cannot tell the console exists.
 */

/** The administrator as the console shell shows them: nothing beyond an id and a display name. */
export type ConsoleAdmin = { id: string; name: string };

export type ConsoleAccess = { kind: 'admin'; admin: ConsoleAdmin } | { kind: 'signed-out' } | { kind: 'forbidden' };

export async function resolveConsoleAccess(deps: AdminAccessDeps): Promise<ConsoleAccess> {
  try {
    const user = await requireAdmin(deps);
    return { kind: 'admin', admin: { id: user.id, name: user.name } };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return { kind: 'signed-out' };
    if (error instanceof ApiError && error.status === 403) return { kind: 'forbidden' };
    // Database failures and Next.js control-flow signals propagate unchanged: never fail open.
    throw error;
  }
}
