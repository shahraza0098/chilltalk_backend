import { and } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { Queryable } from '@/server/discovery/discovery-store';
import type { BillingMode } from '@/server/pricing/pricing-rules';
import type { ConnectionEventType, ParticipantRole, QualificationStatus } from './qualification-rules';

/**
 * Persistence for qualification: trusted participant connection events (stored as `CallEvent`
 * rows keyed by `eventKey`), settled calls (`HostQualificationEntry`, unique per call) and each
 * host's running total (`HostQualification`).
 */

export type CallStatus =
  | 'REQUESTED'
  | 'ACCEPTED'
  | 'CONNECTING'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'REJECTED'
  | 'MISSED'
  | 'CANCELLED'
  | 'FAILED';

export type QualificationCall = {
  id: string;
  customerId: string;
  hostId: string;
  /** User.id of the host. */
  hostUserId: string;
  status: CallStatus;
  billingMode: BillingMode;
  isTest: boolean;
  connectedAt: Date | null;
  endedAt: Date | null;
};

export type StoredConnectionEvent = {
  eventKey: string;
  callId: string;
  type: ConnectionEventType;
  role: ParticipantRole;
  userId: string;
  occurredAt: Date;
};

export type StoredQualification = {
  id: string;
  hostId: string;
  requiredSeconds: number;
  completedSeconds: number;
  status: QualificationStatus;
  startedAt: Date | null;
  completedAt: Date | null;
};

export type StoredQualificationEntry = {
  id: string;
  qualificationId: string;
  callId: string;
  customerId: string;
  eligibleSeconds: number;
  verifiedAt: Date;
  flags: readonly string[];
  createdAt: Date;
};

export type QualificationSummary = {
  settledCalls: number;
  countedCalls: number;
  distinctCustomers: number;
  flaggedCalls: number;
  /** Seconds contributed by the single customer who contributed most. */
  topCustomerSeconds: number;
};

export interface QualificationTx {
  findCall(callId: string): Promise<QualificationCall | null>;
  eventExists(eventKey: string): Promise<boolean>;
  /** Fails with a unique violation if the event key exists. */
  insertEvent(event: StoredConnectionEvent): Promise<void>;
  listConnectionEvents(callId: string): Promise<StoredConnectionEvent[]>;
  findEntryByCall(callId: string): Promise<StoredQualificationEntry | null>;
  /** The host's qualification row, row-locked; created (NOT_STARTED) if missing. */
  lockQualification(hostId: string, requiredSeconds: number): Promise<StoredQualification>;
  /** Entries for this customer that counted (more than 0 seconds), verified at or after `since`. */
  countCountedEntries(qualificationId: string, customerId: string, since: Date): Promise<number>;
  findUserCreatedAt(userId: string): Promise<Date | null>;
  /** Fails with a unique violation if the call already has an entry. */
  insertEntry(values: Omit<StoredQualificationEntry, 'id' | 'createdAt'>): Promise<StoredQualificationEntry>;
  updateQualification(
    id: string,
    values: Pick<StoredQualification, 'completedSeconds' | 'status' | 'startedAt' | 'completedAt'>,
  ): Promise<StoredQualification>;
}

export interface QualificationStore {
  transaction<T>(fn: (tx: QualificationTx) => Promise<T>): Promise<T>;
  findQualifications(hostIds: readonly string[]): Promise<Map<string, StoredQualification>>;
  /** Newest first. */
  listEntries(hostId: string, limit: number): Promise<StoredQualificationEntry[]>;
  summarize(hostId: string): Promise<QualificationSummary>;
}

const EVENT_TYPE = { JOINED: 'PARTICIPANT_JOINED', LEFT: 'PARTICIPANT_LEFT' } as const;
const QUALIFICATION_COLUMNS = ['id', 'hostId', 'requiredSeconds', 'completedSeconds', 'status', 'startedAt', 'completedAt'] as const;
const ENTRY_COLUMNS = ['id', 'qualificationId', 'callId', 'customerId', 'eligibleSeconds', 'verifiedAt', 'flags', 'createdAt'] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** HostQualification.status is the MonetizationStatus enum; only the qualification values are ever written. */
function toQualification(row: {
  id: string;
  hostId: string;
  requiredSeconds: number;
  completedSeconds: number;
  status: string;
  startedAt: Date | null;
  completedAt: Date | null;
}): StoredQualification {
  const status: QualificationStatus =
    row.status === 'QUALIFICATION_COMPLETED' ? 'QUALIFICATION_COMPLETED' : row.status === 'QUALIFYING' ? 'QUALIFYING' : 'NOT_STARTED';
  return { ...row, status };
}

function readEventMetadata(metadata: unknown): { role: ParticipantRole; userId: string } | null {
  if (typeof metadata !== 'object' || metadata === null) return null;
  const { role, userId } = metadata as { role?: unknown; userId?: unknown };
  if ((role !== 'HOST' && role !== 'CUSTOMER') || typeof userId !== 'string') return null;
  return { role, userId };
}

