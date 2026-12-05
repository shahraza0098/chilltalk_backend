import { createHash } from 'node:crypto';
import { describeError, logger } from '@/lib/logger';
import { MalwareScanError, type MalwareScanner, type ScanVerdict } from '@/server/security/malware-scanner';
import { MAX_KYC_DOCUMENT_BYTES } from './kyc-documents';
import { KycObjectTooLargeError, KycStorageUnavailableError, type KycStorage } from './kyc-storage';
import type { DocumentScanStatus, KycAuditAction, KycAuditMetadata, KycStore, KycTx, StoredKycDocument } from './kyc-store';

/**
 * Malware scanning of KYC documents.
 *
 * State machine per document:  PENDING_SCAN -> SCANNING -> CLEAN | INFECTED | SCAN_FAILED
 *
 * - A scan is claimed under a row lock (PENDING_SCAN / retryable SCAN_FAILED / stuck SCANNING ->
 *   SCANNING, attempt + 1), so two workers never scan the same document at once.
 * - The result is written only if the document is still SCANNING under the same attempt number,
 *   so a stale or recovered worker cannot overwrite a newer outcome.
 * - Only CLEAN documents can be submitted, approved or downloaded. Everything else fails closed.
 * - Infected objects are deleted from storage; the row and audit events are kept as evidence.
 * - Transient failures are retried by the sweep with exponential backoff, at most MAX_SCAN_ATTEMPTS.
 */

export type ScanDeps = { kyc: KycStore; storage: KycStorage; scanner: MalwareScanner; now?: () => Date };

export const SCANNER_ACTOR_ID = 'system:malware-scanner';
export const MAX_SCAN_ATTEMPTS = 5;
/** A SCANNING document older than this is treated as abandoned by a crashed worker. */
export const STUCK_SCAN_AFTER_MS = 10 * 60 * 1000;
/** The sweep leaves freshly confirmed documents to the request that is scanning them. */
export const PENDING_SCAN_GRACE_MS = 2 * 60 * 1000;

/** Failure codes stored in `scanDetail` when status is SCAN_FAILED. */
export type ScanFailure =
  | 'NOT_CONFIGURED'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'PROTOCOL_ERROR'
  | 'STORAGE_UNAVAILABLE'
  | 'STUCK'
  | 'TOO_LARGE'
  | 'OBJECT_MISSING'
  | 'INTEGRITY_MISMATCH'
  | 'ATTEMPTS_EXHAUSTED';

const RETRYABLE: ReadonlySet<string> = new Set<ScanFailure>([
  'NOT_CONFIGURED',
  'UNAVAILABLE',
  'TIMEOUT',
  'PROTOCOL_ERROR',
  'STORAGE_UNAVAILABLE',
  'STUCK',
]);

const now = (deps: Pick<ScanDeps, 'now'>) => deps.now?.() ?? new Date();

/** Delay before retry `attempts + 1`: 1, 2, 4, 8 ... minutes, capped at one hour. */
export function retryDelayMs(attempts: number): number {
  return Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** Math.max(0, attempts - 1));
}

/** True when a SCAN_FAILED document may still be retried automatically. */
export function isRetryableFailure(document: Pick<StoredKycDocument, 'scanStatus' | 'scanDetail' | 'scanAttempts'>): boolean {
  return document.scanStatus === 'SCAN_FAILED' && RETRYABLE.has(document.scanDetail ?? '') && document.scanAttempts < MAX_SCAN_ATTEMPTS;
}

/** A document still waiting for a usable verdict (pending, running, or failed but retryable). */
export function isAwaitingScan(document: Pick<StoredKycDocument, 'scanStatus' | 'scanDetail' | 'scanAttempts'>): boolean {
  return document.scanStatus === 'PENDING_SCAN' || document.scanStatus === 'SCANNING' || isRetryableFailure(document);
}

export type ScanOutcome =
  | 'CLEAN'
  | 'INFECTED'
  | 'SCAN_FAILED'
  /** Already CLEAN or INFECTED; nothing to do (idempotent). */
  | 'ALREADY_FINAL'
  /** Another worker holds a live claim on this document. */
  | 'IN_PROGRESS'
  /** Missing, superseded, or failed permanently; not scanned. */
  | 'NOT_ELIGIBLE';

type Claim = { document: StoredKycDocument; attempt: number };

async function audit(tx: KycTx, document: StoredKycDocument, action: KycAuditAction, metadata: KycAuditMetadata) {
  const application = await tx.findApplicationByHost(document.hostId);
  if (application === null) return;
  await tx.appendAudit({
    applicationId: application.id,
    documentId: document.id,
    actorUserId: SCANNER_ACTOR_ID,
    actorRole: 'SYSTEM',
    action,
    metadata: { documentType: document.documentType, ...metadata },
  });
}

