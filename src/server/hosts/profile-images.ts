import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { describeError, logger } from '@/lib/logger';
import { MalwareScanError, type MalwareScanner } from '@/server/security/malware-scanner';
import { StorageObjectTooLargeError, StorageUnavailableError, SIGNED_UPLOAD_URL_TTL_SECONDS } from '@/server/storage/bucket-storage';
import { getOrProvisionUser } from '@/server/users/user-profile';
import { lockActiveOwner, signProfileImage, type HostProfileDeps } from './host-profile';
import type { HostTx, StoredHostProfile } from './host-store';
import {
  cleanProfileImage,
  MAX_PROFILE_IMAGE_BYTES,
  MIN_PROFILE_IMAGE_BYTES,
  PROFILE_IMAGE_MIME_TYPES,
  type ProfileImageMimeType,
} from './profile-image-content';

/**
 * Host profile photos in our own private bucket. The host uploads to a one-time signed URL under an
 * upload prefix; on confirmation the server checks the real bytes, strips metadata, scans for
 * malware and writes the cleaned copy under a new server-chosen key that is never overwritten.
 * Profiles and revisions store that key, so an approved photo cannot change behind the reviewer's back.
 */

export const PROFILE_IMAGE_BUCKET = process.env.PROFILE_IMAGE_BUCKET || 'host-profile-images';
export const PROFILE_IMAGE_UPLOADS_PER_HOUR = 10;

export type ProfileImageDeps = HostProfileDeps & { scanner: MalwareScanner; now?: () => Date };

const EXTENSION: Record<ProfileImageMimeType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png' };
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UPLOAD_PATH = new RegExp(`^([a-z0-9]{1,64})/uploads/(${UUID})\\.(jpg|png)$`);

const now = (deps: Pick<ProfileImageDeps, 'now'>) => deps.now?.() ?? new Date();

export const profileImageUploadSchema = z
  .strictObject({
    mimeType: z.enum(PROFILE_IMAGE_MIME_TYPES, { error: 'Photos must be JPEG or PNG.' }),
    sizeBytes: z
      .number()
      .int()
      .min(MIN_PROFILE_IMAGE_BYTES, 'File is too small.')
      .max(MAX_PROFILE_IMAGE_BYTES, `Photos must be at most ${MAX_PROFILE_IMAGE_BYTES / (1024 * 1024)} MB.`),
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .regex(/^[^\\/\p{Cc}\p{Cf}]+$/u, 'Invalid file name.'),
  })
  .superRefine((input, ctx) => {
    const extension = input.fileName.split('.').pop()?.toLowerCase() ?? '';
    const allowed = input.mimeType === 'image/jpeg' ? ['jpg', 'jpeg'] : ['png'];
    if (!allowed.includes(extension)) ctx.addIssue({ code: 'custom', path: ['fileName'], message: 'File extension does not match the file type.' });
  });

export const profileImageConfirmSchema = z.strictObject({ storagePath: z.string().max(300) });

function uploadNotFound(): ApiError {
  return new ApiError(404, 'PROFILE_IMAGE_UPLOAD_NOT_FOUND', 'No uploaded photo was found for this upload. Upload it, then confirm.');
}

function invalidImage(reason: string): ApiError {
  return new ApiError(422, 'PROFILE_IMAGE_INVALID', 'The uploaded file is not an accepted photo.', { reason });
}

function storageUnavailable(): ApiError {
  return new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'Photo storage is temporarily unavailable. Please try again.');
}

async function storage<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof StorageUnavailableError) throw storageUnavailable();
    throw error;
  }
}

/** The caller's host profile, for a host whose application was not rejected and whose account may act. */
async function loadImageHost(tx: HostTx, userId: string): Promise<StoredHostProfile> {
  const owner = await lockActiveOwner(tx, userId);
  const profile = await tx.findProfile(owner.id);
  if (profile === null) throw new ApiError(404, 'HOST_PROFILE_NOT_FOUND', 'You have not applied to become a host.');
  if (profile.verificationStatus === 'REJECTED') {
    throw new ApiError(409, 'HOST_APPLICATION_REJECTED', 'Your host application was not approved.');
  }
  return profile;
}

async function assertUnderRateLimit(tx: HostTx, hostId: string, at: Date): Promise<void> {
  if ((await tx.countProfileImagesSince(hostId, new Date(at.getTime() - 60 * 60 * 1000))) >= PROFILE_IMAGE_UPLOADS_PER_HOUR) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many photo uploads. Please try again later.', { retryAfterSeconds: 3600 });
  }
}

async function discard(deps: ProfileImageDeps, path: string): Promise<void> {
  try {
    await deps.imageStorage.remove([path]);
  } catch (error) {
    logger.error('Could not remove an unused profile image object; it is private and unreferenced', describeError(error));
  }
}

