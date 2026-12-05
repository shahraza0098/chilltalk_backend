/**
 * Free-call qualification arithmetic. Pure functions over trusted connection events: no clock, no
 * storage. See docs/adr/0004-qualification-from-trusted-events.md.
 */

/** Verified connected conversation a host needs before monetization can be activated. */
export const QUALIFICATION_REQUIRED_SECONDS = 3600;

/** A customer with this many earlier counted calls to the same host within the window is flagged. */
export const REPEATED_CUSTOMER_THRESHOLD = 3;
export const REPEATED_CUSTOMER_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A customer account younger than this when the call connected is flagged. */
export const NEW_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;

export type ParticipantRole = 'HOST' | 'CUSTOMER';
export type ConnectionEventType = 'JOINED' | 'LEFT';

export type ConnectionEvent = { eventKey: string; role: ParticipantRole; type: ConnectionEventType; occurredAt: Date };

/** Exclusion reasons (the call counts 0 seconds) and fraud signals (the call counts, flagged for review). */
export type QualificationFlag =
  | 'TEST_CALL'
  | 'CALL_NOT_COMPLETED'
  | 'SELF_CALL'
  | 'NEVER_CONNECTED'
  | 'INVALID_EVENT_SEQUENCE'
  | 'REPEATED_CUSTOMER'
  | 'NEW_CUSTOMER_ACCOUNT';

export type QualificationStatus = 'NOT_STARTED' | 'QUALIFYING' | 'QUALIFICATION_COMPLETED';

/** Never below the platform rule, whatever a stored row says. */
export function requiredSecondsFor(storedRequiredSeconds: number | null | undefined): number {
  return Math.max(storedRequiredSeconds ?? 0, QUALIFICATION_REQUIRED_SECONDS);
}

/** Half-open interval [start, end) in epoch milliseconds. */
export type Interval = { start: number; end: number };

/**
 * One participant's connected intervals, rebuilt from their events in time order. Events may have
 * arrived in any order. JOINED opens an interval and LEFT closes it; a JOINED while connected or a
 * LEFT while disconnected makes the sequence invalid (null). Events at the same instant are applied
 * in whichever order keeps the sequence valid (a reconnect logged as LEFT and JOINED in one
 * millisecond). An interval still open is closed at `windowEnd`. Everything is clipped to
 * [windowStart, windowEnd].
 */
export function buildIntervals(events: readonly ConnectionEvent[], windowStart: Date, windowEnd: Date): Interval[] | null {
  const sorted = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.eventKey.localeCompare(b.eventKey));
  const intervals: Interval[] = [];
  let openedAt: number | null = null;

  for (let i = 0; i < sorted.length; ) {
    const time = sorted[i]!.occurredAt.getTime();
    const group: ConnectionEventType[] = [];
    while (i < sorted.length && sorted[i]!.occurredAt.getTime() === time) group.push(sorted[i++]!.type);
    let joins = group.filter((t) => t === 'JOINED').length;
    let leaves = group.length - joins;
    while (joins + leaves > 0) {
      if (openedAt !== null && leaves > 0) {
        intervals.push({ start: openedAt, end: time });
        openedAt = null;
        leaves--;
      } else if (openedAt === null && joins > 0) {
        openedAt = time;
        joins--;
      } else {
        return null;
      }
    }
  }
  if (openedAt !== null) intervals.push({ start: openedAt, end: windowEnd.getTime() });

  const lo = windowStart.getTime();
  const hi = windowEnd.getTime();
  return intervals
    .map((interval) => ({ start: Math.max(interval.start, lo), end: Math.min(interval.end, hi) }))
    .filter((interval) => interval.end > interval.start);
}

/** Total time covered by both lists (each sorted and non-overlapping, as `buildIntervals` returns). */
export function overlapMs(a: readonly Interval[], b: readonly Interval[]): number {
  let total = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i]!.start, b[j]!.start);
    const end = Math.min(a[i]!.end, b[j]!.end);
    if (end > start) total += end - start;
    if (a[i]!.end < b[j]!.end) i++;
    else j++;
  }
  return total;
}

/**
 * Seconds both participants were connected together within the call's connected window, floored.
 * Null when either participant's event sequence is invalid.
 */
export function eligibleSeconds(events: readonly ConnectionEvent[], connectedAt: Date, endedAt: Date): number | null {
  const host = buildIntervals(
    events.filter((e) => e.role === 'HOST'),
    connectedAt,
    endedAt,
  );
  const customer = buildIntervals(
    events.filter((e) => e.role === 'CUSTOMER'),
    connectedAt,
    endedAt,
  );
  if (host === null || customer === null) return null;
  return Math.floor(overlapMs(host, customer) / 1000);
}
