import { describeError, logger } from '@/lib/logger';
import type { DiscoveryStore } from '@/server/discovery/discovery-store';
import { ZERO } from '@/server/finance/finance-types';
import type { PresenceService } from '@/server/presence/presence-service';
import { recordConnectionEvent, settleQualificationCall } from '@/server/qualification/qualification';
import type { QualificationStore } from '@/server/qualification/qualification-store';
import type { CallStatus } from '@/server/qualification/qualification-store';
import { chargeInterval, releaseUnusedIntervals, reserveInterval } from './call-billing';
import {
  billableIntervals,
  callIdFromRoom,
  connectedSeconds,
  CONNECT_TIMEOUT_SECONDS,
  DISCONNECT_GRACE_SECONDS,
  isConnected,
  isOpen,
  lastJoinedAt,
  lastOverlapEnd,
  MAX_CALL_SECONDS,
} from './call-rules';
import type { CallJobs, CallNotifier, CallSocketEvent } from './call-signals';
import type { CallRow, CallStore, CallTx } from './call-store';
import type { MediaService, MediaWebhookEvent } from './media';

/**
 * The call engine: everything that moves a call forward without a user request. Webhooks, BullMQ
 * jobs and the recovery sweep all call `advanceCall` / `settleCall`, which read the authoritative
 * state from PostgreSQL under a row lock and are idempotent, so running them twice, late, or after
 * a restart is safe.
 */

export type EngineDeps = {
  calls: CallStore;
  qualification: QualificationStore;
  discovery: DiscoveryStore;
  presence: PresenceService;
  media: MediaService;
  notifier: CallNotifier;
  jobs: CallJobs;
  now?: () => Date;
};

const now = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();

/** How long the host stays reserved while a call is set up or running; refreshed by every advance. */
const RESERVATION_TTL_SECONDS = CONNECT_TIMEOUT_SECONDS + 120;

type Notice = { userId: string; event: CallSocketEvent; payload: Record<string, unknown> };

export type AdvanceResult = { call: CallRow | null; ended: boolean };

async function hostUserIdOf(deps: Pick<EngineDeps, 'discovery'>, hostId: string): Promise<string | null> {
  return (await deps.discovery.loadFacts([hostId])).get(hostId)?.userId ?? null;
}

/** Moves a call to a terminal status inside the caller's transaction. */
export async function terminate(tx: CallTx, call: CallRow, status: CallStatus, reason: string, endedBy: string | null, at: Date): Promise<CallRow> {
  const kind = status === 'COMPLETED' ? 'COMPLETED' : status === 'MISSED' ? 'MISSED' : status === 'FAILED' ? 'FAILED' : status === 'REJECTED' ? 'REJECTED' : 'CANCELLED';
  const updated = await tx.updateCall(call.id, { status, endedAt: at, endReason: reason, endedBy });
  await tx.appendEvent(call.id, kind, 'end', { reason, endedBy }, at);
  return updated;
}

/** After a call reached a terminal status: free the host, close the room, tell both sides, settle. */
export async function afterTermination(deps: EngineDeps, call: CallRow): Promise<void> {
  const hostUserId = await hostUserIdOf(deps, call.hostId);
  const event: CallSocketEvent = call.status === 'COMPLETED' ? 'call:ended' : call.status === 'FAILED' ? 'call:failed' : call.status === 'REJECTED' ? 'call:rejected' : 'call:cancelled';
  const payload = { callId: call.id, status: call.status, reason: call.endReason };
  for (const userId of [call.customerId, hostUserId]) if (userId) deps.notifier.toUser(userId, event, payload);
  try {
    await deps.presence.release(call.hostId, call.id);
  } catch (error) {
    logger.warn('Could not release a host reservation (it expires on its own)', { callId: call.id, ...describeError(error) });
  }
  if (call.livekitRoomName !== null) {
    try {
      await deps.media.deleteRoom(call.livekitRoomName);
    } catch (error) {
      logger.warn('Could not close a LiveKit room (it closes when empty)', { callId: call.id, ...describeError(error) });
    }
  }
  await settleCall(deps, call.id).catch((error) => logger.error('Settlement failed; will retry', { callId: call.id, ...describeError(error) }));
  await deps.jobs.settle(call.id);
}

