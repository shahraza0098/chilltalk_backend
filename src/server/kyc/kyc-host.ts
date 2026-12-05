import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { describeError, logger } from '@/lib/logger';
import { isInGoodStanding } from '@/server/hosts/host-access';
import type { MalwareScanner } from '@/server/security/malware-scanner';
import { getOrProvisionUser, type UserProfileDeps } from '@/server/users/user-profile';
import {
  acceptsMimeType,
  buildKycStoragePath,
  inspectKycDocument,
  KYC_DOCUMENT_TYPE_NAMES,
  KYC_MIME_TYPES,
  MAX_KYC_DOCUMENT_BYTES,
  MIN_KYC_DOCUMENT_BYTES,
  parseKycStoragePath,
  REQUIRED_KYC_DOCUMENT_TYPES,
  type KycDocumentType,
} from './kyc-documents';
import {
  KycObjectTooLargeError,
  KycStorageUnavailableError,
  SIGNED_UPLOAD_URL_TTL_SECONDS,
  type KycStorage,
} from './kyc-storage';
import { isAwaitingScan, scanKycDocument } from './kyc-scan';
import type { DocumentScanStatus, KycHostProfile, KycStatus, KycStore, KycTx, KycUser, StoredKycApplication, StoredKycDocument } from './kyc-store';

export type KycDeps = UserProfileDeps & {
  kyc: KycStore;
  storage: KycStorage;
  scanner: MalwareScanner;
  /** Injectable clock for tests. */
  now?: () => Date;
};

export const UPLOAD_URLS_PER_HOUR = 20;

const now = (deps: Pick<KycDeps, 'now'>) => deps.now?.() ?? new Date();

// ---------------------------------------------------------------------------
// Shared helpers (also used by the admin service)
// ---------------------------------------------------------------------------

export function storageUnavailable(): ApiError {
  return new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'Document storage is temporarily unavailable. Please try again.');
}

/** Runs a storage call, reporting an outage as 503. */
export async function withStorage<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof KycStorageUnavailableError) throw storageUnavailable();
    throw error;
  }
}

/** Deletes objects that the database no longer references. Failure leaves an orphan, never a dangling row. */
export async function removeObsoleteObjects(storage: KycStorage, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    await storage.remove(paths);
  } catch (error) {
    logger.error('Could not remove obsolete KYC objects; they are unreferenced and safe to purge', {
      count: paths.length,
      ...describeError(error),
    });
  }
}

/** Documents still needed before the application can be (re)submitted. */
export function missingDocumentTypes(application: StoredKycApplication | null, documents: StoredKycDocument[]): KycDocumentType[] {
  const current = documents.filter((d) => d.supersededAt === null);
  const missing = new Set<KycDocumentType>(
    REQUIRED_KYC_DOCUMENT_TYPES.filter((type) => !current.some((d) => d.documentType === type)),
  );
  if (application?.status === 'RESUBMISSION_REQUIRED') {
    for (const type of application.requestedDocumentTypes as KycDocumentType[]) {
      // A requested type is only satisfied by a document uploaded after the request.
      if (!current.some((d) => d.documentType === type && d.status === 'NOT_SUBMITTED')) missing.add(type);
    }
  }
  return KYC_DOCUMENT_TYPE_NAMES.filter((type) => missing.has(type));
}

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

export type KycDocumentResponse = {
  id: string;
  documentType: string;
  status: KycStatus;
  mimeType: string | null;
  sizeBytes: number | null;
  uploadedAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  /** Only CLEAN documents can be submitted or reviewed. */
  scanStatus: DocumentScanStatus;
};

export type KycNextAction = 'UPLOAD_DOCUMENTS' | 'WAIT_FOR_SCAN' | 'SUBMIT' | 'REPLACE_DOCUMENTS' | 'WAIT_FOR_REVIEW' | 'NONE';

