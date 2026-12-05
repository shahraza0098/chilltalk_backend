import { ApiError } from '@/lib/api/response';
import { describeError, logger } from '@/lib/logger';
import { supabaseAdmin } from './supabase-admin';

/**
 * Port for a private Supabase Storage bucket. Feature logic (KYC documents, profile images) is
 * written against it so it can be tested with a fake; `createSupabaseBucketStorage` is the only
 * code that talks to Storage. Objects are never overwritten: uploads and signed upload URLs use
 * `upsert: false`.
 */

/** Supabase signed upload URLs are valid for two hours; the API offers no shorter expiry. */
export const SIGNED_UPLOAD_URL_TTL_SECONDS = 2 * 60 * 60;

/** Storage could not be reached or answered with an unexpected error. */
export class StorageUnavailableError extends Error {
  constructor(operation: string) {
    super(`Storage operation failed: ${operation}`);
    this.name = 'StorageUnavailableError';
  }
}

/** Larger than the caller accepts: `read` reports an oversized object without buffering it. */
export class StorageObjectTooLargeError extends Error {
  constructor() {
    super('Stored object exceeds the size limit');
    this.name = 'StorageObjectTooLargeError';
  }
}

export interface BucketStorage {
  /** A one-time URL the client PUTs the file to. It cannot overwrite an existing object. */
  createUploadUrl(path: string): Promise<{ uploadUrl: string; token: string }>;
  /** Writes an object from the server. Fails if an object already exists at `path`. */
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** The stored object's size, or null when no object exists at `path`. */
  stat(path: string): Promise<{ size: number | null } | null>;
  /** Reads the object, refusing to buffer more than `maxBytes`. Null when it does not exist. */
  read(path: string, maxBytes: number): Promise<Uint8Array | null>;
  /** A short-lived URL for downloading one object. */
  createDownloadUrl(path: string, expiresInSeconds: number): Promise<string>;
  /** Short-lived download URLs for several objects in one request; a path that cannot be signed maps to null. */
  createDownloadUrls(paths: string[], expiresInSeconds: number): Promise<Map<string, string | null>>;
  remove(paths: string[]): Promise<void>;
}

function isMissing(error: { status?: unknown; statusCode?: unknown; message?: unknown } & object): boolean {
  const code = 'error' in error ? (error as { error?: unknown }).error : undefined;
  return (
    error.status === 404 ||
    error.statusCode === '404' ||
    code === 'not_found' ||
    (typeof error.message === 'string' && /not.?found|NoSuchKey/i.test(error.message))
  );
}

export function createSupabaseBucketStorage(bucketName: string): BucketStorage {
  const fail = (operation: string, error: unknown): never => {
    logger.error('Storage operation failed', { bucket: bucketName, operation, ...describeError(error) });
    throw new StorageUnavailableError(operation);
  };

  /** Runs a Storage call, turning network failures into `StorageUnavailableError`. */
  const guard = async <T>(operation: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      // Configuration errors, deliberate errors and already-classified failures pass through.
      if (error instanceof StorageUnavailableError || error instanceof StorageObjectTooLargeError || error instanceof ApiError) {
        throw error;
      }
      return fail(operation, error);
    }
  };

  const bucket = () => supabaseAdmin().storage.from(bucketName);

  return {
    createUploadUrl: (path) =>
      guard('createUploadUrl', async () => {
        const { data, error } = await bucket().createSignedUploadUrl(path, { upsert: false });
        if (error) fail('createUploadUrl', error);
        return { uploadUrl: data!.signedUrl, token: data!.token };
      }),

    upload: (path, bytes, contentType) =>
      guard('upload', async () => {
        const { error } = await bucket().upload(path, bytes, { contentType, upsert: false });
        if (error) fail('upload', error);
      }),

    stat: (path) =>
      guard('stat', async () => {
        const { data, error } = await bucket().info(path);
        if (error) {
          if (isMissing(error)) return null;
          fail('stat', error);
        }
        return { size: typeof data!.size === 'number' ? data!.size : null };
      }),

    read: (path, maxBytes) =>
      guard('read', async () => {
        const { data, error } = await bucket().download(path);
        if (error) {
          if (isMissing(error)) return null;
          fail('read', error);
        }
        if (data!.size > maxBytes) throw new StorageObjectTooLargeError();
        return new Uint8Array(await data!.arrayBuffer());
      }),

    createDownloadUrl: (path, expiresInSeconds) =>
      guard('createDownloadUrl', async () => {
        const { data, error } = await bucket().createSignedUrl(path, expiresInSeconds);
        if (error) fail('createDownloadUrl', error);
        return data!.signedUrl;
      }),

    createDownloadUrls: (paths, expiresInSeconds) =>
      guard('createDownloadUrls', async () => {
        const urls = new Map<string, string | null>();
        if (paths.length === 0) return urls;
        const { data, error } = await bucket().createSignedUrls(paths, expiresInSeconds);
        if (error) fail('createDownloadUrls', error);
        for (const entry of data!) {
          if (entry.path !== null) urls.set(entry.path, entry.error ? null : entry.signedUrl);
        }
        for (const path of paths) if (!urls.has(path)) urls.set(path, null);
        return urls;
      }),

    remove: (paths) =>
      guard('remove', async () => {
        if (paths.length === 0) return;
        const { error } = await bucket().remove(paths);
        if (error) fail('remove', error);
      }),
  };
}
