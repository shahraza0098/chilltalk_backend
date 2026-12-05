import { SignIn } from '@clerk/nextjs';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ADMIN_SIGN_IN_PATH, safeAdminReturnPath } from '@/server/admin/console-paths';
import { Icon } from '../../../_components/icons';
import { firstParam, type SearchParamsRecord } from '../../../_lib/query';

export const metadata: Metadata = { title: 'Sign in' };

/**
 * Administrator sign-in. Uses the app's existing Clerk instance; signing in grants nothing by itself:
 * the console admits only users whose database role is ADMIN. There is no sign-up link here.
 * `src/proxy.ts` never redirects this path, so it cannot loop.
 */
export default function AdminSignInPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-zinc-50 px-4 py-12 dark:bg-zinc-950">
      <div className="mb-8 flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-linear-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
          <Icon name="shield" className="size-5" />
        </span>
        <div>
          <p className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">ChillTalk Admin</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Restricted to authorized administrators</p>
        </div>
      </div>
      <Suspense fallback={<div className="h-[420px] w-full max-w-[400px] animate-pulse rounded-2xl bg-zinc-200/60 dark:bg-zinc-800/60" />}>
        <AdminSignIn searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function AdminSignIn({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  // Only console paths on this origin are accepted as a return target (no open redirect).
  const returnTo = safeAdminReturnPath(firstParam(await searchParams, 'redirect_url'));
  return (
    <SignIn
      routing="path"
      path={ADMIN_SIGN_IN_PATH}
      forceRedirectUrl={returnTo}
      appearance={{ elements: { footerAction: { display: 'none' } } }}
    />
  );
}
