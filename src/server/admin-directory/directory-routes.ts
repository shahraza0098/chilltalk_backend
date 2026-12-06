import { requireClerkSession } from '@/lib/auth';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { prismaDiscoveryStore } from '@/server/discovery/discovery-store';
import { prismaUserStore } from '@/server/users/user-store';
import { createDirectoryHandlers } from './directory-handlers';
import { prismaDirectoryStore } from './directory-store';

/** Production wiring for the admin directory. Route files re-export these handlers. */
export const directoryHandlers = createDirectoryHandlers({
  store: prismaUserStore,
  audit: prismaAdminAuditStore,
  requireSession: requireClerkSession,
  directory: prismaDirectoryStore,
  discovery: prismaDiscoveryStore,
});
