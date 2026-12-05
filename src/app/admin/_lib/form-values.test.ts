import { describe, expect, it } from 'vitest';
import { createPricingSchema } from '@/server/pricing/pricing-rules';
import { createPackageSchema } from '@/server/payments/package-rules';
import { fieldErrorsFrom, fromDateTimeLocal, numberInput, toDateTimeLocal } from './form-values';

describe('numberInput', () => {
  it('passes plain numbers through unchanged and flags anything else', () => {
    expect(numberInput('120')).toBe(120);
    expect(numberInput(' 7 ')).toBe(7);
    expect(numberInput('2.5')).toBe(2.5);
    expect(numberInput('')).toBeUndefined();
    expect(numberInput('1e3')).toBeNaN();
    expect(numberInput('0x10')).toBeNaN();
    expect(numberInput('12abc')).toBeNaN();
  });
});

describe('datetime-local conversion', () => {
  it('round-trips an instant through the local form value (minute precision)', () => {
    const iso = '2027-03-01T10:15:00.000Z';
    expect(fromDateTimeLocal(toDateTimeLocal(iso))).toBe(iso);
    expect(toDateTimeLocal(null)).toBe('');
    expect(fromDateTimeLocal('')).toBeNull();
    expect(fromDateTimeLocal('not a date')).toBeUndefined();
  });
});

describe('fieldErrorsFrom', () => {
  const pricing = {
    expectedLatestVersion: 1,
    audioCoinsPerMinute: 10,
    videoCoinsPerMinute: 20,
    coinValuePaise: 100,
    platformCommissionBps: 2000,
    billingIntervalSeconds: 60,
    reason: 'A valid reason for the change',
  };

  it('words the server pricing rules per field', () => {
    const result = createPricingSchema.safeParse({ ...pricing, audioCoinsPerMinute: 0, coinValuePaise: 100_001, platformCommissionBps: 2.5, billingIntervalSeconds: undefined });
    expect(result.success).toBe(false);
    const errors = fieldErrorsFrom(result.error!);
    expect(errors.audioCoinsPerMinute).toBe('Must be at least 1.');
    expect(errors.coinValuePaise).toBe('Must be at most 1,00,000.');
    expect(errors.platformCommissionBps).toBe('Enter a whole number.');
    expect(errors.billingIntervalSeconds).toBe('Required.');
  });

  it('keeps the server message for the whole-coins-per-interval rule', () => {
    const result = createPricingSchema.safeParse({ ...pricing, audioCoinsPerMinute: 7, billingIntervalSeconds: 10 });
    expect(fieldErrorsFrom(result.error!).audioCoinsPerMinute).toMatch(/multiple of 60/);
  });

  it('words the server package rules per field', () => {
    const result = createPackageSchema.safeParse({ name: '   ', pricePaise: 50, coins: Number.NaN, reason: 'A valid reason for the change', effectiveFrom: 'yesterday' });
    const errors = fieldErrorsFrom(result.error!);
    expect(errors.name).toBe('Required.');
    expect(errors.pricePaise).toBe('Must be at least 100.');
    expect(errors.coins).toBe('Enter a whole number.');
    expect(errors.effectiveFrom).toBe('Enter a valid date and time.');
  });
});
