/**
 * Live tests against the real Redis in REDIS_URL: the Socket.IO server with its Redis adapter and the
 * Redis emitter the API uses, the Redis presence adapter (Lua reservations under concurrency) and a
 * BullMQ round trip. Keys and queues are namespaced per run and removed afterwards.
 * Run with `pnpm test:live`.
 */
import 'dotenv/config';
import type { AddressInfo } from 'node:net';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRealtimeServer } from '@/realtime/realtime-server';
import { RedisPresenceService } from '@/server/presence/redis-presence';
import { RedisCallNotifier } from './call-signals';

const url = process.env.REDIS_URL!;
const run = `t${Date.now().toString(36)}`;
const open = (): Redis => new Redis(url, { maxRetriesPerRequest: null });

const once = <T>(socket: Socket, event: string, ms = 3000) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms} ms`)), ms);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
const nothing = (socket: Socket, event: string, ms = 600) =>
  new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(true), ms);
    socket.once(event, () => {
      clearTimeout(timer);
      resolve(false);
    });
  });

describe('Socket.IO server with the Redis adapter (real Redis)', () => {
  const connections: Redis[] = [];
  let close: () => Promise<void>;
  let port: number;
  const sockets: Socket[] = [];
  const users: Record<string, string> = { 'token-a': `${run}_user_a`, 'token-b': `${run}_user_b` };

  beforeAll(async () => {
    const pub = open();
    const sub = open();
    connections.push(pub, sub);
    const { httpServer, io } = createRealtimeServer({
      authenticate: async (token) => (users[token] ? { userId: users[token]! } : null),
      currentCall: async (userId) => ({ callId: `current-of-${userId}` }),
      redis: { pub, sub },
      corsOrigins: [],
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    port = (httpServer.address() as AddressInfo).port;
    close = () => new Promise((resolve) => io.close(() => resolve()));
  });

  afterAll(async () => {
    for (const s of sockets) s.disconnect();
    await close();
    for (const c of connections) c.disconnect();
  });

  const client = (token?: string) => {
    const s = connect(`http://127.0.0.1:${port}`, { auth: token === undefined ? {} : { token }, transports: ['websocket'], reconnection: false, forceNew: true });
    sockets.push(s);
    return s;
  };

  it('refuses connections without a valid session token', async () => {
    for (const token of [undefined, 'forged-token']) {
      const error = await once<Error>(client(token), 'connect_error');
      expect(error.message).toBe('UNAUTHENTICATED');
    }
  });

  it('sends the current call on connect, and delivers a user’s events only to that user', async () => {
    const a = client('token-a');
    const syncA = await once<{ call: { callId: string } }>(a, 'call:sync');
    expect(syncA.call.callId).toBe(`current-of-${users['token-a']}`);
    const b = client('token-b');
    await once(b, 'call:sync');

    // The API side publishes through Redis, exactly as RedisCallNotifier does in production.
    const emitterRedis = open();
    connections.push(emitterRedis);
    const notifier = new RedisCallNotifier(emitterRedis);
    const receivedByA = once<{ callId: string }>(a, 'call:incoming');
    const silentB = nothing(b, 'call:incoming');
    notifier.toUser(users['token-a']!, 'call:incoming', { callId: 'c1' });
    expect((await receivedByA).callId).toBe('c1');
    expect(await silentB).toBe(true);

    // A client cannot subscribe itself to someone else's room: there is no such event.
    a.emit('join', `user:${users['token-b']}`);
    a.emit('subscribe', { room: `user:${users['token-b']}` });
    const silentA = nothing(a, 'call:ended');
    const receivedByB = once(b, 'call:ended');
    notifier.toUser(users['token-b']!, 'call:ended', { callId: 'c2' });
    await receivedByB;
    expect(await silentA).toBe(true);
  });

  it('rate-limits sync requests', async () => {
    const a = client('token-a');
    await once(a, 'call:sync');
    const limited = once(a, 'error:rate-limited');
    for (let i = 0; i < 11; i++) a.emit('call:sync');
    await limited;
  });
});

describe('Redis presence adapter (real Redis)', () => {
  const redis = open();
  const prefix = `chilltalk-test-${run}:{presence}`;
  const presence = new RedisPresenceService(redis, prefix);
  const at = new Date();
  const later = (s: number) => new Date(at.getTime() + s * 1000);

  afterAll(async () => {
    const keys = await redis.keys(`chilltalk-test-${run}:*`);
    if (keys.length > 0) await redis.del(...keys);
    redis.disconnect();
  });

  it('tracks online hosts by heartbeat and expiry', async () => {
    await presence.heartbeat('h1', at);
    expect((await presence.getMany(['h1', 'nobody'], later(90))).get('h1')!.online).toBe(true);
    expect((await presence.getMany(['h1'], later(91))).get('h1')!.online).toBe(false);
    expect((await presence.getMany(['nobody'], at)).get('nobody')).toEqual({ online: false, reserved: false, lastHeartbeatAt: null });
    expect(await presence.listOnlineUnreservedHostIds(later(1), 10)).toContain('h1');
  });

  it('lets exactly one of 20 concurrent reservations of a host win', async () => {
    await presence.heartbeat('h2', at);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => presence.reserve('h2', `call${i}`, later(1), 60)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === 'BUSY')).toHaveLength(19);
    expect(await presence.listOnlineUnreservedHostIds(later(2), 10)).not.toContain('h2');
  });

  it('extends and releases only for the holder, refuses offline hosts and reused reservation ids', async () => {
    await presence.heartbeat('h3', at);
    await presence.heartbeat('h4', at);
    expect(await presence.reserve('h3', 'callA', later(1), 30)).toEqual({ ok: true });
    expect(await presence.reserve('h3', 'callA', later(2), 30)).toEqual({ ok: true }); // idempotent
    await expect(presence.reserve('h4', 'callA', later(2), 30)).rejects.toThrow();
    expect(await presence.extend('h3', 'callB', later(3), 600)).toBe(false);
    expect(await presence.extend('h3', 'callA', later(3), 600)).toBe(true);
    expect(await presence.release('h3', 'callB')).toBe(false);
    expect(await presence.release('h3', 'callA')).toBe(true);
    expect(await presence.reserve('offline-host', 'callC', later(1), 30)).toEqual({ ok: false, reason: 'OFFLINE' });
  });
});

describe('BullMQ (real Redis)', () => {
  it('runs an enqueued call job once', async () => {
    const name = `chilltalk-test-${run}`;
    const queue = new Queue(name, { connection: open() });
    const seen: string[] = [];
    const worker = new Worker(name, async (job) => void seen.push(job.data.callId), { connection: open() });
    const done = new Promise<void>((resolve) => worker.on('completed', () => resolve()));
    await queue.add('check', { callId: 'call123' }, { jobId: 'check-call123' });
    await queue.add('check', { callId: 'call123' }, { jobId: 'check-call123' }); // same id: deduplicated
    await done;
    await new Promise((r) => setTimeout(r, 300));
    expect(seen).toEqual(['call123']);
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });
});
