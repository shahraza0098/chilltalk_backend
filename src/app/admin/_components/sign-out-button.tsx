'use client';

import { useClerk } from '@clerk/nextjs';
import { useState } from 'react';
import { ADMIN_SIGN_IN_PATH } from '@/server/admin/console-paths';
import { Icon } from './icons';

export function SignOutButton({ className = '' }: { className?: string }) {
  const { signOut } = useClerk();
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        try {
          await signOut({ redirectUrl: ADMIN_SIGN_IN_PATH });
        } finally {
          setPending(false);
        }
      }}
      className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 ${className}`}
    >
      <Icon name="signOut" />
      {pending ? 'Signing out…' : 'Sign out'}
    </button>
  );
}
