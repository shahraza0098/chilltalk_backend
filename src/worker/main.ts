// BullMQ worker entry point: `pnpm worker`. Needs DATABASE_URL and REDIS_URL (and LiveKit to close
// rooms). Runs the call sweep every few seconds and the per-call jobs the API enqueues.
import 'dotenv/config';
import { Queue, Worker } from 'bullmq';
import { describeError, logger } from '@/lib/logger';
import { advanceCall, settleCall, sweepCalls } from '@/server/calls/call-engine';
import { CALLS_QUEUE, type CallJobData } from '@/server/calls/call-signals';
import { createEngineDeps } from '@/server/calls/call-deps';
import { newRedisConnection } from '@/server/redis';

export const SWEEP_EVERY_MS = 10_000;

async function main(): Promise<void> {
  const deps = createEngineDeps();
  const queue = new Queue<CallJobData>(CALLS_QUEUE, { connection: newRedisConnection() });

  // One repeating sweep for the whole fleet (BullMQ keeps a single scheduler per id).
  await queue.upsertJobScheduler('calls-sweep', { every: SWEEP_EVERY_MS }, { name: 'sweep', data: { callId: '' }, opts: { removeOnComplete: true, removeOnFail: 50 } });

  const worker = new Worker<CallJobData>(
    CALLS_QUEUE,
    async (job) => {
      switch (job.name) {
        case 'sweep':
          return sweepCalls(deps);
        case 'check':
          return (await advanceCall(deps, job.data.callId)).ended;
        case 'settle':
          return settleCall(deps, job.data.callId);
        default:
          logger.warn('Unknown call job', { name: job.name });
      }
    },
    { connection: newRedisConnection(), concurrency: 4 },
  );

  worker.on('failed', (job, error) => logger.error('Call job failed', { name: job?.name ?? 'unknown', ...describeError(error) }));
  worker.on('completed', (job, result) => {
    if (job.name === 'sweep' && result && (result.ended > 0 || result.settled > 0 || result.errors > 0)) logger.info('Call sweep', result);
  });
  logger.info('Call worker started', { queue: CALLS_QUEUE, sweepEveryMs: SWEEP_EVERY_MS });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      await worker.close();
      await queue.close();
      process.exit(0);
    });
  }
}

main().catch((error) => {
  logger.error('Call worker failed to start', describeError(error));
  process.exit(1);
});