export type MyKycResponse = {
  applicationId: string | null;
  status: KycStatus;
  submissionCount: number;
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  resubmissionReason: string | null;
  requestedDocumentTypes: string[];
  requiredDocumentTypes: string[];
  missingDocumentTypes: string[];
  /** Uploaded documents whose malware scan has not produced a usable result yet. */
  documentsAwaitingScan: string[];
  /** Documents that failed the malware scan for good (infected or unscannable): replace or delete them. */
  documentsFailingScan: string[];
  actionRequired: boolean;
  nextAction: KycNextAction;
  documents: KycDocumentResponse[];
};

const iso = (date: Date | null) => (date === null ? null : date.toISOString());

export function toKycDocumentResponse(document: StoredKycDocument): KycDocumentResponse {
  return {
    id: document.id,
    documentType: document.documentType,
    status: document.status,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    uploadedAt: document.createdAt.toISOString(),
    submittedAt: iso(document.submittedAt),
    reviewedAt: iso(document.reviewedAt),
    scanStatus: document.scanStatus,
  };
}

/** Current documents that block submission because they are not CLEAN, split by whether waiting helps. */
export function scanBlockers(documents: StoredKycDocument[]) {
  const current = documents.filter((d) => d.supersededAt === null && d.scanStatus !== 'CLEAN');
  return {
    awaiting: current.filter(isAwaitingScan),
    failing: current.filter((d) => !isAwaitingScan(d)),
  };
}

function nextActionFor(status: KycStatus, missing: string[], blockers: ReturnType<typeof scanBlockers>): KycNextAction {
  switch (status) {
    case 'NOT_SUBMITTED':
    case 'RESUBMISSION_REQUIRED':
      if (blockers.failing.length > 0) return 'REPLACE_DOCUMENTS';
      if (missing.length > 0) return status === 'NOT_SUBMITTED' ? 'UPLOAD_DOCUMENTS' : 'REPLACE_DOCUMENTS';
      return blockers.awaiting.length > 0 ? 'WAIT_FOR_SCAN' : 'SUBMIT';
    case 'PENDING':
    case 'UNDER_REVIEW':
      return 'WAIT_FOR_REVIEW';
    default:
      return 'NONE';
  }
}

function toMyKycResponse(application: StoredKycApplication | null, documents: StoredKycDocument[]): MyKycResponse {
  const status = application?.status ?? 'NOT_SUBMITTED';
  const current = documents.filter((d) => d.supersededAt === null);
  const missing = missingDocumentTypes(application, current);
  // Scan state only matters while the host can still change documents.
  const editable = status === 'NOT_SUBMITTED' || status === 'RESUBMISSION_REQUIRED';
  const blockers = editable ? scanBlockers(current) : { awaiting: [], failing: [] };
  const nextAction = nextActionFor(status, missing, blockers);
  return {
    applicationId: application?.id ?? null,
    status,
    submissionCount: application?.submissionCount ?? 0,
    submittedAt: iso(application?.submittedAt ?? null),
    reviewedAt: iso(application?.reviewedAt ?? null),
    rejectionReason: status === 'REJECTED' ? (application?.decisionReason ?? null) : null,
    resubmissionReason: status === 'RESUBMISSION_REQUIRED' ? (application?.decisionReason ?? null) : null,
    requestedDocumentTypes: status === 'RESUBMISSION_REQUIRED' ? [...(application?.requestedDocumentTypes ?? [])] : [],
    requiredDocumentTypes: [...REQUIRED_KYC_DOCUMENT_TYPES],
    missingDocumentTypes: missing,
    documentsAwaitingScan: blockers.awaiting.map((d) => d.documentType),
    documentsFailingScan: blockers.failing.map((d) => d.documentType),
    actionRequired: ['UPLOAD_DOCUMENTS', 'SUBMIT', 'REPLACE_DOCUMENTS'].includes(nextAction),
    nextAction,
    documents: current.map(toKycDocumentResponse),
  };
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

const EXTENSIONS_BY_MIME: Record<string, string[]> = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
};

