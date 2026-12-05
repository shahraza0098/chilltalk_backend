import { describe, expect, it } from 'vitest';
import * as wallet from './wallet';
import * as rules from './wallet-rules';

describe('wallet rules module', () => {
  it('is what the adjustment route validates with (same objects, not copies)', () => {
    expect(wallet.adjustmentSchema).toBe(rules.adjustmentSchema);
    expect(wallet.MAX_ADJUSTMENT_COINS).toBe(rules.MAX_ADJUSTMENT_COINS);
  });

  it('keeps the existing bounds', () => {
    expect(rules.MAX_ADJUSTMENT_COINS).toBe(1_000_000);
    const base = { direction: 'CREDIT', coins: 50, reason: 'Goodwill for a dropped call', idempotencyKey: 'f47ac10b-58cc-4372-a567-0e02b2c3d479' };
    expect(rules.adjustmentSchema.safeParse(base).success).toBe(true);
    expect(rules.adjustmentSchema.safeParse({ ...base, direction: 'SET' }).success).toBe(false);
    expect(rules.adjustmentSchema.safeParse({ ...base, coins: 0 }).success).toBe(false);
    expect(rules.adjustmentSchema.safeParse({ ...base, coins: 1_000_001 }).success).toBe(false);
    expect(rules.adjustmentSchema.safeParse({ ...base, coins: 1.5 }).success).toBe(false);
  });
});