/** Exported for database smoke checks; application code goes through `prismaQualificationStore`. */
export function prismaQualificationTx(tx: PrismaTx): QualificationTx {
  const { CallSession, CallEvent, HostProfile, HostQualification, HostQualificationEntry, User } = tx.orm.public;
  return {
    async findCall(callId) {
      const call = await CallSession.select('id', 'customerId', 'hostId', 'status', 'billingMode', 'isTest', 'connectedAt', 'endedAt')
        .where({ id: callId })
        .first();
      if (call === null) return null;
      const host = await HostProfile.select('userId').where({ id: call.hostId }).first();
      if (host === null) return null;
      return { ...call, hostUserId: host.userId };
    },
    async eventExists(eventKey) {
      return (await CallEvent.select('id').where({ eventKey }).first()) !== null;
    },
    async insertEvent(event) {
      await CallEvent.create({
        callId: event.callId,
        eventType: EVENT_TYPE[event.type],
        eventKey: event.eventKey,
        occurredAt: event.occurredAt,
        metadata: { role: event.role, userId: event.userId },
      });
    },
    async listConnectionEvents(callId) {
      const rows = await CallEvent.select('eventKey', 'eventType', 'metadata', 'occurredAt')
        .where((e) => and(e.callId.eq(callId), e.eventType.in(['PARTICIPANT_JOINED', 'PARTICIPANT_LEFT'])))
        .orderBy([(e) => e.occurredAt.asc(), (e) => e.id.asc()])
        .all();
      const events: StoredConnectionEvent[] = [];
      for (const row of rows) {
        const meta = readEventMetadata(row.metadata);
        if (meta === null || row.eventKey === null) continue;
        events.push({
          eventKey: row.eventKey,
          callId,
          type: row.eventType === 'PARTICIPANT_JOINED' ? 'JOINED' : 'LEFT',
          role: meta.role,
          userId: meta.userId,
          occurredAt: row.occurredAt,
        });
      }
      return events;
    },
    findEntryByCall(callId) {
      return HostQualificationEntry.select(...ENTRY_COLUMNS).where({ callId }).first();
    },
    async lockQualification(hostId, requiredSeconds) {
      await HostQualification.select('id').upsert({
        create: { hostId, requiredSeconds, status: 'NOT_STARTED' },
        update: {},
        conflictOn: { hostId },
      });
      const row = await HostQualification.select(...QUALIFICATION_COLUMNS).where({ hostId }).forNoKeyUpdate().first();
      if (row === null) throw new Error('Host qualification disappeared inside its own transaction');
      return toQualification(row);
    },
    async countCountedEntries(qualificationId, customerId, since) {
      const { total } = await HostQualificationEntry.where((e) =>
        and(e.qualificationId.eq(qualificationId), e.customerId.eq(customerId), e.verifiedAt.gte(since), e.eligibleSeconds.gt(0)),
      ).aggregate((a) => ({ total: a.count() }));
      return total;
    },
    async findUserCreatedAt(userId) {
      const row = await User.select('createdAt').where({ id: userId }).first();
      return row?.createdAt ?? null;
    },
    insertEntry(values) {
      return HostQualificationEntry.select(...ENTRY_COLUMNS).create({ ...values, flags: [...values.flags] });
    },
    async updateQualification(id, values) {
      const row = await HostQualification.where({ id }).select(...QUALIFICATION_COLUMNS).update(values);
      if (row === null) throw new Error('Host qualification disappeared inside its own transaction');
      return toQualification(row);
    },
  };
}

/** Read queries over a client or a transaction. */
export function prismaQualificationQueries(q: Queryable): Omit<QualificationStore, 'transaction'> {
  return {
    async findQualifications(hostIds) {
      const result = new Map<string, StoredQualification>();
      if (hostIds.length === 0) return result;
      const rows = await q.orm.public.HostQualification.select(...QUALIFICATION_COLUMNS)
        .where((row) => row.hostId.in([...hostIds]))
        .all();
      for (const row of rows) result.set(row.hostId, toQualification(row));
      return result;
    },
    async listEntries(hostId, limit) {
      const qualification = await q.orm.public.HostQualification.select('id').where({ hostId }).first();
      if (qualification === null) return [];
      return q.orm.public.HostQualificationEntry.select(...ENTRY_COLUMNS)
        .where({ qualificationId: qualification.id })
        .orderBy([(e) => e.verifiedAt.desc(), (e) => e.id.desc()])
        .limit(limit)
        .all();
    },
    async summarize(hostId) {
      const empty = { settledCalls: 0, countedCalls: 0, distinctCustomers: 0, flaggedCalls: 0, topCustomerSeconds: 0 };
      const qualification = await q.orm.public.HostQualification.select('id').where({ hostId }).first();
      if (qualification === null) return empty;
      const plan = q.raw.sql`
        SELECT COUNT(*) AS "settled",
               COUNT(*) FILTER (WHERE "eligibleSeconds" > 0) AS "counted",
               COUNT(DISTINCT "customerId") FILTER (WHERE "eligibleSeconds" > 0) AS "customers",
               COUNT(*) FILTER (WHERE cardinality("flags") > 0) AS "flagged",
               COALESCE((SELECT MAX(s) FROM (SELECT SUM("eligibleSeconds") AS s FROM "HostQualificationEntry"
                          WHERE "qualificationId" = ${qualification.id} GROUP BY "customerId") per_customer), 0) AS "top"
        FROM "HostQualificationEntry" WHERE "qualificationId" = ${qualification.id}`
        .returnsRow({ settled: 'pg/int8@1', counted: 'pg/int8@1', customers: 'pg/int8@1', flagged: 'pg/int8@1', top: 'pg/int8@1' })
        .build();
      const [row] = await q.query(plan);
      if (row === undefined) return empty;
      return {
        settledCalls: Number(row.settled),
        countedCalls: Number(row.counted),
        distinctCustomers: Number(row.customers),
        flaggedCalls: Number(row.flagged),
        topCustomerSeconds: Number(row.top),
      };
    },
  };
}

export const prismaQualificationStore: QualificationStore = {
  ...prismaQualificationQueries(db),
  transaction(fn) {
    return db.transaction((tx) => fn(prismaQualificationTx(tx)));
  },
};