export const uploadUrlRequestSchema = z
  .strictObject({
    documentType: z.enum(KYC_DOCUMENT_TYPE_NAMES),
    mimeType: z.enum(KYC_MIME_TYPES, { error: `File type must be one of ${KYC_MIME_TYPES.join(', ')}.` }),
    sizeBytes: z
      .number()
      .int()
      .min(MIN_KYC_DOCUMENT_BYTES, 'File is too small.')
      .max(MAX_KYC_DOCUMENT_BYTES, `File must be at most ${MAX_KYC_DOCUMENT_BYTES / (1024 * 1024)} MB.`),
    // Validated for consistency only; never stored (file names often contain ID numbers).
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .regex(/^[^\\/\p{Cc}\p{Cf}]+$/u, 'Invalid file name.'),
  })
  .superRefine((input, ctx) => {
    if (!acceptsMimeType(input.documentType, input.mimeType)) {
      ctx.addIssue({ code: 'custom', path: ['mimeType'], message: `${input.documentType} does not accept ${input.mimeType}.` });
    }
    const extension = input.fileName.split('.').pop()?.toLowerCase() ?? '';
    if (!EXTENSIONS_BY_MIME[input.mimeType]?.includes(extension)) {
      ctx.addIssue({ code: 'custom', path: ['fileName'], message: 'File extension does not match the file type.' });
    }
  });

export const confirmDocumentSchema = z.strictObject({
  storagePath: z.string().max(300),
});

export type UploadUrlRequest = z.output<typeof uploadUrlRequestSchema>;

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

function uploadNotFound(): ApiError {
  return new ApiError(404, 'KYC_UPLOAD_NOT_FOUND', 'No uploaded file was found for this upload. Upload the file, then confirm it.');
}

function invalidDocument(reason: string): ApiError {
  return new ApiError(422, 'KYC_INVALID_DOCUMENT', 'The uploaded file is not an accepted document.', { reason });
}

function documentNotFound(): ApiError {
  return new ApiError(404, 'KYC_DOCUMENT_NOT_FOUND', 'Document not found.');
}

/**
 * Resolves the caller to a host who may use KYC: an active account with a submitted host
 * application that was not rejected. `lock` row-locks the user for the rest of the transaction.
 */
async function loadKycHost(tx: KycTx, userId: string, lock: boolean): Promise<{ owner: KycUser; profile: KycHostProfile }> {
  const owner = lock ? await tx.lockUser(userId) : await tx.findUser(userId);
  if (owner === null || owner.deletedAt !== null) {
    throw new ApiError(404, 'USER_NOT_FOUND', 'No active account exists for this user.');
  }
  if (!isInGoodStanding(owner)) throw new ApiError(403, 'ACCOUNT_RESTRICTED', 'Your account is restricted.');
  const profile = await tx.findHostProfileByUserId(owner.id);
  if (profile === null) throw new ApiError(404, 'HOST_PROFILE_NOT_FOUND', 'You have not applied to become a host.');
  if (profile.verificationStatus === 'NOT_SUBMITTED') {
    throw new ApiError(403, 'HOST_APPLICATION_REQUIRED', 'Submit your host application before identity verification.');
  }
  if (profile.verificationStatus === 'REJECTED') {
    throw new ApiError(409, 'HOST_APPLICATION_REJECTED', 'Your host application was not approved.');
  }
  return { owner, profile };
}

