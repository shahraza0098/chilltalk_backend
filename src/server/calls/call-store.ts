import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { Queryable } from '@/server/discovery/discovery-store';
import { prismaFinanceTx, type FinanceTx } from '@/server/finance/finance-store';
import { DEFAULT_CALL_SETTINGS } from '@/server/discovery/discovery-rules';
import type { MonetizationStatus } from '@/server/hosts/host-store';
import type { BillingMode } from '@/server/pricing/pricing-rules';
import type { ConnectionEvent } from '@/server/qualification/qualification-rules';
import { prismaQualificationTx, type CallStatus } from '@/server/qualification/qualification-store';

/**
 * Persistence for calls: `CallSession` (authoritative call state and pricing snapshot), `CallEvent`
 * (lifecycle audit trail and verified participant events), `CallCharge` (one row per billed
 * interval, each with its journal) and `HostEarning` (one per paid call). A call transaction also
 * carries the finance transaction, so a minute's coin capture, journal and charge row commit
 * together with the call update.
 *
 * Two partial unique indexes make the database refuse a second open call for one host or customer.
 */

export type CallType = 'AUDIO' | 'VIDEO';

export type CallRow = {
  id: string;
  customerId: string;
  hostId: string;
  callType: CallType;
  status: CallStatus;
  billingMode: BillingMode;
  livekitRoomName: string | null;
  ratePerMinuteCoins: bigint;
  coinValuePaise: bigint;
  commissionBps: number;
  billingIntervalSec: number;
  pricingVersionId: string | null;
  isTest: boolean;
  requestedAt: Date;
  acceptedAt: Date | null;
  connectedAt: Date | null;
  endedAt: Date | null;
  expiresAt: Date | null;
  durationSeconds: number;
  billedIntervals: number;
  reservedIntervals: number;
  billingCutoffSeconds: number | null;
  totalChargedCoins: bigint;
  paidCoinsCharged: bigint;
  bonusCoinsCharged: bigint;
  grossAmountPaise: bigint;
  hostEarningsPaise: bigint;
  platformRevenuePaise: bigint;
  endReason: string | null;
  endedBy: string | null;
  settledAt: Date | null;
  settlementError: string | null;
  idempotencyKey: string;
  createdAt: Date;
};

export type CallInsert = Pick<
  CallRow,
  | 'customerId'
  | 'hostId'
  | 'callType'
  | 'status'
  | 'billingMode'
  | 'ratePerMinuteCoins'
  | 'coinValuePaise'
  | 'commissionBps'
  | 'billingIntervalSec'
  | 'pricingVersionId'
  | 'isTest'
  | 'requestedAt'
  | 'expiresAt'
  | 'reservedIntervals'
  | 'idempotencyKey'
>;

export type CallUpdate = Partial<
  Pick<
    CallRow,
    | 'status'
    | 'livekitRoomName'
    | 'acceptedAt'
    | 'connectedAt'
    | 'endedAt'
    | 'durationSeconds'
    | 'billedIntervals'
    | 'reservedIntervals'
    | 'billingCutoffSeconds'
    | 'totalChargedCoins'
    | 'paidCoinsCharged'
    | 'bonusCoinsCharged'
    | 'grossAmountPaise'
    | 'hostEarningsPaise'
    | 'platformRevenuePaise'
    | 'endReason'
    | 'endedBy'
    | 'settledAt'
    | 'settlementError'
  >
>;

export type CallEventKind = 'REQUESTED' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED' | 'ROOM_CREATED' | 'BILLING_CHARGED' | 'LOW_BALANCE' | 'COMPLETED' | 'FAILED' | 'MISSED' | 'CONNECTED' | 'SETTLED';

export type ChargeRow = {
  callId: string;
  intervalNumber: number;
  coinsCharged: bigint;
  paidCoinsCharged: bigint;
  bonusCoinsCharged: bigint;
  grossAmountPaise: bigint;
  hostAmountPaise: bigint;
  platformAmountPaise: bigint;
  journalId: string;
};

export type EarningInsert = { hostId: string; callId: string; grossAmountPaise: bigint; commissionPaise: bigint; netAmountPaise: bigint };

