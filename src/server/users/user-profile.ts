import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { describeError, logger } from '@/lib/logger';
import { displayNameFromClerk, NAME_MAX_LENGTH, normalizeName, snapshotFromClerkUser } from './clerk-user';
import { ClerkInputRejectedError, type ClerkUserGateway } from './clerk-gateway';
import { syncClerkUser } from './user-sync';
import type { StoredUser, UserStore, UserWrite } from './user-store';

export type UserProfileDeps = {
  store: UserStore;
  clerk: ClerkUserGateway;
};

// ---------------------------------------------------------------------------
// Response shape
// ---------------------------------------------------------------------------

/** The only user fields the API returns. Clerk ids, sync and deletion columns stay internal. */
export type UserResponse = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  dateOfBirth: string | null;
  ageVerified: boolean;
  role: StoredUser['role'];
  status: StoredUser['status'];
  createdAt: string;
};

export function toUserResponse(user: StoredUser): UserResponse {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    dateOfBirth: user.dateOfBirth === null ? null : user.dateOfBirth.toISOString().slice(0, 10),
    ageVerified: user.ageVerifiedAt !== null,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export const MIN_AGE_YEARS = 18;
export const MAX_AGE_YEARS = 120;

function yearsBefore(date: Date, years: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear() - years, date.getUTCMonth(), date.getUTCDate()));
}

/** True when someone born on `dateOfBirth` (a UTC date) is at least `years` old on `now`. */
export function isAtLeastAge(dateOfBirth: Date, years: number, now: Date = new Date()): boolean {
  return dateOfBirth.getTime() <= yearsBefore(now, years).getTime();
}

const nameInput = z
  .string()
  .max(NAME_MAX_LENGTH * 4)
  .transform(normalizeName)
  .pipe(z.string().min(1, 'Name cannot be empty.').max(NAME_MAX_LENGTH, `Name must be at most ${NAME_MAX_LENGTH} characters.`));

const dateOfBirthInput = z.iso
  .date('Date of birth must be a valid date in YYYY-MM-DD format.')
  .transform((value) => new Date(`${value}T00:00:00.000Z`))
  .refine((dob) => isAtLeastAge(dob, MIN_AGE_YEARS), {
    message: `You must be at least ${MIN_AGE_YEARS} years old.`,
  })
  .refine((dob) => dob.getTime() > yearsBefore(new Date(), MAX_AGE_YEARS).getTime(), {
    message: 'Date of birth is not valid.',
  });

/**
 * Whitelist of editable fields. `strictObject` rejects every other key, so attempts to set
 * role, status, ids, verification or financial fields fail validation instead of being ignored.
 */
export const profileUpdateSchema = z
  .strictObject({
    name: nameInput.optional(),
    dateOfBirth: dateOfBirthInput.nullable().optional(),
  })
  .refine((input) => input.name !== undefined || input.dateOfBirth !== undefined, {
    message: 'Provide at least one field to update.',
  });

export type ProfileUpdate = z.output<typeof profileUpdateSchema>;

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

function userNotFound(): ApiError {
  return new ApiError(404, 'USER_NOT_FOUND', 'No active account exists for this user.');
}

/**
 * Loads the caller's database user. If the Clerk webhook has not been processed yet, the user
 * is provisioned from Clerk's Backend API through the same idempotent sync path.
 */
export async function getOrProvisionUser(deps: UserProfileDeps, clerkUserId: string): Promise<StoredUser> {
  const existing = await deps.store.findByClerkId(clerkUserId);
  if (existing !== null) {
    if (existing.deletedAt !== null) throw userNotFound();
    return existing;
  }

  let clerkUser;
  try {
    clerkUser = await deps.clerk.getUser(clerkUserId);
  } catch (error) {
    logger.error('Could not load user from Clerk for provisioning', { clerkUserId, ...describeError(error) });
    throw new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'Your account could not be loaded. Please try again.');
  }
  if (clerkUser === null) throw userNotFound();

  const { outcome, user } = await syncClerkUser(deps.store, snapshotFromClerkUser(clerkUser));
  if (outcome === 'ignored_deleted') throw userNotFound();
  logger.info('Provisioned user on demand', { clerkUserId, userId: user.id, outcome });
  return user;
}

function dateOfBirthLocked(): ApiError {
  return new ApiError(409, 'DATE_OF_BIRTH_LOCKED', 'Date of birth cannot be changed after age verification.');
}

export async function updateUserProfile(
  deps: UserProfileDeps,
  clerkUserId: string,
  input: ProfileUpdate,
): Promise<StoredUser> {
  const current = await getOrProvisionUser(deps, clerkUserId);
  if (input.dateOfBirth !== undefined && current.ageVerifiedAt !== null) throw dateOfBirthLocked();

  // Clerk owns the name: write it there first so the next `user.updated` webhook carries the
  // same value instead of reverting it. The name stored is the one Clerk reports back, so the
  // database and Clerk agree even if Clerk normalizes or ignores part of the input.
  let fromClerk: { name: string; updatedAt: Date } | null = null;
  if (input.name !== undefined && input.name !== current.name) {
    let updated;
    try {
      updated = await deps.clerk.updateName(clerkUserId, input.name);
    } catch (error) {
      if (error instanceof ClerkInputRejectedError) {
        throw new ApiError(422, 'VALIDATION_FAILED', 'Some fields are invalid.', {
          formErrors: [],
          fieldErrors: { name: ['This name was not accepted.'] },
        });
      }
      logger.error('Could not update name in Clerk', { clerkUserId, ...describeError(error) });
      throw new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'Your name could not be updated. Please try again.');
    }
    fromClerk = { name: displayNameFromClerk(updated), updatedAt: new Date(updated.updated_at) };
    if (fromClerk.name !== input.name) logger.warn('Clerk stored a different name than requested', { clerkUserId });
  }

  return deps.store.transaction(async (tx) => {
    const row = await tx.lockByClerkId(clerkUserId);
    if (row === null || row.deletedAt !== null) throw userNotFound();
    // Re-checked under the row lock in case verification completed after the first read.
    if (input.dateOfBirth !== undefined && row.ageVerifiedAt !== null) throw dateOfBirthLocked();

    const values: UserWrite = {};
    if (input.dateOfBirth !== undefined) values.dateOfBirth = input.dateOfBirth;
    // A webhook may have stored a newer Clerk snapshot (say, a rename made elsewhere) while
    // Clerk was being called. That snapshot wins; the name is only written if it is not older.
    if (fromClerk !== null && (row.clerkUpdatedAt === null || fromClerk.updatedAt >= row.clerkUpdatedAt)) {
      values.name = fromClerk.name;
      values.clerkUpdatedAt = fromClerk.updatedAt;
    }
    return Object.keys(values).length === 0 ? row : tx.update(row.id, values);
  });
}
