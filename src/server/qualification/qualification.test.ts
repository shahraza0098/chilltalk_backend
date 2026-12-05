import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarketplaceWorld, type MarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import type { TestCall } from '@/server/testing/in-memory-marketplace';
import { buildIntervals, eligibleSeconds, overlapMs, QUALIFICATION_REQUIRED_SECONDS, type ConnectionEvent } from './qualification-rules';
import { recordConnectionEvent, settleQualificationCall } from './qualification';

const T0 = new Date('2026-11-23T09:00:00.000Z');
const t = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
let keySeq = 0;
const ev = (role: 'HOST' | 'CUSTOMER', type: 'JOINED' | 'LEFT', seconds: number): ConnectionEvent => ({
  eventKey: `k${keySeq++}`,
  role,
  type,
  occurredAt: t(seconds),
});

describe('qualification arithmetic', () => {
  it('counts only the time both were connected: 120 s host, 100 s customer, 90 s together -> 90', () => {
    // Host connected 0–120, customer 30–130. Together: 30–120 = 90 s (not 220).
    const events = [ev('HOST', 'JOINED', 0), ev('HOST', 'LEFT', 120), ev('CUSTOMER', 'JOINED', 30), ev('CUSTOMER', 'LEFT', 130)];
    expect(eligibleSeconds(events, t(0), t(200))).toBe(90);
  });

  it('handles reconnections as several intervals', () => {
    const events = [
      ev('HOST', 'JOINED', 0),
      ev('HOST', 'LEFT', 100),
      ev('HOST', 'JOINED', 160),
      ev('HOST', 'LEFT', 400),
      ev('CUSTOMER', 'JOINED', 10),
      ev('CUSTOMER', 'LEFT', 200),
      ev('CUSTOMER', 'JOINED', 250),
      ev('CUSTOMER', 'LEFT', 300),
    ];
    // Together: 10–100 (90) + 160–200 (40) + 250–300 (50) = 180.
    expect(eligibleSeconds(events, t(0), t(500))).toBe(180);
  });

  it('gives the same answer whatever order the events arrived in', () => {
    const events = [ev('HOST', 'JOINED', 0), ev('CUSTOMER', 'JOINED', 5), ev('CUSTOMER', 'LEFT', 50), ev('CUSTOMER', 'JOINED', 60), ev('HOST', 'LEFT', 100), ev('CUSTOMER', 'LEFT', 90)];
    const expected = eligibleSeconds(events, t(0), t(100));
    expect(expected).toBe(75);
    for (let i = 0; i < 20; i++) {
      const shuffled = [...events].sort(() => Math.random() - 0.5);
      expect(eligibleSeconds(shuffled, t(0), t(100))).toBe(expected);
    }
  });

  it('accepts a reconnect logged in one millisecond as LEFT and JOINED', () => {
    const same = t(50);
    const events: ConnectionEvent[] = [
      ev('HOST', 'JOINED', 0),
      { eventKey: 'zz-join', role: 'HOST', type: 'JOINED', occurredAt: same },
      { eventKey: 'aa-left', role: 'HOST', type: 'LEFT', occurredAt: same },
      ev('HOST', 'LEFT', 100),
    ];
    expect(buildIntervals(events, t(0), t(100))).toEqual([
      { start: t(0).getTime(), end: t(50).getTime() },
      { start: t(50).getTime(), end: t(100).getTime() },
    ]);
  });

  it.each<[string, ConnectionEvent[]]>([
    ['two JOINED in a row', [ev('HOST', 'JOINED', 0), ev('HOST', 'JOINED', 10), ev('HOST', 'LEFT', 20)]],
    ['LEFT before any JOINED', [ev('HOST', 'LEFT', 5), ev('HOST', 'JOINED', 10)]],
    ['two LEFT in a row', [ev('HOST', 'JOINED', 0), ev('HOST', 'LEFT', 10), ev('HOST', 'LEFT', 20)]],
  ])('rejects an invalid sequence: %s', (_label, events) => {
    expect(buildIntervals(events, t(0), t(100))).toBeNull();
    expect(eligibleSeconds([...events, ev('CUSTOMER', 'JOINED', 0)], t(0), t(100))).toBeNull();
  });

  it('closes an open interval at the end of the call and clips to the connected window', () => {
    const events = [ev('HOST', 'JOINED', -30), ev('CUSTOMER', 'JOINED', 10)];
    expect(eligibleSeconds(events, t(0), t(70))).toBe(60);
  });

  it('counts nothing when only one participant connected', () => {
    expect(eligibleSeconds([ev('HOST', 'JOINED', 0), ev('HOST', 'LEFT', 600)], t(0), t(600))).toBe(0);
  });

  it('floors to whole seconds', () => {
    expect(overlapMs([{ start: 0, end: 1999 }], [{ start: 0, end: 5000 }])).toBe(1999);
    const events: ConnectionEvent[] = [
      { eventKey: 'a', role: 'HOST', type: 'JOINED', occurredAt: new Date(T0.getTime()) },
      { eventKey: 'b', role: 'HOST', type: 'LEFT', occurredAt: new Date(T0.getTime() + 1999) },
      { eventKey: 'c', role: 'CUSTOMER', type: 'JOINED', occurredAt: new Date(T0.getTime()) },
    ];
    expect(eligibleSeconds(events, t(0), t(10))).toBe(1);
  });
});