/**
 * Charges intervals billed+1..target. An interval not reserved yet (billing ran late, e.g. the
 * worker was down) is reserved on the spot if the wallet can cover it; the first one it cannot
 * cover stops billing (`short`). Never charges an interval past the low-balance cutoff.
 */
async function coverAndCharge(tx: CallTx, call: CallRow, target: number, cutoff: number | null, at: Date): Promise<{ billed: number; reserved: number; short: boolean }> {
  let billed = call.billedIntervals;
  let reserved = call.reservedIntervals;
  const limit = cutoff === null ? target : Math.min(target, Math.ceil(cutoff / call.billingIntervalSec));
  for (let k = billed + 1; k <= limit; k++) {
    if (k > reserved) {
      try {
        await reserveInterval(tx, call, k, at);
        reserved = k;
      } catch (error) {
        if ((error as { code?: string }).code !== 'INSUFFICIENT_COINS') throw error;
        return { billed, reserved, short: true };
      }
    }
    await chargeInterval(tx, call, k);
    billed = k;
  }
  return { billed, reserved, short: false };
}

/** Paid ACTIVE call: charge the intervals the connected time has entered, keep one interval reserved ahead. */
async function billActiveCall(tx: CallTx, call: CallRow, seconds: number, at: Date, notices: Notice[]): Promise<CallRow> {
  const due = billableIntervals(seconds, call.billingIntervalSec);
  let billed = call.billedIntervals;
  let reserved = call.reservedIntervals;
  let cutoff = call.billingCutoffSeconds;
  const covered = await coverAndCharge(tx, call, due, cutoff, at);
  billed = covered.billed;
  reserved = covered.reserved;
  if (covered.short && cutoff === null) cutoff = reserved * call.billingIntervalSec;
  if (cutoff === null && reserved < billed + 1) {
    try {
      await reserveInterval(tx, call, reserved + 1, at);
      reserved += 1;
    } catch (error) {
      if ((error as { code?: string }).code !== 'INSUFFICIENT_COINS') throw error;
      cutoff = reserved * call.billingIntervalSec;
      await tx.appendEvent(call.id, 'LOW_BALANCE', `low-balance`, { cutoffSeconds: cutoff }, at);
      notices.push({ userId: call.customerId, event: 'call:billing-update', payload: { callId: call.id, lowBalance: true, endsAtConnectedSeconds: cutoff } });
    }
  }
  const charges = await tx.listCharges(call.id);
  const totals = charges.reduce(
    (t, c) => ({ coins: t.coins + c.coinsCharged, paid: t.paid + c.paidCoinsCharged, bonus: t.bonus + c.bonusCoinsCharged, gross: t.gross + c.grossAmountPaise, host: t.host + c.hostAmountPaise }),
    { coins: ZERO, paid: ZERO, bonus: ZERO, gross: ZERO, host: ZERO },
  );
  if (billed !== call.billedIntervals) {
    notices.push({ userId: call.customerId, event: 'call:billing-update', payload: { callId: call.id, billedMinutes: billed, chargedCoins: Number(totals.coins) } });
  }
  return tx.updateCall(call.id, {
    billedIntervals: billed,
    reservedIntervals: reserved,
    billingCutoffSeconds: cutoff,
    durationSeconds: seconds,
    totalChargedCoins: totals.coins,
    paidCoinsCharged: totals.paid,
    bonusCoinsCharged: totals.bonus,
    grossAmountPaise: totals.gross,
    hostEarningsPaise: totals.host,
    platformRevenuePaise: totals.gross - totals.host,
  });
}

/**
 * Re-evaluates one call from its stored state and verified connection events: expiry, connection
 * progress, billing, low balance, disconnects and maximum duration. Idempotent.
 */
