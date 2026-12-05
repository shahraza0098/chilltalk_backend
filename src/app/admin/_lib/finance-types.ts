import type { listPackagesForAdmin, toAdminPackage } from '@/server/payments/packages';
import type { getAdminPricing, toAdminPricing } from '@/server/pricing/pricing';

/**
 * Response shapes of the pricing and coin package endpoints, taken from the server functions that
 * build them (type-only imports: no server code reaches the browser).
 */

export type AdminPricingOverview = Awaited<ReturnType<typeof getAdminPricing>>;
export type AdminPricingVersion = ReturnType<typeof toAdminPricing>;

export type AdminPackageList = Awaited<ReturnType<typeof listPackagesForAdmin>>;
export type AdminCoinPackage = ReturnType<typeof toAdminPackage>;
