import { requireClerkSession } from '@/lib/auth';
import { prismaAdminAuditStore } from '@/server/admin/admin-audit';
import { PROFILE_IMAGE_BUCKET } from '@/server/hosts/profile-images';
import { createSupabaseBucketStorage } from '@/server/storage/bucket-storage';
import { prismaUserStore } from '@/server/users/user-store';
import { createHostReviewHandlers, createProfileModerationHandlers } from './host-review-handlers';
import { prismaHostReviewStore } from './host-review-store';

const deps = {
  store: prismaUserStore,
  audit: prismaAdminAuditStore,
  requireSession: requireClerkSession,
  reviews: prismaHostReviewStore,
  imageStorage: createSupabaseBucketStorage(PROFILE_IMAGE_BUCKET),
};

/** Production wiring shared by the `/api/admin/hosts/*` and `/api/admin/host-profile-changes/*` route files. */
export const hostReviewHandlers = createHostReviewHandlers(deps);
export const profileModerationHandlers = createProfileModerationHandlers(deps);