export async function advanceCall(deps: EngineDeps, callId: string): Promise<AdvanceResult> {
  const at = now(deps);
  const hostUserId = await (async () => {
    const call = await deps.calls.findCall(callId);
    return call === null ? null : hostUserIdOf(deps, call.hostId);
  })();
  const notices: Notice[] = [];
  const result = await deps.calls.transaction(async (tx): Promise<AdvanceResult> => {
    let call = await tx.lockCall(callId);
    if (call === null || !isOpen(call.status)) return { call, ended: false };

    if (call.status === 'REQUESTED') {
      if (call.expiresAt !== null && call.expiresAt <= at) return { call: await terminate(tx, call, 'MISSED', 'NO_ANSWER', null, at), ended: true };
      return { call, ended: false };
    }

    const events = await tx.listConnectionEvents(call.id);
    const from = call.acceptedAt ?? call.requestedAt;
    const hostOn = isConnected(events, 'HOST');
    const customerOn = isConnected(events, 'CUSTOMER');

    if (call.status === 'ACCEPTED' || call.status === 'CONNECTING') {
      if (hostOn && customerOn) {
        const joined = [lastJoinedAt(events, 'HOST'), lastJoinedAt(events, 'CUSTOMER')].map((d) => d!.getTime());
        const connectedAt = new Date(Math.max(...joined));
        call = await tx.updateCall(call.id, { status: 'ACTIVE', connectedAt });
        await tx.appendEvent(call.id, 'CONNECTED', 'connected', {}, at);
        for (const userId of [call.customerId, hostUserId]) if (userId) notices.push({ userId, event: 'call:started', payload: { callId: call.id, connectedAt: connectedAt.toISOString() } });
      } else {
        if ((hostOn || customerOn) && call.status === 'ACCEPTED') {
          call = await tx.updateCall(call.id, { status: 'CONNECTING' });
          for (const userId of [call.customerId, hostUserId]) if (userId) notices.push({ userId, event: 'call:connecting', payload: { callId: call.id } });
        }
        if (call.acceptedAt !== null && call.acceptedAt.getTime() + CONNECT_TIMEOUT_SECONDS * 1000 <= at.getTime()) {
          return { call: await terminate(tx, call, 'FAILED', 'CONNECT_TIMEOUT', null, at), ended: true };
        }
        return { call, ended: false };
      }
    }

    // ACTIVE
    const seconds = connectedSeconds(events, from, at);
    if (seconds !== null && call.billingMode === 'PAID') call = await billActiveCall(tx, call, seconds, at, notices);
    else if (seconds !== null) call = await tx.updateCall(call.id, { durationSeconds: seconds });

    if (call.billingCutoffSeconds !== null && seconds !== null && seconds >= call.billingCutoffSeconds) {
      return { call: await terminate(tx, call, 'COMPLETED', 'INSUFFICIENT_BALANCE', null, at), ended: true };
    }
    if (call.connectedAt !== null && at.getTime() - call.connectedAt.getTime() >= MAX_CALL_SECONDS * 1000) {
      return { call: await terminate(tx, call, 'COMPLETED', 'MAX_DURATION', null, at), ended: true };
    }
    if (!(hostOn && customerOn)) {
      const lastTogether = lastOverlapEnd(events, from, at) ?? call.connectedAt ?? at;
      if (at.getTime() - lastTogether.getTime() >= DISCONNECT_GRACE_SECONDS * 1000) {
        return { call: await terminate(tx, call, 'COMPLETED', 'DISCONNECTED', null, at), ended: true };
      }
    }
    return { call, ended: false };
  });

  for (const n of notices) deps.notifier.toUser(n.userId, n.event, n.payload);
  if (result.call !== null && result.ended) await afterTermination(deps, result.call);
  else if (result.call !== null && isOpen(result.call.status) && result.call.status !== 'REQUESTED') {
    await deps.presence.extend(result.call.hostId, result.call.id, at, RESERVATION_TTL_SECONDS).catch(() => false);
  }
  return result;
}

/**
 * Final settlement of a terminal call, exactly once (`settledAt`, set under the row lock):
 *  - free qualification calls: the existing qualification settlement (overlap of verified events);
 *  - free calls by the host's choice (FREE_HOST_MODE): the connected time only; no coins, no
 *    earnings and no qualification time;
 *  - paid calls: charge the remaining started intervals up to what was reserved, release the rest,
 *    record the host's INR earning (one per call) and the call totals.
 */
