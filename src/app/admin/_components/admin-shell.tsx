'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { NAV_GROUPS, isNavItemActive, isNavItemAvailable } from './nav';
import { SignOutButton } from './sign-out-button';
import { ToastProvider } from './toast';

type ShellAdmin = { name: string };

/**
 * Console chrome: a fixed sidebar on large screens, a slide-over drawer on small ones, and a top bar
 * with the signed-in administrator. Rendered only after the console gate has admitted the caller.
 */
export function AdminShell({ admin, environment, children }: { admin: ShellAdmin; environment: string; children: ReactNode }) {
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerPath, setDrawerPath] = useState(pathname);

  // Close the drawer after navigating (adjusting state during render, not in an effect).
  if (drawerPath !== pathname) {
    setDrawerPath(pathname);
    setDrawerOpen(false);
  }

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [drawerOpen]);

  return (
    <ToastProvider>
      <div className="min-h-dvh bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        <a href="#admin-main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:shadow">
          Skip to content
        </a>

        {/* Desktop sidebar */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-zinc-200 bg-white lg:flex lg:flex-col dark:border-zinc-800 dark:bg-zinc-900">
          <Sidebar pathname={pathname} environment={environment} />
        </aside>

        {/* Mobile drawer */}
        {drawerOpen ? (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            {/* Backdrop: a pointer target only; keyboard users close with Escape or the labelled button. */}
            <button type="button" tabIndex={-1} aria-hidden="true" className="absolute inset-0 bg-zinc-950/50 backdrop-blur-[2px]" onClick={() => setDrawerOpen(false)} />
            <aside id="admin-drawer" className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
              <Sidebar pathname={pathname} environment={environment} onNavigate={() => setDrawerOpen(false)} onClose={() => setDrawerOpen(false)} />
            </aside>
          </div>
        ) : null}

        <div className="lg:pl-64">
          <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-zinc-200 bg-white/85 px-4 backdrop-blur sm:px-6 dark:border-zinc-800 dark:bg-zinc-900/85">
            <button
              type="button"
              className="-ml-1 rounded-lg p-2 text-zinc-600 hover:bg-zinc-100 lg:hidden dark:text-zinc-300 dark:hover:bg-zinc-800"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation"
              aria-expanded={drawerOpen}
              aria-controls="admin-drawer"
            >
              <Icon name="menu" className="size-5" />
            </button>
            <span className="text-sm font-semibold lg:hidden">ChillTalk Admin</span>
            <div className="ml-auto flex items-center gap-2">
              {/* data-sensitive: personal data, blurred by screenshot tooling. */}
              <span data-sensitive className="hidden items-center gap-2 text-sm text-zinc-600 sm:flex dark:text-zinc-400">
                <span className="flex size-7 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                  {initials(admin.name)}
                </span>
                <span className="max-w-48 truncate">{admin.name}</span>
              </span>
              <SignOutButton />
            </div>
          </header>
          <main id="admin-main" className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {children}
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}

/**
 * `onNavigate` closes the mobile drawer on any link tap, including the page already open; `onClose`
 * adds the drawer's close button to the header row.
 */
function Sidebar({ pathname, environment, onNavigate, onClose }: { pathname: string; environment: string; onNavigate?: () => void; onClose?: () => void }) {
  return (
    <>
      <div className={`flex h-14 shrink-0 items-center gap-2.5 border-b border-zinc-200 dark:border-zinc-800 ${onClose ? 'pl-5 pr-2' : 'px-5'}`}>
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-linear-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
          <Icon name="shield" className="size-4" />
        </span>
        <span className="whitespace-nowrap text-sm font-semibold tracking-tight">ChillTalk Admin</span>
        {environment !== 'production' ? (
          <span
            title={`${environment} environment`}
            className="shrink-0 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
          >
            {environment === 'development' ? 'Dev' : environment}
          </span>
        ) : null}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label="Close navigation"
          >
            <Icon name="close" />
          </button>
        ) : null}
      </div>
      <nav aria-label="Admin" className="flex-1 overflow-y-auto px-3 py-4">
        {NAV_GROUPS.map((group, index) => (
          <div key={group.label ?? index} className={index > 0 ? 'mt-6' : ''}>
            {group.label ? <p className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">{group.label}</p> : null}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active = isNavItemActive(item, pathname);
                if (!isNavItemAvailable(item)) {
                  return (
                    <li key={item.href}>
                      <span
                        aria-disabled="true"
                        title="Arrives in a later phase"
                        className="flex cursor-not-allowed items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-zinc-400 dark:text-zinc-600"
                      >
                        <Icon name={item.icon} />
                        {item.label}
                        <span className="ml-auto rounded bg-zinc-100 px-1.5 py-px text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-500">Soon</span>
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={`flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition ${
                        active
                          ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                          : 'text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
                      }`}
                    >
                      <Icon name={item.icon} />
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <p className="border-t border-zinc-200 px-5 py-3 text-[11px] text-zinc-400 dark:border-zinc-800 dark:text-zinc-500">Every action is authorized server-side and audited.</p>
    </>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0][0]}${parts[parts.length - 1][0]}` : (parts[0]?.slice(0, 2) ?? '?');
  return letters.toUpperCase();
}
