import { describe, expect, it } from 'vitest';
import { eventListQuerySchema, orderListQuerySchema, refundListQuerySchema } from '@/server/payments/payments-admin';
import { presentAdminError } from './errors';
import {
  accountLabel,
  bucketLabel,
  EVENT_FILTERS,
  formatCoinDelta,
  ledgerTypeLabel,
  orderLifecycle,
  PAYMENT_STATUS_FILTERS,
  REFUND_STATUS_FILTERS,
  referenceTypeLabel,
  safeEventFields,
} from './money-labels';

describe('filters', () => {
  it('only offer values the list endpoints accept', () => {
    for (const o of PAYMENT_STATUS_FILTERS) expect(orderListQuerySchema.safeParse(o.value ? { status: o.value } : {}).success).toBe(true);
    for (const o of REFUND_STATUS_FILTERS) expect(refundListQuerySchema.safeParse(o.value ? { status: o.value } : {}).success).toBe(true);
    for (const o of EVENT_FILTERS) expect(eventListQuerySchema.safeParse(o.value ? { errorsOnly: o.value } : {}).success).toBe(true);
  });
});

describe('safeEventFields', () => {
  it('shows only allowed fields, formatted, and never anything else', () => {
    const fields = safeEventFields({
      kind: 'payment.captured',
      amountPaise: 19900,
      currency: 'INR',
      providerOrderId: 'sbx_order_1',
      providerPaymentId: 'sbx_pay_1',
      failureCode: null,
      signature: 'deadbeef',
      secret: 'should-never-show',
      rawBody: '{"card":"4111"}',
    });
    expect(fields).toEqual([
      { label: 'Amount', value: '₹199.00' },
      { label: 'Currency', value: 'INR' },
      { label: 'Provider order', value: 'sbx_order_1' },
      { label: 'Provider payment', value: 'sbx_pay_1' },
    ]);
    expect(JSON.stringify(fields)).not.toMatch(/deadbeef|should-never-show|4111/);
    expect(safeEventFields(null)).toEqual([]);
  });
});

describe('labels', () => {
  it('names ledger entries, buckets and journal accounts', () => {
    expect(ledgerTypeLabel('ADMIN_ADJUSTMENT')).toBe('Admin adjustment');
    expect(ledgerTypeLabel('NEW_KIND')).toBe('New kind');
    expect(bucketLabel('PURCHASED')).toBe('Paid coins');
    expect(bucketLabel('BONUS')).toBe('Bonus coins');
    expect(accountLabel('LIABILITY:CUSTOMER_COINS')).toBe('Customer prepaid coins (liability)');
    expect(accountLabel('ASSET:PAYMENT_CLEARING:SANDBOX')).toBe('Payment clearing, sandbox (asset)');
    expect(accountLabel('EQUITY:OTHER')).toBe('EQUITY:OTHER');
    expect(referenceTypeLabel('PaymentOrder')).toBe('Payment order');
    expect(referenceTypeLabel('AdminAdjustment')).toBe('Admin adjustment');
  });

  it('signs coin deltas as recorded', () => {
    expect(formatCoinDelta(120)).toBe('+120');
    expect(formatCoinDelta(-1500)).toBe('−1,500');
    expect(formatCoinDelta(0)).toBe('0');
  });
});

describe('refund refusals', () => {
  it('show the maximum the server reports, not one computed here', () => {
    const view = presentAdminError({
      status: 409,
      code: 'REFUND_NOT_ALLOWED',
      message: 'The refund is larger than what remains refundable for unspent coins.',
      details: { maxRefundablePaise: 4900, unspentCoins: 50 },
    });
    expect(view.title).toBe('Refund not allowed');
    expect(view.message).toBe('The refund is larger than what remains refundable for unspent coins. Refundable now: ₹49.00 (50 unspent paid coins).');
    expect(presentAdminError({ status: 409, code: 'REFUND_NOT_ALLOWED', message: 'Only a paid order can be refunded.' }).message).toBe('Only a paid order can be refunded.');
    expect(presentAdminError({ status: 503, code: 'PAYMENTS_DISABLED', message: 'Payments are disabled.' }).title).toBe('Payments are not available');
  });
});

describe('orderLifecycle', () => {
  it('lists what the server recorded, newest first', () => {
    const entries = orderLifecycle({
      order: { createdAt: '2026-12-01T10:00:00Z', succeededAt: '2026-12-01T10:01:00Z', status: 'PARTIALLY_REFUNDED', failureReason: null, expiresAt: null, amountPaise: 19900 },
      refunds: [{ refundId: 'r1', amountPaise: 4900, status: 'SUCCEEDED', createdAt: '2026-12-02T09:00:00Z', settledAt: '2026-12-02T09:05:00Z', failureReason: null }],
      events: [{ eventRowId: 'e1', eventType: 'payment.captured', receivedAt: '2026-12-01T10:01:00Z', processingError: null }],
    });
    expect(entries.map((e) => e.action)).toEqual([
      'Refund succeeded',
      'Refund requested',
      'Payment captured; coins credited',
      'Event received: Payment captured',
      'Order created',
    ]);
    expect(entries.find((e) => e.action === 'Refund requested')?.detail).toBe('₹49.00');
  });
});
