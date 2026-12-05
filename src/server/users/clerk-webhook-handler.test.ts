import { createHmac, randomBytes } from 'node:crypto';
import { verifyWebhook } from '@clerk/nextjs/webhooks';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkWebhookHandler } from './clerk-webhook-handler';
import { clerkUser } from './testing/fixtures';
import { InMemoryUserStore } from './testing/in-memory-user-store';
import { DELETED_USER_NAME } from './user-sync';

const SIGNING_KEY = randomBytes(24);
const SIGNING_SECRET = `whsec_${SIGNING_KEY.toString('base64')}`;
const OTHER_SECRET = `whsec_${randomBytes(24).toString('base64')}`;

/** Signs a payload the way Clerk (Svix / Standard Webhooks) does. */
function signedRequest(
  payload: unknown,
  { id = `msg_${randomBytes(6).toString('hex')}`, timestamp = Math.floor(Date.now() / 1000), secret = SIGNING_SECRET } = {},
): NextRequest {
  const body = JSON.stringify(payload);
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return new NextRequest('https://app.test/api/webhooks/clerk', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': String(timestamp),
      'svix-signature': `v1,${signature}`,
    },
    body,
  });
}

function event(type: string, data: unknown) {
  return { type, object: 'event', data, timestamp: Date.now(), instance_id: 'ins_test', event_attributes: {} };
}

describe('POST /api/webhooks/clerk', () => {
  let store: InMemoryUserStore;
  let handler: ReturnType<typeof createClerkWebhookHandler>;

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store = new InMemoryUserStore();
    handler = createClerkWebhookHandler({
      store,
      verify: (request) => verifyWebhook(request, { signingSecret: SIGNING_SECRET }),
      isConfigured: () => true,
    });
  });

  describe('signature verification', () => {
    it('accepts a correctly signed user.created event and creates the user', async () => {
      const response = await handler(signedRequest(event('user.created', clerkUser())));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { received: true } });
      expect(store.all()).toEqual([expect.objectContaining({ clerkUserId: 'user_clerk_1', email: 'asha@example.com' })]);
    });

    it('rejects a request signed with a different secret', async () => {
      const response = await handler(signedRequest(event('user.created', clerkUser()), { secret: OTHER_SECRET }));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_WEBHOOK');
      expect(store.all()).toHaveLength(0);
    });

    it('rejects a body that was modified after signing', async () => {
      const original = signedRequest(event('user.created', clerkUser()));
      const tampered = new NextRequest(original.url, {
        method: 'POST',
        headers: original.headers,
        body: JSON.stringify(event('user.created', clerkUser({ email: 'attacker@example.com' }))),
      });
      expect((await handler(tampered)).status).toBe(400);
      expect(store.all()).toHaveLength(0);
    });

    it('rejects requests without Svix headers', async () => {
      const request = new NextRequest('https://app.test/api/webhooks/clerk', {
        method: 'POST',
        body: JSON.stringify(event('user.created', clerkUser())),
      });
      expect((await handler(request)).status).toBe(400);
      expect(store.all()).toHaveLength(0);
    });

    it('rejects replayed deliveries outside the timestamp tolerance', async () => {
      const oneHourAgo = Math.floor(Date.now() / 1000) - 3600;
      expect((await handler(signedRequest(event('user.created', clerkUser()), { timestamp: oneHourAgo }))).status).toBe(400);
      expect(store.all()).toHaveLength(0);
    });

    it('fails closed with 500 when the signing secret is not configured', async () => {
      const unconfigured = createClerkWebhookHandler({ store, verify: vi.fn(), isConfigured: () => false });
      const response = await unconfigured(signedRequest(event('user.created', clerkUser())));
      expect(response.status).toBe(500);
      expect((await response.json()).error.code).toBe('SERVICE_MISCONFIGURED');
      expect(store.all()).toHaveLength(0);
    });
  });

  describe('processing', () => {
    it('does not create a duplicate user when Clerk redelivers the same event', async () => {
      const payload = event('user.created', clerkUser());
      expect((await handler(signedRequest(payload, { id: 'msg_same' }))).status).toBe(200);
      expect((await handler(signedRequest(payload, { id: 'msg_same' }))).status).toBe(200);
      expect(store.all()).toHaveLength(1);
    });

    it('applies user.updated', async () => {
      await handler(signedRequest(event('user.created', clerkUser())));
      const updated = clerkUser({ firstName: 'Asha', lastName: 'Kumar', updatedAt: Date.parse('2026-11-02T00:00:00.000Z') });
      expect((await handler(signedRequest(event('user.updated', updated)))).status).toBe(200);
      expect(store.all()[0]?.name).toBe('Asha Kumar');
    });

    it('anonymizes the user on user.deleted', async () => {
      await handler(signedRequest(event('user.created', clerkUser())));
      const deleted = event('user.deleted', { object: 'user', id: 'user_clerk_1', deleted: true });
      expect((await handler(signedRequest(deleted))).status).toBe(200);
      expect(store.all()[0]).toMatchObject({ name: DELETED_USER_NAME, email: null, status: 'BLOCKED' });
      expect(store.all()[0]?.deletedAt).toBeInstanceOf(Date);
    });

    it('acknowledges events it does not handle without touching users', async () => {
      const response = await handler(signedRequest(event('session.created', { id: 'sess_1' })));
      expect(response.status).toBe(200);
      expect(store.all()).toHaveLength(0);
    });

    it('returns 500 on a database failure so Clerk retries, then succeeds on retry', async () => {
      const payload = event('user.created', clerkUser());
      store.failNextTransaction = new Error('connection reset');
      expect((await handler(signedRequest(payload, { id: 'msg_retry' }))).status).toBe(500);
      expect(store.all()).toHaveLength(0);
      expect((await handler(signedRequest(payload, { id: 'msg_retry' }))).status).toBe(200);
      expect(store.all()).toHaveLength(1);
    });

    it('never logs personal data', async () => {
      await handler(signedRequest(event('user.created', clerkUser({ phone: '+919876543210' }))));
      const logged = [console.info, console.warn, console.error]
        .flatMap((fn) => vi.mocked(fn).mock.calls.flat())
        .join('\n');
      expect(logged).not.toContain('asha@example.com');
      expect(logged).not.toContain('+919876543210');
      expect(logged).not.toContain('Asha');
      expect(logged).not.toContain(SIGNING_SECRET);
    });
  });
});
