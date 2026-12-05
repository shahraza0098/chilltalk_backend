import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { AdminAuditEntry } from '@/server/admin/admin-audit';
import type { DiscoveryOwner, Queryable } from '@/server/discovery/discovery-store';
import type {
  AccountDefinition,
  CoinPackageRow,
  HoldRow,
  JournalHeader,
  JournalLineInsert,
  JournalWithLines,
  LedgerEntryInsert,
  LedgerEntryRow,
  LotInsert,
  LotRow,
  PackageStatus,
  PaymentOrderRow,
  PaymentStatus,
  RefundRow,
  RefundStatus,
  WalletRow,
  WebhookEventRow,
} from './finance-types';

/**
 * Persistence for the coin wallet, packages, payment orders, refunds, webhook events and the paise
 * journal. One store, because a purchase credit, its ledger entries, its journal and the order
 * status must commit together. Ledger tables are append-only in the database (triggers refuse
 * UPDATE/DELETE), and every journal must balance at commit (a deferred trigger checks it).
 */

export type PackageWrite = Omit<CoinPackageRow, 'id' | 'createdAt' | 'updatedAt'>;
export type OrderInsert = Omit<PaymentOrderRow, 'id' | 'createdAt' | 'updatedAt' | 'succeededAt' | 'providerOrderId' | 'providerPaymentId' | 'failureReason' | 'refundedPaise'>;
export type OrderUpdate = Partial<Pick<PaymentOrderRow, 'status' | 'providerOrderId' | 'providerPaymentId' | 'succeededAt' | 'failureReason' | 'refundedPaise'>>;
export type RefundInsert = Omit<RefundRow, 'id' | 'createdAt' | 'updatedAt' | 'providerRefundId' | 'settledAt' | 'failureReason'>;
export type RefundUpdate = Partial<Pick<RefundRow, 'status' | 'providerRefundId' | 'settledAt' | 'failureReason'>>;
export type EventInsert = Omit<WebhookEventRow, 'id' | 'createdAt' | 'processedAt' | 'processingError' | 'paymentOrderId'>;

export interface FinanceTx {
  lockUser(userId: string): Promise<DiscoveryOwner | null>;
  appendAudit(entry: AdminAuditEntry): Promise<void>;

  /** The user's wallet, row-locked until the transaction ends; created empty if missing. */
  lockWallet(userId: string): Promise<WalletRow>;
  updateWallet(walletId: string, balances: Pick<WalletRow, 'purchasedCoins' | 'bonusCoins' | 'heldCoins'>): Promise<void>;
  /** Lots with coins left, any order (the caller sorts). */
  listSpendableLots(walletId: string): Promise<LotRow[]>;
  listOrderLots(paymentOrderId: string): Promise<LotRow[]>;
  /** Lots by id (current state, inside the transaction). */
  findLots(ids: string[]): Promise<LotRow[]>;
  /** Orders by id, unlocked (read-only lookups such as a lot's purchase price). */
  findOrders(ids: string[]): Promise<PaymentOrderRow[]>;
  insertLot(values: LotInsert): Promise<LotRow>;
  setLotRemaining(lotId: string, remainingCoins: bigint): Promise<void>;
  appendLedger(entries: LedgerEntryInsert[]): Promise<LedgerEntryRow[]>;
  findOperation(operationKey: string): Promise<LedgerEntryRow[]>;
  lockHold(holdKey: string): Promise<HoldRow | null>;
  insertHold(values: Omit<HoldRow, 'id' | 'createdAt' | 'capturedCoins' | 'status'>): Promise<HoldRow>;
  updateHold(id: string, values: Pick<HoldRow, 'status' | 'capturedCoins'>): Promise<void>;

  /** The account's id, creating it on first use. */
  ensureAccount(definition: AccountDefinition): Promise<string>;
  findJournal(idempotencyKey: string): Promise<{ id: string } | null>;
  /** Inserts the journal and its lines; the database refuses to commit an unbalanced one. */
  insertJournal(header: JournalHeader, lines: JournalLineInsert[]): Promise<string>;

  findPackage(id: string, options?: { lock?: boolean }): Promise<CoinPackageRow | null>;
  insertPackage(values: PackageWrite): Promise<CoinPackageRow>;
  updatePackage(id: string, values: Partial<PackageWrite>): Promise<CoinPackageRow>;