/** Claims the document for one scan attempt, or explains why it cannot be scanned now. */
async function claim(deps: ScanDeps, documentId: string): Promise<Claim | { outcome: ScanOutcome; document: StoredKycDocument | null }> {
  const at = now(deps);
  return deps.kyc.transaction(async (tx) => {
    const document = await tx.lockDocument(documentId);
    if (document === null || document.supersededAt !== null) return { outcome: 'NOT_ELIGIBLE' as const, document };
    switch (document.scanStatus) {
      case 'CLEAN':
      case 'INFECTED':
        return { outcome: 'ALREADY_FINAL' as const, document };
      case 'SCANNING':
        if (document.scanStartedAt !== null && at.getTime() - document.scanStartedAt.getTime() < STUCK_SCAN_AFTER_MS) {
          return { outcome: 'IN_PROGRESS' as const, document };
        }
        logger.warn('Recovering a stuck KYC document scan', { documentId: document.id, attempt: document.scanAttempts });
        break;
      case 'SCAN_FAILED':
        if (!isRetryableFailure(document)) return { outcome: 'NOT_ELIGIBLE' as const, document };
        break;
      case 'PENDING_SCAN':
        break;
    }
    if (document.scanAttempts >= MAX_SCAN_ATTEMPTS) {
      const failed = await tx.updateDocument(document.id, { scanStatus: 'SCAN_FAILED', scanDetail: 'ATTEMPTS_EXHAUSTED', scannedAt: at });
      await audit(tx, failed, 'DOCUMENT_SCAN_FAILED', { failure: 'ATTEMPTS_EXHAUSTED', attempts: document.scanAttempts });
      return { outcome: 'SCAN_FAILED' as const, document: failed };
    }
    const attempt = document.scanAttempts + 1;
    const claimed = await tx.updateDocument(document.id, { scanStatus: 'SCANNING', scanStartedAt: at, scanAttempts: attempt });
    return { document: claimed, attempt };
  });
}

