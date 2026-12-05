import {
  assertReservationArgs,
  HEARTBEAT_MIN_INTERVAL_SECONDS,
  onlineSince,
  presenceStateOf,
  type HostPresenceState,
  type PresenceService,
  type ReserveResult,
} from '../presence-service';

type Row = { hostId: string; lastHeartbeatAt: Date | null; reservationId: string | null; reservationExpiresAt: Date | null };

/**
 * Test double for `PresenceService` with the same semantics as the Postgres adapter: expiry by
 * time, throttled heartbeats, one live reservation per host, and a reservation id that can hold
 * only one host. Each operation runs without yielding between its check and its write, which is
 * what the adapter's single conditional UPDATE guarantees.
 */
export class InMemoryPresenceService implements PresenceService {
  private rows = new Map<string, Row>();
  /** Number of heartbeat writes actually made (throttled ones are not counted). */
  heartbeatWrites = 0;

  rowOf(hostId: string): Row | undefined {
    const row = this.rows.get(hostId);
    return row ? { ...row } : undefined;
  }

  async heartbeat(hostId: string, at: Date): Promise<void> {
    const row = this.rows.get(hostId) ?? { hostId, lastHeartbeatAt: null, reservationId: null, reservationExpiresAt: null };
    const throttle = at.getTime() - HEARTBEAT_MIN_INTERVAL_SECONDS * 1000;
    if (row.lastHeartbeatAt === null || row.lastHeartbeatAt.getTime() < throttle) {
      row.lastHeartbeatAt = at;
      this.heartbeatWrites++;
    }
    this.rows.set(hostId, row);
  }

  async goOffline(hostId: string): Promise<void> {
    const row = this.rows.get(hostId);
    if (row) row.lastHeartbeatAt = null;
  }

  async getMany(hostIds: readonly string[], at: Date): Promise<Map<string, HostPresenceState>> {
    return new Map(hostIds.map((id) => [id, presenceStateOf(this.rows.get(id), at)]));
  }

  async listOnlineUnreservedHostIds(at: Date, limit: number): Promise<string[]> {
    return [...this.rows.values()]
      .filter((row) => {
        const state = presenceStateOf(row, at);
        return state.online && !state.reserved;
      })
      .sort((a, b) => b.lastHeartbeatAt!.getTime() - a.lastHeartbeatAt!.getTime())
      .slice(0, limit)
      .map((row) => row.hostId);
  }

  async reserve(hostId: string, reservationId: string, at: Date, ttlSeconds: number): Promise<ReserveResult> {
    assertReservationArgs(reservationId, ttlSeconds);
    const row = this.rows.get(hostId);
    const online = row?.lastHeartbeatAt != null && row.lastHeartbeatAt >= onlineSince(at);
    const free = row !== undefined && (row.reservationId === null || row.reservationId === reservationId || row.reservationExpiresAt === null || row.reservationExpiresAt <= at);
    if (row === undefined || !online || !free) {
      return { ok: false, reason: presenceStateOf(row, at).reserved ? 'BUSY' : 'OFFLINE' };
    }
    for (const other of this.rows.values()) {
      if (other.hostId !== hostId && other.reservationId === reservationId) {
        throw Object.assign(new Error('duplicate key value violates unique constraint'), { sqlState: '23505' });
      }
    }
    row.reservationId = reservationId;
    row.reservationExpiresAt = new Date(at.getTime() + ttlSeconds * 1000);
    return { ok: true };
  }

  async extend(hostId: string, reservationId: string, at: Date, ttlSeconds: number): Promise<boolean> {
    assertReservationArgs(reservationId, ttlSeconds);
    const row = this.rows.get(hostId);
    if (!row || row.reservationId !== reservationId || row.reservationExpiresAt === null || row.reservationExpiresAt <= at) return false;
    row.reservationExpiresAt = new Date(at.getTime() + ttlSeconds * 1000);
    return true;
  }

  async release(hostId: string, reservationId: string): Promise<boolean> {
    const row = this.rows.get(hostId);
    if (!row || row.reservationId !== reservationId) return false;
    row.reservationId = null;
    row.reservationExpiresAt = null;
    return true;
  }

  async sweep(at: Date): Promise<number> {
    let changed = 0;
    for (const row of this.rows.values()) {
      if (row.reservationId !== null && row.reservationExpiresAt !== null && row.reservationExpiresAt <= at) {
        row.reservationId = null;
        row.reservationExpiresAt = null;
        changed++;
      }
      if (row.lastHeartbeatAt !== null && row.lastHeartbeatAt < onlineSince(at)) {
        row.lastHeartbeatAt = null;
        changed++;
      }
    }
    return changed;
  }
}
