import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { isUniqueViolation } from '@/lib/db-errors';
import { logger } from '@/lib/logger';
import { getOrProvisionUser, isAtLeastAge, MIN_AGE_YEARS } from '@/server/users/user-profile';
import { describeError } from '@/lib/logger';
import type { BucketStorage } from '@/server/storage/bucket-storage';
import { accountRestricted, isInGoodStanding, resolveHostAccess, type HostAccess, type HostAccessDeps } from './host-access';
import { MODERATED_FIELDS, type HostRevisionContent, type ModeratedField } from './host-store';
import type {
  HostCategoryRef,
  HostOwner,
  HostProfileWrite,
  HostTx,
  MonetizationStatus,
  StoredHostProfile,
} from './host-store';

// ---------------------------------------------------------------------------
// Response shape
// ---------------------------------------------------------------------------

export type HostProfileResponse = {
  id: string;
  /** The account name (User.name); hosts change it through PATCH /api/users/me. */
  displayName: string;
  bio: string | null;
  /** Short-lived signed link to the published profile photo. */
  profileImageUrl: string | null;
  gender: string | null;
  languages: string[];
  categories: HostCategoryRef[];
  rating: { average: number; count: number };
  createdAt: string;
  updatedAt: string;
};

export type HostApplicationNextStep = 'APPLY' | 'AWAIT_REVIEW' | 'UPDATE_AND_RESUBMIT' | 'NONE';

/** The host's view of their application review. Reviewer identity and admin notes stay internal. */
export type HostApplicationReview = {
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  /** What the reviewer asked to be corrected, when status is RESUBMISSION_REQUIRED. */
  resubmissionReason: string | null;
  /** True when POST /api/hosts/apply will accept a corrected application. */
  canResubmit: boolean;
  /** Approved host in good standing: the next onboarding stage (outside this module) may start. */
  canProceedToNextStage: boolean;
  nextStep: HostApplicationNextStep;
};

/**
 * Changes an approved host proposed to their public profile. They are not public until an admin
 * approves them; `profile` always shows the published content.
 */
export type HostProfileChanges = {
  id: string;
  status: 'PENDING' | 'REJECTED';
  submittedAt: string;
  reviewedAt: string | null;
  rejectionReason: string | null;
  changedFields: string[];
  proposed: {
    bio: string | null;
    /** Short-lived signed link to the proposed profile photo. */
    profileImageUrl: string | null;
    gender: string | null;
    languages: string[];
    categories: HostCategoryRef[];
  };
};

export type HostMeResponse = {
  applicationStatus: HostAccess['applicationStatus'];
  access: Omit<HostAccess, 'applicationStatus'>;
  review: HostApplicationReview;
  /** The published (approved) profile content. */
  profile: HostProfileResponse | null;
  /** Proposed changes awaiting moderation, or the latest rejected proposal; null when none. */
  profileChanges: HostProfileChanges | null;
};

const NEXT_STEP: Record<HostAccess['applicationStatus'], HostApplicationNextStep> = {
  NOT_SUBMITTED: 'APPLY',
  PENDING: 'AWAIT_REVIEW',
  UNDER_REVIEW: 'AWAIT_REVIEW',
  RESUBMISSION_REQUIRED: 'UPDATE_AND_RESUBMIT',
  APPROVED: 'NONE',
  REJECTED: 'NONE',
};

function toReview(profile: StoredHostProfile | null, access: HostAccess): HostApplicationReview {
  const status = access.applicationStatus;
  const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
  return {
    submittedAt: iso(profile?.applicationSubmittedAt),
    reviewedAt: iso(profile?.applicationReviewedAt),
    rejectionReason: status === 'REJECTED' ? (profile?.applicationDecisionReason ?? null) : null,
    resubmissionReason: status === 'RESUBMISSION_REQUIRED' ? (profile?.applicationDecisionReason ?? null) : null,
    canResubmit: status === 'RESUBMISSION_REQUIRED',
    canProceedToNextStage: access.isApprovedHost,
    nextStep: NEXT_STEP[status],
  };
}

