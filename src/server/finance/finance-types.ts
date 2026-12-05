/**
 * Shared types for the customer coin wallet, coin packages, payment orders, refunds, webhook events
 * and the paise journal. Coins and paise are `bigint` everywhere: never floating point.
 */

export const ZERO = BigInt(0);

export type CoinBucket = 'PURCHASED' | 'BONUS';
export type CoinTransactionType =
  | 'PURCHASE'
  | 'BONUS_CREDIT'
  | 'PROMOTIONAL_CREDIT'
  | 'CALL_CHARGE'
  | 'REFUND'
  | 'EXPIRY'
  | 'ADMIN_ADJUSTMENT'
  | 'REVERSAL';

export type WalletRow = { id: string; userId: string; purchasedCoins: bigint; bonusCoins: bigint; heldCoins: bigint };

export type LotRow = {
  id: string;
  walletId: string;
  bucket: CoinBucket;
  originalCoins: bigint;
  remainingCoins: bigint;
  sourceType: string;
  sourceId: string | null;
  sourcePaymentOrderId: string | null;
  createdAt: Date;
};

export type LotInsert = Omit<LotRow, 'id' | 'createdAt'>;

export type LedgerEntryRow = {
  id: string;
  walletId: string;
  lotId: string | null;
  bucket: CoinBucket;
  type: CoinTransactionType;
  deltaCoins: bigint;
  balanceAfterCoins: bigint;
  operationKey: string;
  idempotencyKey: string;
  referenceType: string | null;
  referenceId: string | null;
  actorUserId: string | null;
  reason: string | null;
  createdAt: Date;
};

export type LedgerEntryInsert = Omit<LedgerEntryRow, 'id' | 'createdAt'>;

export type HoldStatus = 'HELD' | 'CAPTURED' | 'RELEASED';
export type HoldRow = {
  id: string;
  walletId: string;
  holdKey: string;
  amountCoins: bigint;
  capturedCoins: bigint;
  status: HoldStatus;
  referenceType: string | null;
  referenceId: string | null;
  expiresAt: Date;
  createdAt: Date;
};

export type PackageStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE';
export type CoinPackageRow = {
  id: string;
  name: string;
  description: string | null;
  pricePaise: bigint;
  baseCoins: bigint;
  bonusCoins: bigint;
  currency: string;
  status: PackageStatus;
  sortOrder: number;
  effectiveFrom: Date | null;
  effectiveUntil: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentStatus = 'CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';
export type PaymentOrderRow = {
  id: string;
  userId: string;
  packageId: string;
  provider: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amountPaise: bigint;
  purchasedCoins: bigint;
  bonusCoins: bigint;
  currency: string;
  status: PaymentStatus;
  idempotencyKey: string;
  succeededAt: Date | null;
  packageName: string | null;
  packageVersion: number | null;
  expiresAt: Date | null;
  failureReason: string | null;
  refundedPaise: bigint;
  createdAt: Date;
  updatedAt: Date;
};

export type RefundStatus = 'REQUESTED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'REJECTED';
export type RefundRow = {
  id: string;
  paymentOrderId: string;
  amountPaise: bigint;
  providerRefundId: string | null;
  reason: string | null;
  status: RefundStatus;
  idempotencyKey: string;
  requestedBy: string | null;
  purchasedCoinsReversed: bigint;
  bonusCoinsReversed: bigint;
  settledAt: Date | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type WebhookEventRow = {
  id: string;
  provider: string;
  providerEventId: string;
  eventType: string;
  payload: Record<string, string | number | boolean | null>;
  signatureVerified: boolean;
  processedAt: Date | null;
  processingError: string | null;
  paymentOrderId: string | null;
  createdAt: Date;
};

export type AccountType = 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE' | 'EQUITY';
export type AccountDefinition = { code: string; name: string; type: AccountType };
export type JournalHeader = { idempotencyKey: string; sourceType: string; sourceId: string; description: string; reversalOfId?: string | null };
export type JournalLineInsert = { accountId: string; debitPaise: bigint; creditPaise: bigint };
export type JournalWithLines = {
  id: string;
  idempotencyKey: string;
  sourceType: string;
  sourceId: string;
  description: string | null;
  createdAt: Date;
  lines: { accountCode: string; debitPaise: bigint; creditPaise: bigint }[];
};

/** A number for JSON responses; refuses values a JSON number cannot hold exactly. */
export function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error('Amount exceeds the safe integer range');
  return Number(value);
}

/** ceil(a / b) for non-negative bigints. */
export function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - BigInt(1)) / b;
}
