'use client';

import { useId, useState } from 'react';
import { adjustmentSchema, MAX_ADJUSTMENT_COINS } from '@/server/wallet/wallet-rules';
import type { AdminAdjustmentResult } from '../_lib/finance-types';
import { formatCount } from '../_lib/format';
import { fieldErrorsFrom, numberInput } from '../_lib/form-values';
import { ConfirmActionDialog } from './ui/confirm-action-dialog';
import { Callout } from './ui/review';

type Direction = 'CREDIT' | 'DEBIT';

/** Satisfy the server's reason and key rules while the form is checked; the dialog supplies the real ones. */
const PLACEHOLDER = { reason: 'Reason entered in the confirmation dialog', idempotencyKey: 'placeholder-key' };

const OUTCOME: Record<Direction, string> = {
  CREDIT: 'are added as bonus coins. Bonus coins carry no money, so they can never be refunded.',
  DEBIT: 'are taken in the normal spending order. The server refuses a debit larger than the available balance; a balance never goes below zero.',
};

/**
 * A manual wallet adjustment through `POST /api/admin/wallets/:userId/adjustments`. The console never
 * computes or sets a balance: it sends a direction and a whole number of coins, checked with the
 * server's own `adjustmentSchema`. The server writes ledger entries and an audit record, and the
 * idempotency key (new for each opening of the dialog) makes a retried submission return the first result.
 */
export function WalletAdjustmentForm({ userId, availableCoins }: { userId: string; availableCoins: number }) {
  const ids = useId();
  const [direction, setDirection] = useState<Direction>('CREDIT');
  const [coins, setCoins] = useState('');
  const [edited, setEdited] = useState(false);
  const [result, setResult] = useState<AdminAdjustmentResult | null>(null);

  const amount = numberInput(coins);
  const parsed = adjustmentSchema.safeParse({ direction, coins: amount, ...PLACEHOLDER });
  const error = edited && !parsed.success ? fieldErrorsFrom(parsed.error).coins : undefined;
  const valid = parsed.success && typeof amount === 'number';
  const verb = direction === 'CREDIT' ? 'Credit' : 'Debit';

  return (
    <div className="space-y-4">
      {result ? (
        <Callout title={result.duplicate ? 'Already applied (same request)' : 'Adjustment recorded'}>
          Balance reported by the server: {formatCount(result.availableCoins)} available ({formatCount(result.paidCoins)} paid, {formatCount(result.bonusCoins)} bonus,{' '}
          {formatCount(result.heldCoins)} held).
        </Callout>
      ) : null}

      <fieldset>
        <legend className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Type</legend>
        <div className="mt-2 inline-flex rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800/70">
          {(['CREDIT', 'DEBIT'] as const).map((value) => (
            <label
              key={value}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-indigo-500 ${
                direction === value ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-900 dark:text-zinc-50' : 'text-zinc-600 dark:text-zinc-400'
              }`}
            >
              <input type="radio" name={`${ids}-direction`} value={value} checked={direction === value} onChange={() => setDirection(value)} className="sr-only" />
              {value === 'CREDIT' ? 'Credit' : 'Debit'}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor={`${ids}-coins`} className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
          Coins
        </label>
        <input
          id={`${ids}-coins`}
          type="number"
          inputMode="numeric"
          step={1}
          min={1}
          max={MAX_ADJUSTMENT_COINS}
          value={coins}
          onChange={(event) => {
            setCoins(event.target.value);
            setEdited(true);
          }}
          aria-invalid={error !== undefined}
          aria-describedby={`${ids}-coins-hint`}
          className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm tabular-nums shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 aria-invalid:border-red-400 dark:border-zinc-700 dark:bg-zinc-950"
        />
        <p id={`${ids}-coins-hint`} className={`mt-1 text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>
          {error ?? `Whole coins, 1–${formatCount(MAX_ADJUSTMENT_COINS)}.`}
        </p>
      </div>

      <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-600 dark:bg-zinc-950/60 dark:text-zinc-400">
        {valid ? (
          <>
            <span className="font-medium text-zinc-900 dark:text-zinc-100">
              {verb} {formatCount(amount)} {amount === 1 ? 'coin' : 'coins'}
            </span>
            : they {OUTCOME[direction]}
          </>
        ) : (
          `Credits ${OUTCOME.CREDIT} Debits ${OUTCOME.DEBIT}`
        )}
      </p>

      <ConfirmActionDialog
        triggerLabel="Review adjustment"
        triggerTone={direction === 'DEBIT' ? 'danger' : 'primary'}
        title={`${verb} wallet`}
        description="An administrative adjustment: recorded in the coin ledger and the audit log with your account and reason. It cannot be edited or deleted afterwards."
        details={
          valid ? (
            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-zinc-200 p-4 text-sm dark:border-zinc-800">
              <div>
                <dt className="text-xs text-zinc-500">Customer</dt>
                <dd className="font-mono text-xs break-all">{userId}</dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Available now (server)</dt>
                <dd className="tabular-nums">{formatCount(availableCoins)} coins</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-xs text-zinc-500">Adjustment</dt>
                <dd className={`text-lg font-semibold tabular-nums ${direction === 'DEBIT' ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                  {direction === 'DEBIT' ? '−' : '+'}
                  {formatCount(amount)} {direction === 'CREDIT' ? 'bonus coins' : 'coins'}
                </dd>
                <dd className="mt-1 text-xs text-zinc-500">The new balance is calculated by the server and shown after it is recorded.</dd>
              </div>
            </dl>
          ) : null
        }
        endpoint={`/api/admin/wallets/${encodeURIComponent(userId)}/adjustments`}
        payload={valid ? { direction, coins: amount } : undefined}
        reason={{ field: 'reason', label: 'Reason', required: true, hint: 'Required. Recorded in the coin ledger and the audit log.' }}
        idempotencyKeyField="idempotencyKey"
        confirmText="ADJUST"
        confirmLabel={`${verb} ${valid ? formatCount(amount) : ''} coins`.replace('  ', ' ')}
        successMessage="Wallet adjustment recorded."
        onSuccess={(data) => {
          setResult(data as AdminAdjustmentResult);
          setCoins('');
          setEdited(false);
        }}
        disabled={!valid}
        disabledReason="Enter a whole number of coins first."
      />
    </div>
  );
}