export async function settleCall(deps: EngineDeps, callId: string): Promise<'SETTLED' | 'ALREADY_SETTLED' | 'NOT_READY'> {
  const at = now(deps);
  const call = await deps.calls.findCall(callId);
  if (call === null || isOpen(call.status)) return 'NOT_READY';
  if (call.settledAt !== null) return 'ALREADY_SETTLED';

  if (call.billingMode === 'FREE_QUALIFICATION') {
    const result = await settleQualificationCall({ qualification: deps.qualification, now: deps.now }, call.id);
    const seconds = result.outcome === 'NOT_APPLICABLE' ? 0 : result.entry.eligibleSeconds;
    await deps.calls.transaction(async (tx) => {
      const locked = await tx.lockCall(call.id);
      if (locked === null || locked.settledAt !== null) return;
      await tx.updateCall(call.id, { settledAt: at, durationSeconds: seconds, settlementError: null });
      await tx.appendEvent(call.id, 'SETTLED', 'settled', { qualifyingSeconds: seconds }, at);
    });
    return 'SETTLED';
  }

  if (call.billingMode === 'FREE_HOST_MODE') {
    return deps.calls.transaction(async (tx) => {
      const locked = await tx.lockCall(call.id);
      if (locked === null || locked.settledAt !== null) return 'ALREADY_SETTLED' as const;
      const counted =
        locked.connectedAt !== null && locked.endedAt !== null
          ? connectedSeconds(await tx.listConnectionEvents(locked.id), locked.acceptedAt ?? locked.requestedAt, locked.endedAt)
          : 0;
      const seconds = counted ?? locked.durationSeconds;
      await tx.updateCall(locked.id, { settledAt: at, durationSeconds: seconds, settlementError: counted === null ? 'INVALID_EVENT_SEQUENCE' : null });
      await tx.appendEvent(locked.id, 'SETTLED', 'settled', { connectedSeconds: seconds, chargedCoins: 0 }, at);
      return 'SETTLED' as const;
    });
  }

  return deps.calls.transaction(async (tx) => {
    const locked = await tx.lockCall(call.id);
    if (locked === null || locked.settledAt !== null) return 'ALREADY_SETTLED' as const;
    let flag: string | null = null;
    let seconds = locked.durationSeconds;
    let due = locked.billedIntervals;
    let reserved = locked.reservedIntervals;
    if (locked.connectedAt !== null && locked.endedAt !== null) {
      const events = await tx.listConnectionEvents(locked.id);
      const counted = connectedSeconds(events, locked.acceptedAt ?? locked.requestedAt, locked.endedAt);
      if (counted === null) {
        flag = 'INVALID_EVENT_SEQUENCE';
      } else {
        seconds = counted;
        const covered = await coverAndCharge(tx, locked, billableIntervals(counted, locked.billingIntervalSec), locked.billingCutoffSeconds, at);
        due = covered.billed;
        reserved = covered.reserved;
        if (covered.short) flag = 'UNCOVERED_TIME';
      }
    }
    await releaseUnusedIntervals(tx, { ...locked, reservedIntervals: reserved }, due);

    const charges = await tx.listCharges(locked.id);
    const t = charges.reduce(
      (s, c) => ({ coins: s.coins + c.coinsCharged, paid: s.paid + c.paidCoinsCharged, bonus: s.bonus + c.bonusCoinsCharged, gross: s.gross + c.grossAmountPaise, host: s.host + c.hostAmountPaise }),
      { coins: ZERO, paid: ZERO, bonus: ZERO, gross: ZERO, host: ZERO },
    );
    if (charges.length > 0 && !(await tx.hasEarning(locked.id))) {
      await tx.insertEarning({ hostId: locked.hostId, callId: locked.id, grossAmountPaise: t.gross, commissionPaise: t.gross - t.host, netAmountPaise: t.host });
    }
    await tx.updateCall(locked.id, {
      durationSeconds: seconds,
      billedIntervals: due,
      reservedIntervals: reserved,
      totalChargedCoins: t.coins,
      paidCoinsCharged: t.paid,
      bonusCoinsCharged: t.bonus,
      grossAmountPaise: t.gross,
      hostEarningsPaise: t.host,
      platformRevenuePaise: t.gross - t.host,
      settledAt: at,
      settlementError: flag,
    });
    await tx.appendEvent(locked.id, 'SETTLED', 'settled', { billedIntervals: due, chargedCoins: Number(t.coins) }, at);
    if (flag !== null) logger.warn('Call settled with an invalid event sequence; only minutes already charged were billed', { callId: locked.id });
    return 'SETTLED' as const;
  });
}

