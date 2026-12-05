import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import { ClerkInputRejectedError, type ClerkUserGateway } from './clerk-gateway';
import { snapshotFromClerkUser } from './clerk-user';
import { createMeHandlers, MAX_BODY_BYTES } from './me-handlers';
import { clerkUser } from './testing/fixtures';
import { InMemoryUserStore } from './testing/in-memory-user-store';
import { syncClerkUser } from './user-sync';

const CALLER = 'user_clerk_1';
const OTHER = 'user_clerk_2';

function patch(body: unknown): Request {
  return new Request('https://app.test/api/users/me', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('/api/users/me', () => {
  let store: InMemoryUserStore;
  let clerk: { getUser: ReturnType<typeof vi.fn<ClerkUserGateway['getUser']>>; updateName: ReturnType<typeof vi.fn<ClerkUserGateway['updateName']>> };
  let signedInAs: string | null;
  let handlers: ReturnType<typeof createMeHandlers>;

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store = new InMemoryUserStore();
    clerk = {
      getUser: vi.fn<ClerkUserGateway['getUser']>(async () => null),
      updateName: vi.fn<ClerkUserGateway['updateName']>(async (id, name) => {
        const [firstName = '', ...rest] = name.split(' ');
        return clerkUser({ id, firstName, lastName: rest.join(' ') || null, updatedAt: Date.parse('2026-11-05T00:00:00.000Z') });
      }),
    };
    signedInAs = CALLER;
    handlers = createMeHandlers({
      store,
      clerk,
      requireClerkUserId: async () => {
        if (signedInAs === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return signedInAs;
      },
    });
    store.seed({
      clerkUserId: CALLER,
      name: 'Asha Rao',
      email: 'asha@example.com',
      clerkUpdatedAt: new Date('2026-11-01T00:00:00.000Z'),
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
    });
    store.seed({ clerkUserId: OTHER, name: 'Other Person', email: 'other@example.com' });
  });

  const caller = () => store.all().find((u) => u.clerkUserId === CALLER);
  const other = () => store.all().find((u) => u.clerkUserId === OTHER);

  describe('GET', () => {
    it('returns 401 when not signed in', async () => {
      signedInAs = null;
      const response = await handlers.GET();
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'You must be signed in.' } });
    });

    it("returns only the caller's public profile fields", async () => {
      const response = await handlers.GET();
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const { data } = await response.json();
      expect(data).toEqual({
        id: caller()?.id,
        name: 'Asha Rao',
        email: 'asha@example.com',
        phone: null,
        dateOfBirth: null,
        ageVerified: false,
        role: 'CUSTOMER',
        status: 'PENDING',
        createdAt: '2026-11-01T00:00:00.000Z',
      });
    });

    it('provisions the user from Clerk when the webhook has not arrived yet', async () => {
      signedInAs = 'user_clerk_new';
      clerk.getUser.mockResolvedValueOnce(clerkUser({ id: 'user_clerk_new', email: 'new@example.com' }));
      const response = await handlers.GET();
      expect(response.status).toBe(200);
      expect((await response.json()).data.email).toBe('new@example.com');
      expect(clerk.getUser).toHaveBeenCalledWith('user_clerk_new');
      expect(store.all().filter((u) => u.clerkUserId === 'user_clerk_new')).toHaveLength(1);
    });

    it('returns 404 when the user exists in neither the database nor Clerk', async () => {
      signedInAs = 'user_clerk_ghost';
      const response = await handlers.GET();
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('USER_NOT_FOUND');
      expect(store.all()).toHaveLength(2);
    });

    it('returns 503 when the user is missing and Clerk is unreachable', async () => {
      signedInAs = 'user_clerk_new';
      clerk.getUser.mockRejectedValueOnce(new Error('network down'));
      expect((await handlers.GET()).status).toBe(503);
    });

    it('returns 404 for a deleted account', async () => {
      store.seed({ clerkUserId: 'user_clerk_gone', deletedAt: new Date() });
      signedInAs = 'user_clerk_gone';
      expect((await handlers.GET()).status).toBe(404);
      expect(clerk.getUser).not.toHaveBeenCalled();
    });
  });

  describe('PATCH', () => {
    it('returns 401 when not signed in and changes nothing', async () => {
      signedInAs = null;
      const before = store.all();
      expect((await handlers.PATCH(patch({ name: 'Hacker' }))).status).toBe(401);
      expect(store.all()).toEqual(before);
    });

    it('updates the name in Clerk and the database', async () => {
      const response = await handlers.PATCH(patch({ name: '  Asha   Kumar ' }));
      expect(response.status).toBe(200);
      expect((await response.json()).data.name).toBe('Asha Kumar');
      expect(clerk.updateName).toHaveBeenCalledWith(CALLER, 'Asha Kumar');
      expect(caller()).toMatchObject({ name: 'Asha Kumar', clerkUpdatedAt: new Date('2026-11-05T00:00:00.000Z') });
    });

    it('does not call Clerk when the name is unchanged', async () => {
      expect((await handlers.PATCH(patch({ name: 'Asha Rao' }))).status).toBe(200);
      expect(clerk.updateName).not.toHaveBeenCalled();
    });

    it('returns 503 and leaves the database unchanged when Clerk rejects the name update', async () => {
      clerk.updateName.mockRejectedValueOnce(new Error('clerk down'));
      expect((await handlers.PATCH(patch({ name: 'New Name' }))).status).toBe(503);
      expect(caller()?.name).toBe('Asha Rao');
    });

    it('returns 422 and leaves the database unchanged when Clerk refuses the name itself', async () => {
      clerk.updateName.mockRejectedValueOnce(new ClerkInputRejectedError());
      const response = await handlers.PATCH(patch({ name: 'Refused Name' }));
      expect(response.status).toBe(422);
      expect((await response.json()).error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { fieldErrors: { name: ['This name was not accepted.'] } },
      });
      expect(caller()?.name).toBe('Asha Rao');
    });

    it('stores the name Clerk saved when it differs from the request', async () => {
      // e.g. Clerk keeps the old last name instead of clearing it.
      clerk.updateName.mockResolvedValueOnce(
        clerkUser({ id: CALLER, firstName: 'Asha', lastName: 'Rao Kumar', updatedAt: Date.parse('2026-11-05T00:00:00.000Z') }),
      );
      const response = await handlers.PATCH(patch({ name: 'Asha' }));
      expect(response.status).toBe(200);
      expect((await response.json()).data.name).toBe('Asha Rao Kumar');
      expect(caller()?.name).toBe('Asha Rao Kumar');
    });

    it('keeps a newer Clerk snapshot that a webhook stored while Clerk was being called', async () => {
      clerk.updateName.mockImplementationOnce(async (id) => {
        // A rename made elsewhere lands (via webhook) after ours but before our transaction.
        await syncClerkUser(
          store,
          snapshotFromClerkUser(clerkUser({ id, firstName: 'Newer', lastName: 'Name', updatedAt: Date.parse('2026-11-06T00:00:00.000Z') })),
        );
        return clerkUser({ id, firstName: 'Older', lastName: 'Name', updatedAt: Date.parse('2026-11-05T00:00:00.000Z') });
      });
      const response = await handlers.PATCH(patch({ name: 'Older Name' }));
      expect(response.status).toBe(200);
      expect((await response.json()).data.name).toBe('Newer Name');
      expect(caller()).toMatchObject({ name: 'Newer Name', clerkUpdatedAt: new Date('2026-11-06T00:00:00.000Z') });
    });

    it('sets and clears the date of birth before age verification', async () => {
      const response = await handlers.PATCH(patch({ dateOfBirth: '1995-04-20' }));
      expect(response.status).toBe(200);
      expect((await response.json()).data.dateOfBirth).toBe('1995-04-20');
      expect(caller()?.dateOfBirth).toEqual(new Date('1995-04-20T00:00:00.000Z'));
      expect((await handlers.PATCH(patch({ dateOfBirth: null }))).status).toBe(200);
      expect(caller()?.dateOfBirth).toBeNull();
    });

    it('locks the date of birth after age verification', async () => {
      store.seed({ clerkUserId: 'user_clerk_verified', ageVerifiedAt: new Date(), dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
      signedInAs = 'user_clerk_verified';
      const response = await handlers.PATCH(patch({ dateOfBirth: '1985-01-01' }));
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('DATE_OF_BIRTH_LOCKED');
      expect(store.all().find((u) => u.clerkUserId === 'user_clerk_verified')?.dateOfBirth).toEqual(new Date('1990-01-01T00:00:00.000Z'));
    });

    it.each([
      ['role', { role: 'ADMIN' }],
      ['status', { status: 'ACTIVE' }],
      ['id', { id: 'user_999' }],
      ['clerkUserId', { clerkUserId: OTHER }],
      ['email', { email: 'new@example.com' }],
      ['phone', { phone: '+10000000000' }],
      ['ageVerifiedAt', { ageVerifiedAt: '2026-01-01T00:00:00.000Z' }],
      ['deletedAt', { deletedAt: null }],
      ['monetization', { monetizationStatus: 'ACTIVE' }],
      ['verification', { verificationStatus: 'APPROVED' }],
      ['wallet balance', { purchasedCoins: 1_000_000 }],
      ['protected field next to an allowed one', { name: 'Fine Name', role: 'ADMIN' }],
    ])('rejects attempts to set %s', async (_label, body) => {
      const before = store.all();
      const response = await handlers.PATCH(patch(body));
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe('VALIDATION_FAILED');
      expect(store.all()).toEqual(before);
      expect(clerk.updateName).not.toHaveBeenCalled();
    });

    it("cannot update another user's profile, even when naming them in the body", async () => {
      const otherBefore = other();
      const targeted = await handlers.PATCH(patch({ userId: OTHER, name: 'Pwned' }));
      expect(targeted.status).toBe(422);

      const plain = await handlers.PATCH(patch({ name: 'Only Mine' }));
      expect(plain.status).toBe(200);
      expect(clerk.updateName).toHaveBeenCalledWith(CALLER, 'Only Mine');
      expect(other()).toEqual(otherBefore);
    });

    it.each([
      ['empty object', {}],
      ['blank name', { name: '   ' }],
      ['overlong name', { name: 'x'.repeat(101) }],
      ['non-string name', { name: 42 }],
      ['malformed date', { dateOfBirth: '20-04-1995' }],
      ['impossible date', { dateOfBirth: '1995-02-30' }],
      ['future date', { dateOfBirth: '2999-01-01' }],
      ['under 18', { dateOfBirth: `${new Date().getUTCFullYear() - 10}-01-01` }],
      ['array body', ['name']],
    ])('rejects invalid input: %s', async (_label, body) => {
      expect((await handlers.PATCH(patch(body))).status).toBe(422);
    });

    it('rejects malformed JSON', async () => {
      const response = await handlers.PATCH(patch('{"name": '));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('INVALID_JSON');
    });

    it('rejects oversized bodies', async () => {
      const response = await handlers.PATCH(patch({ name: 'x'.repeat(MAX_BODY_BYTES) }));
      expect(response.status).toBe(413);
    });

    it('rejects an oversized streamed body that declares no content-length', async () => {
      const chunk = new TextEncoder().encode('x'.repeat(1024));
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent++ < 64) controller.enqueue(chunk);
          else controller.close();
        },
      });
      const request = new Request('https://app.test/api/users/me', { method: 'PATCH', body, duplex: 'half' } as RequestInit);
      expect(request.headers.get('content-length')).toBeNull();
      expect((await handlers.PATCH(request)).status).toBe(413);
      expect(sent).toBeLessThan(64);
    });

    it('returns 404 when the user is missing everywhere', async () => {
      signedInAs = 'user_clerk_ghost';
      expect((await handlers.PATCH(patch({ name: 'Ghost' }))).status).toBe(404);
    });
  });
});
