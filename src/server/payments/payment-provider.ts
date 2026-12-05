import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * The payment provider contract. Coins are credited only from a verified provider event (or the
 * provider's own API during reconciliation), never from the app's checkout callback.
 *
 * Implementations: `SandboxPaymentProvider` only. It moves no money and is refused in production
 * unless explicitly allowed. A real provider (an RBI-authorised payment aggregator) is added by
 * implementing this interface after the compliance review in docs/adr/0009-payments-compliance.md.
 */

export type ProviderEvent =
  | {
      kind: 'payment.captured' | 'payment.failed';
      eventId: string;
      providerOrderId: string;
      providerPaymentId: string | null;
      amountPaise: bigint;
      currency: string;
      occurredAt: Date;
      failureCode: string | null;
    }
  | {
      kind: 'refund.processed' | 'refund.failed';
      eventId: string;
      providerRefundId: string;
      providerPaymentId: string;
      amountPaise: bigint;
      currency: string;
      occurredAt: Date;
      failureCode: string | null;
    };

export type WebhookVerification = { ok: true; event: ProviderEvent } | { ok: false; reason: 'BAD_SIGNATURE' | 'STALE' | 'MALFORMED' };

export type ProviderOrder = { providerOrderId: string };
/** Only what the app needs to open the provider's checkout: never secrets. */
export type CheckoutParams = Record<string, string | number | boolean>;

export type ProviderOrderStatus = { status: 'PENDING' | 'CAPTURED' | 'FAILED'; providerPaymentId: string | null; amountPaise: bigint; currency: string };
export type ProviderRefundStatus = { providerRefundId: string; status: 'PENDING' | 'SUCCEEDED' | 'FAILED' };

export interface PaymentProvider {
  /** Lower-case name used in URLs and records, e.g. "sandbox". */
  readonly name: string;
  /** True only for a provider that moves real money. */
  readonly live: boolean;
  createOrder(input: { orderId: string; amountPaise: bigint; currency: string }): Promise<ProviderOrder>;
  /** Public checkout parameters for an order created with `createOrder`. */
  checkout(input: { providerOrderId: string; amountPaise: bigint; currency: string }): CheckoutParams;
  /** Verifies the signature over the exact raw body and parses the event. Never throws on bad input. */
  verifyWebhook(rawBody: string, headers: Headers, now: Date): WebhookVerification;
  /** `idempotencyKey` is our refund id: retrying a refund must not refund twice. */
  createRefund(input: { providerPaymentId: string; amountPaise: bigint; idempotencyKey: string }): Promise<ProviderRefundStatus>;
  fetchOrder(providerOrderId: string): Promise<ProviderOrderStatus>;
  fetchRefund(providerRefundId: string): Promise<ProviderRefundStatus>;
}

// ---------------------------------------------------------------------------
// Sandbox
// ---------------------------------------------------------------------------

export const SANDBOX_SIGNATURE_HEADER = 'x-sandbox-signature';
/** Signed events older (or further in the future) than this are refused, so a captured one cannot be replayed later. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const MIN_WEBHOOK_SECRET_LENGTH = 32;

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function sign(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

function parseAmount(value: unknown): bigint | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null;
}

/**
 * A stand-in provider for development and tests. No money moves and nothing leaves the server:
 * orders get local ids, and payments or refunds complete only when someone sends a correctly
 * signed sandbox event (`signSandboxEvent`, used by the admin sandbox endpoint and tests). The
 * signature scheme mirrors real providers: HMAC-SHA256 over `<timestamp>.<raw body>`, compared in
 * constant time, with a freshness window.
 */
export class SandboxPaymentProvider implements PaymentProvider {
  readonly name = 'sandbox';
  readonly live = false;

  constructor(private readonly secret: string) {
    if (secret.length < MIN_WEBHOOK_SECRET_LENGTH) throw new Error('Sandbox webhook secret is too short');
  }

  async createOrder(): Promise<ProviderOrder> {
    return { providerOrderId: `sbx_order_${randomUUID().replace(/-/g, '')}` };
  }

  checkout(input: { providerOrderId: string; amountPaise: bigint; currency: string }): CheckoutParams {
    return { provider: this.name, providerOrderId: input.providerOrderId, amountPaise: Number(input.amountPaise), currency: input.currency, live: false };
  }

  verifyWebhook(rawBody: string, headers: Headers, now: Date): WebhookVerification {
    const header = headers.get(SANDBOX_SIGNATURE_HEADER) ?? '';
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2) as [string, string]));
    const timestamp = Number(parts.t);
    if (!Number.isSafeInteger(timestamp) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? '')) return { ok: false, reason: 'BAD_SIGNATURE' };
    const expected = Buffer.from(sign(this.secret, timestamp, rawBody), 'hex');
    if (!timingSafeEqual(expected, Buffer.from(parts.v1!, 'hex'))) return { ok: false, reason: 'BAD_SIGNATURE' };
    if (Math.abs(now.getTime() / 1000 - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: 'STALE' };

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return { ok: false, reason: 'MALFORMED' };
    }
    const amountPaise = parseAmount(body.amountPaise);
    const ids = ['eventId', body.kind === 'refund.processed' || body.kind === 'refund.failed' ? 'providerRefundId' : 'providerOrderId'];
    if (amountPaise === null || typeof body.currency !== 'string' || ids.some((k) => typeof body[k] !== 'string' || !ID.test(body[k] as string))) {
      return { ok: false, reason: 'MALFORMED' };
    }
    const occurredAt = new Date(timestamp * 1000);
    const failureCode = typeof body.failureCode === 'string' ? body.failureCode.slice(0, 64) : null;
    const paymentId = typeof body.providerPaymentId === 'string' && ID.test(body.providerPaymentId) ? body.providerPaymentId : null;
    switch (body.kind) {
      case 'payment.captured':
      case 'payment.failed':
        return {
          ok: true,
          event: { kind: body.kind, eventId: body.eventId as string, providerOrderId: body.providerOrderId as string, providerPaymentId: paymentId, amountPaise, currency: body.currency, occurredAt, failureCode },
        };
      case 'refund.processed':
      case 'refund.failed':
        if (paymentId === null) return { ok: false, reason: 'MALFORMED' };
        return {
          ok: true,
          event: { kind: body.kind, eventId: body.eventId as string, providerRefundId: body.providerRefundId as string, providerPaymentId: paymentId, amountPaise, currency: body.currency, occurredAt, failureCode },
        };
      default:
        return { ok: false, reason: 'MALFORMED' };
    }
  }

  async createRefund(input: { providerPaymentId: string; amountPaise: bigint; idempotencyKey: string }): Promise<ProviderRefundStatus> {
    // Deterministic per refund, as a real provider's idempotency key would make it.
    return { providerRefundId: `sbx_rfnd_${input.idempotencyKey}`, status: 'PENDING' };
  }

  async fetchOrder(): Promise<ProviderOrderStatus> {
    // The sandbox keeps no payment state: only signed sandbox events complete an order.
    return { status: 'PENDING', providerPaymentId: null, amountPaise: BigInt(0), currency: 'INR' };
  }

  async fetchRefund(providerRefundId: string): Promise<ProviderRefundStatus> {
    return { providerRefundId, status: 'PENDING' };
  }

  /** Builds a signed sandbox event: the raw body and headers exactly as the webhook route receives them. */
  sign(event: Record<string, unknown>, at: Date): { body: string; headers: Headers } {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(at.getTime() / 1000);
    return { body, headers: new Headers({ [SANDBOX_SIGNATURE_HEADER]: `t=${timestamp},v1=${sign(this.secret, timestamp, body)}`, 'content-type': 'application/json' }) };
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Shown wherever the test checkout appears. */
export const DUMMY_PAYMENT_NOTICE = 'Test payment only. No actual money will be transferred.';

/**
 * Development tools on top of the sandbox provider. Simulated sandbox events (the admin simulator
 * and the customer test checkout) are refused whenever NODE_ENV is production, whatever else is
 * configured, including `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION`. The customer test checkout
 * (dummy-payments.ts) additionally needs `ENABLE_DUMMY_PAYMENTS=true`.
 */
export type SandboxTools = { simulatorAllowed: boolean; dummyCheckout: boolean };

export function sandboxToolsFromEnv(env: Record<string, string | undefined>): SandboxTools {
  const production = env.NODE_ENV === 'production';
  return { simulatorAllowed: !production, dummyCheckout: !production && env.ENABLE_DUMMY_PAYMENTS?.trim() === 'true' };
}

/** The tools in `deps`, or from the environment when the caller did not set them. */
export function sandboxToolsOf(deps: { sandboxTools?: SandboxTools }): SandboxTools {
  return deps.sandboxTools ?? sandboxToolsFromEnv(process.env);
}

export type ProviderConfig = { provider: PaymentProvider | null; reason: string | null };

/**
 * The configured provider, or null with the reason payments are off. `PAYMENT_PROVIDER=sandbox`
 * needs `SANDBOX_PAYMENT_WEBHOOK_SECRET` (32+ characters) and is refused when NODE_ENV is
 * production unless `ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION=true`. No live provider exists yet.
 */
export function paymentProviderFromEnv(env: Record<string, string | undefined>): ProviderConfig {
  const name = env.PAYMENT_PROVIDER?.trim().toLowerCase();
  if (!name) return { provider: null, reason: 'PAYMENT_PROVIDER is not set' };
  if (name !== 'sandbox') return { provider: null, reason: `Payment provider "${name}" is not implemented` };
  if (env.NODE_ENV === 'production' && env.ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION !== 'true') {
    return { provider: null, reason: 'The sandbox provider is disabled in production' };
  }
  const secret = env.SANDBOX_PAYMENT_WEBHOOK_SECRET ?? '';
  if (secret.length < MIN_WEBHOOK_SECRET_LENGTH) return { provider: null, reason: 'SANDBOX_PAYMENT_WEBHOOK_SECRET is missing or shorter than 32 characters' };
  return { provider: new SandboxPaymentProvider(secret), reason: null };
}
