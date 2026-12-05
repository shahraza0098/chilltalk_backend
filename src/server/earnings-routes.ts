import { requireClerkSession, requireClerkUserId } from '@/lib/auth';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { createAdminEarningsHandlers, createHostEarningsHandlers } from '@/server/earnings/earnings-handlers';
import { prismaEarningsStore } from '@/server/earnings/earnings-store';
import { prismaHostStore } from '@/server/hosts/host-store';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';

/** Production wiring for host earnings and the admin earnings reports. Route files re-export these. */
const deps = {
  store: prismaUserStore,
  clerk: clerkUserGateway,
  hosts: prismaHostStore,
  earnings: prismaEarningsStore,
  audit: prismaAdminAuditStore,
  requireSession: requireClerkSession,
  requireClerkUserId,
};

export const hostEarningsHandlers = createHostEarningsHandlers(deps);
export const adminEarningsHandlers = createAdminEarningsHandlers(deps);
