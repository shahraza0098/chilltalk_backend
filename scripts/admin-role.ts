/**
 * Administrator provisioning — an operator command, never an HTTP endpoint.
 *
 *   pnpm admin:role list
 *   pnpm admin:role grant  --clerk-user-id user_xxx --operator "Your Name" [--confirm user_xxx]
 *   pnpm admin:role revoke --clerk-user-id user_xxx --operator "Your Name" [--confirm user_xxx] [--allow-last-admin]
 *
 * Runs with the server's own credentials (DATABASE_URL, CLERK_SECRET_KEY from the environment or
 * .env); it prints neither. Before changing anything it shows the target account and asks you to
 * type its Clerk user id; in a non-interactive shell pass the same id as --confirm instead.
 * See docs/admin-provisioning.md.
 */
import { hostname, userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { createClerkClient } from '@clerk/nextjs/server';
import { db } from '@/prisma/db';
import {
  grantAdmin,
  inspectAdminTarget,
  listAdmins,
  ProvisioningError,
  revokeAdmin,
  type AdminTarget,
  type ProvisioningDeps,
} from '@/server/admin/admin-provisioning';
import { prismaAdminRoleStore } from '@/server/admin/admin-role-store';
import { createClerkUserGateway } from '@/server/users/clerk-gateway';

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value === undefined || value.startsWith('--') ? undefined : value;
}

function describe(target: AdminTarget): string {
  const database = target.database
    ? `${target.database.role}, ${target.database.status}${target.database.deleted ? ', DELETED' : ''} (user id ${target.database.id})`
    : 'no database user';
  return [
    `  Clerk user:   ${target.clerkUserId}`,
    `  Name:         ${target.displayName}`,
    `  Email:        ${target.maskedEmail ?? '(none)'}`,
    `  Clerk:        ${target.clerkRestricted ? 'BANNED OR LOCKED' : 'active'}`,
    `  Database:     ${database}`,
  ].join('\n');
}

async function confirmation(clerkUserId: string): Promise<string> {
  const given = option('confirm');
  if (given !== undefined) return given;
  if (!process.stdin.isTTY) {
    throw new ProvisioningError('CONFIRMATION_MISMATCH', 'Not an interactive terminal: pass --confirm <clerk user id> to confirm.');
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(`Type the Clerk user id (${clerkUserId}) to confirm: `)).trim();
  } finally {
    prompt.close();
  }
}

async function main(): Promise<number> {
  const command = process.argv[2];
  if (!process.env.CLERK_SECRET_KEY) throw new Error('CLERK_SECRET_KEY is not set');
  const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  const deps: ProvisioningDeps = { clerk: createClerkUserGateway(() => clerkClient), roles: prismaAdminRoleStore };

  if (command === 'list') {
    const admins = await listAdmins(deps);
    if (admins.length === 0) console.log('No administrators.');
    for (const admin of admins) {
      const flags = [admin.status, admin.deleted ? 'DELETED' : null, admin.audited ? null : 'NOT PROVISIONED THROUGH THIS COMMAND (unaudited)'];
      console.log(`${admin.clerkUserId}  ${flags.filter(Boolean).join(', ')}`);
    }
    return admins.some((admin) => !admin.audited) ? 2 : 0;
  }

  if (command !== 'grant' && command !== 'revoke') {
    console.error('Usage: pnpm admin:role list | grant | revoke --clerk-user-id <id> --operator "<name>" [--confirm <id>] [--allow-last-admin]');
    return 64;
  }
  const clerkUserId = option('clerk-user-id') ?? '';
  const operator = option('operator') ?? '';
  const target = await inspectAdminTarget(deps, clerkUserId);
  console.log(`About to ${command === 'grant' ? 'GRANT' : 'REVOKE'} administrator access:\n${describe(target)}`);
  const confirm = await confirmation(clerkUserId);
  const request = { clerkUserId, confirm, operator, operatorContext: `${userInfo().username}@${hostname()}` };

  const { outcome } =
    command === 'grant' ? await grantAdmin(deps, request) : await revokeAdmin(deps, { ...request, allowLastAdmin: process.argv.includes('--allow-last-admin') });
  const messages: Record<string, string> = {
    GRANTED: 'Administrator access granted and recorded in the audit log.',
    ALREADY_ADMIN: 'Already an administrator; nothing changed.',
    CONFIRMED_EXISTING: 'Already an administrator (set outside this command); the role is now recorded in the audit log. Nothing else changed.',
    REVOKED: 'Administrator access revoked and recorded in the audit log. It takes effect on their next request.',
    NOT_ADMIN: 'Not an administrator; nothing changed.',
  };
  console.log(messages[outcome]);
  return 0;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((error: unknown) => {
    if (error instanceof ProvisioningError) {
      console.error(`Refused (${error.code}): ${error.message}`);
      process.exitCode = 1;
    } else {
      console.error(`Failed: ${(error as Error).name}. Nothing was changed unless a success message was printed.`);
      process.exitCode = 1;
    }
  })
  .finally(() => db.close());
