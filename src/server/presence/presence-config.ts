import { redisFromEnv } from '@/server/redis';
import { postgresPresenceService, type PresenceService } from './presence-service';
import { RedisPresenceService } from './redis-presence';

let selected: PresenceService | undefined;

/** Redis presence when REDIS_URL is set (production), otherwise the Postgres adapter (development). */
export function presenceFromEnv(): PresenceService {
  if (selected === undefined) {
    const redis = redisFromEnv();
    selected = redis === null ? postgresPresenceService : new RedisPresenceService(redis);
  }
  return selected;
}
