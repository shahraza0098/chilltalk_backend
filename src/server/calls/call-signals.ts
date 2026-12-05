import { Emitter } from '@socket.io/redis-emitter';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { describeError, logger } from '@/lib/logger';

/**
 * Side channels of the call system: real-time notifications (Socket.IO, through Redis) and job
 * scheduling (BullMQ). Both are best-effort hints. PostgreSQL holds the authoritative call state,
 * clients re-read it over REST, and the recovery sweep repairs anything a lost hint missed.
 */

export type CallSocketEvent =
  | 'call:incoming'
  | 'call:accepted'
  | 'call:rejected'
  | 'call:cancelled'
  | 'call:connecting'
  | 'call:started'
  | 'call:ended'
  | 'call:failed'
  | 'call:participant-status'
  | 'call:billing-update';

export interface CallNotifier {
  toUser(userId: string, event: CallSocketEvent, payload: Record<string, unknown>): void;
}

export interface CallJobs {
  /** Re-check a call at `at` (expiry, connect timeout). */
  checkAt(callId: string, at: Date): Promise<void>;
  /** Settle a terminal call as soon as possible. */
  settle(callId: string): Promise<void>;
}

/** The private Socket.IO room of one user. Only the server puts a socket in it, after authentication. */
export function userRoom(userId: string): string {
  return `user:${userId}`;
}

export class RedisCallNotifier implements CallNotifier {
  private readonly emitter: Emitter;
  constructor(redis: Redis) {
    this.emitter = new Emitter(redis);
  }
  toUser(userId: string, event: CallSocketEvent, payload: Record<string, unknown>): void {
    try {
      this.emitter.to(userRoom(userId)).emit(event, payload);
    } catch (error) {
      logger.warn('Call notification failed', { event, ...describeError(error) });
    }
  }
}

export const CALLS_QUEUE = 'chilltalk-calls';

export type CallJobData = { callId: string };

export class BullCallJobs implements CallJobs {
  private readonly queue: Queue<CallJobData>;
  constructor(redis: Redis) {
    this.queue = new Queue<CallJobData>(CALLS_QUEUE, { connection: redis });
  }
  async checkAt(callId: string, at: Date): Promise<void> {
    await this.safe(() =>
      this.queue.add('check', { callId }, { delay: Math.max(0, at.getTime() - Date.now()), jobId: `check-${callId}-${at.getTime()}`, removeOnComplete: true, removeOnFail: 100 }),
    );
  }
  async settle(callId: string): Promise<void> {
    await this.safe(() =>
      this.queue.add('settle', { callId }, { jobId: `settle-${callId}`, attempts: 8, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: true, removeOnFail: 500 }),
    );
  }
  private async safe(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      // The sweep covers anything a lost job would have done.
      logger.warn('Could not enqueue a call job', describeError(error));
    }
  }
}

export const noopNotifier: CallNotifier = { toUser() {} };
export const noopJobs: CallJobs = { async checkAt() {}, async settle() {} };
