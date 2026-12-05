import { prismaDiscoveryStore } from '@/server/discovery/discovery-store';
import { prismaDeviceStore } from '@/server/notifications/device-store';
import { pushSenderFromEnv } from '@/server/notifications/expo-push';
import { PushCallNotifier } from '@/server/notifications/push-call-notifier';
import { presenceFromEnv } from '@/server/presence/presence-config';
import { prismaQualificationStore } from '@/server/qualification/qualification-store';
import { redisFromEnv } from '@/server/redis';
import type { EngineDeps } from './call-engine';
import { BullCallJobs, noopJobs, noopNotifier, RedisCallNotifier } from './call-signals';
import { prismaCallStore } from './call-store';
import { mediaFromEnv } from './media';

/**
 * The call engine's production dependencies, shared by the API, the BullMQ worker and the realtime
 * server. Without REDIS_URL, socket notifications and jobs are no-ops (the sweep endpoint still
 * works); push notifications go out either way. Without LiveKit settings, calls cannot be accepted.
 */
export function createEngineDeps(): EngineDeps {
  const redis = redisFromEnv();
  const socketNotifier = redis === null ? noopNotifier : new RedisCallNotifier(redis);
  return {
    calls: prismaCallStore,
    qualification: prismaQualificationStore,
    discovery: prismaDiscoveryStore,
    presence: presenceFromEnv(),
    media: mediaFromEnv(process.env),
    notifier: new PushCallNotifier(socketNotifier, {
      devices: prismaDeviceStore,
      push: pushSenderFromEnv(process.env, prismaDeviceStore),
      customerIdOf: async (callId) => (await prismaCallStore.findCall(callId))?.customerId ?? null,
    }),
    jobs: redis === null ? noopJobs : new BullCallJobs(redis),
  };
}
