import { beforeEach, describe, expect, it } from 'vitest';
import { assertBalanced, CUSTOMER_COIN_LIABILITY, postJournal, providerClearing, transfer } from '@/server/finance/accounting';
import { createFinanceWorld, type FinanceWorld } from '@/server/finance/testing/finance-fixtures';
import type { FinanceTx } from '@/server/finance/finance-store';
import { captureHold, creditCoins, debitCoins, releaseHold, reserveCoins, spendingOrder } from './wallet-ledger';

const n = (value: number) => BigInt(value);

describe('coin wallet ledger', () => {
  let w: FinanceWorld;
  let userId: string;
  const tx = <T>(fn: (t: FinanceTx) => Promise<T>) => w.finance.transaction(fn);
  const balance = async () => {
    const wallet = await w.finance.findWallet(userId);
    return wallet === null ? null : { purchased: Number(wallet.purchasedCoins), bonus: Number(wallet.bonusCoins), held: Number(wallet.heldCoins) };
  };
  const credit = (key: string, purchased: number, bonus = 0) =>
    tx((t) =>
      creditCoins(t, {
        userId,
        operationKey: key,
        lines: [
          { bucket: 'PURCHASED', coins: n(purchased), type: 'PURCHASE' },
          { bucket: 'BONUS', coins: n(bonus), type: 'BONUS_CREDIT' },
        ],
        source: { type: 'Test', id: key },
        referenceType: 'Test',
        referenceId: key,
      }),
    );
  const debit = (key: string, coins: number) => tx((t) => debitCoins(t, { userId, operationKey: key, coins: n(coins), type: 'CALL_CHARGE', referenceType: 'Test', referenceId: key }));

  beforeEach(() => {
    w = createFinanceWorld();
    userId = w.user().id;
  });

  it('creates a wallet safely on first use, once', async () => {
    expect(await balance()).toBeNull();
    await Promise.all([tx((t) => t.lockWallet(userId)), tx((t) => t.lockWallet(userId))]);
    expect(w.finance.snapshot().wallets).toHaveLength(1);
    expect(await balance()).toEqual({ purchased: 0, bonus: 0, held: 0 });
  });

  it('credits paid and bonus coins as separate lots with ledger entries', async () => {
    const result = await credit('buy-1', 100, 10);
    expect(result.duplicate).toBe(false);
    expect(await balance()).toEqual({ purchased: 100, bonus: 10, held: 0 });
    expect(result.entries.map((e) => [e.bucket, e.type, Number(e.deltaCoins), Number(e.balanceAfterCoins)])).toEqual([
      ['PURCHASED', 'PURCHASE', 100, 100],
      ['BONUS', 'BONUS_CREDIT', 10, 110],
    ]);
    expect(w.finance.snapshot().lots.map((l) => [l.bucket, Number(l.remainingCoins)])).toEqual([
      ['PURCHASED', 100],
      ['BONUS', 10],
    ]);
  });

  it('is idempotent: repeating an operation key changes nothing', async () => {
    await credit('buy-1', 100);
    const again = await credit('buy-1', 100);
    expect(again.duplicate).toBe(true);
    await debit('spend-1', 30);
    expect((await debit('spend-1', 30)).duplicate).toBe(true);
    expect(await balance()).toEqual({ purchased: 70, bonus: 0, held: 0 });
    expect(w.finance.snapshot().ledger).toHaveLength(2);
  });

  it('debits oldest lot first, paid before bonus within a purchase', async () => {
    await credit('buy-1', 10, 5);
    w.advance(1000);
    await credit('buy-2', 100, 0);
    const result = await debit('spend', 20);
    expect(result.entries.map((e) => [e.bucket, Number(e.deltaCoins)])).toEqual([
      ['PURCHASED', -10],
      ['BONUS', -5],
      ['PURCHASED', -5],
    ]);
    expect(await balance()).toEqual({ purchased: 95, bonus: 0, held: 0 });
    expect(spendingOrder(w.finance.snapshot().lots).map((l) => l.bucket)).toEqual(['PURCHASED', 'BONUS', 'PURCHASED']);
  });

  it('refuses to overspend and never goes negative', async () => {
    await credit('buy-1', 50);
    await expect(debit('too-much', 51)).rejects.toMatchObject({ status: 409, code: 'INSUFFICIENT_COINS' });
    expect(await balance()).toEqual({ purchased: 50, bonus: 0, held: 0 });
    await debit('all', 50);
    await expect(debit('one-more', 1)).rejects.toMatchObject({ code: 'INSUFFICIENT_COINS' });
    expect(await balance()).toEqual({ purchased: 0, bonus: 0, held: 0 });
  });

  it('lets concurrent spending succeed only up to the balance', async () => {
    await credit('buy-1', 100);
    const results = await Promise.allSettled(Array.from({ length: 15 }, (_, i) => debit(`spend-${i}`, 10)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(5);
    expect(await balance()).toEqual({ purchased: 0, bonus: 0, held: 0 });
    expect(await w.finance.checkIntegrity()).toEqual([]);
  });

  it('reserves, captures part and lifts the rest; held coins cannot be spent elsewhere', async () => {
    await credit('buy-1', 100);
    const expiresAt = new Date(w.clock().getTime() + 600_000);
    await tx((t) => reserveCoins(t, { userId, holdKey: 'call-1', coins: n(60), expiresAt }));
    expect(await balance()).toEqual({ purchased: 100, bonus: 0, held: 60 });
    await expect(debit('elsewhere', 41)).rejects.toMatchObject({ code: 'INSUFFICIENT_COINS' });
    await expect(tx((t) => reserveCoins(t, { userId, holdKey: 'call-2', coins: n(41), expiresAt }))).rejects.toMatchObject({ code: 'INSUFFICIENT_COINS' });

    const captured = await tx((t) => captureHold(t, { userId, holdKey: 'call-1', coins: n(25), type: 'CALL_CHARGE', referenceType: 'Call', referenceId: 'call-1' }));
    expect(captured.duplicate).toBe(false);
    expect(await balance()).toEqual({ purchased: 75, bonus: 0, held: 0 });
    expect((await tx((t) => captureHold(t, { userId, holdKey: 'call-1', coins: n(25), type: 'CALL_CHARGE', referenceType: 'Call', referenceId: 'call-1' }))).duplicate).toBe(true);
    await expect(tx((t) => captureHold(t, { userId, holdKey: 'call-1', coins: n(30), type: 'CALL_CHARGE', referenceType: null, referenceId: null }))).rejects.toMatchObject({ code: 'WALLET_OPERATION_CONFLICT' });
    await expect(tx((t) => releaseHold(t, { userId, holdKey: 'call-1' }))).rejects.toMatchObject({ code: 'WALLET_OPERATION_CONFLICT' });
    expect(await w.finance.checkIntegrity()).toEqual([]);
  });

  it('releases holds idempotently, refuses over-capture and unknown holds', async () => {
    await credit('buy-1', 100);
    const expiresAt = new Date(w.clock().getTime() + 600_000);
    await tx((t) => reserveCoins(t, { userId, holdKey: 'call-1', coins: n(40), expiresAt }));
    expect((await tx((t) => reserveCoins(t, { userId, holdKey: 'call-1', coins: n(40), expiresAt }))).duplicate).toBe(true);
    await expect(tx((t) => reserveCoins(t, { userId, holdKey: 'call-1', coins: n(41), expiresAt }))).rejects.toMatchObject({ code: 'WALLET_OPERATION_CONFLICT' });
    await expect(tx((t) => captureHold(t, { userId, holdKey: 'call-1', coins: n(41), type: 'CALL_CHARGE', referenceType: null, referenceId: null }))).rejects.toMatchObject({ code: 'WALLET_OPERATION_CONFLICT' });
    expect((await tx((t) => releaseHold(t, { userId, holdKey: 'call-1' }))).duplicate).toBe(false);
    expect((await tx((t) => releaseHold(t, { userId, holdKey: 'call-1' }))).duplicate).toBe(true);
    expect(await balance()).toEqual({ purchased: 100, bonus: 0, held: 0 });
    await expect(tx((t) => releaseHold(t, { userId, holdKey: 'nope' }))).rejects.toMatchObject({ status: 404 });
    const other = w.user().id;
    await expect(tx((t) => releaseHold(t, { userId: other, holdKey: 'call-1' }))).rejects.toMatchObject({ status: 404 });
  });

  it('rolls back every part of an operation when the transaction fails', async () => {
    await credit('buy-1', 100);
    const before = w.finance.snapshot();
    w.finance.failNextCommit = new Error('connection lost');
    await expect(debit('spend', 40)).rejects.toThrow('connection lost');
    const after = w.finance.snapshot();
    expect(after.ledger).toEqual(before.ledger);
    expect(after.lots).toEqual(before.lots);
    expect(await balance()).toEqual({ purchased: 100, bonus: 0, held: 0 });
  });

  it('refuses an operation key reused by another wallet', async () => {
    await credit('shared-key', 10);
    const first = userId;
    userId = w.user().id;
    await expect(credit('shared-key', 10)).rejects.toMatchObject({ code: 'WALLET_OPERATION_CONFLICT' });
    userId = first;
  });
});

describe('paise journal', () => {
  const liability = CUSTOMER_COIN_LIABILITY;
  const clearing = providerClearing('sandbox');

  it('accepts balanced journals and refuses unbalanced, one-line, two-sided or negative ones', () => {
    expect(() => assertBalanced(transfer(clearing, liability, n(9900)))).not.toThrow();
    expect(() => assertBalanced([{ account: clearing, debitPaise: n(100), creditPaise: n(0) }])).toThrow();
    expect(() => assertBalanced([{ account: clearing, debitPaise: n(100), creditPaise: n(0) }, { account: liability, debitPaise: n(0), creditPaise: n(99) }])).toThrow();
    expect(() => assertBalanced([{ account: clearing, debitPaise: n(100), creditPaise: n(100) }, { account: liability, debitPaise: n(0), creditPaise: n(0) }])).toThrow();
    expect(() => assertBalanced([{ account: clearing, debitPaise: n(-5), creditPaise: n(0) }, { account: liability, debitPaise: n(0), creditPaise: n(-5) }])).toThrow();
  });

  it('posts a journal once per idempotency key', async () => {
    const w = createFinanceWorld();
    const header = { idempotencyKey: 'payment:x', sourceType: 'PaymentOrder', sourceId: 'x', description: 'test' };
    const first = await w.finance.transaction((t) => postJournal(t, header, transfer(clearing, liability, n(500))));
    const second = await w.finance.transaction((t) => postJournal(t, header, transfer(clearing, liability, n(500))));
    expect(second).toEqual({ journalId: first.journalId, duplicate: true });
    expect(w.finance.journals()).toHaveLength(1);
  });

  it('refuses to commit a journal that does not balance even if code bypasses the check', async () => {
    const w = createFinanceWorld();
    await expect(
      w.finance.transaction(async (t) => {
        const a = await t.ensureAccount(clearing);
        const b = await t.ensureAccount(liability);
        await t.insertJournal({ idempotencyKey: 'bad', sourceType: 'Test', sourceId: '1', description: 'bad' }, [
          { accountId: a, debitPaise: n(100), creditPaise: n(0) },
          { accountId: b, debitPaise: n(0), creditPaise: n(90) },
        ]);
      }),
    ).rejects.toThrow('does not balance');
    expect(w.finance.journals()).toEqual([]);
  });
});
