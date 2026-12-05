import { requireClerkUserId } from '@/lib/auth';
import { createDeviceHandlers } from '@/server/notifications/device-handlers';
import { prismaDeviceStore } from '@/server/notifications/device-store';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';

/** Production wiring for push-token registration. Route files re-export these handlers. */
export const deviceHandlers = createDeviceHandlers({
  store: prismaUserStore,
  clerk: clerkUserGateway,
  devices: prismaDeviceStore,
  requireClerkUserId,
});
