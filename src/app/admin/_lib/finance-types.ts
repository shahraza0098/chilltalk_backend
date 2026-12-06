import type { getEarningsOverview, getHostEarningsForAdmin, listHostEarningTotals, reconcileEarnings } from '@/server/earnings/earnings';
import type { getOrder, listEvents, listOrders, listRefunds, toAdminOrder } from '@/server/payments/payments-admin';
import type { ReconciliationReport } from '@/server/payments/reconciliation';
import type { toAdminRefund } from '@/server/payments/refunds';
import type { adjustWallet, getWalletForAdmin, listWalletLedgerForAdmin } from '@/server/wallet/wallet';
import type { listPackagesForAdmin, toAdminPackage } from '@/server/payments/packages';
import type { getAdminPricing, toAdminPricing } from '@/server/pricing/pricing';

/**
 * Response shapes of the finance endpoints (pricing, packages, payments, refunds, wallets,
 * reconciliation), taken from the server functions that build them (type-only imports: no server code reaches the browser).
 */

export type AdminPricingOverview = Awaited<ReturnType<typeof getAdminPricing>>;
export type AdminPricingVersion = ReturnType<typeof toAdminPricing>;

export type AdminPackageList = Awaited<ReturnType<typeof listPackagesForAdmin>>;
export type AdminCoinPackage = ReturnType<typeof toAdminPackage>;

// ---------------------------------------------------------------------------
// Money operations (Phase 4)
// ---------------------------------------------------------------------------

export type AdminOrderList = Awaited<ReturnType<typeof listOrders>>;
export type AdminOrder = ReturnType<typeof toAdminOrder>;
export type AdminOrderDetail = Awaited<ReturnType<typeof getOrder>>;
export type AdminOrderEvent = AdminOrderDetail['events'][number];
export type AdminJournal = AdminOrderDetail['journals'][number];

export type AdminRefundList = Awaited<ReturnType<typeof listRefunds>>;
export type AdminRefund = ReturnType<typeof toAdminRefund>;

export type AdminEventList = Awaited<ReturnType<typeof listEvents>>;

export type AdminWallet = Awaited<ReturnType<typeof getWalletForAdmin>>;
export type AdminLedger = Awaited<ReturnType<typeof listWalletLedgerForAdmin>>;
export type AdminLedgerEntry = AdminLedger['items'][number];
export type AdminAdjustmentResult = Awaited<ReturnType<typeof adjustWallet>>;

export type AdminReconciliationReport = ReconciliationReport;

// ---------------------------------------------------------------------------
// Earnings (Phase 6)
// ---------------------------------------------------------------------------

export type AdminEarningsOverview = Awaited<ReturnType<typeof getEarningsOverview>>;
export type AdminHostEarningTotals = Awaited<ReturnType<typeof listHostEarningTotals>>;
export type AdminHostEarningTotalsRow = AdminHostEarningTotals['items'][number];
export type AdminHostEarnings = Awaited<ReturnType<typeof getHostEarningsForAdmin>>;
export type AdminEarningEntry = AdminHostEarnings['items'][number];
export type AdminEarningsReconciliation = Awaited<ReturnType<typeof reconcileEarnings>>;
export type AdminEarningsIssue = AdminEarningsReconciliation['issues'][number];
