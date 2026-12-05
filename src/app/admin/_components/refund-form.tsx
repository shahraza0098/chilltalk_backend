'use client';

import { useId, useState } from 'react';
import { refundRequestSchema } from '@/server/payments/refund-rules';
import type { AdminOrder, AdminRefund } from '../_lib/finance-types';
import { formatPaise } from '../_lib/format';
import { fieldErrorsFrom, numberInput } from '../_lib/form-values';
import { ConfirmActionDialog } from './ui/confirm-action-dialog';
import { Callout } from './ui/review';
import { StatusBadge } from './ui/status-badge';

/** Satisfy the server's reason and key rules while the amount is checked; the dialog supplies the real ones. */
const PLACEHOLDER = { reason: 'Reason entered in the confirmation dialog', idempotencyKey: 'placeholder-key' };

/**
 * Requests a refund through `POST /api/admin/payments/orders/:orderId/refunds`. The amount is checked
 * with the server's own `refundRequestSchema` and sent as typed, in paise. The console never works out
 * what is refundable: the server caps a refund at what unspent coins cover, and its refusal states the
 * current maximum. Each opening of the dialog carries a new idempotency key, so a retried submission
 * returns the same refund instead of creating a second one.
 */
export function RefundForm({ order, canRequest, unavailableReason }: { order: AdminOrder; canRequest: boolean; unavailableReason: string | null }) {
  const ids = useId();
  const [amount, setAmount] = useState('');
  const [edited, setEdited] = useState(false);
  const [requested, setRequested] = useState<AdminRefund | null>(null);

  const amountPaise = numberInput(amount);
  const parsed = refundRequestSchema.safeParse({ amountPaise, ...PLACEHOLDER });
  const error = edited && !parsed.success ? fieldErrorsFrom(parsed.error).amountPaise : undefined;
  const valid = parsed.success;

  return (
    <div className="space-y-4">
      {requested ? (
        <Callout title={`Refund ${requested.refundId} requested`}>
          <span className="flex flex-wrap items-center gap-2">
            {formatPaise(requested.amountPaise)} · <StatusBadge status={requested.status} /> The provider confirms the result; this page updates when it does.
          </span>
        </Callout>
      ) : null}

      <div>
        <label htmlFor={`${ids}-amount`} className="block text-sm font-medium text-zinc-900 dark:text-zinc-100">
          Refund amount (paise)
        </label>
        <input
          id={`${ids}-amount`}
          type="number"
          inputMode="numeric"
          step={1}
          min={1}
          value={amount}
          disabled={!canRequest}
          onChange={(event) => {
            setAmount(event.target.value);
            setEdited(true);
          }}
          aria-invalid={error !== undefined}
          aria-describedby={`${ids}-amount-hint`}
          className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm tabular-nums shadow-xs outline-none focus:border-indigo-400 focus:ring-3 focus:ring-indigo-500/15 disabled:bg-zinc-50 aria-invalid:border-red-400 dark:border-zinc-700 dark:bg-zinc-950"
        />
        <p id={`${ids}-amount-hint`} className={`mt-1 text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-zinc-500'}`}>
          {error ??
            (valid && typeof amountPaise === 'number'
              ? `${formatPaise(amountPaise)}. The server checks it against what unspent coins still cover.`
              : 'Whole paise, e.g. 4900 for ₹49.00.')}
        </p>
      </div>

      <ConfirmActionDialog
        triggerLabel="Review refund"
        triggerTone="danger"
        title="Request refund"
        description="Money is returned to the customer's original payment method through the payment provider."
        details={
          valid && typeof amountPaise === 'number' ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-center dark:border-red-900/50 dark:bg-red-950/30">
              <p className="text-xs font-medium uppercase tracking-wide text-red-700 dark:text-red-300">Refund amount</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-red-800 dark:text-red-200">{formatPaise(amountPaise)}</p>
              <p className="mt-1 text-xs text-red-700/80 dark:text-red-300/80">
                Order {order.orderId} · paid {formatPaise(order.amountPaise)} · refunded so far {formatPaise(order.refundedPaise)}
              </p>
            </div>
          ) : null
        }
        checklist={[
          "The matching unspent paid coins (and the same share of this purchase's bonus coins) are taken from the wallet immediately.",
          'The refund is marked successful only when the provider confirms it. If the provider rejects it, the coins are returned.',
          'Coins already spent, or held for a call in progress, cannot be refunded; the server refuses an amount they do not cover.',
        ]}
        endpoint={`/api/admin/payments/orders/${order.orderId}/refunds`}
        payload={valid ? { amountPaise } : undefined}
        reason={{ field: 'reason', label: 'Reason for the refund', required: true, hint: 'Recorded with the refund and in the audit log.' }}
        idempotencyKeyField="idempotencyKey"
        confirmText="REFUND"
        confirmLabel="Request refund"
        successMessage="Refund requested."
        onSuccess={(data) => {
          setRequested(data as AdminRefund);
          setAmount('');
          setEdited(false);
        }}
        disabled={!canRequest || !valid}
        disabledReason={!canRequest ? (unavailableReason ?? 'This order cannot be refunded.') : 'Enter a valid amount first.'}
      />
    </div>
  );
}
