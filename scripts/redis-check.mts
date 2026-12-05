// Checks the Redis configured in REDIS_URL: connectivity, version and persistence. Prints no secrets.
import 'dotenv/config';
import { Redis } from 'ioredis';

const url = process.env.REDIS_URL;
if (!url) {
  console.error('REDIS_URL is not set');
  process.exit(1);
}
const redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
try {
  await redis.connect();
  console.log('ping:', await redis.ping());
  console.log((/redis_version:[^\r\n]+/.exec(await redis.info('server')) ?? ['redis_version: ?'])[0]);
  console.log('appendonly:', (await redis.config('GET', 'appendonly'))[1]);
} catch (error) {
  console.error('Redis check failed:', (error as Error).message);
  process.exitCode = 1;
} finally {
  redis.disconnect();
}