/** What decides a new call's billing mode, read under a share lock inside the call-creating transaction. */
export type HostBillingPreference = { acceptPaidCalls: boolean; monetizationStatus: MonetizationStatus | null };

export interface CallTx {
  readonly finance: FinanceTx;
  lockCall(id: string): Promise<CallRow | null>;
  /**
   * The host's "Accept paid calls" setting and monetization status, share-locked until the
   * transaction ends: a concurrent preference change waits for the call to commit (or the call
   * sees the committed change), so the call's billing mode is never decided from a stale value.
   */
  readBillingPreference(hostId: string): Promise<HostBillingPreference>;
  findCallByKey(idempotencyKey: string): Promise<CallRow | null>;
  /** Fails with a unique violation when the host or customer already has an open call. */
  insertCall(values: CallInsert): Promise<CallRow>;
  updateCall(id: string, values: CallUpdate): Promise<CallRow>;
  /** Appends a lifecycle event once per key (a repeat is ignored). */
  appendEvent(callId: string, kind: CallEventKind, key: string, metadata: Record<string, string | number | boolean | null>, at: Date): Promise<void>;
  /** Verified participant connection events (written by the qualification module). */
  listConnectionEvents(callId: string): Promise<ConnectionEvent[]>;
  countRequestsSince(customerId: string, since: Date): Promise<number>;
  findOpenCall(filter: { customerId: string } | { hostId: string }): Promise<CallRow | null>;
  listCharges(callId: string): Promise<ChargeRow[]>;
  insertCharge(values: ChargeRow): Promise<void>;
  /** Fails with a unique violation for a second earning on one call. */
  insertEarning(values: EarningInsert): Promise<void>;
  hasEarning(callId: string): Promise<boolean>;
}

export type CallPage = { limit: number; offset: number };

export interface CallStore {
  transaction<T>(fn: (tx: CallTx) => Promise<T>): Promise<T>;
  findCall(id: string): Promise<CallRow | null>;
  /** The open call of a customer (by user id) or a host (by host profile id), if any. */
  findOpenCallFor(userId: string, hostId: string | null): Promise<CallRow | null>;
  listHistory(filter: ({ customerId: string } | { hostId: string }) & CallPage): Promise<{ rows: CallRow[]; total: number }>;
  /** Calls the recovery sweep must look at: open ones, and terminal ones not settled yet. */
  listForSweep(limit: number): Promise<CallRow[]>;
  /** Account names of the given users (for the public first name shown to the other participant). */
  findUserNames(userIds: readonly string[]): Promise<Map<string, UserName>>;
}

export type UserName = { name: string; deletedAt: Date | null };

const CALL = [
  'id',
  'customerId',
  'hostId',
  'callType',
  'status',
  'billingMode',
  'livekitRoomName',
  'ratePerMinuteCoins',
  'coinValuePaise',
  'commissionBps',
  'billingIntervalSec',
  'pricingVersionId',
  'isTest',
  'requestedAt',
  'acceptedAt',
  'connectedAt',
  'endedAt',
  'expiresAt',
  'durationSeconds',
  'billedIntervals',
  'reservedIntervals',
  'billingCutoffSeconds',
  'totalChargedCoins',
  'paidCoinsCharged',
  'bonusCoinsCharged',
  'grossAmountPaise',
  'hostEarningsPaise',
  'platformRevenuePaise',
  'endReason',
  'endedBy',
  'settledAt',
  'settlementError',
  'idempotencyKey',
  'createdAt',
] as const;

const CHARGE = ['callId', 'intervalNumber', 'coinsCharged', 'paidCoinsCharged', 'bonusCoinsCharged', 'grossAmountPaise', 'hostAmountPaise', 'platformAmountPaise', 'journalId'] as const;
const OPEN: CallStatus[] = ['REQUESTED', 'ACCEPTED', 'CONNECTING', 'ACTIVE'];

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function required<T>(row: T | null, what: string): T {
  if (row === null) throw new Error(`${what} disappeared inside its own transaction`);
  return row;
}

