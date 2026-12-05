// Socket.IO server entry point: `pnpm realtime`. Needs CLERK_SECRET_KEY, DATABASE_URL and, for more
// than one instance, REDIS_URL. Listens on REALTIME_PORT (default 3002).
import 'dotenv/config';
import { verifyToken } from '@clerk/nextjs/server';
import { describeError, logger } from '@/lib/logger';
import { loadCounterparts, toCallView } from '@/server/calls/calls';
import { prismaCallStore } from '@/server/calls/call-store';
import { prismaDiscoveryStore } from '@/server/discovery/discovery-store';
import { isInGoodStanding } from '@/server/hosts/host-access';
import { newRedisConnection } from '@/server/redis';
import { prismaUserStore } from '@/server/users/user-store';
import { createRealtimeServer } from './realtime-server';

const secretKey = process.env.CLERK_SECRET_KEY;
if (!secretKey) throw new Error('CLERK_SECRET_KEY is not set');
const authorizedParties = (process.env.CLERK_AUTHORIZED_PARTIES ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const { httpServer, io } = createRealtimeServer({
  async authenticate(token) {
    try {
      const claims = await verifyToken(token, { secretKey, ...(authorizedParties.length > 0 ? { authorizedParties } : {}) });
      const user = await prismaUserStore.findByClerkId(claims.sub);
      return user !== null && isInGoodStanding(user) ? { userId: user.id } : null;
    } catch {
      return null;
    }
  },
  async currentCall(userId) {
    const hostId = await prismaDiscoveryStore.findHostIdByUser(userId);
    const call = await prismaCallStore.findOpenCallFor(userId, hostId);
    if (call === null) return null;
    const role = call.customerId === userId ? 'CUSTOMER' : 'HOST';
    const counterpartOf = await loadCounterparts({ calls: prismaCallStore, discovery: prismaDiscoveryStore }, [{ call, role }]);
    return toCallView(call, role, counterpartOf(call, role));
  },
  redis: process.env.REDIS_URL ? { pub: newRedisConnection(), sub: newRedisConnection() } : undefined,
  corsOrigins: (process.env.REALTIME_CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
});

const port = Number(process.env.REALTIME_PORT ?? 3002);
httpServer.listen(port, () => logger.info('Realtime server listening', { port, redisAdapter: Boolean(process.env.REDIS_URL) }));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    io.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
process.on('unhandledRejection', (error) => logger.error('Realtime unhandled rejection', describeError(error)));
