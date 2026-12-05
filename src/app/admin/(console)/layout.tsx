import { Suspense } from 'react';
import { AdminShell } from '../_components/admin-shell';
import { requireConsoleAdmin } from '../_lib/console-admin';

/**
 * The console gate. Nothing admin-specific (not even the navigation) is rendered until
 * `requireConsoleAdmin` (that is, `requireAdmin`) admits the caller; until then the visitor sees a
 * neutral loading state. Signed-out visitors are redirected to sign-in; everyone else who is not an
 * active administrator gets the ordinary 404 page.
 *
 * This gate is not the only check: every page reads data through the admin API handlers, which run
 * `requireAdmin` again on every request, so a layout preserved across client navigations never
 * serves data to someone whose access was revoked.
 */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<ConsoleBootScreen />}>
      <ConsoleGate>{children}</ConsoleGate>
    </Suspense>
  );
}

async function ConsoleGate({ children }: { children: React.ReactNode }) {
  const admin = await requireConsoleAdmin();
  return (
    <AdminShell admin={{ name: admin.name }} environment={process.env.NODE_ENV ?? 'development'}>
      {children}
    </AdminShell>
  );
}

function ConsoleBootScreen() {
  return (
    <div role="status" aria-label="Loading" className="flex min-h-dvh items-center justify-center bg-zinc-50 dark:bg-zinc-950">
      <span className="size-6 animate-spin rounded-full border-2 border-zinc-300 border-t-zinc-600 dark:border-zinc-700 dark:border-t-zinc-300" />
    </div>
  );
}
