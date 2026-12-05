import { describe, expect, it } from 'vitest';
import * as rules from './refund-rules';
import * as refunds from './refunds';

describe('refund rules module', () => {
  it('is what the refund route validates with (same object, not a copy)', () => {
    expect(refunds.refundRequestSchema).toBe(rules.refundRequestSchema);
  });

  it('keeps the existing bounds', () => {
    const base = { amountPaise: 4900, reason: 'Customer was charged twice', idempotencyKey: 'f47ac10b-58cc-4372-a567-0e02b2c3d479' };
    expect(rules.refundRequestSchema.safeParse(base).success).toBe(true);
    expect(rules.refundRequestSchema.safeParse({ ...base, amountPaise: 0 }).success).toBe(false);
    expect(rules.refundRequestSchema.safeParse({ ...base, amountPaise: 10_000_001 }).success).toBe(false);
    expect(rules.refundRequestSchema.safeParse({ ...base, amountPaise: 49.5 }).success).toBe(false);
    expect(rules.refundRequestSchema.safeParse({ ...base, idempotencyKey: 'short' }).success).toBe(false);
  });
});
