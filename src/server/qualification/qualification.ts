import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { isUniqueViolation } from '@/lib/db-errors';
import { logger } from '@/lib/logger';
import {
  eligibleSeconds,
  NEW_ACCOUNT_AGE_MS,
  QUALIFICATION_REQUIRED_SECONDS,
  REPEATED_CUSTOMER_THRESHOLD,
  REPEATED_CUSTOMER_WINDOW_MS,
  requiredSecondsFor,
  type QualificationFlag,
  type QualificationStatus,
} from './qualification-rules';
import type { CallStatus, QualificationCall, QualificationStore, StoredQualification, StoredQualificationEntry } from './qualification-store';

/**
 * Free-call qualification (docs/adr/0004-qualification-from-trusted-events.md).
 *
 * `recordConnectionEvent` and `settleQualificationCall` are server-side contracts for the calling
 * module (LiveKit webhooks after signature verification). They are not reachable over HTTP and
 * never accept durations: only participant JOINED/LEFT events with their own times.
 */

export type QualificationDeps = { qualification: QualificationStore; now?: () => Date };

const now = (deps: Pick<QualificationDeps, 'now'>) => deps.now?.() ?? new Date();

/** Calls in these states are over and can be settled. */
const TERMINAL: ReadonlySet<CallStatus> = new Set(['COMPLETED', 'REJECTED', 'MISSED', 'CANCELLED', 'FAILED']);
/** Event times further ahead than this are refused (clock skew between servers). */
const MAX_FUTURE_SKEW_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Trusted connection events
// ---------------------------------------------------------------------------

export const connectionEventSchema = z.strictObject({
  /** The provider's unique event id (e.g. the LiveKit webhook event id). Duplicates are ignored. */
  eventId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
  callId: z.string().regex(/^[a-z0-9]{1,64}$/),
  userId: z.string().min(1).max(64),
  role: z.enum(['HOST', 'CUSTOMER']),
  type: z.enum(['JOINED', 'LEFT']),
  occurredAt: z.date(),
});

export type ConnectionEventInput = z.input<typeof connectionEventSchema>;

export type RecordEventResult =
  | { outcome: 'RECORDED' }
  | { outcome: 'DUPLICATE' }
  | { outcome: 'REJECTED'; reason: 'CALL_NOT_FOUND' | 'INVALID_PARTICIPANT' | 'EVENT_IN_FUTURE' | 'CALL_ALREADY_SETTLED' | 'INVALID_EVENT' };

/** `CallEvent.eventKey` for a connection event; namespaced so other event kinds cannot collide. */
export function connectionEventKey(eventId: string): string {
  return `participant:${eventId}`;
}

/**
 * Records one participant connection event. Idempotent: the same event id twice is a DUPLICATE and
 * changes nothing. The participant must be the call's customer or its host, in that role. Events
 * may arrive in any order; settlement sorts them.
 */