/** Exported for database checks; application code goes through `prismaCallStore`. */
export function prismaCallTx(tx: PrismaTx): CallTx {
  const { CallSession, CallEvent, CallCharge, HostEarning, HostAvailability, HostMonetization } = tx.orm.public;
  const qualification = prismaQualificationTx(tx);
  return {
    finance: prismaFinanceTx(tx),
    lockCall(id) {
      return CallSession.select(...CALL).where({ id }).forNoKeyUpdate().first();
    },
    async readBillingPreference(hostId) {
      const settings = await HostAvailability.select('acceptPaidCalls').where({ hostId }).forShare().first();
      const monetization = await HostMonetization.select('status').where({ hostId }).forShare().first();
      return { acceptPaidCalls: settings?.acceptPaidCalls ?? DEFAULT_CALL_SETTINGS.acceptPaidCalls, monetizationStatus: monetization?.status ?? null };
    },
    findCallByKey(idempotencyKey) {
      return CallSession.select(...CALL).where({ idempotencyKey }).first();
    },
    insertCall(values) {
      return CallSession.select(...CALL).create(values);
    },
    async updateCall(id, values) {
      return required(await CallSession.where({ id }).select(...CALL).update(values), 'Call');
    },
    async appendEvent(callId, kind, key, metadata, at) {
      const eventKey = `call:${callId}:${key}`;
      if ((await CallEvent.select('id').where({ eventKey }).first()) !== null) return;
      await CallEvent.create({ callId, eventType: kind, eventKey, metadata, occurredAt: at });
    },
    async listConnectionEvents(callId) {
      return qualification.listConnectionEvents(callId);
    },
    async countRequestsSince(customerId, since) {
      const { total } = await CallSession.where((c) => and(c.customerId.eq(customerId), c.requestedAt.gte(since))).aggregate((a) => ({ total: a.count() }));
      return total;
    },
    findOpenCall(filter) {
      return CallSession.select(...CALL)
        .where((c) => and('customerId' in filter ? c.customerId.eq(filter.customerId) : c.hostId.eq(filter.hostId), c.status.in(OPEN)))
        .first();
    },
    async listCharges(callId) {
      return await CallCharge.select(...CHARGE)
        .where({ callId })
        .orderBy((c) => c.intervalNumber.asc())
        .all();
    },
    async insertCharge(values) {
      await CallCharge.create(values);
    },
    async insertEarning(values) {
      await HostEarning.create({ ...values, status: 'PENDING' });
    },
    async hasEarning(callId) {
      return (await HostEarning.select('id').where({ callId }).first()) !== null;
    },
  };
}

/** Read queries over a client or a transaction. */
export function prismaCallQueries(q: Queryable): Omit<CallStore, 'transaction'> {
  const { CallSession, User } = q.orm.public;
  return {
    findCall(id) {
      return CallSession.select(...CALL).where({ id }).first();
    },
    findOpenCallFor(userId, hostId) {
      return CallSession.select(...CALL)
        .where((c) => and(c.status.in(OPEN), hostId === null ? c.customerId.eq(userId) : or(c.customerId.eq(userId), c.hostId.eq(hostId))))
        .orderBy((c) => c.requestedAt.desc())
        .first();
    },
    async listHistory(filter) {
      const matching = () => CallSession.where((c) => ('customerId' in filter ? c.customerId.eq(filter.customerId) : c.hostId.eq(filter.hostId)));
      const { total } = await matching().aggregate((a) => ({ total: a.count() }));
      const rows = await matching()
        .select(...CALL)
        .orderBy([(c) => c.requestedAt.desc(), (c) => c.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async listForSweep(limit) {
      return await CallSession.select(...CALL)
        .where((c) => or(c.status.in(OPEN), c.settledAt.isNull()))
        .orderBy((c) => c.requestedAt.asc())
        .limit(limit)
        .all();
    },
    async findUserNames(userIds) {
      const ids = [...new Set(userIds)];
      if (ids.length === 0) return new Map();
      const rows = await User.select('id', 'name', 'deletedAt')
        .where((u) => u.id.in(ids))
        .all();
      return new Map(rows.map((r) => [r.id, { name: r.name, deletedAt: r.deletedAt }]));
    },
  };
}

export const prismaCallStore: CallStore = {
  ...prismaCallQueries(db),
  transaction(fn) {
    return db.transaction((tx) => fn(prismaCallTx(tx)));
  },
};
