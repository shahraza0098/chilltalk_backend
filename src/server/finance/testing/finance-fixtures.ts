import { vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import { InMemoryAdminAuditStore } from '@/server/admin/testing/in-memory-admin-audit-store';
import type { PaymentsDeps } from '@/server/payments/payment-orders';
import { SandboxPaymentProvider, type PaymentProvider } from '@/server/payments/payment-provider';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import type { StoredUser } from '@/server/users/user-store';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { CoinPackageRow } from '../finance-types';
import { InMemoryFinanceStore } from './in-memory-finance-store';

export const TEST_WEBHOOK_SECRET = 'test-sandbox-webhook-secret-0123456789abcdef';

/**
 * An in-memory world for wallet and payment tests: users, the finance store, a sandbox provider
 * and a controllable clock and session. Simulated data only; no money moves.
 */
export function createFinanceWorld(start = new Date('2026-11-23T10:00:00.000Z')) {
  let now = start;
  const clock = () => now;
  const users = new InMemoryUserStore();
  const finance = new InMemoryFinanceStore(users, clock);
  const audit = new InMemoryAdminAuditStore(clock);
  let provider: PaymentProvider | null = new SandboxPaymentProvider(TEST_WEBHOOK_SECRET);
  let session: string | null = null;
  let seq = 0;

  const deps = {
    store: users,
    clerk: { getUser: vi.fn(async () => null), updateName: vi.fn() } as unknown as ClerkUserGateway,
    finance,
    audit,
    provider: () => provider,
    now: clock,
    requireClerkUserId: async () => {
      if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return session;
    },
    requireSession: async () => {
      if (session === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return { userId: session, sessionId: 'sess_test' };
    },
  } satisfies PaymentsDeps & Record<string, unknown>;

  const user = (values: Partial<StoredUser> = {}) => {
    seq++;
    return users.seed({ clerkUserId: `user_clerk_${seq}`, name: `User ${seq}`, status: 'ACTIVE', ...values });
  };

  async function seedPackage(values: Partial<CoinPackageRow> = {}): Promise<CoinPackageRow> {
    return finance.transaction((tx) =>
      tx.insertPackage({
        name: 'Starter',
        description: null,
        pricePaise: BigInt(9900),
        baseCoins: BigInt(100),
        bonusCoins: BigInt(10),
        currency: 'INR',
        status: 'ACTIVE',
        sortOrder: 0,
        effectiveFrom: null,
        effectiveUntil: null,
        version: 1,
        ...values,
      }),
    );
  }

  return {
    users,
    finance,
    audit,
    deps,
    clock,
    user,
    admin: (values: Partial<StoredUser> = {}) => user({ role: 'ADMIN', name: 'Admin', ...values }),
    seedPackage,
    sandbox: () => provider as SandboxPaymentProvider,
    setProvider: (p: PaymentProvider | null) => {
      provider = p;
    },
    signIn: (u: Pick<StoredUser, 'clerkUserId'> | null) => {
      session = u === null ? null : u.clerkUserId;
    },
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    /** A signed sandbox webhook request, exactly as the provider would send it. */
    webhookRequest(event: Record<string, unknown>, at: Date = now): Request {
      const signed = (provider as SandboxPaymentProvider).sign(event, at);
      return new Request('https://app.test/api/webhooks/payments/sandbox', { method: 'POST', headers: signed.headers, body: signed.body });
    },
  };
}

export type FinanceWorld = ReturnType<typeof createFinanceWorld>;
