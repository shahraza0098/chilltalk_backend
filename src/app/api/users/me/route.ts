import { requireClerkUserId } from '@/lib/auth';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { createMeHandlers } from '@/server/users/me-handlers';
import { prismaUserStore } from '@/server/users/user-store';

const handlers = createMeHandlers({
  store: prismaUserStore,
  clerk: clerkUserGateway,
  requireClerkUserId,
});

export const GET = handlers.GET;
export const PATCH = handlers.PATCH;
