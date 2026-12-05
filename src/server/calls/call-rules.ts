import { buildIntervals, eligibleSeconds, type ConnectionEvent, type ParticipantRole } from '@/server/qualification/qualification-rules';
import type { CallStatus } from '@/server/qualification/qualification-store';

/**
 * Call lifecycle rules and billing arithmetic. Pure functions: no clock, no storage.
 *
 *   REQUESTED --host accepts--> ACCEPTED --first participant joins--> CONNECTING --both connected--> ACTIVE --end--> COMPLETED
 *   REQUESTED --host rejects--> REJECTED | --customer cancels--> CANCELLED | --no answer in time--> MISSED
 *   ACCEPTED / CONNECTING --customer cancels--> CANCELLED | --no connection in time / room error--> FAILED
 *
 * COMPLETED is the "ended" state (the existing CallStatus value; no separate ENDED value exists).
 */

export const RING_TIMEOUT_SECONDS = 45;
/** Accepted calls that never get both participants connected fail after this. */
export const CONNECT_TIMEOUT_SECONDS = 90;
/** An active call ends when the participants have not been connected together for this long. */
export const DISCONNECT_GRACE_SECONDS = 60;
export const MAX_CALL_SECONDS = 4 * 60 * 60;
/** LiveKit tokens are short-lived; clients ask for a new one to reconnect. */
export const TOKEN_TTL_SECONDS = 10 * 60;
/** Customers may request this many calls per window. */
export const CALL_REQUESTS_PER_WINDOW = 10;
export const CALL_REQUEST_WINDOW_MS = 10 * 60 * 1000;
/** Coin holds for call minutes outlive the longest possible call, so no other process releases them mid-call. */
export const CALL_HOLD_TTL_MS = (MAX_CALL_SECONDS + 3600) * 1000;

export const OPEN_STATUSES: readonly CallStatus[] = ['REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE'];
export const TERMINAL_STATUSES: readonly CallStatus[] = ['COMPLETED', 'REJECTED', 'MISSED', 'CANCELLED', 'FAILED'];

export function isOpen(status: CallStatus): boolean {
  return OPEN_STATUSES.includes(status);
}

/**
 * Billed intervals for a connected duration: one per started interval (60 s by default).
 * 20 s → 1, 60 s → 1, 61 s → 2, 125 s → 3, 180 s → 3, 181 s → 4.
 */
export function billableIntervals(connectedSeconds: number, intervalSeconds = 60): number {
  if (!Number.isInteger(intervalSeconds) || intervalSeconds <= 0) throw new Error('Invalid billing interval');
  return connectedSeconds <= 0 ? 0 : Math.ceil(connectedSeconds / intervalSeconds);
}

const ROOM_PREFIX = 'chilltalk_call_';

/** LiveKit room name for a call. Call ids are server-generated, so room names cannot be guessed or chosen by clients. */
export function roomNameFor(callId: string): string {
  return `${ROOM_PREFIX}${callId}`;
}

export function callIdFromRoom(roomName: string): string | null {
  if (!roomName.startsWith(ROOM_PREFIX)) return null;
  const id = roomName.slice(ROOM_PREFIX.length);
  return /^[a-z0-9]{1,64}$/.test(id) ? id : null;
}

export function holdKeyFor(callId: string, interval: number): string {
  return `call:${callId}:m${interval}`;
}

/** Whether a participant is connected after all their events (last event in time order is JOINED). */
export function isConnected(events: readonly ConnectionEvent[], role: ParticipantRole): boolean {
  const own = events
    .filter((e) => e.role === role)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.type === b.type ? 0 : a.type === 'LEFT' ? -1 : 1));
  return own.length > 0 && own[own.length - 1]!.type === 'JOINED';
}

/** The latest JOINED time of a participant, or null. */
export function lastJoinedAt(events: readonly ConnectionEvent[], role: ParticipantRole): Date | null {
  const joins = events.filter((e) => e.role === role && e.type === 'JOINED').map((e) => e.occurredAt.getTime());
  return joins.length === 0 ? null : new Date(Math.max(...joins));
}

/**
 * Seconds both participants were connected together between `from` and `until`, from verified
 * events only (the qualification engine's overlap rule). Null for an invalid event sequence.
 */
export function connectedSeconds(events: readonly ConnectionEvent[], from: Date, until: Date): number | null {
  if (until <= from) return 0;
  return eligibleSeconds(events, from, until);
}

/** When the participants were last connected together, or null if never (used for the disconnect grace). */
export function lastOverlapEnd(events: readonly ConnectionEvent[], from: Date, until: Date): Date | null {
  const host = buildIntervals(events.filter((e) => e.role === 'HOST'), from, until);
  const customer = buildIntervals(events.filter((e) => e.role === 'CUSTOMER'), from, until);
  if (host === null || customer === null) return null;
  let last: number | null = null;
  for (const h of host) {
    for (const c of customer) {
      const end = Math.min(h.end, c.end);
      if (end > Math.max(h.start, c.start)) last = last === null ? end : Math.max(last, end);
    }
  }
  return last === null ? null : new Date(last);
}
