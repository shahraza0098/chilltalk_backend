import { CUSTOMER_COIN_LIABILITY, postJournal, type JournalLine } from '@/server/finance/accounting';
import type { FinanceTx } from '@/server/finance/finance-store';
import { ZERO, type AccountDefinition, type LedgerEntryRow } from '@/server/finance/finance-types';
import { coinsPerInterval, splitIntervalCharge, type PricingSnapshot } from '@/server/pricing/pricing-rules';
import { captureHold, releaseHold, reserveCoins } from '@/server/wallet/wallet-ledger';
import { CALL_HOLD_TTL_MS, holdKeyFor } from './call-rules';
import type { CallRow, CallTx } from './call-store';

/**
 * Paid-call billing on top of the Step 14 wallet (the only authority for coins):
 *  - one coin hold per billed interval (`call:<id>:m<k>`), reserved before that interval can start;
 *  - interval k is captured as soon as the connected time enters it (one charge per started interval);
 *  - each captured interval gets a CallCharge row and one balanced journal, all in one transaction.
 *
 * Accounting per interval (paise, docs/adr/0011-call-billing.md):
 *   Dr LIABILITY:CUSTOMER_COINS        what the customer paid for the paid coins consumed
 *   Cr LIABILITY:HOST_EARNINGS_PAYABLE host share of the interval at the call's snapshot
 *   Cr REVENUE:CALL_COMMISSION         the difference, when positive
 *   Dr EXPENSE:BONUS_COIN_SUBSIDY      the difference, when negative (bonus coins fund the host's share)
 * Hosts earn on every coin spent, paid or bonus (owner decision, 2026-11-24).
 */

export const HOST_EARNINGS_PAYABLE: AccountDefinition = { code: 'LIABILITY:HOST_EARNINGS_PAYABLE', name: 'Host earnings payable (INR)', type: 'LIABILITY' };
export const CALL_COMMISSION_REVENUE: AccountDefinition = { code: 'REVENUE:CALL_COMMISSION', name: 'Platform revenue from calls', type: 'REVENUE' };
export const BONUS_COIN_SUBSIDY: AccountDefinition = { code: 'EXPENSE:BONUS_COIN_SUBSIDY', name: 'Host earnings funded by bonus coins', type: 'EXPENSE' };

export function snapshotOf(call: CallRow): PricingSnapshot {
  return {
    pricingVersionId: call.pricingVersionId,
    ratePerMinuteCoins: call.ratePerMinuteCoins,
    coinValuePaise: call.coinValuePaise,
    commissionBps: call.commissionBps,
    billingIntervalSec: call.billingIntervalSec,
  };
}

export function coinsPerCallInterval(call: CallRow): bigint {
  return coinsPerInterval(call.ratePerMinuteCoins, call.billingIntervalSec);
}

/**
 * What the customer paid for the paid coins taken from each lot, using cumulative rounding per lot
 * (`floor(consumed × price / coins)` before and after), so a lot consumed to the end releases
 * exactly its purchase price.
 */
export async function costBasisOf(finance: FinanceTx, entries: readonly LedgerEntryRow[]): Promise<bigint> {
  const paid = entries.filter((e) => e.bucket === 'PURCHASED' && e.lotId !== null && e.deltaCoins < ZERO);
  if (paid.length === 0) return ZERO;
  const lots = new Map((await finance.findLots(paid.map((e) => e.lotId!))).map((l) => [l.id, l]));
  const orders = new Map((await finance.findOrders([...new Set([...lots.values()].map((l) => l.sourcePaymentOrderId).filter((id): id is string => id !== null))])).map((o) => [o.id, o]));
  let total = ZERO;
  for (const entry of paid) {
    const lot = lots.get(entry.lotId!);
    const order = lot?.sourcePaymentOrderId ? orders.get(lot.sourcePaymentOrderId) : undefined;
    if (!lot || !order) continue;
    const after = lot.originalCoins - lot.remainingCoins;
    const before = after + entry.deltaCoins; // deltaCoins is negative
    total += (after * order.amountPaise) / order.purchasedCoins - (before * order.amountPaise) / order.purchasedCoins;
  }
  return total;
}