function toHostMeResponse(
  owner: HostOwner,
  profile: StoredHostProfile | null,
  categories: HostCategoryRef[],
  monetizationStatus: MonetizationStatus | null,
  profileChanges: HostProfileChanges | null = null,
  profileImageUrl: string | null = null,
): HostMeResponse {
  const resolved = resolveHostAccess(owner, profile, monetizationStatus);
  const { applicationStatus, ...access } = resolved;
  return {
    applicationStatus,
    access,
    review: toReview(profile, resolved),
    profileChanges,
    profile:
      profile === null
        ? null
        : {
            id: profile.id,
            displayName: owner.name,
            bio: profile.bio,
            profileImageUrl,
            gender: profile.gender,
            languages: [...profile.languages],
            categories,
            rating: { average: Number(profile.averageRating), count: profile.totalRatings },
            createdAt: profile.createdAt.toISOString(),
            updatedAt: profile.updatedAt.toISOString(),
          },
  };
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export const BIO_MIN_LENGTH = 20;
export const BIO_MAX_LENGTH = 1000;
export const MAX_LANGUAGES = 10;
export const MAX_CATEGORIES = 5;
export const PROFILE_IMAGE_MAX_LENGTH = 2048;
export const HOST_GENDERS = ['FEMALE', 'MALE', 'NON_BINARY', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;

/** Control and format characters except the newline, which a bio may use for paragraphs. */
const BIO_CONTROL_CHARACTERS = /(?!\n)[\p{Cc}\p{Cf}]/gu;

/** NFC-normalizes, strips control characters, collapses spaces and blank lines, and trims. */
export function normalizeBio(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(BIO_CONTROL_CHARACTERS, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

const bioInput = z
  .string()
  .max(BIO_MAX_LENGTH * 4)
  .transform(normalizeBio)
  .pipe(
    z
      .string()
      .min(BIO_MIN_LENGTH, `Bio must be at least ${BIO_MIN_LENGTH} characters.`)
      .max(BIO_MAX_LENGTH, `Bio must be at most ${BIO_MAX_LENGTH} characters.`),
  );

/** A language with an optional region (`en`, `hi-IN`, `es-419`), stored in canonical BCP 47 case. */
const languageInput = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2,3}(-(?:[A-Za-z]{2}|\d{3}))?$/, 'Use language codes such as "en" or "hi-IN".')
  .transform((tag) => Intl.getCanonicalLocales(tag)[0] ?? tag);

const languagesInput = z
  .array(languageInput)
  .min(1, 'Add at least one language.')
  .max(MAX_LANGUAGES, `Add at most ${MAX_LANGUAGES} languages.`)
  .transform(unique);

const categoryIdsInput = z
  .array(z.string().regex(/^[a-z0-9]{1,64}$/, 'Invalid category id.'))
  .max(MAX_CATEGORIES, `Choose at most ${MAX_CATEGORIES} categories.`)
  .transform(unique);

/** A profile photo uploaded through POST /api/hosts/profile-image/* (its id, never a URL). */
const profileImageIdInput = z.string().regex(/^[a-z0-9]{1,64}$/, 'Invalid image id.');

const genderInput = z.enum(HOST_GENDERS, { error: `Gender must be one of ${HOST_GENDERS.join(', ')}.` });

/**
 * What an applicant may submit. `strictObject` rejects every other key, so approval,
 * verification, monetization, pricing, rating and account fields fail validation.
 */
export const hostApplicationSchema = z.strictObject({
  bio: bioInput,
  languages: languagesInput,
  gender: genderInput.nullable().optional(),
  categoryIds: categoryIdsInput.optional(),
});

/** The fields a host may edit later; the same whitelist, all optional. */
export const hostProfileUpdateSchema = z
  .strictObject({
    bio: bioInput.optional(),
    languages: languagesInput.optional(),
    profileImageId: profileImageIdInput.nullable().optional(),
    gender: genderInput.nullable().optional(),
    categoryIds: categoryIdsInput.optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: 'Provide at least one field to update.',
  });

export type HostApplication = z.output<typeof hostApplicationSchema>;
export type HostProfileUpdate = z.output<typeof hostProfileUpdateSchema>;

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

function hostProfileNotFound(): ApiError {
  return new ApiError(404, 'HOST_PROFILE_NOT_FOUND', 'You have not applied to become a host.');
}

/** Locks the caller's user row for the rest of the transaction and checks the account may act. */
export async function lockActiveOwner(tx: HostTx, userId: string): Promise<HostOwner> {
  const owner = await tx.lockOwner(userId);
  if (owner === null || owner.deletedAt !== null) {
    throw new ApiError(404, 'USER_NOT_FOUND', 'No active account exists for this user.');
  }
  if (!isInGoodStanding(owner)) throw accountRestricted();
  return owner;
}

function assertHostRequirements(owner: HostOwner): void {
  if (owner.dateOfBirth === null) {
    throw new ApiError(422, 'HOST_REQUIREMENTS_NOT_MET', 'Add your date of birth to your profile before applying.', {
      unmet: ['DATE_OF_BIRTH_REQUIRED'],
    });
  }
  if (!isAtLeastAge(owner.dateOfBirth, MIN_AGE_YEARS)) {
    throw new ApiError(422, 'HOST_REQUIREMENTS_NOT_MET', `Hosts must be at least ${MIN_AGE_YEARS} years old.`, {
      unmet: ['MINIMUM_AGE'],
    });
  }
}

function applicationConflict(status: StoredHostProfile['verificationStatus']): ApiError {
  if (status === 'REJECTED') {
    return new ApiError(409, 'HOST_APPLICATION_REJECTED', 'Your host application was not approved.', {
      applicationStatus: status,
    });
  }
  return new ApiError(409, 'HOST_APPLICATION_EXISTS', 'You have already applied to become a host.', {
    applicationStatus: status,
  });
}

/** Resolves category ids to active categories, or throws a 422 naming the field. */
async function resolveCategories(tx: HostTx, ids: string[]): Promise<HostCategoryRef[]> {
  const found = await tx.findActiveCategories(ids);
  if (found.length !== ids.length) {
    throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields are invalid.', {
      formErrors: [],
      fieldErrors: { categoryIds: ['One or more categories do not exist or are not available.'] },
    });
  }
  return [...found].sort((a, b) => a.name.localeCompare(b.name));
}

