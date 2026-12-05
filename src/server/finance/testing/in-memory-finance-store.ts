import type { AdminAuditEntry } from '@/server/admin/admin-audit';
import type { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { FinanceStore, FinanceTx, IntegrityIssue } from '../finance-store';
import {
  ZERO,
  type CoinPackageRow,
  type HoldRow,
  type JournalWithLines,
  type LedgerEntryRow,
  type LotRow,
  type PaymentOrderRow,
  type RefundRow,
  type WalletRow,
  type WebhookEventRow,
} from '../finance-types';

type Journal = { id: string; idempotencyKey: string; sourceType: string; sourceId: string; description: string | null; reversalOfId: string | null; createdAt: Date };
type Line = { journalId: string; accountId: string; debitPaise: bigint; creditPaise: bigint };
type Account = { id: string; code: string };

type State = {
  wallets: WalletRow[];
  lots: LotRow[];
  ledger: LedgerEntryRow[];
  holds: HoldRow[];
  accounts: Account[];
  journals: Journal[];
  lines: Line[];
  packages: CoinPackageRow[];
  orders: PaymentOrderRow[];
  refunds: RefundRow[];
  events: WebhookEventRow[];
  audit: (AdminAuditEntry & { createdAt: Date })[];
};

const empty = (): State => ({ wallets: [], lots: [], ledger: [], holds: [], accounts: [], journals: [], lines: [], packages: [], orders: [], refunds: [], events: [], audit: [] });

function clone(state: State): State {
  return {
    wallets: state.wallets.map((r) => ({ ...r })),
    lots: state.lots.map((r) => ({ ...r })),
    ledger: state.ledger.map((r) => ({ ...r })),
    holds: state.holds.map((r) => ({ ...r })),
    accounts: state.accounts.map((r) => ({ ...r })),
    journals: state.journals.map((r) => ({ ...r })),
    lines: state.lines.map((r) => ({ ...r })),
    packages: state.packages.map((r) => ({ ...r })),
    orders: state.orders.map((r) => ({ ...r })),
    refunds: state.refunds.map((r) => ({ ...r })),
    events: state.events.map((r) => ({ ...r, payload: { ...r.payload } })),
    audit: state.audit.map((r) => ({ ...r })),
  };
}

function uniqueViolation(what: string): Error {
  return Object.assign(new Error(`duplicate key value violates unique constraint (${what})`), { sqlState: '23505' });
}
function checkViolation(what: string): Error {
  return Object.assign(new Error(`new row violates check constraint (${what})`), { sqlState: '23514' });
}

/**
 * Test double for `FinanceStore` with the database's guarantees: serialized transactions (row
 * locks), rollback on error, the unique keys the code relies on, the balance and lot CHECK
 * constraints, append-only ledgers (there is simply no update path for them) and the deferred
 * "every journal balances" trigger, checked at commit.
 */
export class InMemoryFinanceStore implements FinanceStore {
  private state = empty();
  private queue: Promise<unknown> = Promise.resolve();
  private seq = 1;
  private tick = 0;
  /** When set, the next transaction runs its callback, then fails instead of committing. */
  failNextCommit: Error | null = null;

  constructor(
    private readonly users: InMemoryUserStore,
    private readonly clock: () => Date,
  ) {}

  private id(prefix: string): string {
    return `${prefix}${this.seq++}`;
  }
  /** A strictly increasing timestamp from the clock, so creation order is deterministic. */
  private stamp(): Date {
    return new Date(this.clock().getTime() + this.tick++);
  }

  // ---- inspection --------------------------------------------------------
  snapshot(): State {
    return clone(this.state);
  }
  journals(): JournalWithLines[] {
    const code = new Map(this.state.accounts.map((a) => [a.id, a.code]));
    return this.state.journals.map((j) => ({
      ...j,
      lines: this.state.lines.filter((l) => l.journalId === j.id).map((l) => ({ accountCode: code.get(l.accountId)!, debitPaise: l.debitPaise, creditPaise: l.creditPaise })),
    }));
  }
  audit() {
    return this.state.audit.map((a) => ({ ...a }));
  }
  /** Test-only direct write, standing in for a provider-side change or a seeded row. */
  patchOrder(id: string, values: Partial<PaymentOrderRow>): void {
    Object.assign(this.state.orders.find((o) => o.id === id)!, values);
  }

  transaction<T>(fn: (tx: FinanceTx) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const working = clone(this.state);
      const journalsBefore = new Set(working.journals.map((j) => j.id));
      const result = await fn(this.txOver(working));
      // The deferred balance trigger.
      for (const journal of working.journals) {
        if (journalsBefore.has(journal.id)) continue;
        const lines = working.lines.filter((l) => l.journalId === journal.id);
        const debit = lines.reduce((s, l) => s + l.debitPaise, ZERO);
        const credit = lines.reduce((s, l) => s + l.creditPaise, ZERO);
        if (lines.length < 2 || debit !== credit) throw Object.assign(new Error(`journal ${journal.id} does not balance`), { sqlState: 'P0001' });
      }
      if (this.failNextCommit) {
        const error = this.failNextCommit;
        this.failNextCommit = null;
        throw error;
      }
      this.state = working;
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private txOver(s: State): FinanceTx {
    const wallet = (userId: string) => s.wallets.find((w) => w.userId === userId);
    return {
      lockUser: async (userId) => {
        const u = this.users.all().find((x) => x.id === userId);
        return u ? { id: u.id, role: u.role, status: u.status, deletedAt: u.deletedAt } : null;
      },
      appendAudit: async (entry) => {
        s.audit.push({ ...entry, createdAt: this.stamp() });
      },
      lockWallet: async (userId) => {
        if (!this.users.all().some((u) => u.id === userId)) throw new Error('foreign key violation on CoinWallet.userId');
        let w = wallet(userId);
        if (!w) {
          w = { id: this.id('wallet'), userId, purchasedCoins: ZERO, bonusCoins: ZERO, heldCoins: ZERO };
          s.wallets.push(w);
        }
        return { ...w };
      },
      updateWallet: async (walletId, balances) => {
        const { purchasedCoins: p, bonusCoins: b, heldCoins: h } = balances;
        if (p < ZERO || b < ZERO || h < ZERO || h > p + b) throw checkViolation('coin_wallet_balance');
        Object.assign(s.wallets.find((w) => w.id === walletId)!, balances);
      },
      listSpendableLots: async (walletId) => s.lots.filter((l) => l.walletId === walletId && l.remainingCoins > ZERO).map((l) => ({ ...l })),
      listOrderLots: async (orderId) => s.lots.filter((l) => l.sourcePaymentOrderId === orderId).map((l) => ({ ...l })),
      findLots: async (ids) => s.lots.filter((l) => ids.includes(l.id)).map((l) => ({ ...l })),
      findOrders: async (ids) => s.orders.filter((o) => ids.includes(o.id)).map((o) => ({ ...o })),
      insertLot: async (values) => {
        if (values.originalCoins <= ZERO || values.remainingCoins < ZERO || values.remainingCoins > values.originalCoins) throw checkViolation('coin_lot_amounts');
        const lot: LotRow = { id: this.id('lot'), ...values, createdAt: this.stamp() };
        s.lots.push(lot);
        return { ...lot };
      },
      setLotRemaining: async (lotId, remaining) => {
        const lot = s.lots.find((l) => l.id === lotId)!;
        if (remaining < ZERO || remaining > lot.originalCoins) throw checkViolation('coin_lot_amounts');
        lot.remainingCoins = remaining;
      },
      appendLedger: async (entries) => {
        const rows: LedgerEntryRow[] = [];
        for (const entry of entries) {
          if (s.ledger.some((e) => e.idempotencyKey === entry.idempotencyKey)) throw uniqueViolation('CoinLedgerEntry_idempotencyKey_key');
          if (entry.deltaCoins === ZERO || entry.balanceAfterCoins < ZERO) throw checkViolation('coin_ledger_amounts');
          const row = { id: this.id('cle'), ...entry, createdAt: this.stamp() };
          s.ledger.push(row);
          rows.push({ ...row });
        }
        return rows;
      },
      findOperation: async (operationKey) =>
        s.ledger
          .filter((e) => e.operationKey === operationKey)
          .sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey))
          .map((e) => ({ ...e })),
      lockHold: async (holdKey) => {
        const h = s.holds.find((x) => x.holdKey === holdKey);
        return h ? { ...h } : null;
      },
      insertHold: async (values) => {
        if (s.holds.some((h) => h.holdKey === values.holdKey)) throw uniqueViolation('CoinHold_holdKey_key');
        if (values.amountCoins <= ZERO) throw checkViolation('coin_hold_amounts');
        const hold: HoldRow = { id: this.id('hold'), ...values, capturedCoins: ZERO, status: 'HELD', createdAt: this.stamp() };
        s.holds.push(hold);
        return { ...hold };
      },
      updateHold: async (id, values) => {
        const hold = s.holds.find((h) => h.id === id)!;
        if (values.capturedCoins < ZERO || values.capturedCoins > hold.amountCoins) throw checkViolation('coin_hold_amounts');
        Object.assign(hold, values);
      },
      ensureAccount: async (definition) => {
        let account = s.accounts.find((a) => a.code === definition.code);
        if (!account) {
          account = { id: this.id('acct'), code: definition.code };
          s.accounts.push(account);
        }
        return account.id;
      },
      findJournal: async (key) => {
        const j = s.journals.find((x) => x.idempotencyKey === key);
        return j ? { id: j.id } : null;
      },
      insertJournal: async (header, lines) => {
        if (s.journals.some((j) => j.idempotencyKey === header.idempotencyKey)) throw uniqueViolation('JournalTransaction_idempotencyKey_key');
        const journal: Journal = { id: this.id('jnl'), ...header, reversalOfId: header.reversalOfId ?? null, createdAt: this.stamp() };
        s.journals.push(journal);
        for (const line of lines) {
          if (line.debitPaise < ZERO || line.creditPaise < ZERO || (line.debitPaise === ZERO) === (line.creditPaise === ZERO)) throw checkViolation('ledger_entry_one_side');
          s.lines.push({ journalId: journal.id, ...line });
        }
        return journal.id;
      },
      findPackage: async (id) => {
        const p = s.packages.find((x) => x.id === id);
        return p ? { ...p } : null;
      },
      insertPackage: async (values) => {
        const at = this.stamp();
        const row: CoinPackageRow = { id: this.id('pkg'), ...values, createdAt: at, updatedAt: at };
        s.packages.push(row);
        return { ...row };
      },
      updatePackage: async (id, values) => {
        const row = s.packages.find((p) => p.id === id)!;
        Object.assign(row, values, { updatedAt: this.stamp() });
        return { ...row };
      },
      findOrderByKey: async (key) => {
        const o = s.orders.find((x) => x.idempotencyKey === key);
        return o ? { ...o } : null;
      },
      lockOrder: async (id) => {
        const o = s.orders.find((x) => x.id === id);
        return o ? { ...o } : null;
      },
      lockOrderByProviderOrderId: async (pid) => {
        const o = s.orders.find((x) => x.providerOrderId === pid);
        return o ? { ...o } : null;
      },
      countOrdersSince: async (userId, since) => s.orders.filter((o) => o.userId === userId && o.createdAt >= since).length,
      insertOrder: async (values) => {
        if (s.orders.some((o) => o.idempotencyKey === values.idempotencyKey)) throw uniqueViolation('PaymentOrder_idempotencyKey_key');
        const at = this.stamp();
        const row: PaymentOrderRow = { id: this.id('ord'), ...values, providerOrderId: null, providerPaymentId: null, succeededAt: null, failureReason: null, refundedPaise: ZERO, createdAt: at, updatedAt: at };
        s.orders.push(row);
        return { ...row };
      },
      updateOrder: async (id, values) => {
        const row = s.orders.find((o) => o.id === id)!;
        if (values.providerOrderId && s.orders.some((o) => o.id !== id && o.providerOrderId === values.providerOrderId)) throw uniqueViolation('PaymentOrder_providerOrderId_key');
        if (values.providerPaymentId && s.orders.some((o) => o.id !== id && o.providerPaymentId === values.providerPaymentId)) throw uniqueViolation('PaymentOrder_providerPaymentId_key');
        const next = { ...row, ...values };
        if (next.refundedPaise < ZERO || next.refundedPaise > next.amountPaise) throw checkViolation('payment_order_amounts');
        Object.assign(row, values, { updatedAt: this.stamp() });
        return { ...row };
      },
      findRefundByKey: async (key) => {
        const r = s.refunds.find((x) => x.idempotencyKey === key);
        return r ? { ...r } : null;
      },
      lockRefund: async (id) => {
        const r = s.refunds.find((x) => x.id === id);
        return r ? { ...r } : null;
      },
      findRefundByProviderRefundId: async (pid) => {
        const r = s.refunds.find((x) => x.providerRefundId === pid);
        return r ? { ...r } : null;
      },
      listOrderRefunds: async (orderId) => s.refunds.filter((r) => r.paymentOrderId === orderId).map((r) => ({ ...r })),
      insertRefund: async (values) => {
        if (s.refunds.some((r) => r.idempotencyKey === values.idempotencyKey)) throw uniqueViolation('Refund_idempotencyKey_key');
        const at = this.stamp();
        const row: RefundRow = { id: this.id('rfd'), ...values, providerRefundId: null, settledAt: null, failureReason: null, createdAt: at, updatedAt: at };
        s.refunds.push(row);
        return { ...row };
      },
      updateRefund: async (id, values) => {
        const row = s.refunds.find((r) => r.id === id)!;
        if (values.providerRefundId && s.refunds.some((r) => r.id !== id && r.providerRefundId === values.providerRefundId)) throw uniqueViolation('Refund_providerRefundId_key');
        Object.assign(row, values, { updatedAt: this.stamp() });
        return { ...row };
      },
      eventExists: async (provider, eventId) => s.events.some((e) => e.provider === provider && e.providerEventId === eventId),
      insertEvent: async (values) => {
        if (s.events.some((e) => e.provider === values.provider && e.providerEventId === values.providerEventId)) throw uniqueViolation('PaymentWebhookEvent_provider_providerEventId_key');
        const row: WebhookEventRow = { id: this.id('evt'), ...values, processedAt: null, processingError: null, paymentOrderId: null, createdAt: this.stamp() };
        s.events.push(row);
        return row.id;
      },
      updateEvent: async (id, values) => {
        Object.assign(s.events.find((e) => e.id === id)!, values);
      },
    };
  }

  // ---- reads ---------------------------------------------------------------
  private page<T>(rows: T[], page: { limit: number; offset: number }) {
    return { rows: rows.slice(page.offset, page.offset + page.limit), total: rows.length };
  }
  async findWallet(userId: string) {
    const w = this.state.wallets.find((x) => x.userId === userId);
    return w ? { ...w } : null;
  }
  async findWalletById(walletId: string) {
    const w = this.state.wallets.find((x) => x.id === walletId);
    return w ? { ...w } : null;
  }
  async listLedger(walletId: string, page: { limit: number; offset: number }) {
    const rows = this.state.ledger
      .filter((e) => e.walletId === walletId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.idempotencyKey.localeCompare(a.idempotencyKey))
      .map((e) => ({ ...e }));
    return this.page(rows, page);
  }
  async listHolds(walletId: string, statuses: HoldRow['status'][]) {
    return this.state.holds.filter((h) => h.walletId === walletId && statuses.includes(h.status)).map((h) => ({ ...h }));
  }
  async listLots(walletId: string) {
    return this.state.lots.filter((l) => l.walletId === walletId).map((l) => ({ ...l }));
  }
  async listExpiredHolds(at: Date, limit: number) {
    return this.state.holds.filter((h) => h.status === 'HELD' && h.expiresAt <= at).slice(0, limit).map((h) => ({ ...h }));
  }
  async listPackages(filter: { statuses: CoinPackageRow['status'][] }) {
    return this.state.packages
      .filter((p) => filter.statuses.includes(p.status))
      .sort((a, b) => a.sortOrder - b.sortOrder || Number(a.pricePaise - b.pricePaise) || a.id.localeCompare(b.id))
      .map((p) => ({ ...p }));
  }
  async findPackage(id: string) {
    const p = this.state.packages.find((x) => x.id === id);
    return p ? { ...p } : null;
  }
  async findOrder(id: string) {
    const o = this.state.orders.find((x) => x.id === id);
    return o ? { ...o } : null;
  }
  async findRefund(id: string) {
    const r = this.state.refunds.find((x) => x.id === id);
    return r ? { ...r } : null;
  }
  async listOrders(filter: { statuses?: PaymentOrderRow['status'][]; userId?: string; limit: number; offset: number }) {
    const rows = this.state.orders
      .filter((o) => (filter.statuses === undefined || filter.statuses.includes(o.status)) && (filter.userId === undefined || o.userId === filter.userId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((o) => ({ ...o }));
    return this.page(rows, filter);
  }
  async listOpenOrders(before: Date, limit: number) {
    return this.state.orders.filter((o) => (o.status === 'CREATED' || o.status === 'PENDING') && o.createdAt < before).slice(0, limit).map((o) => ({ ...o }));
  }
  async listRefunds(filter: { statuses?: RefundRow['status'][]; paymentOrderId?: string; limit: number; offset: number }) {
    const rows = this.state.refunds
      .filter((r) => (filter.statuses === undefined || filter.statuses.includes(r.status)) && (filter.paymentOrderId === undefined || r.paymentOrderId === filter.paymentOrderId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => ({ ...r }));
    return this.page(rows, filter);
  }
  async listOpenRefunds(before: Date, limit: number) {
    return this.state.refunds.filter((r) => (r.status === 'REQUESTED' || r.status === 'PROCESSING') && r.createdAt < before).slice(0, limit).map((r) => ({ ...r }));
  }
  async listEvents(filter: { paymentOrderId?: string; errorsOnly?: boolean; limit: number; offset: number }) {
    const rows = this.state.events
      .filter((e) => (filter.paymentOrderId === undefined || e.paymentOrderId === filter.paymentOrderId) && (!filter.errorsOnly || e.processingError !== null || e.processedAt === null))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((e) => ({ ...e }));
    return this.page(rows, filter);
  }
  async listJournals(sourceType: string, sourceIds: string[]) {
    return this.journals().filter((j) => j.sourceType === sourceType && sourceIds.includes(j.sourceId));
  }
  async checkIntegrity(): Promise<IntegrityIssue[]> {
    const issues: IntegrityIssue[] = [];
    for (const w of this.state.wallets) {
      const sum = (rows: { bucket: string; v: bigint }[], bucket: string) => rows.filter((r) => r.bucket === bucket).reduce((t, r) => t + r.v, ZERO);
      const ledger = this.state.ledger.filter((e) => e.walletId === w.id).map((e) => ({ bucket: e.bucket, v: e.deltaCoins }));
      const lots = this.state.lots.filter((l) => l.walletId === w.id).map((l) => ({ bucket: l.bucket, v: l.remainingCoins }));
      const holds = this.state.holds.filter((h) => h.walletId === w.id && h.status === 'HELD').reduce((t, h) => t + h.amountCoins, ZERO);
      if (sum(ledger, 'PURCHASED') !== w.purchasedCoins || sum(ledger, 'BONUS') !== w.bonusCoins) issues.push({ kind: 'WALLET_LEDGER_MISMATCH', walletId: w.id, detail: 'ledger' });
      if (sum(lots, 'PURCHASED') !== w.purchasedCoins || sum(lots, 'BONUS') !== w.bonusCoins) issues.push({ kind: 'WALLET_LOTS_MISMATCH', walletId: w.id, detail: 'lots' });
      if (holds !== w.heldCoins) issues.push({ kind: 'WALLET_HOLDS_MISMATCH', walletId: w.id, detail: 'holds' });
    }
    return issues;
  }
}