/** The balanced journal lines for one billed interval. */
export function intervalJournalLines(costBasisPaise: bigint, hostPaise: bigint, grossPaise: bigint): JournalLine[] {
  const lines: JournalLine[] = [];
  if (costBasisPaise > ZERO) lines.push({ account: CUSTOMER_COIN_LIABILITY, debitPaise: costBasisPaise, creditPaise: ZERO });
  if (hostPaise > ZERO) lines.push({ account: HOST_EARNINGS_PAYABLE, debitPaise: ZERO, creditPaise: hostPaise });
  const diff = costBasisPaise - hostPaise;
  if (diff > ZERO) lines.push({ account: CALL_COMMISSION_REVENUE, debitPaise: ZERO, creditPaise: diff });
  if (diff < ZERO) lines.push({ account: BONUS_COIN_SUBSIDY, debitPaise: -diff, creditPaise: ZERO });
  if (lines.length === 0) {
    // Only possible with bonus coins and a 0 % host share: commission funded by the platform's own bonus coins.
    lines.push({ account: BONUS_COIN_SUBSIDY, debitPaise: grossPaise, creditPaise: ZERO }, { account: CALL_COMMISSION_REVENUE, debitPaise: ZERO, creditPaise: grossPaise });
  }
  return lines;
}

/** Reserves the coins for interval k. Throws INSUFFICIENT_COINS when the wallet cannot cover it. */
export async function reserveInterval(tx: CallTx, call: CallRow, k: number, at: Date): Promise<void> {
  await reserveCoins(tx.finance, {
    userId: call.customerId,
    holdKey: holdKeyFor(call.id, k),
    coins: coinsPerCallInterval(call),
    expiresAt: new Date(at.getTime() + CALL_HOLD_TTL_MS),
    referenceType: 'CallSession',
    referenceId: call.id,
  });
}

/**
 * Captures interval k and records its charge and journal. Idempotent: an interval already charged
 * returns false without touching anything.
 */
export async function chargeInterval(tx: CallTx, call: CallRow, k: number): Promise<{ charged: boolean; paid: bigint; bonus: bigint; gross: bigint; host: bigint }> {
  const existing = (await tx.listCharges(call.id)).find((c) => c.intervalNumber === k);
  if (existing) return { charged: false, paid: existing.paidCoinsCharged, bonus: existing.bonusCoinsCharged, gross: existing.grossAmountPaise, host: existing.hostAmountPaise };
  const coins = coinsPerCallInterval(call);
  const capture = await captureHold(tx.finance, {
    userId: call.customerId,
    holdKey: holdKeyFor(call.id, k),
    coins,
    type: 'CALL_CHARGE',
    referenceType: 'CallSession',
    referenceId: call.id,
  });
  const entries = capture.debit?.entries ?? (await tx.finance.findOperation(`capture:${holdKeyFor(call.id, k)}`));
  const paid = entries.filter((e) => e.bucket === 'PURCHASED').reduce((s, e) => s - e.deltaCoins, ZERO);
  const bonus = entries.filter((e) => e.bucket === 'BONUS').reduce((s, e) => s - e.deltaCoins, ZERO);
  const split = splitIntervalCharge(snapshotOf(call));
  const costBasis = await costBasisOf(tx.finance, entries);
  const { journalId } = await postJournal(
    tx.finance,
    { idempotencyKey: `call:${call.id}:m${k}`, sourceType: 'CallSession', sourceId: call.id, description: `Call interval ${k}` },
    intervalJournalLines(costBasis, split.hostPaise, split.grossPaise),
  );
  await tx.insertCharge({
    callId: call.id,
    intervalNumber: k,
    coinsCharged: coins,
    paidCoinsCharged: paid,
    bonusCoinsCharged: bonus,
    grossAmountPaise: split.grossPaise,
    hostAmountPaise: split.hostPaise,
    platformAmountPaise: split.platformPaise,
    journalId,
  });
  return { charged: true, paid, bonus, gross: split.grossPaise, host: split.hostPaise };
}

/** Releases every reserved interval after `lastBilled` (idempotent). */
export async function releaseUnusedIntervals(tx: CallTx, call: CallRow, lastBilled: number): Promise<void> {
  for (let k = lastBilled + 1; k <= call.reservedIntervals; k++) {
    try {
      await releaseHold(tx.finance, { userId: call.customerId, holdKey: holdKeyFor(call.id, k) });
    } catch (error) {
      // Already captured (cannot happen for k > lastBilled) or never created: nothing to release.
      if ((error as { code?: string }).code !== 'HOLD_NOT_FOUND') throw error;
    }
  }
}