export type HostProfileDeps = HostAccessDeps & { imageStorage: BucketStorage };

/** Signed links to profile photos last an hour; they are re-issued on every read. */
export const PROFILE_IMAGE_URL_TTL_SECONDS = 60 * 60;

/** A signed link for a stored photo, or null. A Storage outage degrades to null instead of failing the read. */
export async function signProfileImage(storage: BucketStorage, key: string | null): Promise<string | null> {
  if (key === null) return null;
  try {
    return await storage.createDownloadUrl(key, PROFILE_IMAGE_URL_TTL_SECONDS);
  } catch (error) {
    logger.error('Could not sign a profile image link', describeError(error));
    return null;
  }
}

/** Signed links for several stored photos in one Storage request. A Storage outage degrades every link to null. */
export async function signProfileImages(storage: BucketStorage, keys: readonly (string | null)[]): Promise<Map<string, string | null>> {
  const paths = [...new Set(keys.filter((key): key is string => key !== null))];
  if (paths.length === 0) return new Map();
  try {
    return await storage.createDownloadUrls(paths, PROFILE_IMAGE_URL_TTL_SECONDS);
  } catch (error) {
    logger.error('Could not sign profile image links', describeError(error));
    return new Map(paths.map((path) => [path, null]));
  }
}

function profileImageNotFound(): ApiError {
  return new ApiError(404, 'PROFILE_IMAGE_NOT_FOUND', 'That profile photo was not found. Upload it again.');
}

/** Resolves an uploaded image id to its storage key, checking it belongs to this host. */
async function resolveImageKey(tx: HostTx, hostId: string, imageId: string | null): Promise<string | null> {
  if (imageId === null) return null;
  const image = await tx.findProfileImage(imageId);
  if (image === null || image.hostId !== hostId) throw profileImageNotFound();
  return image.storageKey;
}

/** An approved host's profile is public: from then on, changes go through moderation. */
export function isPublished(profile: Pick<StoredHostProfile, 'verificationStatus' | 'isApproved'>): boolean {
  return profile.verificationStatus === 'APPROVED' && profile.isApproved;
}

function sameValue(a: string | null | readonly string[], b: string | null | readonly string[]): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const sortedB = [...b].sort();
    return [...a].sort().every((value, index) => value === sortedB[index]);
  }
  return a === b;
}

/** The fields of `proposed` that differ from `published` (list fields compared as sets). */
export function changedModeratedFields(published: HostRevisionContent, proposed: HostRevisionContent): ModeratedField[] {
  return MODERATED_FIELDS.filter((field) => !sameValue(published[field], proposed[field]));
}