// ---------------------------------------------------------------------------
// LiveKit webhook events
// ---------------------------------------------------------------------------

export type WebhookOutcome = 'PROCESSED' | 'DUPLICATE' | 'IGNORED';

/**
 * A verified LiveKit event. Participant joins and leaves are stored as verified connection events
 * by the qualification module (idempotent by LiveKit's event id, safe in any order); the call is
 * then re-evaluated. The participant's identity must be the call's customer or host.
 */
export async function handleMediaEvent(deps: EngineDeps, event: MediaWebhookEvent): Promise<WebhookOutcome> {
  const callId = event.roomName === null ? null : callIdFromRoom(event.roomName);
  if (callId === null) return 'IGNORED';
  const call = await deps.calls.findCall(callId);
  if (call === null) return 'IGNORED';

  if (event.event === 'room_finished') {
    if (!isOpen(call.status)) return 'IGNORED';
    const ended = await deps.calls.transaction(async (tx) => {
      const locked = await tx.lockCall(callId);
      if (locked === null || !isOpen(locked.status)) return null;
      // The server's clock ends the call; connected time is still measured from the participant events.
      return terminate(tx, locked, locked.connectedAt === null ? 'FAILED' : 'COMPLETED', 'ROOM_CLOSED', null, now(deps));
    });
    if (ended !== null) await afterTermination(deps, ended);
    return 'PROCESSED';
  }

  if (event.event !== 'participant_joined' && event.event !== 'participant_left') return 'IGNORED';
  // A late event (typically the last participant_left) after settlement can change nothing.
  if (call.settledAt !== null) return 'IGNORED';
  const hostUserId = await hostUserIdOf(deps, call.hostId);
  const identity = event.participantIdentity;
  const role = identity === call.customerId ? 'CUSTOMER' : identity !== null && identity === hostUserId ? 'HOST' : null;
  if (role === null || identity === null) {
    logger.warn('LiveKit event for a participant who is not on the call', { callId });
    return 'IGNORED';
  }
  const recorded = await recordConnectionEvent(
    { qualification: deps.qualification, now: deps.now },
    { eventId: `lk:${event.id}`, callId, userId: identity, role, type: event.event === 'participant_joined' ? 'JOINED' : 'LEFT', occurredAt: event.occurredAt },
  );
  if (recorded.outcome === 'DUPLICATE') return 'DUPLICATE';
  if (recorded.outcome === 'REJECTED') {
    logger.warn('LiveKit participant event rejected', { callId, reason: recorded.reason });
    return 'IGNORED';
  }
  const counterpart = role === 'HOST' ? call.customerId : hostUserId;
  if (counterpart) deps.notifier.toUser(counterpart, 'call:participant-status', { callId, role, connected: event.event === 'participant_joined' });
  await advanceCall(deps, callId);
  return 'PROCESSED';
}

// ---------------------------------------------------------------------------
// Recovery sweep
// ---------------------------------------------------------------------------

export type SweepReport = { checked: number; ended: number; settled: number; errors: number };

/**
 * Re-evaluates every open call and settles every terminal unsettled one. Run by the BullMQ worker
 * every few seconds and by the internal sweep endpoint; after a restart it picks up where things
 * stopped, because all state is in PostgreSQL.
 */
export async function sweepCalls(deps: EngineDeps, limit = 200): Promise<SweepReport> {
  const report: SweepReport = { checked: 0, ended: 0, settled: 0, errors: 0 };
  for (const call of await deps.calls.listForSweep(limit)) {
    report.checked++;
    try {
      if (isOpen(call.status)) {
        if ((await advanceCall(deps, call.id)).ended) report.ended++;
      } else if (call.settledAt === null) {
        if ((await settleCall(deps, call.id)) === 'SETTLED') report.settled++;
      }
    } catch (error) {
      report.errors++;
      logger.error('Call sweep failed for a call', { callId: call.id, ...describeError(error) });
      await deps.calls
        .transaction(async (tx) => {
          const locked = await tx.lockCall(call.id);
          if (locked !== null && locked.settledAt === null && !isOpen(locked.status)) await tx.updateCall(call.id, { settlementError: 'SETTLEMENT_RETRYING' });
        })
        .catch(() => undefined);
    }
  }
  return report;
}
