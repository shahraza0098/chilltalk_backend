import { requireClerkUserId } from '@/lib/auth';
import { createEngineDeps } from '@/server/calls/call-deps';
import { createCallHandlers, createCallSweepHandler, createMediaWebhookHandler } from '@/server/calls/call-handlers';
import type { CallDeps } from '@/server/calls/calls';
import { prismaHostStore } from '@/server/hosts/host-store';
import { PROFILE_IMAGE_BUCKET } from '@/server/hosts/profile-images';
import { prismaPricingStore } from '@/server/pricing/pricing-store';
import { createSupabaseBucketStorage } from '@/server/storage/bucket-storage';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';

/**
 * Production wiring for the call API (Step 15). Engine dependencies (LiveKit, Redis, stores) come
 * from `createEngineDeps`; without LiveKit or Redis, see its notes.
 */
const deps: CallDeps = {
  ...createEngineDeps(),
  store: prismaUserStore,
  clerk: clerkUserGateway,
  hosts: prismaHostStore,
  pricing: prismaPricingStore,
  imageStorage: createSupabaseBucketStorage(PROFILE_IMAGE_BUCKET),
};

export const callHandlers = createCallHandlers({ ...deps, requireClerkUserId });
export const mediaWebhookHandler = createMediaWebhookHandler(deps);
export const callSweepHandler = createCallSweepHandler({ ...deps, sweepSecret: () => process.env.CALLS_SWEEP_SECRET });