async function loadProfileChanges(tx: HostTx, hostId: string, storage: BucketStorage): Promise<HostProfileChanges | null> {
  const revision = await tx.findLatestRevision(hostId);
  if (revision === null || (revision.status !== 'PENDING' && revision.status !== 'REJECTED')) return null;
  const categories = [...(await tx.findActiveCategories([...revision.categoryIds]))].sort((a, b) => a.name.localeCompare(b.name));
  return {
    id: revision.id,
    status: revision.status,
    submittedAt: revision.submittedAt.toISOString(),
    reviewedAt: revision.reviewedAt ? revision.reviewedAt.toISOString() : null,
    rejectionReason: revision.status === 'REJECTED' ? revision.decisionReason : null,
    changedFields: [...revision.changedFields],
    proposed: {
      bio: revision.bio,
      profileImageUrl: await signProfileImage(storage, revision.profileImage),
      gender: revision.gender,
      languages: [...revision.languages],
      categories,
    },
  };
}

/**
 * Records an approved host's edit as a pending revision instead of changing the published profile.
 * The revision holds the full proposed content (published or previously proposed values, overlaid
 * with this edit) and replaces any earlier pending or rejected proposal. An edit that brings the
 * proposal back to the published content simply withdraws it.
 */
async function proposeChanges(
  deps: HostProfileDeps,
  tx: HostTx,
  owner: HostOwner,
  current: StoredHostProfile,
  input: HostProfileUpdate,
): Promise<HostMeResponse> {
  const publishedCategories = await tx.listCategories(current.id);
  const published: HostRevisionContent = {
    bio: current.bio,
    profileImage: current.profileImage,
    gender: current.gender,
    languages: current.languages,
    categoryIds: publishedCategories.map((c) => c.id),
  };
  const pending = await tx.findPendingRevision(current.id);
  const base: HostRevisionContent = pending ?? published;
  const proposed: HostRevisionContent = {
    bio: input.bio !== undefined ? input.bio : base.bio,
    profileImage: input.profileImageId !== undefined ? await resolveImageKey(tx, current.id, input.profileImageId) : base.profileImage,
    gender: input.gender !== undefined ? input.gender : base.gender,
    languages: input.languages !== undefined ? input.languages : base.languages,
    categoryIds:
      input.categoryIds !== undefined ? (await resolveCategories(tx, input.categoryIds)).map((c) => c.id) : base.categoryIds,
  };
  const changedFields = changedModeratedFields(published, proposed);
  const at = new Date();
  await tx.supersedeOpenRevisions(current.id, at);
  if (changedFields.length > 0) {
    await tx.insertRevision({ hostId: current.id, status: 'PENDING', ...proposed, changedFields, submittedAt: at });
    logger.info('Host profile changes submitted for moderation', { hostProfileId: current.id, fields: changedFields.join(',') });
  }
  const monetizationStatus = await tx.findMonetizationStatus(current.id);
  return toHostMeResponse(
    owner,
    current,
    publishedCategories,
    monetizationStatus,
    await loadProfileChanges(tx, current.id, deps.imageStorage),
    await signProfileImage(deps.imageStorage, current.profileImage),
  );
}

/**
 * Submits the caller's host application, or resubmits it after an admin asked for corrections
 * (`RESUBMISSION_REQUIRED`). The application goes to `PENDING` admin review; nothing is approved or
 * monetized here. A rejected application cannot be resubmitted. Concurrent submissions are
 * serialized on the user row, and the unique `HostProfile.userId` constraint backs that up.
 */