describe('qualification events and settlement (simulated calls, test fixtures only)', () => {
  let w: MarketplaceWorld;
  let host: ReturnType<MarketplaceWorld['host']>;
  let customer: ReturnType<MarketplaceWorld['user']>;

  /** A completed free call where both connected together for `seconds`, with its events recorded. */
  async function talk(seconds: number, options: { who?: typeof customer; call?: Partial<TestCall> } = {}) {
    const who = options.who ?? customer;
    const start = w.clock();
    const end = new Date(start.getTime() + seconds * 1000);
    const call = w.market.addCall({ customerId: who.id, hostId: host.hostId, connectedAt: start, endedAt: end, ...options.call });
    for (const [role, userId] of [['HOST', host.owner.id], ['CUSTOMER', who.id]] as const) {
      await recordConnectionEvent(w.deps, { eventId: `${call.id}-${role}-j`, callId: call.id, userId, role, type: 'JOINED', occurredAt: start });
      await recordConnectionEvent(w.deps, { eventId: `${call.id}-${role}-l`, callId: call.id, userId, role, type: 'LEFT', occurredAt: end });
    }
    w.advance((seconds + 60) * 1000);
    return call;
  }

  beforeEach(() => {
    w = createMarketplaceWorld();
    host = w.host();
    customer = w.user({ createdAt: new Date('2026-01-01T00:00:00.000Z') });
  });

  describe('recording events', () => {
    it('records an event once; duplicates and replays change nothing', async () => {
      const call = w.market.addCall({ customerId: customer.id, hostId: host.hostId, status: 'ACTIVE' });
      const event = { eventId: 'lk_evt_1', callId: call.id, userId: customer.id, role: 'CUSTOMER' as const, type: 'JOINED' as const, occurredAt: w.clock() };
      expect(await recordConnectionEvent(w.deps, event)).toEqual({ outcome: 'RECORDED' });
      expect(await recordConnectionEvent(w.deps, event)).toEqual({ outcome: 'DUPLICATE' });
      expect(await recordConnectionEvent(w.deps, { ...event, occurredAt: new Date(0) })).toEqual({ outcome: 'DUPLICATE' });
      expect(w.market.events()).toHaveLength(1);
    });

    it('treats concurrent deliveries of one event as one', async () => {
      const call = w.market.addCall({ customerId: customer.id, hostId: host.hostId, status: 'ACTIVE' });
      const event = { eventId: 'lk_evt_2', callId: call.id, userId: host.owner.id, role: 'HOST' as const, type: 'JOINED' as const, occurredAt: w.clock() };
      const results = await Promise.all([1, 2, 3, 4].map(() => recordConnectionEvent(w.deps, event)));
      expect(results.filter((r) => r.outcome === 'RECORDED')).toHaveLength(1);
      expect(w.market.events()).toHaveLength(1);
    });

    it('rejects events for unknown calls, other people, the wrong role, the future, or settled calls', async () => {
      const call = w.market.addCall({ customerId: customer.id, hostId: host.hostId, status: 'ACTIVE' });
      const base = { callId: call.id, type: 'JOINED' as const, occurredAt: w.clock() };
      expect(await recordConnectionEvent(w.deps, { ...base, eventId: 'a', callId: 'nosuchcall', userId: customer.id, role: 'CUSTOMER' })).toEqual({ outcome: 'REJECTED', reason: 'CALL_NOT_FOUND' });
      expect(await recordConnectionEvent(w.deps, { ...base, eventId: 'b', userId: w.user().id, role: 'CUSTOMER' })).toEqual({ outcome: 'REJECTED', reason: 'INVALID_PARTICIPANT' });
      expect(await recordConnectionEvent(w.deps, { ...base, eventId: 'c', userId: customer.id, role: 'HOST' })).toEqual({ outcome: 'REJECTED', reason: 'INVALID_PARTICIPANT' });
      expect(await recordConnectionEvent(w.deps, { ...base, eventId: 'd', userId: customer.id, role: 'CUSTOMER', occurredAt: new Date(w.clock().getTime() + 3_600_000) })).toEqual({ outcome: 'REJECTED', reason: 'EVENT_IN_FUTURE' });
      expect(await recordConnectionEvent(w.deps, { ...base, eventId: 'bad id with spaces', userId: customer.id, role: 'CUSTOMER' })).toEqual({ outcome: 'REJECTED', reason: 'INVALID_EVENT' });
      const done = await talk(60);
      await settleQualificationCall(w.deps, done.id);
      expect(await recordConnectionEvent(w.deps, { ...base, callId: done.id, eventId: 'late', userId: customer.id, role: 'CUSTOMER' })).toEqual({ outcome: 'REJECTED', reason: 'CALL_ALREADY_SETTLED' });
      expect(w.market.events().filter((e) => e.callId === call.id)).toEqual([]);
    });
  });

  describe('settling calls', () => {
    it('accumulates partial progress across calls', async () => {
      const first = await settleQualificationCall(w.deps, (await talk(600)).id);
      expect(first).toMatchObject({ outcome: 'SETTLED', entry: { eligibleSeconds: 600, flags: [] }, qualification: { completedSeconds: 600, status: 'QUALIFYING' } });
      const second = await settleQualificationCall(w.deps, (await talk(900, { who: w.user({ createdAt: new Date(0) }) })).id);
      expect(second).toMatchObject({ qualification: { completedSeconds: 1500, status: 'QUALIFYING', completedAt: null } });
    });

    it('completes at exactly 3,600 seconds, not before', async () => {
      await settleQualificationCall(w.deps, (await talk(QUALIFICATION_REQUIRED_SECONDS - 1)).id);
      expect(w.market.qualificationOf(host.hostId)).toMatchObject({ completedSeconds: 3599, status: 'QUALIFYING', completedAt: null });
      const done = await settleQualificationCall(w.deps, (await talk(1, { who: w.user({ createdAt: new Date(0) }) })).id);
      expect(done).toMatchObject({ qualification: { completedSeconds: 3600, status: 'QUALIFICATION_COMPLETED' } });
      expect(w.market.qualificationOf(host.hostId)!.completedAt).not.toBeNull();
    });

    it('reaches 3,600 seconds across many calls and keeps counting after', async () => {
      const customers = Array.from({ length: 7 }, () => w.user({ createdAt: new Date(0) }));
      for (const c of customers) await settleQualificationCall(w.deps, (await talk(600, { who: c })).id);
      expect(w.market.qualificationOf(host.hostId)).toMatchObject({ completedSeconds: 4200, status: 'QUALIFICATION_COMPLETED' });
      const sum = w.market.entries().reduce((total, e) => total + e.eligibleSeconds, 0);
      expect(sum).toBe(4200);
    });

    it('settles a call at most once, including under concurrency', async () => {
      const call = await talk(300);
      const results = await Promise.all([1, 2, 3].map(() => settleQualificationCall(w.deps, call.id)));
      expect(results.map((r) => r.outcome).sort()).toEqual(['ALREADY_SETTLED', 'ALREADY_SETTLED', 'SETTLED']);
      expect(w.market.entries()).toHaveLength(1);
      expect(w.market.qualificationOf(host.hostId)!.completedSeconds).toBe(300);
      expect((await settleQualificationCall(w.deps, call.id)).outcome).toBe('ALREADY_SETTLED');
    });

    it('serializes settlements of different calls for one host without losing seconds', async () => {
      const calls = [];
      for (let i = 0; i < 5; i++) calls.push(await talk(100, { who: w.user({ createdAt: new Date(0) }) }));
      await Promise.all(calls.map((c) => settleQualificationCall(w.deps, c.id)));
      expect(w.market.qualificationOf(host.hostId)!.completedSeconds).toBe(500);
    });

    it.each<[string, Partial<TestCall>, string]>([
      ['a test call', { isTest: true }, 'TEST_CALL'],
      ['a failed call', { status: 'FAILED' }, 'CALL_NOT_COMPLETED'],
      ['a missed call', { status: 'MISSED' }, 'CALL_NOT_COMPLETED'],
      ['a call that never connected', { connectedAt: null }, 'NEVER_CONNECTED'],
    ])('records %s as 0 seconds with the reason', async (_label, change, flag) => {
      const call = await talk(600, { call: change });
      const result = await settleQualificationCall(w.deps, call.id);
      expect(result).toMatchObject({ outcome: 'SETTLED', entry: { eligibleSeconds: 0, flags: [flag] } });
      expect(w.market.qualificationOf(host.hostId)).toMatchObject({ completedSeconds: 0, status: 'NOT_STARTED' });
    });

    it('excludes a host calling themselves', async () => {
      const call = await talk(600, { who: host.owner });
      expect(await settleQualificationCall(w.deps, call.id)).toMatchObject({ entry: { eligibleSeconds: 0, flags: ['SELF_CALL'] } });
    });

    it('excludes a call whose events form an invalid sequence', async () => {
      const call = await talk(600);
      await recordConnectionEvent(w.deps, { eventId: 'extra-join', callId: call.id, userId: host.owner.id, role: 'HOST', type: 'JOINED', occurredAt: new Date(call.connectedAt!.getTime() + 10_000) });
      expect(await settleQualificationCall(w.deps, call.id)).toMatchObject({ entry: { eligibleSeconds: 0, flags: ['INVALID_EVENT_SEQUENCE'] } });
    });

    it('does not record paid calls and refuses calls that are still running', async () => {
      const paid = await talk(600, { call: { billingMode: 'PAID' } });
      expect(await settleQualificationCall(w.deps, paid.id)).toEqual({ outcome: 'NOT_APPLICABLE' });
      const running = w.market.addCall({ customerId: customer.id, hostId: host.hostId, status: 'ACTIVE', connectedAt: w.clock() });
      await expect(settleQualificationCall(w.deps, running.id)).rejects.toMatchObject({ status: 409, code: 'CALL_NOT_ENDED' });
      await expect(settleQualificationCall(w.deps, 'nosuchcall')).rejects.toMatchObject({ status: 404 });
      expect(w.market.entries()).toEqual([]);
    });

    it('never trusts call duration fields: only the events count', async () => {
      const start = w.clock();
      const call = w.market.addCall({ customerId: customer.id, hostId: host.hostId, connectedAt: start, endedAt: new Date(start.getTime() + 3_600_000) });
      // Only the customer's events arrived; the host never connected.
      await recordConnectionEvent(w.deps, { eventId: 'only-c', callId: call.id, userId: customer.id, role: 'CUSTOMER', type: 'JOINED', occurredAt: start });
      expect(await settleQualificationCall(w.deps, call.id)).toMatchObject({ entry: { eligibleSeconds: 0, flags: [] } });
    });

    it('flags repeated calls from one customer and new customer accounts, without changing the count', async () => {
      for (let i = 0; i < 3; i++) await settleQualificationCall(w.deps, (await talk(60)).id);
      const fourth = await settleQualificationCall(w.deps, (await talk(60)).id);
      expect(fourth).toMatchObject({ entry: { eligibleSeconds: 60, flags: ['REPEATED_CUSTOMER'] } });

      const fresh = w.user({ createdAt: w.clock() });
      const fromNew = await settleQualificationCall(w.deps, (await talk(60, { who: fresh })).id);
      expect(fromNew).toMatchObject({ entry: { eligibleSeconds: 60, flags: ['NEW_CUSTOMER_ACCOUNT'] } });
      expect(w.market.qualificationOf(host.hostId)!.completedSeconds).toBe(300);
    });

    it('rolls back everything when the transaction fails', async () => {
      const call = await talk(600);
      w.market.failNextCommit = new Error('connection lost');
      await expect(settleQualificationCall(w.deps, call.id)).rejects.toThrow('connection lost');
      expect(w.market.entries()).toEqual([]);
      expect(w.market.qualificationOf(host.hostId)).toBeUndefined();
      expect((await settleQualificationCall(w.deps, call.id)).outcome).toBe('SETTLED');
    });

    it('never completes below the platform requirement, even if a stored row says less', async () => {
      w.market.seedQualification(host.hostId, { requiredSeconds: 60 });
      await settleQualificationCall(w.deps, (await talk(120)).id);
      expect(w.market.qualificationOf(host.hostId)).toMatchObject({ completedSeconds: 120, status: 'QUALIFYING' });
    });

    it('logs settlements without customer details', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      await settleQualificationCall(w.deps, (await talk(60)).id);
      expect(info.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain(customer.id);
      info.mockRestore();
    });
  });
});
