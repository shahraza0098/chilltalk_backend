import { describe, expect, it } from 'vitest';
import * as packages from './packages';
import * as rules from './package-rules';

describe('package rules module', () => {
  it('is what the package routes validate with (same objects, not copies)', () => {
    expect(packages.createPackageSchema).toBe(rules.createPackageSchema);
    expect(packages.updatePackageSchema).toBe(rules.updatePackageSchema);
    expect(packages.packageListQuerySchema).toBe(rules.packageListQuerySchema);
    expect(packages.PACKAGE_LIMITS).toBe(rules.PACKAGE_LIMITS);
  });

  it('keeps the existing bounds', () => {
    expect(rules.PACKAGE_LIMITS).toEqual({ pricePaise: { min: 100, max: 10_000_000 }, coins: { min: 1, max: 100_000_000 } });
    const base = { name: 'Starter', pricePaise: 9900, coins: 100, reason: 'Launch catalogue entry' };
    expect(rules.createPackageSchema.safeParse(base).success).toBe(true);
    expect(rules.createPackageSchema.safeParse({ ...base, pricePaise: 99 }).success).toBe(false);
    expect(rules.createPackageSchema.safeParse({ ...base, coins: 0 }).success).toBe(false);
    expect(rules.createPackageSchema.safeParse({ ...base, bonusCoins: -1 }).success).toBe(false);
    expect(rules.createPackageSchema.safeParse({ ...base, pricePaise: 99.5 }).success).toBe(false);
    expect(
      rules.createPackageSchema.safeParse({ ...base, effectiveFrom: '2027-01-02T00:00:00Z', effectiveUntil: '2027-01-01T00:00:00Z' }).success,
    ).toBe(false);
    expect(rules.updatePackageSchema.safeParse({ expectedVersion: 1, reason: 'No actual change here' }).success).toBe(false);
  });
});
