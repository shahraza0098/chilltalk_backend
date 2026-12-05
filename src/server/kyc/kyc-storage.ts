import {
  createSupabaseBucketStorage,
  StorageObjectTooLargeError,
  StorageUnavailableError,
  type BucketStorage,
} from '@/server/storage/bucket-storage';

/**
 * The private KYC document bucket. The generic adapter lives in `@/server/storage/bucket-storage`;
 * these names are kept for the KYC module.
 */

export const KYC_BUCKET = process.env.KYC_STORAGE_BUCKET || 'host-kyc-documents';

export { SIGNED_UPLOAD_URL_TTL_SECONDS } from '@/server/storage/bucket-storage';
/** Admin document links expire quickly; they are re-issued on every review page load. */
export const SIGNED_DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

export type KycStorage = BucketStorage;
export const KycStorageUnavailableError = StorageUnavailableError;
export type KycStorageUnavailableError = StorageUnavailableError;
export const KycObjectTooLargeError = StorageObjectTooLargeError;
export type KycObjectTooLargeError = StorageObjectTooLargeError;

export const supabaseKycStorage: KycStorage = createSupabaseBucketStorage(KYC_BUCKET);