/** Issues a one-time signed upload URL for a fresh path in the host's own upload prefix. */
export async function requestProfileImageUpload(deps: ProfileImageDeps, clerkUserId: string, input: z.output<typeof profileImageUploadSchema>) {
  const user = await getOrProvisionUser(deps, clerkUserId);
  const at = now(deps);
  const storagePath = await deps.hosts.transaction(async (tx) => {
    const profile = await loadImageHost(tx, user.id);
    await assertUnderRateLimit(tx, profile.id, at);
    return `${profile.id}/uploads/${randomUUID()}.${EXTENSION[input.mimeType]}`;
  });
  const upload = await storage(() => deps.imageStorage.createUploadUrl(storagePath));
  return {
    storagePath,
    uploadUrl: upload.uploadUrl,
    token: upload.token,
    method: 'PUT' as const,
    headers: { 'content-type': input.mimeType, 'x-upsert': 'false' },
    maxBytes: MAX_PROFILE_IMAGE_BYTES,
    expiresInSeconds: SIGNED_UPLOAD_URL_TTL_SECONDS,
  };
}

/**
 * Turns an upload into a usable profile photo: checks the path is the caller's, verifies and cleans
 * the bytes, scans them (fail closed), stores the cleaned copy under a new fixed key and records it.
 * The returned `imageId` is what PATCH /api/hosts/me accepts as `profileImageId`.
 */
export async function confirmProfileImage(deps: ProfileImageDeps, clerkUserId: string, storagePath: string) {
  const user = await getOrProvisionUser(deps, clerkUserId);
  const match = UPLOAD_PATH.exec(storagePath);
  const profile = await deps.hosts.transaction((tx) => loadImageHost(tx, user.id));
  if (match === null || match[1] !== profile.id) throw uploadNotFound();
  const mimeType: ProfileImageMimeType = match[3] === 'jpg' ? 'image/jpeg' : 'image/png';

  const stat = await storage(() => deps.imageStorage.stat(storagePath));
  if (stat === null) throw uploadNotFound();
  let original: Uint8Array | null = null;
  if (stat.size === null || stat.size <= MAX_PROFILE_IMAGE_BYTES) {
    try {
      original = await storage(() => deps.imageStorage.read(storagePath, MAX_PROFILE_IMAGE_BYTES));
      if (original === null) throw uploadNotFound();
    } catch (error) {
      if (!(error instanceof StorageObjectTooLargeError)) throw error;
    }
  }
  const check = original === null ? ({ ok: false, reason: 'TOO_LARGE' } as const) : cleanProfileImage(original, mimeType);
  if (!check.ok) {
    await discard(deps, storagePath);
    logger.warn('Rejected profile image upload', { hostProfileId: profile.id, reason: check.reason });
    throw invalidImage(check.reason);
  }

  // Scan what was uploaded (fail closed): nothing becomes a profile photo without a clean verdict.
  let engine: string;
  try {
    const verdict = await deps.scanner.scan(original!);
    if (verdict.result === 'INFECTED') {
      await discard(deps, storagePath);
      logger.warn('Malware detected in profile image upload', { hostProfileId: profile.id, signature: verdict.signature });
      throw invalidImage('MALWARE_DETECTED');
    }
    engine = verdict.engine;
  } catch (error) {
    if (error instanceof MalwareScanError) {
      logger.error('Profile image could not be scanned', { hostProfileId: profile.id, failure: error.code });
      throw new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'Your photo could not be checked right now. Please confirm it again shortly.');
    }
    throw error;
  }

  const storageKey = `${profile.id}/${randomUUID()}.${EXTENSION[check.mimeType]}`;
  await storage(() => deps.imageStorage.upload(storageKey, check.bytes, check.mimeType));
  const at = now(deps);
  let image;
  try {
    image = await deps.hosts.transaction(async (tx) => {
      const current = await loadImageHost(tx, user.id);
      if (current.id !== profile.id) throw uploadNotFound();
      await assertUnderRateLimit(tx, current.id, at);
      return tx.insertProfileImage({
        hostId: current.id,
        storageKey,
        mimeType: check.mimeType,
        sizeBytes: check.bytes.byteLength,
        sha256: check.sha256,
        scanEngine: engine,
      });
    });
  } catch (error) {
    await discard(deps, storageKey); // never leave an unrecorded object behind
    throw error;
  }
  await discard(deps, storagePath);
  logger.info('Profile image stored', { hostProfileId: profile.id, imageId: image.id });
  return {
    imageId: image.id,
    mimeType: image.mimeType,
    sizeBytes: image.sizeBytes,
    width: check.width,
    height: check.height,
    url: await signProfileImage(deps.imageStorage, storageKey),
  };
}
