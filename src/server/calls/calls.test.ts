import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZERO } from '@/server/finance/finance-types';
import { advanceCall, settleCall, sweepCalls } from './call-engine';
import { createCallHandlers, createMediaWebhookHandler } from './call-handlers';
import { billableIntervals, holdKeyFor, roomNameFor } from './call-rules';
import { createCallWorld, type CallWorld } from './testing/call-fixtures';

const read = async (pending: Response | Promise<Response>) => {
  const res = await pending;
  return { status: res.status, body: await res.json() };
};
const req = (body?: unknown) => new Request('https://app.test/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const p = (callId: string) => ({ params: Promise.resolve({ callId }) });

describe('billing rule: one charge per started minute', () => {
  it.each([
    [0, 0],
    [1, 1],
    [20, 1],
    [60, 1],
    [61, 2],
    [125, 3],
    [180, 3],
    [181, 4],
  ])('%i connected seconds → %i billed minutes', (seconds, minutes) => {
    expect(billableIntervals(seconds)).toBe(minutes);
  });
});

describe('calls', () => {
  let w: CallWorld;
  let api: ReturnType<typeof createCallHandlers>;
  let customer: ReturnType<CallWorld['user']>;

  beforeEach(() => {
    w = createCallWorld();
    api = createCallHandlers(w.deps);
    customer = w.user({ name: 'Customer', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  async function readyHost(options: Parameters<CallWorld['host']>[0] = {}) {
    const h = w.host({ ...options, settings: { acceptingCalls: true, ...options.settings } });
    await w.online(h.hostId);
    return h;
  }
  const request = async (hostId: string, callType: 'AUDIO' | 'VIDEO' = 'AUDIO', key = `call-${Math.random().toString(36).slice(2, 12)}`) => {
    w.signIn(customer);
    return read(api.request(req({ hostId, callType, idempotencyKey: key })));
  };
  const wallet = async () => {
    const row = await w.finance.findWallet(customer.id);
    return row === null ? null : { paid: Number(row.purchasedCoins), bonus: Number(row.bonusCoins), held: Number(row.heldCoins) };
  };
  const call = (id: string) => w.calls.calls().find((c) => c.id === id)!;

  /** Requests, accepts and connects both participants; returns the call id and connection start. */
  async function connected(host: Awaited<ReturnType<typeof readyHost>>, callType: 'AUDIO' | 'VIDEO' = 'AUDIO') {
    const { body } = await request(host.hostId, callType);
    const callId = body.data.callId as string;
    w.signIn(host.owner);
    expect((await read(api.accept(req(), p(callId)))).status).toBe(200);
    w.advance(2000);
    await w.lk(callId, host.owner.id, 'participant_joined', w.clock());
    w.advance(3000);
    await w.lk(callId, customer.id, 'participant_joined', w.clock());
    expect(call(callId).status).toBe('ACTIVE');
    return { callId, start: w.clock() };
  }

  describe('request, accept, reject, cancel, expiry', () => {
    it('requests a free call: rings the host, reserves the host, no coins held', async () => {
      const h = await readyHost();
      const { status, body } = await request(h.hostId);
      expect(status).toBe(201);
      expect(body.data).toMatchObject({ status: 'REQUESTED', role: 'CUSTOMER', billingMode: 'FREE_QUALIFICATION', ratePerMinuteCoins: 0 });
      expect(w.notices.find((n) => n.event === 'call:incoming')).toMatchObject({ userId: h.owner.id });
      expect((await w.presence.getMany([h.hostId], w.clock())).get(h.hostId)!.reserved).toBe(true);
      expect(await wallet()).toBeNull();
    });

    it('holds the first minute of a paid call before ringing, and refuses without enough coins', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      const broke = await request(h.hostId);
      expect(broke.body.error.code).toBe('INSUFFICIENT_COINS');
      expect(w.calls.calls()).toEqual([]);
      await w.fund(customer.id, 100, 9900);
      const ok = await request(h.hostId);
      expect(ok.body.data).toMatchObject({ billingMode: 'PAID', ratePerMinuteCoins: 20 });
      expect(await wallet()).toEqual({ paid: 100, bonus: 0, held: 20 });
    });

    it('refuses ineligible hosts with the eligibility reasons', async () => {
      const offline = w.host({ settings: { acceptingCalls: true } });
      expect((await request(offline.hostId)).body.error).toMatchObject({ code: 'CALL_NOT_ALLOWED', details: { reasons: ['HOST_OFFLINE'] } });
      const qualified = await readyHost();
      w.market.seedQualification(qualified.hostId, { completedSeconds: 3600, status: 'QUALIFICATION_COMPLETED' });
      expect((await request(qualified.hostId)).body.error.details.reasons).toEqual(['HOST_AWAITING_MONETIZATION']);
      const hidden = await readyHost({ kyc: 'PENDING' });
      expect((await request(hidden.hostId)).status).toBe(404);
    });

    it('never gives one host two open calls, and never one customer two', async () => {
      const h = await readyHost();
      await request(h.hostId);
      const other = w.user();
      w.signIn(other);
      const second = await read(api.request(req({ hostId: h.hostId, callType: 'AUDIO', idempotencyKey: 'second-caller' })));
      expect(second.body.error.details.reasons).toContain('HOST_BUSY');
      const h2 = await readyHost();
      expect((await request(h2.hostId)).body.error.code).toBe('CALL_CONFLICT');
      expect(w.calls.calls()).toHaveLength(1);
    });

    it('returns the same call for a retried request key', async () => {
      const h = await readyHost();
      const a = await request(h.hostId, 'AUDIO', 'retry-key-0001');
      const b = await request(h.hostId, 'AUDIO', 'retry-key-0001');
      expect(b.body.data.callId).toBe(a.body.data.callId);
      expect(w.calls.calls()).toHaveLength(1);
    });

    it('lets only the host accept, creates the room, and tells the customer', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.signIn(customer);
      expect((await read(api.accept(req(), p(callId)))).status).toBe(403); // customer is not a host
      w.signIn(w.host().owner);
      expect((await read(api.accept(req(), p(callId)))).status).toBe(404);
      w.signIn(h.owner);
      const accepted = await read(api.accept(req(), p(callId)));
      expect(accepted.body.data).toMatchObject({ status: 'ACCEPTED', role: 'HOST' });
      expect(w.media.rooms.has(roomNameFor(callId))).toBe(true);
      expect(w.notices.find((n) => n.event === 'call:accepted')).toMatchObject({ userId: customer.id });
      expect((await read(api.accept(req(), p(callId)))).status).toBe(409);
      expect((await read(api.reject(req(), p(callId)))).status).toBe(409); // too late to reject
      expect(call(callId).status).toBe('ACCEPTED');
    });

    it('rejection and cancellation end the call and release the host and the held coins', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const a = (await request(h.hostId)).body.data.callId;
      w.signIn(h.owner);
      expect((await read(api.reject(req(), p(a)))).body.data.status).toBe('REJECTED');
      expect(await wallet()).toEqual({ paid: 100, bonus: 0, held: 0 });
      expect((await w.presence.getMany([h.hostId], w.clock())).get(h.hostId)!.reserved).toBe(false);

      const b = (await request(h.hostId)).body.data.callId;
      expect((await read(api.cancel(req(), p(b)))).body.data.status).toBe('CANCELLED');
      expect(await wallet()).toEqual({ paid: 100, bonus: 0, held: 0 });
      expect(call(b)).toMatchObject({ endedBy: customer.id, billedIntervals: 0 });
      expect(w.calls.earnings()).toEqual([]);
    });

    it('marks unanswered calls MISSED and refuses a late accept', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.advance(46_000);
      w.signIn(h.owner);
      expect((await read(api.accept(req(), p(callId)))).status).toBe(409);
      await sweepCalls(w.deps);
      expect(call(callId)).toMatchObject({ status: 'MISSED', endReason: 'NO_ANSWER' });
      expect(call(callId).settledAt).not.toBeNull();
    });

    it('fails a call whose room cannot be created', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.media.failNextRoom = true;
      vi.spyOn(console, 'error').mockImplementation(() => {});
      w.signIn(h.owner);
      expect((await read(api.accept(req(), p(callId)))).status).toBe(502);
      expect(call(callId)).toMatchObject({ status: 'FAILED', endReason: 'ROOM_CREATE_FAILED' });
    });

    it('fails an accepted call that never connects', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.signIn(h.owner);
      await read(api.accept(req(), p(callId)));
      w.advance(91_000);
      await advanceCall(w.deps, callId);
      expect(call(callId)).toMatchObject({ status: 'FAILED', endReason: 'CONNECT_TIMEOUT' });
    });
  });

  describe('access and tokens', () => {
    it('issues room tokens only to the two participants, with audio-only permissions for audio calls', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId, 'AUDIO')).body.data;
      w.signIn(customer);
      expect((await read(api.token(req(), p(callId)))).status).toBe(409); // not accepted yet
      w.signIn(h.owner);
      await read(api.accept(req(), p(callId)));
      const tok = await read(api.token(req(), p(callId)));
      expect(tok.body.data).toMatchObject({ url: 'wss://livekit.test', room: roomNameFor(callId), role: 'HOST' });
      expect(w.media.tokens.at(-1)).toMatchObject({ identity: h.owner.id, callType: 'AUDIO' });
      w.signIn(w.user());
      expect((await read(api.token(req(), p(callId)))).status).toBe(404);
      expect((await read(api.get(req(), p(callId)))).status).toBe(404);
      w.signIn(null);
      expect((await read(api.token(req(), p(callId)))).status).toBe(401);
    });

    it('shows the customer coins and the host earnings, never the other side’s money', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.signIn(customer);
      const asCustomer = (await read(api.get(req(), p(callId)))).body.data;
      expect(asCustomer).toHaveProperty('chargedCoins');
      expect(asCustomer).not.toHaveProperty('earningsPaise');
      w.signIn(h.owner);
      const asHost = (await read(api.get(req(), p(callId)))).body.data;
      expect(asHost).toHaveProperty('earningsPaise');
      expect(asHost).not.toHaveProperty('chargedCoins');
      expect((await read(api.current())).body.data.call).toMatchObject({ callId, role: 'HOST' });
    });
  });

  describe('caller identity', () => {
    it('shows the host’s public name to the customer and only the customer’s first name to the host', async () => {
      w.users.patch(customer.id, { name: '  Asha   Kumari Rao ', email: 'asha@example.test', phone: '+919800000001' });
      const h = await readyHost({ name: 'Meera Joshi' });
      const requested = (await request(h.hostId)).body.data;
      expect(requested.counterpart).toEqual({ role: 'HOST', hostId: h.hostId, name: 'Meera Joshi' });

      const incoming = w.notices.find((n) => n.event === 'call:incoming')!;
      expect(incoming.payload.counterpart).toEqual({ role: 'CUSTOMER', name: 'Asha' });
      const leaked = JSON.stringify(incoming.payload);
      for (const secret of ['Kumari', 'Rao', 'asha@example.test', '+919800000001', customer.id]) expect(leaked).not.toContain(secret);

      w.signIn(h.owner);
      const accepted = (await read(api.accept(req(), p(requested.callId)))).body.data;
      expect(accepted.counterpart).toEqual({ role: 'CUSTOMER', name: 'Asha' });
      expect(w.notices.find((n) => n.event === 'call:accepted')!.payload.counterpart).toEqual({ role: 'HOST', hostId: h.hostId, name: 'Meera Joshi' });
      expect((await read(api.current())).body.data.call.counterpart).toEqual({ role: 'CUSTOMER', name: 'Asha' });

      // The media client sees the same names, never the full account name.
      await read(api.token(req(), p(requested.callId)));
      w.signIn(customer);
      await read(api.token(req(), p(requested.callId)));
      expect(w.media.tokens.slice(-2).map((t) => t.name)).toEqual(['Meera Joshi', 'Asha']);
      expect((await read(api.get(req(), p(requested.callId)))).body.data.counterpart).toEqual({ role: 'HOST', hostId: h.hostId, name: 'Meera Joshi' });
    });

    it('keeps names in history, and hides a deleted account’s name', async () => {
      const h = await readyHost({ name: 'Meera Joshi' });
      const { callId } = (await request(h.hostId)).body.data;
      w.signIn(customer);
      await read(api.cancel(req(), p(callId)));
      const history = (role: string) => read(api.history(new Request(`https://app.test/api/calls/history?role=${role}`)));

      expect((await history('customer')).body.data.items[0].counterpart).toEqual({ role: 'HOST', hostId: h.hostId, name: 'Meera Joshi' });
      w.signIn(h.owner);
      expect((await history('host')).body.data.items[0].counterpart).toEqual({ role: 'CUSTOMER', name: 'Customer' });

      w.users.patch(customer.id, { deletedAt: new Date() });
      expect((await history('host')).body.data.items[0].counterpart).toEqual({ role: 'CUSTOMER', name: null });
    });
  });

  describe('verified connected time (LiveKit webhooks)', () => {
    it('becomes ACTIVE only when both are connected, ignores duplicates and strangers', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.signIn(h.owner);
      await read(api.accept(req(), p(callId)));
      await w.lk(callId, h.owner.id, 'participant_joined', w.clock(), 'evt_dup');
      expect(call(callId).status).toBe('CONNECTING');
      expect(await w.lk(callId, h.owner.id, 'participant_joined', w.clock(), 'evt_dup')).toBe('DUPLICATE');
      expect(await w.lk(callId, w.user().id, 'participant_joined', w.clock())).toBe('IGNORED');
      expect(call(callId).status).toBe('CONNECTING');
      await w.lk(callId, customer.id, 'participant_joined', w.clock());
      expect(call(callId).status).toBe('ACTIVE');
    });

    it('refuses unsigned webhooks over HTTP', async () => {
      const handler = createMediaWebhookHandler(w.deps);
      const forged = await read(handler(new Request('https://app.test', { method: 'POST', headers: { authorization: 'Bearer forged' }, body: '{}' })));
      expect(forged.status).toBe(401);
      const missing = await read(handler(new Request('https://app.test', { method: 'POST', body: '{}' })));
      expect(missing.status).toBe(401);
    });

    it('counts only overlapping time across reconnects, whatever order events arrive in', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const { callId, start } = await connected(h);
      // Customer drops at 30 s and is back at 70 s; the call ends at 100 s: 30 + 30 = 60 s together.
      // Both webhooks arrive late and in the wrong order (the rejoin before the drop).
      w.advance(100_000);
      await w.lk(callId, customer.id, 'participant_joined', w.at(start, 70), 'evt_rejoin');
      await w.lk(callId, customer.id, 'participant_left', w.at(start, 30), 'evt_drop');
      w.signIn(customer);
      const ended = (await read(api.end(req(), p(callId)))).body.data;
      expect(ended).toMatchObject({ status: 'COMPLETED', connectedSeconds: 60, billedMinutes: 1, chargedCoins: 20, settled: true });
    });

    it('ends a call after both have been apart longer than the grace period', async () => {
      const h = await readyHost();
      const { callId } = await connected(h);
      w.advance(10_000);
      await w.lk(callId, h.owner.id, 'participant_left', w.clock());
      w.advance(61_000);
      await sweepCalls(w.deps);
      expect(call(callId)).toMatchObject({ status: 'COMPLETED', endReason: 'DISCONNECTED' });
    });
  });

  describe('paid billing', () => {
    it('charges each started minute, keeps one minute held ahead, and settles exactly once', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const { callId } = await connected(h);

      w.advance(20_000);
      await advanceCall(w.deps, callId);
      expect(call(callId)).toMatchObject({ billedIntervals: 1, reservedIntervals: 2 });
      expect(await wallet()).toEqual({ paid: 80, bonus: 0, held: 20 });
      w.advance(45_000); // 65 s connected
      await advanceCall(w.deps, callId);
      expect(call(callId)).toMatchObject({ billedIntervals: 2, reservedIntervals: 3 });
      w.advance(60_000); // 125 s
      w.signIn(customer);
      await read(api.end(req(), p(callId)));
      expect(call(callId)).toMatchObject({ status: 'COMPLETED', billedIntervals: 3, durationSeconds: 125, totalChargedCoins: BigInt(60) });
      expect(await wallet()).toEqual({ paid: 40, bonus: 0, held: 0 });

      // Settlement is exactly once: repeating it, sweeping and the queued job change nothing.
      expect(await settleCall(w.deps, callId)).toBe('ALREADY_SETTLED');
      await sweepCalls(w.deps);
      expect(w.calls.charges().filter((c) => c.callId === callId)).toHaveLength(3);
      expect(w.calls.earnings()).toEqual([{ hostId: h.hostId, callId, grossAmountPaise: BigInt(6000), commissionPaise: BigInt(1800), netAmountPaise: BigInt(4200) }]);
      expect(await w.finance.checkIntegrity()).toEqual([]);
    });

    it('posts one balanced journal per minute: cost of paid coins, host share, platform revenue', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900); // 99 paise per coin
      const { callId } = await connected(h);
      w.advance(30_000);
      w.signIn(customer);
      await read(api.end(req(), p(callId)));
      const journals = w.finance.journals().filter((j) => j.sourceType === 'CallSession');
      expect(journals).toHaveLength(1);
      expect(journals[0]!.lines.map((l) => [l.accountCode, Number(l.debitPaise), Number(l.creditPaise)])).toEqual([
        ['LIABILITY:CUSTOMER_COINS', 1980, 0],
        ['LIABILITY:HOST_EARNINGS_PAYABLE', 0, 1400],
        ['REVENUE:CALL_COMMISSION', 0, 580],
      ]);
      for (const j of w.finance.journals()) {
        expect(j.lines.reduce((s, l) => s + l.debitPaise - l.creditPaise, ZERO)).toBe(ZERO);
      }
    });

    it('pays the host on bonus coins too, recording the platform subsidy', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 10, 990, 30); // 10 paid coins (99 paise each) + 30 bonus
      const { callId } = await connected(h);
      w.advance(30_000);
      w.signIn(customer);
      await read(api.end(req(), p(callId)));
      expect(w.calls.charges()[0]).toMatchObject({ paidCoinsCharged: BigInt(10), bonusCoinsCharged: BigInt(10), hostAmountPaise: BigInt(1400) });
      const lines = w.finance.journals().find((j) => j.sourceType === 'CallSession')!.lines;
      expect(lines.map((l) => [l.accountCode, Number(l.debitPaise), Number(l.creditPaise)])).toEqual([
        ['LIABILITY:CUSTOMER_COINS', 990, 0],
        ['LIABILITY:HOST_EARNINGS_PAYABLE', 0, 1400],
        ['EXPENSE:BONUS_COIN_SUBSIDY', 410, 0],
      ]);
    });

    it('warns on low balance and ends the call at the last affordable minute, never going negative', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 40, 3960); // two minutes
      const { callId } = await connected(h);
      w.advance(20_000);
      await advanceCall(w.deps, callId);
      w.advance(45_000);
      await advanceCall(w.deps, callId);
      expect(call(callId)).toMatchObject({ billedIntervals: 2, reservedIntervals: 2, billingCutoffSeconds: 120 });
      expect(w.notices.some((n) => n.event === 'call:billing-update' && n.payload.lowBalance === true)).toBe(true);
      // Coins bought after the warning do not extend the call or pay for time past the announced end.
      await w.fund(customer.id, 100, 9900);
      w.advance(56_000); // 121 s
      await advanceCall(w.deps, callId);
      expect(call(callId)).toMatchObject({ status: 'COMPLETED', endReason: 'INSUFFICIENT_BALANCE', billedIntervals: 2 });
      expect(await wallet()).toEqual({ paid: 100, bonus: 0, held: 0 });
      expect(w.media.deleted).toContain(roomNameFor(callId));
    });

    it('never captures a minute twice, even if billing runs concurrently', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const { callId } = await connected(h);
      w.advance(70_000);
      await Promise.all([advanceCall(w.deps, callId), advanceCall(w.deps, callId), sweepCalls(w.deps)]);
      expect(w.calls.charges().map((c) => c.intervalNumber)).toEqual([1, 2]);
      expect(w.finance.snapshot().ledger.filter((e) => e.operationKey === `capture:${holdKeyFor(callId, 1)}`)).toHaveLength(1);
    });

    it('recovers after a crash: a call ended without settlement is settled by the sweep', async () => {
      await w.seedPricing();
      const h = await readyHost({ monetization: 'ACTIVE' });
      await w.fund(customer.id, 100, 9900);
      const { callId } = await connected(h);
      w.advance(90_000);
      // Simulate a process dying right after the call ended: status written, nothing else ran.
      w.calls.patch(callId, { status: 'COMPLETED', endedAt: w.clock(), endReason: 'CRASH' });
      expect(call(callId).settledAt).toBeNull();
      const report = await sweepCalls(w.deps); // a fresh process would run exactly this
      expect(report.settled).toBe(1);
      expect(call(callId)).toMatchObject({ billedIntervals: 2, totalChargedCoins: BigInt(40) });
      expect(await wallet()).toEqual({ paid: 60, bonus: 0, held: 0 });
    });
  });

  describe('free qualification calls', () => {
    it('charge nothing, earn nothing, and accumulate verified overlap toward qualification', async () => {
      const h = await readyHost();
      w.market.seedQualification(h.hostId, { completedSeconds: 3580, status: 'QUALIFYING' });
      const { callId } = await connected(h);
      w.advance(30_000);
      w.signIn(customer);
      const ended = (await read(api.end(req(), p(callId)))).body.data;
      expect(ended).toMatchObject({ billingMode: 'FREE_QUALIFICATION', chargedCoins: 0, connectedSeconds: 30, settled: true });
      expect(w.market.qualificationOf(h.hostId)).toMatchObject({ completedSeconds: 3610, status: 'QUALIFICATION_COMPLETED' });
      expect(w.calls.charges()).toEqual([]);
      expect(w.calls.earnings()).toEqual([]);
      expect(w.finance.journals()).toEqual([]);
      // Qualified but not yet monetized: no more calls until an admin activates monetization.
      await w.online(h.hostId);
      expect((await request(h.hostId)).body.error.details.reasons).toEqual(['HOST_AWAITING_MONETIZATION']);
    });

    it('counts nothing for test calls or calls that never connected', async () => {
      const h = await readyHost();
      const { callId } = (await request(h.hostId)).body.data;
      w.signIn(h.owner);
      await read(api.reject(req(), p(callId)));
      expect(w.market.entries()[0]).toMatchObject({ eligibleSeconds: 0, flags: ['CALL_NOT_COMPLETED'] });
    });
  });

  it('ends the call when LiveKit reports the room finished', async () => {
    const h = await readyHost();
    const { callId } = await connected(h);
    const handler = createMediaWebhookHandler(w.deps);
    const body = JSON.stringify({ id: 'evt_room', event: 'room_finished', roomName: roomNameFor(callId), participantIdentity: null, occurredAt: w.clock().toISOString() });
    const res = await read(handler(new Request('https://app.test', { method: 'POST', headers: { authorization: 'Bearer test-signature' }, body })));
    expect(res.body.data.outcome).toBe('PROCESSED');
    expect(call(callId)).toMatchObject({ status: 'COMPLETED', endReason: 'ROOM_CLOSED' });
  });
});
