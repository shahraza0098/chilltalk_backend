import { requireClerkUserId } from '@/lib/auth';
import { clerkUserGateway } from '@/server/users/clerk-gateway';
import { prismaUserStore } from '@/server/users/user-store';
import { scannerFromEnv } from '@/server/security/malware-scanner';
import { createSupabaseBucketStorage } from '@/server/storage/bucket-storage';
import { createHostHandlers } from './host-handlers';
import { prismaHostStore } from './host-store';
import { MAX_PROFILE_IMAGE_BYTES } from './profile-image-content';
import { PROFILE_IMAGE_BUCKET } from './profile-images';

/** Production wiring shared by the `/api/hosts/*` route files. */
export const hostHandlers = createHostHandlers({
  store: prismaUserStore,
  clerk: clerkUserGateway,
  hosts: prismaHostStore,
  imageStorage: createSupabaseBucketStorage(PROFILE_IMAGE_BUCKET),
  // Fails closed: without CLAMD_SOCKET / CLAMD_HOST no photo can be confirmed.
  scanner: scannerFromEnv(process.env, MAX_PROFILE_IMAGE_BYTES),
  requireClerkUserId,
});
