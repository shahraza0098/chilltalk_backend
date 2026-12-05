import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { Queryable } from '@/server/discovery/discovery-store';

/**
 * Online presence and call reservations: the ephemeral half of host availability. Everything here
 * expires by time, so a crashed client or call system cannot leave a host online or busy forever.
 *
 * `PresenceService` is the contract. `postgresPresenceService` stores it in `HostPresence`; it is
 * correct but polled (every heartbeat is a database write), so production at scale should use a
 * Redis implementation of the same interface (docs/adr/0002-presence.md).
 *
 * Reservations are made by server-side call code only; the mobile app can send heartbeats, never
 * busy/free state.
 */

/** A host is online for this long after their last heartbeat. Clients send one every 30 s. */
export const HEARTBEAT_TTL_SECONDS = 90;
/** Heartbeats closer together than this are not written. */
export const HEARTBEAT_MIN_INTERVAL_SECONDS = 10;
/** Longest reservation the call system may take or extend at once. */
export const MAX_RESERVATION_TTL_SECONDS = 4 * 60 * 60;

export type HostPresenceState = {
  online: boolean;
  /** A live reservation holds the host (a call is being set up or in progress). */
  reserved: boolean;
  lastHeartbeatAt: Date | null;
};

export type ReserveResult = { ok: true } | { ok: false; reason: 'BUSY' | 'OFFLINE' };

export interface PresenceService {
  /** Marks the host online at `at`. Idempotent; writes at most once per HEARTBEAT_MIN_INTERVAL_SECONDS. */
  heartbeat(hostId: string, at: Date): Promise<void>;
  /** Marks the host offline now (the app signed out or closed). Leaves any reservation alone. */
  goOffline(hostId: string): Promise<void>;
  getMany(hostIds: readonly string[], at: Date): Promise<Map<string, HostPresenceState>>;
  /** Hosts that are online and not reserved at `at`, at most `limit`. */
  listOnlineUnreservedHostIds(at: Date, limit: number): Promise<string[]>;
  /**
   * Atomically claims an online, unreserved host for `reservationId` until `at + ttlSeconds`.
   * Of concurrent claims on one host exactly one succeeds. Repeating a claim with the same id is
   * idempotent and refreshes the expiry.
   */
  reserve(hostId: string, reservationId: string, at: Date, ttlSeconds: number): Promise<ReserveResult>;
  /** Extends a reservation this id still holds (e.g. the call connected). False if it no longer holds it. */
  extend(hostId: string, reservationId: string, at: Date, ttlSeconds: number): Promise<boolean>;
  /** Frees the host if `reservationId` holds it. Idempotent. */
  release(hostId: string, reservationId: string): Promise<boolean>;
  /** Clears expired heartbeats and reservations. Optional housekeeping: reads already ignore them. */
  sweep(at: Date): Promise<number>;
}

const RESERVATION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function assertReservationArgs(reservationId: string, ttlSeconds: number): void {
  if (!RESERVATION_ID.test(reservationId)) throw new Error('Invalid reservation id');
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_RESERVATION_TTL_SECONDS) {
    throw new Error('Invalid reservation TTL');
  }
}

const seconds = (at: Date, s: number) => new Date(at.getTime() + s * 1000);
export const onlineSince = (at: Date) => seconds(at, -HEARTBEAT_TTL_SECONDS);

type PresenceRow = {
  hostId: string;
  lastHeartbeatAt: Date | null;
  reservationId: string | null;
  reservationExpiresAt: Date | null;
};

export function presenceStateOf(row: PresenceRow | undefined, at: Date): HostPresenceState {
  if (row === undefined) return { online: false, reserved: false, lastHeartbeatAt: null };
  return {
    online: row.lastHeartbeatAt !== null && row.lastHeartbeatAt >= onlineSince(at),
    reserved: row.reservationId !== null && row.reservationExpiresAt !== null && row.reservationExpiresAt > at,
    lastHeartbeatAt: row.lastHeartbeatAt,
  };
}

