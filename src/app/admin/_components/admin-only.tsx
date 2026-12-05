import { Suspense, type ReactNode } from 'react';
import { requireConsoleAdmin } from '../_lib/console-admin';

/**
 * Wraps a console page's own content in the admin gate.
 *
 * Next.js renders a page alongside its layouts, not after them, so the layout gate alone does not
 * stop a page's static parts (titles, descriptions) from being sent, hidden, to a signed-in
 * non-administrator. Every page therefore puts all of its content inside this component: nothing
 * console-specific is rendered until `requireConsoleAdmin` admits the caller, and the fallback must
 * be generic. The decision is shared with the layout gate (one database read per request).
 */
export function AdminOnly({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  return (
    <Suspense fallback={fallback}>
      <AdminGate>{children}</AdminGate>
    </Suspense>
  );
}

async function AdminGate({ children }: { children: ReactNode }) {
  await requireConsoleAdmin();
  return <>{children}</>;
}
