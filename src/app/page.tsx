import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'ChillTalk',
  description: 'ChillTalk connects people for relaxed one-to-one audio and video conversations.',
};

/**
 * Public landing page of the backend's web origin. Static, no session reads and no sign-in links:
 * the mobile app talks to the JSON API, and the admin console is reached directly by administrators.
 */
export default function Home() {
  return (
    <div className="relative flex min-h-dvh flex-1 flex-col overflow-hidden bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[720px] -translate-x-1/2 rounded-full bg-linear-to-br from-indigo-400/25 via-violet-400/20 to-sky-300/10 blur-3xl dark:from-indigo-500/20 dark:via-violet-500/15 dark:to-sky-400/5"
      />
      <main className="relative mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center px-6 py-24 text-center">
        <span className="mb-6 flex size-14 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-500 to-violet-600 text-white shadow-lg shadow-indigo-500/20">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-7">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
          </svg>
        </span>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">ChillTalk</h1>
        <p className="mt-4 max-w-xl text-lg leading-8 text-zinc-600 dark:text-zinc-400">
          Relaxed one-to-one audio and video conversations with verified hosts.
        </p>
        <p className="mt-8 rounded-full border border-zinc-200 bg-white/70 px-4 py-1.5 text-sm text-zinc-600 backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400">
          Available on the ChillTalk mobile app
        </p>
      </main>
      <footer className="relative py-6 text-center text-xs text-zinc-500 dark:text-zinc-500">© ChillTalk</footer>
    </div>
  );
}