/** The Postgres adapter over a client or a transaction (smoke checks pass a transaction). */
export function postgresPresence(q: Queryable): PresenceService {
  const { HostPresence } = q.orm.public;
  return {
    async heartbeat(hostId, at) {
      const throttle = seconds(at, -HEARTBEAT_MIN_INTERVAL_SECONDS);
      const updated = await HostPresence.where((p) =>
        and(p.hostId.eq(hostId), or(p.lastHeartbeatAt.isNull(), p.lastHeartbeatAt.lt(throttle))),
      ).updateAndCount({ lastHeartbeatAt: at });
      if (updated > 0) return;
      // No row yet, or a recent heartbeat: create the row if missing, otherwise leave it.
      await HostPresence.select('id').upsert({ create: { hostId, lastHeartbeatAt: at }, update: {}, conflictOn: { hostId } });
    },

    async goOffline(hostId) {
      await HostPresence.where({ hostId }).updateAndCount({ lastHeartbeatAt: null });
    },

    async getMany(hostIds, at) {
      const result = new Map<string, HostPresenceState>();
      if (hostIds.length === 0) return result;
      const rows = await HostPresence.select('hostId', 'lastHeartbeatAt', 'reservationId', 'reservationExpiresAt')
        .where((p) => p.hostId.in([...hostIds]))
        .all();
      const byHost = new Map(rows.map((r) => [r.hostId, r]));
      for (const hostId of hostIds) result.set(hostId, presenceStateOf(byHost.get(hostId), at));
      return result;
    },

    async listOnlineUnreservedHostIds(at, limit) {
      const rows = await HostPresence.select('hostId')
        .where((p) =>
          and(p.lastHeartbeatAt.gte(onlineSince(at)), or(p.reservationId.isNull(), p.reservationExpiresAt.isNull(), p.reservationExpiresAt.lte(at))),
        )
        .orderBy((p) => p.lastHeartbeatAt.desc())
        .limit(limit)
        .all();
      return rows.map((r) => r.hostId);
    },

    async reserve(hostId, reservationId, at, ttlSeconds) {
      assertReservationArgs(reservationId, ttlSeconds);
      // One UPDATE: Postgres re-evaluates the WHERE after waiting for a concurrent writer's lock, so
      // two claims on one host cannot both match.
      const claimed = await HostPresence.where((p) =>
        and(
          p.hostId.eq(hostId),
          p.lastHeartbeatAt.gte(onlineSince(at)),
          or(p.reservationId.isNull(), p.reservationId.eq(reservationId), p.reservationExpiresAt.isNull(), p.reservationExpiresAt.lte(at)),
        ),
      ).updateAndCount({ reservationId, reservedAt: at, reservationExpiresAt: seconds(at, ttlSeconds) });
      if (claimed > 0) return { ok: true };
      const row = await HostPresence.select('hostId', 'lastHeartbeatAt', 'reservationId', 'reservationExpiresAt').where({ hostId }).first();
      const state = presenceStateOf(row ?? undefined, at);
      return { ok: false, reason: state.reserved ? 'BUSY' : 'OFFLINE' };
    },

    async extend(hostId, reservationId, at, ttlSeconds) {
      assertReservationArgs(reservationId, ttlSeconds);
      const extended = await HostPresence.where((p) =>
        and(p.hostId.eq(hostId), p.reservationId.eq(reservationId), p.reservationExpiresAt.gt(at)),
      ).updateAndCount({ reservationExpiresAt: seconds(at, ttlSeconds) });
      return extended > 0;
    },

    async release(hostId, reservationId) {
      const released = await HostPresence.where((p) => and(p.hostId.eq(hostId), p.reservationId.eq(reservationId))).updateAndCount({
        reservationId: null,
        reservedAt: null,
        reservationExpiresAt: null,
      });
      return released > 0;
    },

    async sweep(at) {
      const reservations = await HostPresence.where((p) => and(p.reservationId.isNotNull(), p.reservationExpiresAt.lte(at))).updateAndCount({
        reservationId: null,
        reservedAt: null,
        reservationExpiresAt: null,
      });
      const heartbeats = await HostPresence.where((p) => p.lastHeartbeatAt.lt(onlineSince(at))).updateAndCount({ lastHeartbeatAt: null });
      return reservations + heartbeats;
    },
  };
}

export const postgresPresenceService: PresenceService = postgresPresence(db);
