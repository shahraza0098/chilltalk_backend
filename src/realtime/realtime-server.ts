import { createServer, type Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { Server } from 'socket.io';
import { userRoom } from '@/server/calls/call-signals';

/**
 * The Socket.IO server: notifications only. Clients authenticate with their Clerk session token;
 * the server alone puts each socket in its user's private room (`user:<id>`). There is no client
 * event that joins a room or names another user, so nobody can subscribe to someone else's events.
 * Calls are acted on over REST; socket messages are never proof of anything. On every connection
 * (including reconnects) the server sends `call:sync` with the authoritative current call, so a
 * client that missed events catches up.
 */

export type RealtimeDeps = {
  /** Verifies a Clerk session token and returns the database user in good standing, or null. */
  authenticate(token: string): Promise<{ userId: string } | null>;
  /** The user's current call as they may see it, or null. */
  currentCall(userId: string): Promise<unknown>;
  /** Pub/sub connections for the Redis adapter (several server instances). */
  redis?: { pub: Redis; sub: Redis };
  /** Allowed browser origins; native apps send none. */
  corsOrigins: string[];
};

export const SYNC_EVENTS_PER_MINUTE = 10;
const MAX_TOKEN_LENGTH = 8192;

export function createRealtimeServer(deps: RealtimeDeps): { httpServer: HttpServer; io: Server } {
  const httpServer = createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404).end();
  });

  const io = new Server(httpServer, {
    cors: { origin: deps.corsOrigins, credentials: false },
    maxHttpBufferSize: 4 * 1024,
    pingInterval: 20_000,
    pingTimeout: 20_000,
    serveClient: false,
  });
  if (deps.redis) io.adapter(createAdapter(deps.redis.pub, deps.redis.sub));

  io.use(async (socket, next) => {
    const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return next(new Error('UNAUTHENTICATED'));
    try {
      const user = await deps.authenticate(token);
      if (user === null) return next(new Error('UNAUTHENTICATED'));
      socket.data.userId = user.userId;
      next();
    } catch {
      next(new Error('UNAUTHENTICATED'));
    }
  });

  io.on('connection', async (socket) => {
    const userId = socket.data.userId as string;
    await socket.join(userRoom(userId));
    const sync = async () => socket.emit('call:sync', { call: await deps.currentCall(userId).catch(() => null) });
    await sync();

    const recent: number[] = [];
    socket.on('call:sync', async () => {
      const now = Date.now();
      while (recent.length > 0 && recent[0]! < now - 60_000) recent.shift();
      if (recent.length >= SYNC_EVENTS_PER_MINUTE) return socket.emit('error:rate-limited', { event: 'call:sync' });
      recent.push(now);
      await sync();
    });
    // Any other client event is ignored: the socket only receives.
  });

  return { httpServer, io };
}