export async function recordConnectionEvent(deps: QualificationDeps, input: ConnectionEventInput): Promise<RecordEventResult> {
  const parsed = connectionEventSchema.safeParse(input);
  if (!parsed.success) return { outcome: 'REJECTED', reason: 'INVALID_EVENT' };
  const event = parsed.data;
  const at = now(deps);
  const eventKey = connectionEventKey(event.eventId);
  try {
    return await deps.qualification.transaction(async (tx): Promise<RecordEventResult> => {
      if (await tx.eventExists(eventKey)) return { outcome: 'DUPLICATE' };
      const call = await tx.findCall(event.callId);
      if (call === null) return { outcome: 'REJECTED', reason: 'CALL_NOT_FOUND' };
      const expectedUser = event.role === 'CUSTOMER' ? call.customerId : call.hostUserId;
      if (event.userId !== expectedUser) return { outcome: 'REJECTED', reason: 'INVALID_PARTICIPANT' };
      if (event.occurredAt.getTime() > at.getTime() + MAX_FUTURE_SKEW_MS) return { outcome: 'REJECTED', reason: 'EVENT_IN_FUTURE' };
      if ((await tx.findEntryByCall(call.id)) !== null) return { outcome: 'REJECTED', reason: 'CALL_ALREADY_SETTLED' };
      await tx.insertEvent({ eventKey, callId: call.id, type: event.type, role: event.role, userId: event.userId, occurredAt: event.occurredAt });
      return { outcome: 'RECORDED' };
    });
  } catch (error) {
    // A concurrent delivery of the same event inserted it first.
    if (isUniqueViolation(error)) return { outcome: 'DUPLICATE' };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export type SettlementResult =
  | { outcome: 'SETTLED' | 'ALREADY_SETTLED'; entry: StoredQualificationEntry; qualification: StoredQualification }
  /** Paid calls do not count toward qualification and are not recorded. */
  | { outcome: 'NOT_APPLICABLE' };

function exclusionFor(call: QualificationCall): QualificationFlag | null {
  if (call.isTest) return 'TEST_CALL';
  if (call.status !== 'COMPLETED') return 'CALL_NOT_COMPLETED';
  if (call.customerId === call.hostUserId) return 'SELF_CALL';
  if (call.connectedAt === null || call.endedAt === null || call.endedAt <= call.connectedAt) return 'NEVER_CONNECTED';
  return null;
}

/**
 * Settles an ended free-qualification call, exactly once. The eligible time is the verified
 * overlap of host and customer connections inside the call's connected window. Excluded calls are
 * recorded with 0 seconds and the reason, so the outcome is final and auditable. Settlements of one
 * host are serialized on their qualification row; the unique `callId` refuses a second entry.
 */
export async function settleQualificationCall(deps: QualificationDeps, callId: string): Promise<SettlementResult> {
  const at = now(deps);
  try {
    return await deps.qualification.transaction(async (tx): Promise<SettlementResult> => {
      const call = await tx.findCall(callId);
      if (call === null) throw new ApiError(404, 'CALL_NOT_FOUND', 'Call not found.');
      if (call.billingMode !== 'FREE_QUALIFICATION') return { outcome: 'NOT_APPLICABLE' };
      if (!TERMINAL.has(call.status)) throw new ApiError(409, 'CALL_NOT_ENDED', 'The call has not ended yet.', { status: call.status });

      const qualification = await tx.lockQualification(call.hostId, QUALIFICATION_REQUIRED_SECONDS);
      const existing = await tx.findEntryByCall(call.id);
      if (existing !== null) return { outcome: 'ALREADY_SETTLED', entry: existing, qualification };

      const flags: QualificationFlag[] = [];
      let seconds = 0;
      const exclusion = exclusionFor(call);
      if (exclusion !== null) {
        flags.push(exclusion);
      } else {
        const counted = eligibleSeconds(await tx.listConnectionEvents(call.id), call.connectedAt!, call.endedAt!);
        if (counted === null) flags.push('INVALID_EVENT_SEQUENCE');
        else seconds = counted;
      }

      if (seconds > 0) {
        const since = new Date(call.connectedAt!.getTime() - REPEATED_CUSTOMER_WINDOW_MS);
        if ((await tx.countCountedEntries(qualification.id, call.customerId, since)) >= REPEATED_CUSTOMER_THRESHOLD) {
          flags.push('REPEATED_CUSTOMER');
        }
        const customerCreatedAt = await tx.findUserCreatedAt(call.customerId);
        if (customerCreatedAt !== null && call.connectedAt!.getTime() - customerCreatedAt.getTime() < NEW_ACCOUNT_AGE_MS) {
          flags.push('NEW_CUSTOMER_ACCOUNT');
        }
      }

      const entry = await tx.insertEntry({
        qualificationId: qualification.id,
        callId: call.id,
        customerId: call.customerId,
        eligibleSeconds: seconds,
        verifiedAt: at,
        flags,
      });

      const completedSeconds = qualification.completedSeconds + seconds;
      let status: QualificationStatus = qualification.status;
      let { startedAt, completedAt } = qualification;
      if (seconds > 0 && status === 'NOT_STARTED') {
        status = 'QUALIFYING';
        startedAt = at;
      }
      if (status !== 'QUALIFICATION_COMPLETED' && completedSeconds >= requiredSecondsFor(qualification.requiredSeconds)) {
        status = 'QUALIFICATION_COMPLETED';
        completedAt = at;
      }
      const updated = await tx.updateQualification(qualification.id, { completedSeconds, status, startedAt, completedAt });
      logger.info('Qualification call settled', { callId: call.id, hostProfileId: call.hostId, eligibleSeconds: seconds, flags: flags.join(',') });
      return { outcome: 'SETTLED', entry, qualification: updated };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // A concurrent settlement of the same call won; report its entry.
    return deps.qualification.transaction(async (tx) => {
      const call = await tx.findCall(callId);
      const entry = await tx.findEntryByCall(callId);
      if (call === null || entry === null) throw error;
      return { outcome: 'ALREADY_SETTLED', entry, qualification: await tx.lockQualification(call.hostId, QUALIFICATION_REQUIRED_SECONDS) };
    });
  }
}

// ---------------------------------------------------------------------------
// Progress views
// ---------------------------------------------------------------------------

export function toProgress(qualification: StoredQualification | null) {
  const required = requiredSecondsFor(qualification?.requiredSeconds);
  const completed = qualification?.completedSeconds ?? 0;
  return {
    status: qualification?.status ?? ('NOT_STARTED' as QualificationStatus),
    requiredSeconds: required,
    completedSeconds: completed,
    remainingSeconds: Math.max(0, required - completed),
    startedAt: qualification?.startedAt?.toISOString() ?? null,
    completedAt: qualification?.completedAt?.toISOString() ?? null,
  };
}

/** Whether qualification is complete: status and seconds both, never one alone. */
export function isQualified(qualification: StoredQualification | null): boolean {
  return (
    qualification !== null &&
    qualification.status === 'QUALIFICATION_COMPLETED' &&
    qualification.completedSeconds >= requiredSecondsFor(qualification.requiredSeconds)
  );
}
