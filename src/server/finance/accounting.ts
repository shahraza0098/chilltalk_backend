import type { FinanceTx } from './finance-store';
import { ZERO, type AccountDefinition, type JournalHeader } from './finance-types';

/**
 * The paise journal (double entry). Only movements of real money are journaled: customer
 * purchases and refunds. Coins without cash behind them (bonus and admin goodwill coins) live only
 * in the coin ledger. Call billing will later recognise revenue from the coin liability.
 *
 *   purchase captured:  Dr ASSET:PAYMENT_CLEARING:<provider>   Cr LIABILITY:CUSTOMER_COINS
 *   refund succeeded:   Dr LIABILITY:CUSTOMER_COINS             Cr ASSET:PAYMENT_CLEARING:<provider>
 *
 * GST and other taxes are not split out yet: the price is recorded gross until the tax treatment
 * is decided (docs/adr/0009-payments-compliance.md).
 */

export const CUSTOMER_COIN_LIABILITY: AccountDefinition = {
  code: 'LIABILITY:CUSTOMER_COINS',
  name: 'Customer prepaid coin balances (paid coins)',
  type: 'LIABILITY',
};

export function providerClearing(provider: string): AccountDefinition {
  return { code: `ASSET:PAYMENT_CLEARING:${provider.toUpperCase()}`, name: `Payment provider clearing (${provider})`, type: 'ASSET' };
}

export type JournalLine = { account: AccountDefinition; debitPaise: bigint; creditPaise: bigint };

/** Each line has exactly one positive side, there are at least two lines, and debits equal credits. */
export function assertBalanced(lines: readonly JournalLine[]): void {
  if (lines.length < 2) throw new Error('A journal needs at least two lines');
  let debits = ZERO;
  let credits = ZERO;
  for (const line of lines) {
    if (line.debitPaise < ZERO || line.creditPaise < ZERO) throw new Error('Journal amounts cannot be negative');
    if ((line.debitPaise === ZERO) === (line.creditPaise === ZERO)) throw new Error('Each journal line has exactly one side');
    debits += line.debitPaise;
    credits += line.creditPaise;
  }
  if (debits !== credits) throw new Error(`Journal does not balance: debits ${debits}, credits ${credits}`);
}

/** Posts a balanced journal once per idempotency key. A repeat returns the first journal's id. */
export async function postJournal(tx: FinanceTx, header: JournalHeader, lines: readonly JournalLine[]): Promise<{ journalId: string; duplicate: boolean }> {
  assertBalanced(lines);
  const existing = await tx.findJournal(header.idempotencyKey);
  if (existing !== null) return { journalId: existing.id, duplicate: true };
  const resolved = [];
  for (const line of lines) resolved.push({ accountId: await tx.ensureAccount(line.account), debitPaise: line.debitPaise, creditPaise: line.creditPaise });
  return { journalId: await tx.insertJournal(header, resolved), duplicate: false };
}

/** Dr one account, Cr another, for the same amount. */
export function transfer(debit: AccountDefinition, credit: AccountDefinition, amountPaise: bigint): JournalLine[] {
  return [
    { account: debit, debitPaise: amountPaise, creditPaise: ZERO },
    { account: credit, debitPaise: ZERO, creditPaise: amountPaise },
  ];
}