/** Throws unless the host may add, replace or delete documents of `documentType` right now. */
function assertDocumentsEditable(application: StoredKycApplication, documentType: string): void {
  switch (application.status) {
    case 'NOT_SUBMITTED':
      return;
    case 'RESUBMISSION_REQUIRED':
      if (!application.requestedDocumentTypes.includes(documentType)) {
        throw new ApiError(409, 'KYC_NOT_EDITABLE', 'Only the documents the reviewer asked for can be changed.', {
          status: application.status,
          requestedDocumentTypes: [...application.requestedDocumentTypes],
        });
      }
      return;
    case 'PENDING':
    case 'UNDER_REVIEW':
      throw new ApiError(409, 'KYC_NOT_EDITABLE', 'Your documents are under review and cannot be changed.', {
        status: application.status,
      });
    default:
      throw new ApiError(409, 'KYC_NOT_EDITABLE', 'Your identity verification has been decided and cannot be changed.', {
        status: application.status,
      });
  }
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export type UploadUrlResponse = {
  documentType: KycDocumentType;
  storagePath: string;
  uploadUrl: string;
  token: string;
  method: 'PUT';
  headers: Record<string, string>;
  maxBytes: number;
  expiresInSeconds: number;
};

/**
 * Issues a one-time signed upload URL for a fresh object path in the host's own prefix. Nothing is
 * recorded as a document, and the application is not submitted.
 */
export async function requestUploadUrl(deps: KycDeps, clerkUserId: string, input: UploadUrlRequest): Promise<UploadUrlResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  const at = now(deps);
  return deps.kyc.transaction(async (tx) => {
    const { owner, profile } = await loadKycHost(tx, user.id, true);
    const application = await tx.ensureApplication(profile.id);
    assertDocumentsEditable(application, input.documentType);

    const recent = await tx.countAudit(owner.id, 'UPLOAD_URL_ISSUED', new Date(at.getTime() - 60 * 60 * 1000));
    if (recent >= UPLOAD_URLS_PER_HOUR) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many upload requests. Please try again later.', { retryAfterSeconds: 3600 });
    }

    const storagePath = buildKycStoragePath(profile.id, input.documentType, input.mimeType);
    const upload = await withStorage(() => deps.storage.createUploadUrl(storagePath));
    await tx.appendAudit({
      applicationId: application.id,
      actorUserId: owner.id,
      actorRole: 'HOST',
      action: 'UPLOAD_URL_ISSUED',
      metadata: { documentType: input.documentType, mimeType: input.mimeType },
    });
    return {
      documentType: input.documentType,
      storagePath,
      uploadUrl: upload.uploadUrl,
      token: upload.token,
      method: 'PUT',
      headers: { 'content-type': input.mimeType, 'x-upsert': 'false' },
      maxBytes: MAX_KYC_DOCUMENT_BYTES,
      expiresInSeconds: SIGNED_UPLOAD_URL_TTL_SECONDS,
    };
  });
}

/**
 * Records an uploaded file as a KYC document after checking that the path was issued to this host,
 * the object exists, and its bytes are an accepted document of the issued type. Confirming the
 * same path again returns the existing record. A new document replaces the host's current
 * document of the same type: a never-submitted one is discarded, a submitted one is kept as
 * superseded for the audit trail.
 */