/** Reads the object and checks it is the exact file that was verified at confirmation. */
async function loadBytes(deps: ScanDeps, document: StoredKycDocument): Promise<Uint8Array | ScanFailure> {
  let bytes: Uint8Array | null;
  try {
    bytes = await deps.storage.read(document.storageKey, MAX_KYC_DOCUMENT_BYTES);
  } catch (error) {
    if (error instanceof KycObjectTooLargeError) return 'TOO_LARGE';
    if (error instanceof KycStorageUnavailableError) return 'STORAGE_UNAVAILABLE';
    throw error;
  }
  if (bytes === null) return 'OBJECT_MISSING';
  return bytes;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Scans one document. Idempotent: CLEAN / INFECTED documents and documents with a live claim
 * are left alone. `bytes` may be passed when the caller has just read and verified the object
 * (document confirmation); they are still checked against the stored hash.
 */
export async function scanKycDocument(
  deps: ScanDeps,
  documentId: string,
  options: { bytes?: Uint8Array } = {},
): Promise<{ outcome: ScanOutcome; document: StoredKycDocument | null }> {
  const claimed = await claim(deps, documentId);
  if (!('attempt' in claimed)) return claimed;
  const { document, attempt } = claimed;

  let verdict: ScanVerdict | null = null;
  let failure: ScanFailure | null = null;
  const bytes = options.bytes ?? (await loadBytes(deps, document));
  if (typeof bytes === 'string') {
    failure = bytes;
  } else if (document.documentHash === null || sha256(bytes) !== document.documentHash) {
    failure = 'INTEGRITY_MISMATCH';
  } else {
    try {
      verdict = await deps.scanner.scan(bytes);
    } catch (error) {
      if (!(error instanceof MalwareScanError)) throw error;
      failure = error.code;
    }
  }

  const at = now(deps);
  const finished = await deps.kyc.transaction(async (tx) => {
    const current = await tx.lockDocument(document.id);
    // Superseded, deleted, or reclaimed by another attempt since we started: leave it alone.
    if (current === null || current.scanStatus !== 'SCANNING' || current.scanAttempts !== attempt) return null;

    let status: DocumentScanStatus;
    let updated: StoredKycDocument;
    if (verdict?.result === 'CLEAN') {
      status = 'CLEAN';
      updated = await tx.updateDocument(current.id, { scanStatus: status, scannedAt: at, scanEngine: verdict.engine, scanDetail: null });
      await audit(tx, updated, 'DOCUMENT_SCAN_CLEAN', { engine: verdict.engine, attempt });
    } else if (verdict?.result === 'INFECTED') {
      status = 'INFECTED';
      updated = await tx.updateDocument(current.id, {
        scanStatus: status,
        scannedAt: at,
        scanEngine: verdict.engine,
        scanDetail: verdict.signature,
      });
      await audit(tx, updated, 'DOCUMENT_INFECTED', { engine: verdict.engine, signature: verdict.signature, attempt });
    } else {
      status = 'SCAN_FAILED';
      updated = await tx.updateDocument(current.id, { scanStatus: status, scannedAt: at, scanDetail: failure });
      await audit(tx, updated, 'DOCUMENT_SCAN_FAILED', { failure, attempt, retryable: isRetryableFailure(updated) });
    }
    return { status, document: updated };
  });
  if (finished === null) return { outcome: 'IN_PROGRESS', document: null };

  const context = { documentId: document.id, hostProfileId: document.hostId, attempt };
  if (finished.status === 'INFECTED') {
    logger.warn('Malware detected in KYC document; object quarantined by deletion', { ...context, signature: finished.document.scanDetail });
    try {
      await deps.storage.remove([document.storageKey]);
    } catch (error) {
      // The row is INFECTED, so no link is ever issued; the object is still private. Alert on this.
      logger.error('Could not delete infected KYC object; it remains private and unreachable', { ...context, ...describeError(error) });
    }
  } else if (finished.status === 'SCAN_FAILED') {
    logger.warn('KYC document scan failed', { ...context, failure, retryable: isRetryableFailure(finished.document) });
  }
  return { outcome: finished.status, document: finished.document };
}

// ---------------------------------------------------------------------------
// Sweep: retries, stuck-scan recovery, monitoring
// ---------------------------------------------------------------------------

function isDue(document: StoredKycDocument, at: Date): boolean {
  const age = (date: Date | null) => (date === null ? Infinity : at.getTime() - date.getTime());
  switch (document.scanStatus) {
    case 'PENDING_SCAN':
      return age(document.createdAt) >= PENDING_SCAN_GRACE_MS;
    case 'SCANNING':
      return age(document.scanStartedAt) >= STUCK_SCAN_AFTER_MS;
    case 'SCAN_FAILED':
      return isRetryableFailure(document) && age(document.scannedAt) >= retryDelayMs(document.scanAttempts);
    default:
      return false;
  }
}

export type ScanReport = {
  counts: Partial<Record<DocumentScanStatus, number>>;
  /** SCANNING longer than STUCK_SCAN_AFTER_MS: a worker died mid-scan. */
  stuck: number;
  /** SCAN_FAILED with no automatic retry left: needs an operator or a re-upload. */
  permanentlyFailed: number;
  /** PENDING_SCAN, or retryable SCAN_FAILED, waiting for the sweep. */
  awaitingRetry: number;
};

export async function scanReport(deps: Pick<ScanDeps, 'kyc' | 'now'>): Promise<ScanReport> {
  const at = now(deps);
  return deps.kyc.transaction(async (tx) => {
    const counts = await tx.countDocumentsByScanStatus();
    const open = await tx.listDocumentsNeedingScan(1000);
    return {
      counts,
      stuck: open.filter((d) => d.scanStatus === 'SCANNING' && isDue(d, at)).length,
      permanentlyFailed: open.filter((d) => d.scanStatus === 'SCAN_FAILED' && !isRetryableFailure(d)).length,
      awaitingRetry: open.filter((d) => d.scanStatus === 'PENDING_SCAN' || isRetryableFailure(d)).length,
    };
  });
}

/**
 * Scans every document that is due: pending scans the original request never finished, stuck
 * scans, and retryable failures whose backoff has elapsed. Documents are processed one at a time
 * to bound scanner and memory load. Safe to run concurrently with itself and with confirmations.
 */
export async function runScanSweep(deps: ScanDeps, { limit = 20 } = {}) {
  const at = now(deps);
  const candidates = await deps.kyc.transaction((tx) => tx.listDocumentsNeedingScan(limit * 5));
  const due = candidates.filter((d) => isDue(d, at)).slice(0, limit);
  const results: Array<{ documentId: string; outcome: ScanOutcome | 'ERROR' }> = [];
  for (const document of due) {
    try {
      const { outcome } = await scanKycDocument(deps, document.id);
      results.push({ documentId: document.id, outcome });
    } catch (error) {
      // E.g. a database error mid-scan: the document stays SCANNING and is recovered as stuck later.
      logger.error('KYC scan sweep could not process a document', { documentId: document.id, ...describeError(error) });
      results.push({ documentId: document.id, outcome: 'ERROR' });
    }
  }
  return { processed: results, report: await scanReport(deps) };
}
