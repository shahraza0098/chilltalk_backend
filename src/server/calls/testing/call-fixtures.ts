import { creditCoins } from '@/server/wallet/wallet-ledger';
import { InMemoryFinanceStore } from '@/server/finance/testing/in-memory-finance-store';
import { createMarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import type { CallJobs, CallNotifier, CallSocketEvent } from '../call-signals';
import type { MediaService, MediaWebhookEvent } from '../media';
import type { CallDeps } from '../calls';
import { roomNameFor } from '../call-rules';
import { handleMediaEvent } from '../call-engine';
import { InMemoryCallStore } from './in-memory-call-store';

/** A fake LiveKit: records rooms and tokens; a webhook "verifies" only with the test signature. */
export class FakeMedia implements MediaService {
  readonly configured = true;
  readonly url = 'wss://livekit.test';
  readonly rooms = new Set<string>();
  readonly deleted: string[] = [];
  readonly tokens: { identity: string; name?: string; room: string; callType: string }[] = [];
  failNextRoom = false;
  async ensureRoom(name: string) {
    if (this.failNextRoom) {
      this.failNextRoom = false;
      throw new Error('livekit down');
    }
    this.rooms.add(name);
  }
  async deleteRoom(name: string) {
    this.rooms.delete(name);
    this.deleted.push(name);
  }
  async createToken(input: { identity: string; name?: string; room: string; callType: 'AUDIO' | 'VIDEO' }) {
    this.tokens.push(input);
    return `token:${input.identity}:${input.room}`;
  }
  async verifyWebhook(rawBody: string, authorization: string | null): Promise<MediaWebhookEvent | null> {
    if (authorization !== 'Bearer test-signature') return null;
    const e = JSON.parse(rawBody) as MediaWebhookEvent & { occurredAt: string };
    return { ...e, occurredAt: new Date(e.occurredAt) };
  }
}

export function createCallWorld() {
  const world = createMarketplaceWorld();
  const finance = new InMemoryFinanceStore(world.users, world.clock);
  const calls = new InMemoryCallStore(finance, world.market, world.users);
  const media = new FakeMedia();
  const notices: { userId: string; event: CallSocketEvent; payload: Record<string, unknown> }[] = [];
  const notifier: CallNotifier = { toUser: (userId, event, payload) => notices.push({ userId, event, payload }) };
  const jobs = { checks: [] as string[], settles: [] as string[] };
  const callJobs: CallJobs = {
    checkAt: async (callId) => {
      jobs.checks.push(callId);
    },
    settle: async (callId) => {
      jobs.settles.push(callId);
    },
  };
  const deps: CallDeps & { requireClerkUserId: () => Promise<string> } = {
    ...world.deps,
    calls,
    media,
    notifier,
    jobs: callJobs,
  };
  let eventSeq = 0;

  /** Gives a customer paid coins through a real purchase lot (so cost basis is known), plus bonus coins. */
  async function fund(userId: string, paidCoins: number, pricePaise: number, bonusCoins = 0) {
    await finance.transaction(async (tx) => {
      const order = await tx.insertOrder({
        userId,
        packageId: 'pkg_test',
        provider: 'sandbox',
        amountPaise: BigInt(pricePaise),
        purchasedCoins: BigInt(paidCoins),
        bonusCoins: BigInt(bonusCoins),
        currency: 'INR',
        status: 'SUCCEEDED',
        idempotencyKey: `fund-${userId}-${eventSeq++}`,
        packageName: 'Test',
        packageVersion: 1,
        expiresAt: null,
      });
      await creditCoins(tx, {
        userId,
        operationKey: `payment:${order.id}`,
        lines: [
          { bucket: 'PURCHASED', coins: BigInt(paidCoins), type: 'PURCHASE' },
          { bucket: 'BONUS', coins: BigInt(bonusCoins), type: 'BONUS_CREDIT' },
        ],
        source: { type: 'PaymentOrder', id: order.id, paymentOrderId: order.id },
        referenceType: 'PaymentOrder',
        referenceId: order.id,
      });
    });
  }

  /** A verified LiveKit participant event for a call, at a given time. */
  async function lk(callId: string, identity: string, type: 'participant_joined' | 'participant_left', at: Date, id = `evt_${eventSeq++}`) {
    return handleMediaEvent(deps, { id, event: type, roomName: roomNameFor(callId), participantIdentity: identity, occurredAt: at });
  }

  /** Puts the world clock at `seconds` after `start`. */
  function at(start: Date, seconds: number): Date {
    return new Date(start.getTime() + seconds * 1000);
  }

  return { ...world, finance, calls, media, notices, jobs, deps, fund, lk, at };
}

export type CallWorld = ReturnType<typeof createCallWorld>;
