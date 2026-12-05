import type { Redis } from 'ioredis';
import {
  assertReservationArgs,
  HEARTBEAT_MIN_INTERVAL_SECONDS,
  onlineSince,
  type HostPresenceState,
  type PresenceService,
  type ReserveResult,
} from './presence-service';

/**
 * The Redis presence adapter (docs/adr/0002-presence.md): the production replacement for the
 * Postgres adapter, same contract.
 *
 *   <prefix>:hb             sorted set: host id → last heartbeat (ms)
 *   <prefix>:res:<hostId>    "<reservationId>|<expiresAtMs>", with a matching Redis TTL
 *   <prefix>:rid:<id>        host id holding reservation <id> (one reservation id, one host)
 *
 * Reservations are claimed, extended and released by Lua scripts, so each is atomic on the server.
 * Keys share a `{...}` hash tag, so the scripts also work on Redis Cluster. Durable call state stays
 * in PostgreSQL; the database's one-open-call-per-host index is the final guard.
 */

const RESERVE = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if (not score) or tonumber(score) < tonumber(ARGV[4]) then return 'OFFLINE' end
local cur = redis.call('GET', KEYS[2])
if cur then
  local sep = string.find(cur, '|', 1, true)
  local curId = string.sub(cur, 1, sep - 1)
  local curExp = tonumber(string.sub(cur, sep + 1))
  if curId ~= ARGV[2] and curExp > tonumber(ARGV[3]) then return 'BUSY' end
end
local holder = redis.call('GET', KEYS[3])
if holder and holder ~= ARGV[1] then return 'CONFLICT' end
redis.call('SET', KEYS[2], ARGV[2] .. '|' .. ARGV[5], 'PX', ARGV[6])
redis.call('SET', KEYS[3], ARGV[1], 'PX', ARGV[6])
return 'OK'`;

const EXTEND = `
local cur = redis.call('GET', KEYS[1])
if not cur then return 0 end
local sep = string.find(cur, '|', 1, true)
if string.sub(cur, 1, sep - 1) ~= ARGV[1] or tonumber(string.sub(cur, sep + 1)) <= tonumber(ARGV[2]) then return 0 end
redis.call('SET', KEYS[1], ARGV[1] .. '|' .. ARGV[3], 'PX', ARGV[4])
redis.call('SET', KEYS[2], ARGV[5], 'PX', ARGV[4])
return 1`;

const RELEASE = `
local cur = redis.call('GET', KEYS[1])
if not cur then return 0 end
local sep = string.find(cur, '|', 1, true)
if string.sub(cur, 1, sep - 1) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
redis.call('DEL', KEYS[2])
return 1`;

function parse(value: string | null): { id: string; expiresAt: number } | null {
  if (value === null) return null;
  const sep = value.indexOf('|');
  return sep < 0 ? null : { id: value.slice(0, sep), expiresAt: Number(value.slice(sep + 1)) };
}

export class RedisPresenceService implements PresenceService {
  private readonly hb: string;
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'chilltalk:{presence}',
  ) {
    this.hb = `${prefix}:hb`;
  }
  private res(hostId: string) {
    return `${this.prefix}:res:${hostId}`;
  }
  private rid(reservationId: string) {
    return `${this.prefix}:rid:${reservationId}`;
  }

  async heartbeat(hostId: string, at: Date): Promise<void> {
    const last = await this.redis.zscore(this.hb, hostId);
    if (last !== null && at.getTime() - Number(last) < HEARTBEAT_MIN_INTERVAL_SECONDS * 1000) return;
    await this.redis.zadd(this.hb, at.getTime(), hostId);
  }

  async goOffline(hostId: string): Promise<void> {
    await this.redis.zrem(this.hb, hostId);
  }

  async getMany(hostIds: readonly string[], at: Date): Promise<Map<string, HostPresenceState>> {
    const result = new Map<string, HostPresenceState>();
    if (hostIds.length === 0) return result;
    const scores = await this.redis.zmscore(this.hb, ...hostIds);
    const reservations = await this.redis.mget(...hostIds.map((id) => this.res(id)));
    hostIds.forEach((id, i) => {
      const score = scores[i] === null ? null : Number(scores[i]);
      const reservation = parse(reservations[i] ?? null);
      result.set(id, {
        online: score !== null && score >= onlineSince(at).getTime(),
        reserved: reservation !== null && reservation.expiresAt > at.getTime(),
        lastHeartbeatAt: score === null ? null : new Date(score),
      });
    });
    return result;
  }

  async listOnlineUnreservedHostIds(at: Date, limit: number): Promise<string[]> {
    const online = await this.redis.zrevrangebyscore(this.hb, '+inf', onlineSince(at).getTime());
    if (online.length === 0) return [];
    const state = await this.getMany(online, at);
    return online.filter((id) => !state.get(id)!.reserved).slice(0, limit);
  }

  async reserve(hostId: string, reservationId: string, at: Date, ttlSeconds: number): Promise<ReserveResult> {
    assertReservationArgs(reservationId, ttlSeconds);
    const result = (await this.redis.eval(
      RESERVE,
      3,
      this.hb,
      this.res(hostId),
      this.rid(reservationId),
      hostId,
      reservationId,
      String(at.getTime()),
      String(onlineSince(at).getTime()),
      String(at.getTime() + ttlSeconds * 1000),
      String(ttlSeconds * 1000),
    )) as string;
    if (result === 'OK') return { ok: true };
    if (result === 'CONFLICT') throw new Error('Reservation id already holds another host');
    return { ok: false, reason: result === 'BUSY' ? 'BUSY' : 'OFFLINE' };
  }

  async extend(hostId: string, reservationId: string, at: Date, ttlSeconds: number): Promise<boolean> {
    assertReservationArgs(reservationId, ttlSeconds);
    const result = await this.redis.eval(
      EXTEND,
      2,
      this.res(hostId),
      this.rid(reservationId),
      reservationId,
      String(at.getTime()),
      String(at.getTime() + ttlSeconds * 1000),
      String(ttlSeconds * 1000),
      hostId,
    );
    return result === 1;
  }

  async release(hostId: string, reservationId: string): Promise<boolean> {
    return (await this.redis.eval(RELEASE, 2, this.res(hostId), this.rid(reservationId), reservationId)) === 1;
  }

  async sweep(at: Date): Promise<number> {
    // Reservations expire by Redis TTL; only stale heartbeats need removing.
    return this.redis.zremrangebyscore(this.hb, '-inf', onlineSince(at).getTime() - 1);
  }
}
