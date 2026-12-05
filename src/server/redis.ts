import { Redis } from 'ioredis';

/**
 * The shared Redis connection (presence, call reservations, Socket.IO pub/sub, BullMQ), or null
 * when REDIS_URL is not set. `maxRetriesPerRequest: null` is what BullMQ requires; commands wait
 * for a reconnect instead of failing fast.
 */
let shared: Redis | null | undefined;

export function redisFromEnv(env: Record<string, string | undefined> = process.env): Redis | null {
  if (shared !== undefined) return shared;
  const url = env.REDIS_URL?.trim();
  shared = url ? new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true, lazyConnect: false }) : null;
  return shared;
}

/** A separate connection (Socket.IO's subscriber needs its own). */
export function newRedisConnection(env: Record<string, string | undefined> = process.env): Redis {
  const url = env.REDIS_URL?.trim();
  if (!url) throw new Error('REDIS_URL is not set');
  return new Redis(url, { maxRetriesPerRequest: null });
}