export async function applyForHost(
  deps: HostProfileDeps,
  clerkUserId: string,
  input: HostApplication,
): Promise<HostMeResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  try {
    return await deps.hosts.transaction(async (tx) => {
      const owner = await lockActiveOwner(tx, user.id);
      const existing = await tx.findProfile(owner.id, { lock: true });
      // A profile without an application (NOT_SUBMITTED) is submitted now; one returned for
      // corrections (RESUBMISSION_REQUIRED) is resubmitted. Anything else is already decided or pending.
      const resubmission = existing?.verificationStatus === 'RESUBMISSION_REQUIRED';
      if (existing !== null && existing.verificationStatus !== 'NOT_SUBMITTED' && !resubmission) {
        throw applicationConflict(existing.verificationStatus);
      }
      assertHostRequirements(owner);
      const categories = await resolveCategories(tx, input.categoryIds ?? []);

      const submission = {
        bio: input.bio,
        languages: input.languages,
        // Photos are added with PATCH after applying; a resubmission keeps the current one.
        profileImage: existing?.profileImage ?? null,
        gender: input.gender ?? null,
        verificationStatus: 'PENDING' as const,
        applicationSubmittedAt: new Date(),
        applicationVersion: (existing?.applicationVersion ?? 0) + 1,
      };
      const profile =
        existing === null
          ? await tx.insertProfile(owner.id, submission)
          : await tx.updateProfile(existing.id, {
              ...submission,
              // The previous decision's details stay in the admin audit history.
              applicationReviewedAt: null,
              applicationReviewedBy: null,
              applicationDecisionReason: null,
            });
      await tx.replaceCategories(
        profile.id,
        categories.map((category) => category.id),
      );
      const monetizationStatus = await tx.findMonetizationStatus(profile.id);
      logger.info(resubmission ? 'Host application resubmitted' : 'Host application submitted', {
        userId: owner.id,
        hostProfileId: profile.id,
      });
      return toHostMeResponse(owner, profile, categories, monetizationStatus, null, await signProfileImage(deps.imageStorage, profile.profileImage));
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw applicationConflict('PENDING');
    throw error;
  }
}

/** The caller's host profile and application status; `profile` is null before any application. */
export async function getMyHost(deps: HostProfileDeps, clerkUserId: string): Promise<HostMeResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  return deps.hosts.transaction(async (tx) => {
    const profile = await tx.findProfile(user.id);
    if (profile === null) return toHostMeResponse(user, null, [], null);
    const categories = await tx.listCategories(profile.id);
    const monetizationStatus = await tx.findMonetizationStatus(profile.id);
    return toHostMeResponse(
      user,
      profile,
      categories,
      monetizationStatus,
      await loadProfileChanges(tx, profile.id, deps.imageStorage),
      await signProfileImage(deps.imageStorage, profile.profileImage),
    );
  });
}

/**
 * Updates the owner-editable fields of the caller's host profile. Before approval the profile is not
 * public and changes apply directly (they are reviewed with the application). Once approved, changes
 * become a pending revision and the published profile is untouched until an admin approves them.
 * Review status is never changed here.
 */
export async function updateMyHost(
  deps: HostProfileDeps,
  clerkUserId: string,
  input: HostProfileUpdate,
): Promise<HostMeResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  return deps.hosts.transaction(async (tx) => {
    const owner = await lockActiveOwner(tx, user.id);
    const current = await tx.findProfile(owner.id, { lock: true });
    if (current === null) throw hostProfileNotFound();
    if (isPublished(current)) return proposeChanges(deps, tx, owner, current, input);

    const values: HostProfileWrite = {};
    if (input.bio !== undefined) values.bio = input.bio;
    if (input.languages !== undefined) values.languages = input.languages;
    if (input.profileImageId !== undefined) values.profileImage = await resolveImageKey(tx, current.id, input.profileImageId);
    if (input.gender !== undefined) values.gender = input.gender;
    // Any change makes earlier reviews of this application stale: an admin decision must name the
    // version they reviewed, so a decision based on the old content is refused.
    const changed = Object.keys(values).length > 0 || input.categoryIds !== undefined;
    if (changed) values.applicationVersion = current.applicationVersion + 1;
    const profile = changed ? await tx.updateProfile(current.id, values) : current;

    if (input.categoryIds !== undefined) {
      const categories = await resolveCategories(tx, input.categoryIds);
      await tx.replaceCategories(
        profile.id,
        categories.map((category) => category.id),
      );
    }
    const categories = await tx.listCategories(profile.id);
    const monetizationStatus = await tx.findMonetizationStatus(profile.id);
    return toHostMeResponse(owner, profile, categories, monetizationStatus, null, await signProfileImage(deps.imageStorage, profile.profileImage));
  });
}

/** Withdraws the caller's pending profile changes (and dismisses an earlier rejection notice). */
export async function withdrawProfileChanges(deps: HostProfileDeps, clerkUserId: string): Promise<HostMeResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  return deps.hosts.transaction(async (tx) => {
    const owner = await lockActiveOwner(tx, user.id);
    const current = await tx.findProfile(owner.id, { lock: true });
    if (current === null) throw hostProfileNotFound();
    const latest = await tx.findLatestRevision(current.id);
    if (latest === null || (latest.status !== 'PENDING' && latest.status !== 'REJECTED')) {
      throw new ApiError(404, 'HOST_PROFILE_CHANGE_NOT_FOUND', 'There are no profile changes to withdraw.');
    }
    await tx.supersedeOpenRevisions(current.id, new Date());
    const categories = await tx.listCategories(current.id);
    const monetizationStatus = await tx.findMonetizationStatus(current.id);
    return toHostMeResponse(owner, current, categories, monetizationStatus, null, await signProfileImage(deps.imageStorage, current.profileImage));
  });
}
