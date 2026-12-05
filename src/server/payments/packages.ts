import type { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import { logger } from '@/lib/logger';
import { adminRequired, isActiveAdmin } from '@/server/admin/admin-access';
import type { FinanceStore } from '@/server/finance/finance-store';
import { toSafeNumber, type CoinPackageRow } from '@/server/finance/finance-types';
import type { StoredUser } from '@/server/users/user-store';
import { windowIsValid, type createPackageSchema, type packageListQuerySchema, type updatePackageSchema } from './package-rules';

// Validation lives in a dependency-free module so the admin console can check input with the same rules.
export { createPackageSchema, PACKAGE_LIMITS, packageListQuerySchema, updatePackageSchema } from './package-rules';

/**
 * Admin-managed coin packages. Prices are INR paise, coins are integers, and nothing is hardcoded:
 * the catalogue is whatever admins create. A package's terms are copied onto each payment order
 * when it is created, so editing a package never changes past or pending purchases.
 */

export type PackageDeps = { finance: FinanceStore; now?: () => Date };

const now = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();
const ID = /^[a-z0-9]{1,64}$/;

export function packageNotFound(): ApiError {
  return new ApiError(404, 'PACKAGE_NOT_FOUND', 'Coin package not found.');
}

/** Whether customers can buy the package at `at`. */
export function isOnSale(pkg: CoinPackageRow, at: Date): boolean {
  return pkg.status === 'ACTIVE' && (pkg.effectiveFrom === null || pkg.effectiveFrom <= at) && (pkg.effectiveUntil === null || pkg.effectiveUntil > at);
}

export function toCustomerPackage(pkg: CoinPackageRow) {
  return {
    packageId: pkg.id,
    name: pkg.name,
    description: pkg.description,
    pricePaise: toSafeNumber(pkg.pricePaise),
    currency: pkg.currency,
    coins: toSafeNumber(pkg.baseCoins),
    bonusCoins: toSafeNumber(pkg.bonusCoins),
    totalCoins: toSafeNumber(pkg.baseCoins + pkg.bonusCoins),
  };
}

export function toAdminPackage(pkg: CoinPackageRow) {
  return {
    ...toCustomerPackage(pkg),
    status: pkg.status,
    sortOrder: pkg.sortOrder,
    effectiveFrom: pkg.effectiveFrom?.toISOString() ?? null,
    effectiveUntil: pkg.effectiveUntil?.toISOString() ?? null,
    version: pkg.version,
    createdAt: pkg.createdAt.toISOString(),
    updatedAt: pkg.updatedAt.toISOString(),
  };
}

/** Packages a customer can buy now, in display order. */
export async function listPackagesForSale(deps: PackageDeps) {
  const at = now(deps);
  const packages = await deps.finance.listPackages({ statuses: ['ACTIVE'] });
  return { items: packages.filter((p) => isOnSale(p, at)).map(toCustomerPackage) };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

function summary(pkg: CoinPackageRow) {
  return {
    name: pkg.name,
    pricePaise: toSafeNumber(pkg.pricePaise),
    coins: toSafeNumber(pkg.baseCoins),
    bonusCoins: toSafeNumber(pkg.bonusCoins),
    status: pkg.status,
    sortOrder: pkg.sortOrder,
    effectiveFrom: pkg.effectiveFrom?.toISOString() ?? null,
    effectiveUntil: pkg.effectiveUntil?.toISOString() ?? null,
    version: pkg.version,
  };
}

export async function listPackagesForAdmin(deps: PackageDeps, query: z.output<typeof packageListQuerySchema>) {
  return { items: (await deps.finance.listPackages({ statuses: query.status })).map(toAdminPackage) };
}

export async function createPackage(deps: PackageDeps, admin: StoredUser, input: z.output<typeof createPackageSchema>) {
  return deps.finance.transaction(async (tx) => {
    const actor = await tx.lockUser(admin.id);
    if (actor === null || !isActiveAdmin(actor)) throw adminRequired();
    const created = await tx.insertPackage({
      name: input.name,
      description: input.description ?? null,
      pricePaise: BigInt(input.pricePaise),
      baseCoins: BigInt(input.coins),
      bonusCoins: BigInt(input.bonusCoins),
      currency: 'INR',
      status: input.status,
      sortOrder: input.sortOrder,
      effectiveFrom: input.effectiveFrom ?? null,
      effectiveUntil: input.effectiveUntil ?? null,
      version: 1,
    });
    await tx.appendAudit({
      actorId: admin.id,
      action: 'COIN_PACKAGE_CREATED',
      entityType: 'CoinPackage',
      entityId: created.id,
      newValues: { ...summary(created), reason: input.reason },
    });
    logger.info('Coin package created', { packageId: created.id, adminUserId: admin.id });
    return toAdminPackage(created);
  });
}

/**
 * Edits a package (including activating or deactivating it). `expectedVersion` refuses an edit
 * based on a stale view. Orders already created keep the terms they were created with.
 */
export async function updatePackage(deps: PackageDeps, admin: StoredUser, packageId: string, input: z.output<typeof updatePackageSchema>) {
  if (!ID.test(packageId)) throw packageNotFound();
  return deps.finance.transaction(async (tx) => {
    const actor = await tx.lockUser(admin.id);
    if (actor === null || !isActiveAdmin(actor)) throw adminRequired();
    const current = await tx.findPackage(packageId, { lock: true });
    if (current === null) throw packageNotFound();
    if (current.version !== input.expectedVersion) {
      throw new ApiError(409, 'PACKAGE_CONFLICT', 'This package changed since you loaded it. Reload and try again.', { currentVersion: current.version });
    }
    const next = {
      name: input.name ?? current.name,
      description: input.description !== undefined ? input.description : current.description,
      pricePaise: input.pricePaise !== undefined ? BigInt(input.pricePaise) : current.pricePaise,
      baseCoins: input.coins !== undefined ? BigInt(input.coins) : current.baseCoins,
      bonusCoins: input.bonusCoins !== undefined ? BigInt(input.bonusCoins) : current.bonusCoins,
      status: input.status ?? current.status,
      sortOrder: input.sortOrder ?? current.sortOrder,
      effectiveFrom: input.effectiveFrom !== undefined ? input.effectiveFrom : current.effectiveFrom,
      effectiveUntil: input.effectiveUntil !== undefined ? input.effectiveUntil : current.effectiveUntil,
      version: current.version + 1,
    };
    if (!windowIsValid(next)) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'effectiveUntil must be after effectiveFrom.', { fieldErrors: { effectiveUntil: ['Must be after effectiveFrom.'] } });
    }
    const updated = await tx.updatePackage(current.id, next);
    await tx.appendAudit({
      actorId: admin.id,
      action: 'COIN_PACKAGE_UPDATED',
      entityType: 'CoinPackage',
      entityId: current.id,
      oldValues: summary(current),
      newValues: { ...summary(updated), reason: input.reason },
    });
    logger.info('Coin package updated', { packageId: current.id, version: updated.version, adminUserId: admin.id });
    return toAdminPackage(updated);
  });
}
