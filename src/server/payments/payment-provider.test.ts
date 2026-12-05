import { describe, expect, it } from 'vitest';
import { paymentProviderFromEnv, SANDBOX_SIGNATURE_HEADER, SandboxPaymentProvider, WEBHOOK_TOLERANCE_SECONDS } from './payment-provider';

const SECRET = 'test-sandbox-webhook-secret-0123456789abcdef';
const AT = new Date('2026-11-23T10:00:00.000Z');
const event = { kind: 'payment.captured', eventId: 'evt_1', providerOrderId: 'sbx_order_1', providerPaymentId: 'pay_1', amountPaise: 9900, currency: 'INR' };

describe('sandbox provider signatures', () => {
  const provider = new SandboxPaymentProvider(SECRET);

  it('accepts a correctly signed, fresh event and parses amounts as integers', () => {
    const { body, headers } = provider.sign(event, AT);
    const result = provider.verifyWebhook(body, headers, AT);
    expect(result).toEqual({
      ok: true,
      event: { kind: 'payment.captured', eventId: 'evt_1', providerOrderId: 'sbx_order_1', providerPaymentId: 'pay_1', amountPaise: BigInt(9900), currency: 'INR', occurredAt: AT, failureCode: null },
    });
  });

  it('refuses a missing, wrong or forged signature', () => {
    const { body, headers } = provider.sign(event, AT);
    expect(provider.verifyWebhook(body, new Headers(), AT)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    const forged = new SandboxPaymentProvider('another-secret-that-is-long-enough-000000').sign(event, AT);
    expect(provider.verifyWebhook(forged.body, forged.headers, AT)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    const garbage = new Headers({ [SANDBOX_SIGNATURE_HEADER]: 't=abc,v1=zz' });
    expect(provider.verifyWebhook(body, garbage, AT)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    expect(provider.verifyWebhook(body, headers, AT).ok).toBe(true);
  });

  it('refuses a body changed after signing (e.g. a raised amount)', () => {
    const { body, headers } = provider.sign(event, AT);
    expect(provider.verifyWebhook(body.replace('9900', '99000'), headers, AT)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it('refuses replays outside the freshness window', () => {
    const { body, headers } = provider.sign(event, AT);
    expect(provider.verifyWebhook(body, headers, new Date(AT.getTime() + (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000))).toEqual({ ok: false, reason: 'STALE' });
    expect(provider.verifyWebhook(body, headers, new Date(AT.getTime() - (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000))).toEqual({ ok: false, reason: 'STALE' });
  });

  it('refuses signed but malformed events', () => {
    for (const bad of [
      { ...event, amountPaise: 99.5 },
      { ...event, amountPaise: -1 },
      { ...event, amountPaise: '9900' },
      { ...event, kind: 'payment.magic' },
      { ...event, eventId: 'bad id' },
      { kind: 'refund.processed', eventId: 'e', providerRefundId: 'r', amountPaise: 1, currency: 'INR' },
    ]) {
      const signed = provider.sign(bad, AT);
      expect(provider.verifyWebhook(signed.body, signed.headers, AT)).toEqual({ ok: false, reason: 'MALFORMED' });
    }
  });
});

describe('provider configuration', () => {
  it('is off unless configured, and never pretends a live provider exists', () => {
    expect(paymentProviderFromEnv({}).provider).toBeNull();
    expect(paymentProviderFromEnv({ PAYMENT_PROVIDER: 'razorpay' })).toEqual({ provider: null, reason: 'Payment provider "razorpay" is not implemented' });
    expect(paymentProviderFromEnv({ PAYMENT_PROVIDER: 'sandbox', SANDBOX_PAYMENT_WEBHOOK_SECRET: 'short' }).provider).toBeNull();
    const sandbox = paymentProviderFromEnv({ PAYMENT_PROVIDER: 'sandbox', SANDBOX_PAYMENT_WEBHOOK_SECRET: SECRET }).provider;
    expect(sandbox?.name).toBe('sandbox');
    expect(sandbox?.live).toBe(false);
  });

  it('refuses the sandbox in production unless explicitly allowed', () => {
    const env = { PAYMENT_PROVIDER: 'sandbox', SANDBOX_PAYMENT_WEBHOOK_SECRET: SECRET, NODE_ENV: 'production' };
    expect(paymentProviderFromEnv(env).provider).toBeNull();
    expect(paymentProviderFromEnv({ ...env, ALLOW_SANDBOX_PAYMENTS_IN_PRODUCTION: 'true' }).provider?.live).toBe(false);
  });
});