export async function confirmDocument(
  deps: KycDeps,
  clerkUserId: string,
  storagePath: string,
): Promise<{ document: KycDocumentResponse; created: boolean }> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  const parsed = parseKycStoragePath(storagePath);

  // Checks that need no lock, so nothing is held while the file is downloaded and inspected.
  const precheck = await deps.kyc.transaction(async (tx) => {
    const { profile } = await loadKycHost(tx, user.id, false);
    // Paths are only valid inside the caller's own prefix; anything else is reported as missing.
    if (parsed === null || parsed.hostId !== profile.id) throw uploadNotFound();
    const existing = await tx.findDocumentByStorageKey(storagePath);
    if (existing !== null) return { profile, existing };
    const application = await tx.findApplicationByHost(profile.id);
    if (application === null) throw uploadNotFound();
    assertDocumentsEditable(application, parsed.documentType);
    return { profile, existing: null };
  });
  if (precheck.existing !== null) {
    if (precheck.existing.hostId !== precheck.profile.id) throw uploadNotFound();
    return { document: toKycDocumentResponse(precheck.existing), created: false };
  }
  const { documentType, mimeType } = parsed!;
  const hostId = precheck.profile.id;

  const stat = await withStorage(() => deps.storage.stat(storagePath));
  if (stat === null) throw uploadNotFound();
  let bytes: Uint8Array | null;
  if (stat.size !== null && stat.size > MAX_KYC_DOCUMENT_BYTES) {
    bytes = null;
  } else {
    try {
      bytes = await withStorage(() => deps.storage.read(storagePath, MAX_KYC_DOCUMENT_BYTES));
      if (bytes === null) throw uploadNotFound();
    } catch (error) {
      if (!(error instanceof KycObjectTooLargeError)) throw error;
      bytes = null;
    }
  }
  const check = bytes === null ? ({ ok: false, reason: 'TOO_LARGE' } as const) : inspectKycDocument(bytes, mimeType);
  if (!check.ok) {
    logger.warn('Rejected KYC upload', { hostProfileId: hostId, documentType, reason: check.reason });
    await removeObsoleteObjects(deps.storage, [storagePath]);
    throw invalidDocument(check.reason);
  }

  const at = now(deps);
  const result = await deps.kyc.transaction(async (tx) => {
    const { owner, profile } = await loadKycHost(tx, user.id, true);
    // Re-checked where the row is written: the path must sit in this host's own prefix.
    if (profile.id !== hostId || parsed!.hostId !== profile.id) throw uploadNotFound();
    const application = await tx.ensureApplication(profile.id);
    const duplicate = await tx.findDocumentByStorageKey(storagePath);
    if (duplicate !== null) return { document: duplicate, obsolete: [] as string[], created: false };
    assertDocumentsEditable(application, documentType);

    const previous = (await tx.listDocuments(profile.id)).filter((d) => d.documentType === documentType);
    const document = await tx.insertDocument({
      hostId: profile.id,
      documentType,
      storageKey: storagePath,
      documentHash: check.sha256,
      mimeType: check.mimeType,
      sizeBytes: check.sizeBytes,
      status: 'NOT_SUBMITTED',
      scanStatus: 'PENDING_SCAN',
    });
    const obsolete: string[] = [];
    for (const old of previous) {
      if (old.submittedAt === null) {
        await tx.deleteDocument(old.id);
        obsolete.push(old.storageKey);
      } else {
        await tx.updateDocument(old.id, { supersededAt: at });
      }
    }
    await tx.appendAudit({
      applicationId: application.id,
      documentId: document.id,
      actorUserId: owner.id,
      actorRole: 'HOST',
      action: previous.length > 0 ? 'DOCUMENT_REPLACED' : 'DOCUMENT_ADDED',
      metadata: {
        documentType,
        mimeType: check.mimeType,
        sizeBytes: check.sizeBytes,
        replacedDocumentIds: previous.map((d) => d.id),
      },
    });
    return { document, obsolete, created: true };
  });
  await removeObsoleteObjects(deps.storage, result.obsolete);
  if (!result.created) return { document: toKycDocumentResponse(result.document), created: false };

  // Scan now, with the bytes just verified. Any failure leaves the document unusable (fail closed)
  // and the sweep retries it; an unexpected error leaves it PENDING_SCAN for the sweep.
  let scanned: StoredKycDocument = result.document;
  try {
    const { document } = await scanKycDocument(deps, result.document.id, { bytes: bytes! });
    if (document !== null) scanned = document;
  } catch (error) {
    logger.error('KYC document scan could not run; left for the scan sweep', { documentId: result.document.id, ...describeError(error) });
  }
  return { document: toKycDocumentResponse(scanned), created: true };
}