  findOrderByKey(idempotencyKey: string): Promise<PaymentOrderRow | null>;
  lockOrder(id: string): Promise<PaymentOrderRow | null>;
  lockOrderByProviderOrderId(providerOrderId: string): Promise<PaymentOrderRow | null>;
  countOrdersSince(userId: string, since: Date): Promise<number>;
  insertOrder(values: OrderInsert): Promise<PaymentOrderRow>;
  updateOrder(id: string, values: OrderUpdate): Promise<PaymentOrderRow>;

  findRefundByKey(idempotencyKey: string): Promise<RefundRow | null>;
  lockRefund(id: string): Promise<RefundRow | null>;
  /** Unlocked: lock the order, then the refund, to keep one lock order everywhere. */
  findRefundByProviderRefundId(providerRefundId: string): Promise<RefundRow | null>;
  listOrderRefunds(paymentOrderId: string): Promise<RefundRow[]>;
  insertRefund(values: RefundInsert): Promise<RefundRow>;
  updateRefund(id: string, values: RefundUpdate): Promise<RefundRow>;

  eventExists(provider: string, providerEventId: string): Promise<boolean>;
  /** Fails with a unique violation for a (provider, event id) seen before. */
  insertEvent(values: EventInsert): Promise<string>;
  updateEvent(id: string, values: Pick<WebhookEventRow, 'processedAt' | 'processingError' | 'paymentOrderId'>): Promise<void>;
}

export type Page = { limit: number; offset: number };

export type IntegrityIssue = { kind: 'WALLET_LEDGER_MISMATCH' | 'WALLET_LOTS_MISMATCH' | 'WALLET_HOLDS_MISMATCH'; walletId: string; detail: string };

export interface FinanceStore {
  transaction<T>(fn: (tx: FinanceTx) => Promise<T>): Promise<T>;

  findWallet(userId: string): Promise<WalletRow | null>;
  findWalletById(walletId: string): Promise<WalletRow | null>;
  /** Newest first. */
  listLedger(walletId: string, page: Page): Promise<{ rows: LedgerEntryRow[]; total: number }>;
  listHolds(walletId: string, statuses: HoldRow['status'][]): Promise<HoldRow[]>;
  listLots(walletId: string): Promise<LotRow[]>;
  listExpiredHolds(at: Date, limit: number): Promise<HoldRow[]>;

  listPackages(filter: { statuses: PackageStatus[] }): Promise<CoinPackageRow[]>;
  findPackage(id: string): Promise<CoinPackageRow | null>;

