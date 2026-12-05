import { z } from 'zod';
import { decisionReasonInput, expectedVersionInput } from '@/server/admin/decision-input';
import type { PackageStatus } from '@/server/finance/finance-types';

/**
 * Input rules for admin-managed coin packages, used by the `/api/admin/coin-packages` routes
 * (`packages.ts`) and, unchanged, by the admin console for immediate feedback. Only zod and other
 * dependency-free rules may be imported here: this module is bundled for the browser.
 */

/** Bounds that stop typos and overflow, not business choices. */
export const PACKAGE_LIMITS = { pricePaise: { min: 100, max: 10_000_000 }, coins: { min: 1, max: 100_000_000 } } as const;

const text = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1).max(max));
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

const packageFields = {
  name: text(80),
  description: text(300).nullable().optional(),
  pricePaise: int(PACKAGE_LIMITS.pricePaise.min, PACKAGE_LIMITS.pricePaise.max),
  coins: int(PACKAGE_LIMITS.coins.min, PACKAGE_LIMITS.coins.max),
  bonusCoins: int(0, PACKAGE_LIMITS.coins.max).default(0),
  status: z.enum(['DRAFT', 'ACTIVE', 'INACTIVE']).default('DRAFT'),
  sortOrder: int(0, 10_000).default(0),
  effectiveFrom: instant.nullable().optional(),
  effectiveUntil: instant.nullable().optional(),
};

export function windowIsValid(input: { effectiveFrom?: Date | null; effectiveUntil?: Date | null }): boolean {
  return !(input.effectiveFrom && input.effectiveUntil && input.effectiveUntil <= input.effectiveFrom);
}

export const createPackageSchema = z
  .strictObject({ ...packageFields, reason: decisionReasonInput })
  .refine(windowIsValid, { message: 'effectiveUntil must be after effectiveFrom.', path: ['effectiveUntil'] });

export const updatePackageSchema = z
  .strictObject({
    expectedVersion: expectedVersionInput,
    reason: decisionReasonInput,
    name: packageFields.name.optional(),
    description: packageFields.description,
    pricePaise: packageFields.pricePaise.optional(),
    coins: packageFields.coins.optional(),
    bonusCoins: int(0, PACKAGE_LIMITS.coins.max).optional(),
    status: z.enum(['DRAFT', 'ACTIVE', 'INACTIVE']).optional(),
    sortOrder: int(0, 10_000).optional(),
    effectiveFrom: packageFields.effectiveFrom,
    effectiveUntil: packageFields.effectiveUntil,
  })
  .refine((input) => Object.keys(input).some((k) => k !== 'expectedVersion' && k !== 'reason'), 'Change at least one field.');

export const packageListQuerySchema = z.strictObject({
  status: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const all: PackageStatus[] = ['DRAFT', 'ACTIVE', 'INACTIVE'];
      if (value === undefined || value === '' || value === 'ALL') return all;
      const statuses = [...new Set(value.split(','))];
      if (statuses.some((s) => !(all as string[]).includes(s))) {
        ctx.addIssue({ code: 'custom', message: 'Unknown status. Use ALL, DRAFT, ACTIVE or INACTIVE.' });
        return z.NEVER;
      }
      return statuses as PackageStatus[];
    }),
});