/** Deletes a document that has never been submitted. Submitted documents can only be replaced. */
export async function deleteDocument(deps: KycDeps, clerkUserId: string, documentId: string): Promise<void> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  if (!/^[a-z0-9]{1,64}$/.test(documentId)) throw documentNotFound();
  const storageKey = await deps.kyc.transaction(async (tx) => {
    const { owner, profile } = await loadKycHost(tx, user.id, true);
    const application = await tx.ensureApplication(profile.id);
    const document = await tx.findDocument(documentId);
    if (document === null || document.hostId !== profile.id || document.supersededAt !== null) throw documentNotFound();
    assertDocumentsEditable(application, document.documentType);
    if (document.submittedAt !== null) {
      throw new ApiError(409, 'KYC_NOT_EDITABLE', 'A submitted document can only be replaced, not deleted.', {
        status: application.status,
      });
    }
    await tx.deleteDocument(document.id);
    await tx.appendAudit({
      applicationId: application.id,
      documentId: document.id,
      actorUserId: owner.id,
      actorRole: 'HOST',
      action: 'DOCUMENT_DELETED',
      metadata: { documentType: document.documentType },
    });
    return document.storageKey;
  });
  await removeObsoleteObjects(deps.storage, [storageKey]);
}

/** Submits (or resubmits) the host's KYC documents for admin review. */
export async function submitKyc(deps: KycDeps, clerkUserId: string): Promise<MyKycResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  const at = now(deps);
  return deps.kyc.transaction(async (tx) => {
    const { owner, profile } = await loadKycHost(tx, user.id, true);
    const application = await tx.ensureApplication(profile.id);
    if (application.status === 'PENDING' || application.status === 'UNDER_REVIEW') {
      throw new ApiError(409, 'KYC_ALREADY_SUBMITTED', 'Your documents are already awaiting review.', { status: application.status });
    }
    if (application.status !== 'NOT_SUBMITTED' && application.status !== 'RESUBMISSION_REQUIRED') {
      throw new ApiError(409, 'KYC_NOT_EDITABLE', 'Your identity verification has been decided and cannot be resubmitted.', {
        status: application.status,
      });
    }

    const documents = await tx.listDocuments(profile.id);
    const missing = missingDocumentTypes(application, documents);
    if (missing.length > 0) {
      throw new ApiError(422, 'KYC_INCOMPLETE', 'Upload all required documents before submitting.', { missingDocumentTypes: missing });
    }
    const blockers = scanBlockers(documents);
    if (blockers.awaiting.length > 0 || blockers.failing.length > 0) {
      throw new ApiError(422, 'KYC_DOCUMENTS_NOT_CLEAN', 'Every document must pass the malware scan before submitting.', {
        documentsAwaitingScan: blockers.awaiting.map((d) => d.documentType),
        documentsFailingScan: blockers.failing.map((d) => d.documentType),
      });
    }

    const updatedDocuments: StoredKycDocument[] = [];
    for (const document of documents) {
      updatedDocuments.push(await tx.updateDocument(document.id, { status: 'PENDING', submittedAt: document.submittedAt ?? at }));
    }
    const resubmission = application.status === 'RESUBMISSION_REQUIRED';
    const updated = await tx.updateApplication(application.id, {
      status: 'PENDING',
      submittedAt: at,
      submissionCount: application.submissionCount + 1,
      version: application.version + 1,
      reviewedAt: null,
      reviewedBy: null,
      decisionReason: null,
      requestedDocumentTypes: [],
    });
    await tx.appendAudit({
      applicationId: application.id,
      actorUserId: owner.id,
      actorRole: 'HOST',
      action: resubmission ? 'RESUBMITTED' : 'SUBMITTED',
      metadata: { submission: updated.submissionCount, documentTypes: documents.map((d) => d.documentType) },
    });
    logger.info('KYC submitted for review', { hostProfileId: profile.id, applicationId: application.id, resubmission });
    return toMyKycResponse(updated, updatedDocuments);
  });
}

/** The caller's KYC status and current documents. */
export async function getMyKyc(deps: KycDeps, clerkUserId: string): Promise<MyKycResponse> {
  const user = await getOrProvisionUser(deps, clerkUserId);
  return deps.kyc.transaction(async (tx) => {
    const { profile } = await loadKycHost(tx, user.id, false);
    const application = await tx.findApplicationByHost(profile.id);
    const documents = application === null ? [] : await tx.listDocuments(profile.id);
    return toMyKycResponse(application, documents);
  });
}