  findOrder(id: string): Promise<PaymentOrderRow | null>;
  findRefund(id: string): Promise<RefundRow | null>;
  listOrders(filter: { statuses?: PaymentStatus[]; userId?: string } & Page): Promise<{ rows: PaymentOrderRow[]; total: number }>;
  /** Orders still waiting for the provider, created before `before`. */
  listOpenOrders(before: Date, limit: number): Promise<PaymentOrderRow[]>;
  listRefunds(filter: { statuses?: RefundStatus[]; paymentOrderId?: string } & Page): Promise<{ rows: RefundRow[]; total: number }>;
  /** Refunds not settled, created before `before`. */
  listOpenRefunds(before: Date, limit: number): Promise<RefundRow[]>;
  listEvents(filter: { paymentOrderId?: string; errorsOnly?: boolean } & Page): Promise<{ rows: WebhookEventRow[]; total: number }>;
  listJournals(sourceType: string, sourceIds: string[]): Promise<JournalWithLines[]>;
  /** Wallets whose stored balances disagree with their ledger, lots or holds. */
  checkIntegrity(limit: number): Promise<IntegrityIssue[]>;
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

const WALLET = ['id', 'userId', 'purchasedCoins', 'bonusCoins', 'heldCoins'] as const;
const LOT = ['id', 'walletId', 'bucket', 'originalCoins', 'remainingCoins', 'sourceType', 'sourceId', 'sourcePaymentOrderId', 'createdAt'] as const;
const LEDGER = [
  'id',
  'walletId',
  'lotId',
  'bucket',
  'type',
  'deltaCoins',
  'balanceAfterCoins',
  'operationKey',
  'idempotencyKey',
  'referenceType',
  'referenceId',
  'actorUserId',
  'reason',
  'createdAt',
] as const;
const HOLD = ['id', 'walletId', 'holdKey', 'amountCoins', 'capturedCoins', 'status', 'referenceType', 'referenceId', 'expiresAt', 'createdAt'] as const;
const PACKAGE = [
  'id',
  'name',
  'description',
  'pricePaise',
  'baseCoins',
  'bonusCoins',
  'currency',
  'status',
  'sortOrder',
  'effectiveFrom',
  'effectiveUntil',
  'version',
  'createdAt',
  'updatedAt',
] as const;
const ORDER = [
  'id',
  'userId',
  'packageId',
  'provider',
  'providerOrderId',
  'providerPaymentId',
  'amountPaise',
  'purchasedCoins',
  'bonusCoins',
  'currency',
  'status',
  'idempotencyKey',
  'succeededAt',
  'packageName',
  'packageVersion',
  'expiresAt',
  'failureReason',
  'refundedPaise',
  'createdAt',
  'updatedAt',
] as const;
const REFUND = [
  'id',
  'paymentOrderId',
  'amountPaise',
  'providerRefundId',
  'reason',
  'status',
  'idempotencyKey',
  'requestedBy',
  'purchasedCoinsReversed',
  'bonusCoinsReversed',
  'settledAt',
  'failureReason',
  'createdAt',
  'updatedAt',
] as const;
const EVENT = ['id', 'provider', 'providerEventId', 'eventType', 'payload', 'signatureVerified', 'processedAt', 'processingError', 'paymentOrderId', 'createdAt'] as const;

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const OPEN_REFUNDS: RefundStatus[] = ['REQUESTED', 'PROCESSING'];

function asEvent(row: { payload: unknown } & Omit<WebhookEventRow, 'payload'>): WebhookEventRow {
  return { ...row, payload: (row.payload ?? {}) as WebhookEventRow['payload'] };
}

function required<T>(row: T | null, what: string): T {
  if (row === null) throw new Error(`${what} disappeared inside its own transaction`);
  return row;
}

/** Exported for database smoke checks; application code goes through `prismaFinanceStore`. */
export function prismaFinanceTx(tx: PrismaTx): FinanceTx {
  const { User, AdminAuditLog, CoinWallet, CoinLot, CoinLedgerEntry, CoinHold, FinancialAccount, JournalTransaction, LedgerEntry, CoinPackage, PaymentOrder, Refund, PaymentWebhookEvent } =
    tx.orm.public;
  return {
    lockUser(userId) {
      return User.select('id', 'role', 'status', 'deletedAt').where({ id: userId }).forNoKeyUpdate().first();
    },
    async appendAudit(entry) {
      await AdminAuditLog.create({
        adminId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        oldValues: entry.oldValues ?? null,
        newValues: entry.newValues ?? null,
      });
    },

    async lockWallet(userId) {
      await CoinWallet.select('id').upsert({ create: { userId }, update: {}, conflictOn: { userId } });
      return required(await CoinWallet.select(...WALLET).where({ userId }).forNoKeyUpdate().first(), 'Wallet');
    },
    async updateWallet(walletId, balances) {
      await CoinWallet.where({ id: walletId }).updateAndCount(balances);
    },
    async listSpendableLots(walletId) {
      return await CoinLot.select(...LOT)
        .where((l) => and(l.walletId.eq(walletId), l.remainingCoins.gt(BigInt(0))))
        .all();
    },
    async listOrderLots(paymentOrderId) {
      return await CoinLot.select(...LOT).where({ sourcePaymentOrderId: paymentOrderId }).all();
    },
    async findLots(ids) {
      if (ids.length === 0) return [];
      return await CoinLot.select(...LOT).where((l) => l.id.in(ids)).all();
    },
    async findOrders(ids) {
      if (ids.length === 0) return [];
      return await PaymentOrder.select(...ORDER).where((o) => o.id.in(ids)).all();
    },
    insertLot(values) {
      return CoinLot.select(...LOT).create(values);
    },
    async setLotRemaining(lotId, remainingCoins) {
      await CoinLot.where({ id: lotId }).updateAndCount({ remainingCoins });
    },
    async appendLedger(entries) {
      const rows: LedgerEntryRow[] = [];
      for (const entry of entries) rows.push(await CoinLedgerEntry.select(...LEDGER).create(entry));
      return rows;
    },
    async findOperation(operationKey) {
      return await CoinLedgerEntry.select(...LEDGER)
        .where({ operationKey })
        .orderBy((e) => e.idempotencyKey.asc())
        .all();
    },
    lockHold(holdKey) {
      return CoinHold.select(...HOLD).where({ holdKey }).forNoKeyUpdate().first();
    },
    insertHold(values) {
      return CoinHold.select(...HOLD).create(values);
    },
    async updateHold(id, values) {
      await CoinHold.where({ id }).updateAndCount(values);
    },

    async ensureAccount(definition) {
      const row = await FinancialAccount.select('id').upsert({
        create: { accountCode: definition.code, name: definition.name, type: definition.type, currency: 'INR' },
        update: {},
        conflictOn: { accountCode: definition.code },
      });
      return row.id;
    },
    findJournal(idempotencyKey) {
      return JournalTransaction.select('id').where({ idempotencyKey }).first();
    },
    async insertJournal(header, lines) {
      const journal = await JournalTransaction.select('id').create({
        idempotencyKey: header.idempotencyKey,
        sourceType: header.sourceType,
        sourceId: header.sourceId,
        description: header.description,
        reversalOfId: header.reversalOfId ?? null,
      });
      for (const line of lines) await LedgerEntry.create({ journalId: journal.id, ...line });
      return journal.id;
    },

    findPackage(id, { lock = false } = {}) {
      const query = CoinPackage.select(...PACKAGE).where({ id });
      return lock ? query.forNoKeyUpdate().first() : query.first();
    },
    insertPackage(values) {
      return CoinPackage.select(...PACKAGE).create(values);
    },
    async updatePackage(id, values) {
      return required(await CoinPackage.where({ id }).select(...PACKAGE).update(values), 'Coin package');
    },

    findOrderByKey(idempotencyKey) {
      return PaymentOrder.select(...ORDER).where({ idempotencyKey }).first();
    },
    lockOrder(id) {
      return PaymentOrder.select(...ORDER).where({ id }).forNoKeyUpdate().first();
    },
    lockOrderByProviderOrderId(providerOrderId) {
      return PaymentOrder.select(...ORDER).where({ providerOrderId }).forNoKeyUpdate().first();
    },
    async countOrdersSince(userId, since) {
      const { total } = await PaymentOrder.where((o) => and(o.userId.eq(userId), o.createdAt.gte(since))).aggregate((a) => ({ total: a.count() }));
      return total;
    },
    insertOrder(values) {
      return PaymentOrder.select(...ORDER).create(values);
    },
    async updateOrder(id, values) {
      return required(await PaymentOrder.where({ id }).select(...ORDER).update(values), 'Payment order');
    },

    findRefundByKey(idempotencyKey) {
      return Refund.select(...REFUND).where({ idempotencyKey }).first();
    },
    lockRefund(id) {
      return Refund.select(...REFUND).where({ id }).forNoKeyUpdate().first();
    },
    findRefundByProviderRefundId(providerRefundId) {
      return Refund.select(...REFUND).where({ providerRefundId }).first();
    },
    async listOrderRefunds(paymentOrderId) {
      return await Refund.select(...REFUND).where({ paymentOrderId }).all();
    },
    insertRefund(values) {
      return Refund.select(...REFUND).create(values);
    },
    async updateRefund(id, values) {
      return required(await Refund.where({ id }).select(...REFUND).update(values), 'Refund');
    },

    async eventExists(provider, providerEventId) {
      return (await PaymentWebhookEvent.select('id').where({ provider, providerEventId }).first()) !== null;
    },
    async insertEvent(values) {
      return (await PaymentWebhookEvent.select('id').create(values)).id;
    },
    async updateEvent(id, values) {
      await PaymentWebhookEvent.where({ id }).updateAndCount(values);
    },
  };
}

/** Read queries over a client or a transaction. */
export function prismaFinanceQueries(q: Queryable): Omit<FinanceStore, 'transaction'> {
  const { CoinWallet, CoinLedgerEntry, CoinHold, CoinLot, CoinPackage, PaymentOrder, Refund, PaymentWebhookEvent, JournalTransaction, LedgerEntry, FinancialAccount } =
    q.orm.public;
  return {
    findWallet(userId) {
      return CoinWallet.select(...WALLET).where({ userId }).first();
    },
    findWalletById(walletId) {
      return CoinWallet.select(...WALLET).where({ id: walletId }).first();
    },
    async listLedger(walletId, page) {
      const { total } = await CoinLedgerEntry.where({ walletId }).aggregate((a) => ({ total: a.count() }));
      const rows = await CoinLedgerEntry.select(...LEDGER)
        .where({ walletId })
        .orderBy([(e) => e.createdAt.desc(), (e) => e.idempotencyKey.desc()])
        .limit(page.limit)
        .offset(page.offset)
        .all();
      return { rows, total };
    },
    async listHolds(walletId, statuses) {
      return await CoinHold.select(...HOLD)
        .where((h) => and(h.walletId.eq(walletId), h.status.in(statuses)))
        .orderBy((h) => h.createdAt.desc())
        .limit(100)
        .all();
    },
    async listLots(walletId) {
      return await CoinLot.select(...LOT)
        .where({ walletId })
        .orderBy([(l) => l.createdAt.desc(), (l) => l.id.asc()])
        .limit(200)
        .all();
    },
    async listExpiredHolds(at, limit) {
      return await CoinHold.select(...HOLD)
        .where((h) => and(h.status.eq('HELD'), h.expiresAt.lte(at)))
        .orderBy((h) => h.expiresAt.asc())
        .limit(limit)
        .all();
    },

    async listPackages(filter) {
      return await CoinPackage.select(...PACKAGE)
        .where((p) => p.status.in(filter.statuses))
        .orderBy([(p) => p.sortOrder.asc(), (p) => p.pricePaise.asc(), (p) => p.id.asc()])
        .limit(200)
        .all();
    },
    findPackage(id) {
      return CoinPackage.select(...PACKAGE).where({ id }).first();
    },

    findOrder(id) {
      return PaymentOrder.select(...ORDER).where({ id }).first();
    },
    findRefund(id) {
      return Refund.select(...REFUND).where({ id }).first();
    },
    async listOrders(filter) {
      const matching = () =>
        PaymentOrder.where((o) =>
          and(
            filter.statuses === undefined ? o.status.isNotNull() : o.status.in(filter.statuses),
            filter.userId === undefined ? o.userId.isNotNull() : o.userId.eq(filter.userId),
          ),
        );
      const { total } = await matching().aggregate((a) => ({ total: a.count() }));
      const rows = await matching()
        .select(...ORDER)
        .orderBy([(o) => o.createdAt.desc(), (o) => o.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async listOpenOrders(before, limit) {
      return await PaymentOrder.select(...ORDER)
        .where((o) => and(o.status.in(['CREATED', 'PENDING']), o.createdAt.lt(before)))
        .orderBy((o) => o.createdAt.asc())
        .limit(limit)
        .all();
    },
    async listRefunds(filter) {
      const matching = () =>
        Refund.where((r) =>
          and(
            filter.statuses === undefined ? r.status.isNotNull() : r.status.in(filter.statuses),
            filter.paymentOrderId === undefined ? r.paymentOrderId.isNotNull() : r.paymentOrderId.eq(filter.paymentOrderId),
          ),
        );
      const { total } = await matching().aggregate((a) => ({ total: a.count() }));
      const rows = await matching()
        .select(...REFUND)
        .orderBy([(r) => r.createdAt.desc(), (r) => r.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows, total };
    },
    async listOpenRefunds(before, limit) {
      return await Refund.select(...REFUND)
        .where((r) => and(r.status.in(OPEN_REFUNDS), r.createdAt.lt(before)))
        .orderBy((r) => r.createdAt.asc())
        .limit(limit)
        .all();
    },
    async listEvents(filter) {
      const matching = () =>
        PaymentWebhookEvent.where((e) =>
          and(
            filter.paymentOrderId === undefined ? e.id.isNotNull() : e.paymentOrderId.eq(filter.paymentOrderId),
            filter.errorsOnly ? or(e.processingError.isNotNull(), e.processedAt.isNull()) : e.id.isNotNull(),
          ),
        );
      const { total } = await matching().aggregate((a) => ({ total: a.count() }));
      const rows = await matching()
        .select(...EVENT)
        .orderBy([(e) => e.createdAt.desc(), (e) => e.id.asc()])
        .limit(filter.limit)
        .offset(filter.offset)
        .all();
      return { rows: rows.map(asEvent), total };
    },
    async listJournals(sourceType, sourceIds) {
      if (sourceIds.length === 0) return [];
      const journals = await JournalTransaction.select('id', 'idempotencyKey', 'sourceType', 'sourceId', 'description', 'createdAt')
        .where((j) => and(j.sourceType.eq(sourceType), j.sourceId.in(sourceIds)))
        .orderBy((j) => j.createdAt.asc())
        .all();
      if (journals.length === 0) return [];
      const lines = await LedgerEntry.select('journalId', 'accountId', 'debitPaise', 'creditPaise')
        .where((l) => l.journalId.in(journals.map((j) => j.id)))
        .all();
      const accounts = await FinancialAccount.select('id', 'accountCode')
        .where((a) => a.id.in([...new Set(lines.map((l) => l.accountId))]))
        .all();
      const code = new Map(accounts.map((a) => [a.id, a.accountCode]));
      return journals.map((j) => ({
        ...j,
        lines: lines
          .filter((l) => l.journalId === j.id)
          .map((l) => ({ accountCode: code.get(l.accountId) ?? l.accountId, debitPaise: l.debitPaise, creditPaise: l.creditPaise })),
      }));
    },
    async checkIntegrity(limit) {
      const plan = q.raw.sql`
        SELECT w."id" AS "walletId", w."purchasedCoins" AS "purchased", w."bonusCoins" AS "bonus", w."heldCoins" AS "held",
          COALESCE((SELECT SUM("deltaCoins") FROM "CoinLedgerEntry" e WHERE e."walletId" = w."id" AND e."bucket" = 'PURCHASED'), 0)::int8 AS "ledgerPurchased",
          COALESCE((SELECT SUM("deltaCoins") FROM "CoinLedgerEntry" e WHERE e."walletId" = w."id" AND e."bucket" = 'BONUS'), 0)::int8 AS "ledgerBonus",
          COALESCE((SELECT SUM("remainingCoins") FROM "CoinLot" l WHERE l."walletId" = w."id" AND l."bucket" = 'PURCHASED'), 0)::int8 AS "lotsPurchased",
          COALESCE((SELECT SUM("remainingCoins") FROM "CoinLot" l WHERE l."walletId" = w."id" AND l."bucket" = 'BONUS'), 0)::int8 AS "lotsBonus",
          COALESCE((SELECT SUM("amountCoins") FROM "CoinHold" h WHERE h."walletId" = w."id" AND h."status" = 'HELD'), 0)::int8 AS "holds"
        FROM "CoinWallet" w
        ORDER BY w."updatedAt" DESC
        LIMIT ${limit}`
        .returnsRow({
          walletId: 'pg/text@1',
          purchased: 'pg/int8@1',
          bonus: 'pg/int8@1',
          held: 'pg/int8@1',
          ledgerPurchased: 'pg/int8@1',
          ledgerBonus: 'pg/int8@1',
          lotsPurchased: 'pg/int8@1',
          lotsBonus: 'pg/int8@1',
          holds: 'pg/int8@1',
        })
        .build();
      const issues: IntegrityIssue[] = [];
      for (const row of await q.query(plan)) {
        const n = (value: unknown) => BigInt(String(value));
        if (n(row.purchased) !== n(row.ledgerPurchased) || n(row.bonus) !== n(row.ledgerBonus)) {
          issues.push({ kind: 'WALLET_LEDGER_MISMATCH', walletId: row.walletId, detail: `wallet ${row.purchased}/${row.bonus}, ledger ${row.ledgerPurchased}/${row.ledgerBonus}` });
        }
        if (n(row.purchased) !== n(row.lotsPurchased) || n(row.bonus) !== n(row.lotsBonus)) {
          issues.push({ kind: 'WALLET_LOTS_MISMATCH', walletId: row.walletId, detail: `wallet ${row.purchased}/${row.bonus}, lots ${row.lotsPurchased}/${row.lotsBonus}` });
        }
        if (n(row.held) !== n(row.holds)) issues.push({ kind: 'WALLET_HOLDS_MISMATCH', walletId: row.walletId, detail: `wallet ${row.held}, holds ${row.holds}` });
      }
      return issues;
    },
  };
}

export const prismaFinanceStore: FinanceStore = {
  ...prismaFinanceQueries(db),
  transaction(fn) {
    return db.transaction((tx) => fn(prismaFinanceTx(tx)));
  },
};
