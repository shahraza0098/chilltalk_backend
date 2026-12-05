import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import type { StoredUser } from '@/server/users/user-store';
import { FakeKycStorage } from '@/server/kyc/testing/fake-kyc-storage';
import { FakeMalwareScanner } from '@/server/security/testing/fake-malware-scanner';
import { createHostHandlers, MAX_HOST_BODY_BYTES } from './host-handlers';
import { BIO_MAX_LENGTH, MAX_CATEGORIES, MAX_LANGUAGES } from './host-profile';
import { InMemoryHostStore } from './testing/in-memory-host-store';

const CALLER = 'user_clerk_1';
const OTHER = 'user_clerk_2';

const VALID_BIO = 'I love long conversations about books, travel and food.';
const VALID_APPLICATION = { bio: VALID_BIO, languages: ['en', 'hi-in'], categoryIds: ['cattravel', 'catmusic'] };

function request(method: 'POST' | 'PATCH', body: unknown): Request {
  return new Request('https://app.test/api/hosts', {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const post = (body: unknown) => request('POST', body);
const patch = (body: unknown) => request('PATCH', body);

describe('/api/hosts', () => {
  let users: InMemoryUserStore;
  let hosts: InMemoryHostStore;
  let signedInAs: string | null;
  let handlers: ReturnType<typeof createHostHandlers>;
  let caller: StoredUser;
  let other: StoredUser;

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    users = new InMemoryUserStore();
    hosts = new InMemoryHostStore(users);
    const clerk: ClerkUserGateway = {
      getUser: vi.fn(async () => null),
      updateName: vi.fn(async () => {
        throw new Error('not used');
      }),
    };
    signedInAs = CALLER;
    handlers = createHostHandlers({
      store: users,
      clerk,
      hosts,
      imageStorage: new FakeKycStorage(),
      scanner: new FakeMalwareScanner(),
      requireClerkUserId: async () => {
        if (signedInAs === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return signedInAs;
      },
    });
    caller = users.seed({ clerkUserId: CALLER, name: 'Asha Rao', email: 'asha@example.com', dateOfBirth: new Date('1995-04-20T00:00:00.000Z') });
    other = users.seed({ clerkUserId: OTHER, name: 'Other Person', email: 'other@example.com', dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
    hosts.seedCategory({ id: 'catmusic', name: 'Music', slug: 'music' });
    hosts.seedCategory({ id: 'cattravel', name: 'Travel', slug: 'travel' });
    hosts.seedCategory({ id: 'catretired', name: 'Retired', slug: 'retired', isActive: false });
  });

  const callerProfile = () => hosts.profileOf(caller.id);
  const otherProfile = () => hosts.profileOf(other.id);

  describe('POST /api/hosts/apply', () => {
    it('returns 401 when not signed in and creates nothing', async () => {
      signedInAs = null;
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('UNAUTHENTICATED');
      expect(hosts.profiles()).toHaveLength(0);
    });

    it("creates a pending application linked to the caller's user", async () => {
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const { data } = await response.json();
      expect(data).toEqual({
        applicationStatus: 'PENDING',
        access: { hasApplied: true, isApprovedHost: false, isMonetizationEligible: false },
        review: {
          submittedAt: expect.any(String),
          reviewedAt: null,
          rejectionReason: null,
          resubmissionReason: null,
          canResubmit: false,
          canProceedToNextStage: false,
          nextStep: 'AWAIT_REVIEW',
        },
        profileChanges: null,
        profile: {
          id: callerProfile()?.id,
          displayName: 'Asha Rao',
          bio: VALID_BIO,
          profileImageUrl: null,
          gender: null,
          languages: ['en', 'hi-IN'],
          categories: [
            { id: 'catmusic', name: 'Music', slug: 'music' },
            { id: 'cattravel', name: 'Travel', slug: 'travel' },
          ],
          rating: { average: 0, count: 0 },
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        },
      });
      expect(callerProfile()).toMatchObject({ userId: caller.id, verificationStatus: 'PENDING', isApproved: false });
      expect(hosts.categoryIdsOf(callerProfile()!.id)).toEqual(['catmusic', 'cattravel']);
    });

    it('accepts the optional profile fields and normalizes the bio', async () => {
      const response = await handlers.apply(
        post({
          bio: `  Hello\u0000 there!   I talk about\r\n\r\n\r\n\r\nbooks and   films.​ `,
          languages: ['EN', 'en', 'ta-IN'],
          gender: 'FEMALE',
        }),
      );
      expect(response.status).toBe(201);
      const { profile } = (await response.json()).data;
      expect(profile).toMatchObject({
        bio: 'Hello there! I talk about\n\nbooks and films.',
        languages: ['en', 'ta-IN'],
        profileImageUrl: null,
        gender: 'FEMALE',
        categories: [],
      });
    });

    it('rejects a second application and leaves the first unchanged', async () => {
      expect((await handlers.apply(post(VALID_APPLICATION))).status).toBe(201);
      const first = callerProfile();
      const response = await handlers.apply(post({ ...VALID_APPLICATION, bio: 'A completely different biography text.' }));
      expect(response.status).toBe(409);
      expect((await response.json()).error).toMatchObject({
        code: 'HOST_APPLICATION_EXISTS',
        details: { applicationStatus: 'PENDING' },
      });
      expect(hosts.profiles()).toHaveLength(1);
      expect(callerProfile()).toEqual(first);
    });

    it('creates exactly one profile when two applications race', async () => {
      const responses = await Promise.all([handlers.apply(post(VALID_APPLICATION)), handlers.apply(post(VALID_APPLICATION))]);
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(hosts.profiles()).toHaveLength(1);
    });

    it.each([
      ['UNDER_REVIEW', 'HOST_APPLICATION_EXISTS'],
      ['APPROVED', 'HOST_APPLICATION_EXISTS'],
      ['REJECTED', 'HOST_APPLICATION_REJECTED'],
    ] as const)('does not resubmit an application that is %s', async (status, code) => {
      hosts.seedProfile({ userId: caller.id, bio: 'Original bio text for review.', verificationStatus: status, isApproved: status === 'APPROVED' });
      const before = callerProfile();
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(409);
      expect((await response.json()).error).toMatchObject({ code, details: { applicationStatus: status } });
      expect(callerProfile()).toEqual(before);
    });

    it('submits a profile that exists but was never submitted', async () => {
      const draft = hosts.seedProfile({ userId: caller.id, verificationStatus: 'NOT_SUBMITTED' });
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(201);
      expect((await response.json()).data.applicationStatus).toBe('PENDING');
      expect(hosts.profiles()).toHaveLength(1);
      expect(callerProfile()).toMatchObject({ id: draft.id, verificationStatus: 'PENDING', bio: VALID_BIO, isApproved: false });
    });

    it.each([
      ['verificationStatus', { verificationStatus: 'APPROVED' }],
      ['isApproved', { isApproved: true }],
      ['monetization status', { monetizationStatus: 'ACTIVE' }],
      ['qualification seconds', { completedSeconds: 3600 }],
      ['earnings', { earnings: 100000 }],
      ['pricing', { audioRateCoins: 10, videoRateCoins: 20 }],
      ['commission', { commissionBps: 0 }],
      ['rating', { averageRating: 5, totalRatings: 1000 }],
      ['presence', { isOnline: true }],
      ['account status', { status: 'ACTIVE' }],
      ['role', { role: 'ADMIN' }],
      ['another user', { userId: 'user_2' }],
      ['profile id', { id: 'host_999' }],
      ['display name', { displayName: 'Someone Else' }],
    ])('rejects attempts to set %s', async (_label, extra) => {
      const response = await handlers.apply(post({ ...VALID_APPLICATION, ...extra }));
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe('VALIDATION_FAILED');
      expect(hosts.profiles()).toHaveLength(0);
    });

    it.each([
      ['missing bio', { languages: ['en'] }],
      ['short bio', { bio: 'Too short', languages: ['en'] }],
      ['bio that is only whitespace', { bio: ' '.repeat(40), languages: ['en'] }],
      ['overlong bio', { bio: 'x'.repeat(BIO_MAX_LENGTH + 1), languages: ['en'] }],
      ['missing languages', { bio: VALID_BIO }],
      ['no languages', { bio: VALID_BIO, languages: [] }],
      ['language name instead of code', { bio: VALID_BIO, languages: ['English'] }],
      ['too many languages', { bio: VALID_BIO, languages: Array.from({ length: MAX_LANGUAGES + 1 }, () => 'en') }],
      ['http image', { ...VALID_APPLICATION, profileImage: 'http://images.example.com/a.jpg' }],
      ['javascript image', { ...VALID_APPLICATION, profileImage: 'javascript:alert(1)' }],
      ['image with credentials', { ...VALID_APPLICATION, profileImage: 'https://user:pass@images.example.com/a.jpg' }],
      ['unknown gender', { ...VALID_APPLICATION, gender: 'unicorn' }],
      ['malformed category id', { ...VALID_APPLICATION, categoryIds: ["'; drop table"] }],
      ['too many categories', { ...VALID_APPLICATION, categoryIds: Array.from({ length: MAX_CATEGORIES + 1 }, (_, i) => `cat${i}`) }],
      ['string instead of array', { bio: VALID_BIO, languages: 'en' }],
      ['array body', [VALID_APPLICATION]],
      ['null body', null],
    ])('rejects invalid input: %s', async (_label, body) => {
      const response = await handlers.apply(post(body));
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe('VALIDATION_FAILED');
      expect(hosts.profiles()).toHaveLength(0);
    });

    it.each([
      ['unknown', ['catmusic', 'catghost']],
      ['inactive', ['catretired']],
    ])('rejects %s categories without creating a profile', async (_label, categoryIds) => {
      const response = await handlers.apply(post({ ...VALID_APPLICATION, categoryIds }));
      expect(response.status).toBe(422);
      expect((await response.json()).error.details.fieldErrors).toHaveProperty('categoryIds');
      expect(hosts.profiles()).toHaveLength(0);
    });

    it('requires a date of birth on the account', async () => {
      users.seed({ clerkUserId: 'user_clerk_nodob', name: 'No Dob' });
      signedInAs = 'user_clerk_nodob';
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(422);
      expect((await response.json()).error).toMatchObject({
        code: 'HOST_REQUIREMENTS_NOT_MET',
        details: { unmet: ['DATE_OF_BIRTH_REQUIRED'] },
      });
      expect(hosts.profiles()).toHaveLength(0);
    });

    it.each(['SUSPENDED', 'BLOCKED'] as const)('refuses a %s account', async (status) => {
      users.seed({ clerkUserId: 'user_clerk_restricted', status, dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
      signedInAs = 'user_clerk_restricted';
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('ACCOUNT_RESTRICTED');
      expect(hosts.profiles()).toHaveLength(0);
    });

    it('returns 404 for a deleted account', async () => {
      users.seed({ clerkUserId: 'user_clerk_gone', deletedAt: new Date(), dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
      signedInAs = 'user_clerk_gone';
      expect((await handlers.apply(post(VALID_APPLICATION))).status).toBe(404);
      expect(hosts.profiles()).toHaveLength(0);
    });

    it('rejects malformed JSON and oversized bodies', async () => {
      const malformed = await handlers.apply(post('{"bio": '));
      expect(malformed.status).toBe(400);
      expect((await malformed.json()).error.code).toBe('INVALID_JSON');
      expect((await handlers.apply(post({ ...VALID_APPLICATION, bio: 'x'.repeat(MAX_HOST_BODY_BYTES) }))).status).toBe(413);
    });

    it('returns 500 on a database failure, writes nothing, and succeeds on retry', async () => {
      hosts.failNextTransaction = new Error('connection reset');
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
      });
      expect(hosts.profiles()).toHaveLength(0);
      expect((await handlers.apply(post(VALID_APPLICATION))).status).toBe(201);
    });

    it("maps the database's unique-constraint rejection to 409", async () => {
      hosts.failNextTransaction = Object.assign(new Error('duplicate key'), { sqlState: '23505' });
      const response = await handlers.apply(post(VALID_APPLICATION));
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('HOST_APPLICATION_EXISTS');
    });

    it('never logs personal data', async () => {
      await handlers.apply(post(VALID_APPLICATION));
      hosts.failNextTransaction = new Error(`failed for ${VALID_BIO}`);
      await handlers.apply(post(VALID_APPLICATION));
      const logged = [console.info, console.warn, console.error]
        .flatMap((fn) => vi.mocked(fn).mock.calls.flat())
        .join('\n');
      expect(logged).toContain('Host application submitted');
      expect(logged).not.toContain('books, travel');
      expect(logged).not.toContain('asha');
      expect(logged).not.toContain('Asha');
    });
  });

  describe('GET /api/hosts/me', () => {
    it('returns 401 when not signed in', async () => {
      signedInAs = null;
      expect((await handlers.getMe()).status).toBe(401);
    });

    it('reports NOT_SUBMITTED with no profile before any application', async () => {
      const response = await handlers.getMe();
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({
        applicationStatus: 'NOT_SUBMITTED',
        access: { hasApplied: false, isApprovedHost: false, isMonetizationEligible: false },
        review: {
          submittedAt: null,
          reviewedAt: null,
          rejectionReason: null,
          resubmissionReason: null,
          canResubmit: false,
          canProceedToNextStage: false,
          nextStep: 'APPLY',
        },
        profileChanges: null,
        profile: null,
      });
    });

    it('returns the profile the caller applied with', async () => {
      const applied = (await (await handlers.apply(post(VALID_APPLICATION))).json()).data;
      const response = await handlers.getMe();
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual(applied);
    });

    it("never returns another user's profile", async () => {
      hosts.seedProfile({ userId: other.id, bio: 'Other host biography text.', verificationStatus: 'APPROVED', isApproved: true });
      const mine = (await (await handlers.getMe()).json()).data;
      expect(mine.profile).toBeNull();
      expect(mine.applicationStatus).toBe('NOT_SUBMITTED');

      signedInAs = OTHER;
      const theirs = (await (await handlers.getMe()).json()).data;
      expect(theirs.profile).toMatchObject({ id: otherProfile()?.id, displayName: 'Other Person' });
    });

    it.each([
      ['PENDING', false],
      ['UNDER_REVIEW', false],
      ['REJECTED', false],
      ['APPROVED', true],
    ] as const)('reports a %s application', async (status, approved) => {
      hosts.seedProfile({ userId: caller.id, bio: 'Some bio for this host profile.', verificationStatus: status, isApproved: approved });
      const { data } = await (await handlers.getMe()).json();
      expect(data.applicationStatus).toBe(status);
      expect(data.access).toEqual({ hasApplied: true, isApprovedHost: approved, isMonetizationEligible: false });
    });

    it('does not treat an APPROVED status without the approval flag as an approved host', async () => {
      hosts.seedProfile({ userId: caller.id, verificationStatus: 'APPROVED', isApproved: false });
      expect((await (await handlers.getMe()).json()).data.access.isApprovedHost).toBe(false);
    });

    it('reports monetization only once an approved host is activated', async () => {
      const profile = hosts.seedProfile({ userId: caller.id, verificationStatus: 'APPROVED', isApproved: true });
      hosts.setMonetizationStatus(profile.id, 'PENDING_REVIEW');
      expect((await (await handlers.getMe()).json()).data.access.isMonetizationEligible).toBe(false);
      hosts.setMonetizationStatus(profile.id, 'ACTIVE');
      expect((await (await handlers.getMe()).json()).data.access.isMonetizationEligible).toBe(true);
    });

    it('withdraws host access from a suspended account', async () => {
      users.seed({ clerkUserId: 'user_clerk_suspended', status: 'SUSPENDED' });
      const suspended = users.all().find((u) => u.clerkUserId === 'user_clerk_suspended')!;
      const profile = hosts.seedProfile({ userId: suspended.id, verificationStatus: 'APPROVED', isApproved: true });
      hosts.setMonetizationStatus(profile.id, 'ACTIVE');
      signedInAs = 'user_clerk_suspended';
      const { data } = await (await handlers.getMe()).json();
      expect(data.applicationStatus).toBe('APPROVED');
      expect(data.access).toEqual({ hasApplied: true, isApprovedHost: false, isMonetizationEligible: false });
    });

    it('returns 500 on a database failure', async () => {
      hosts.failNextTransaction = new Error('connection reset');
      const response = await handlers.getMe();
      expect(response.status).toBe(500);
      expect((await response.json()).error.code).toBe('INTERNAL_ERROR');
    });
  });

  describe('PATCH /api/hosts/me', () => {
    beforeEach(async () => {
      expect((await handlers.apply(post(VALID_APPLICATION))).status).toBe(201);
    });

    it('returns 401 when not signed in and changes nothing', async () => {
      signedInAs = null;
      const before = callerProfile();
      expect((await handlers.patchMe(patch({ bio: 'A new biography for my profile.' }))).status).toBe(401);
      expect(callerProfile()).toEqual(before);
    });

    it('returns 404 when the caller has not applied', async () => {
      signedInAs = OTHER;
      const response = await handlers.patchMe(patch({ bio: 'A new biography for my profile.' }));
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('HOST_PROFILE_NOT_FOUND');
      expect(otherProfile()).toBeUndefined();
    });

    /** Stands in for a confirmed upload: a verified image record owned by `hostId`. */
    const storedImage = (hostId: string) =>
      hosts.transaction((tx) =>
        tx.insertProfileImage({ hostId, storageKey: `${hostId}/0b8f5e2a-1c3d-4e5f-9a7b-1234567890ab.jpg`, mimeType: 'image/jpeg', sizeBytes: 5000, sha256: 'a'.repeat(64), scanEngine: 'ClamAV' }),
      );

    it('updates the editable fields', async () => {
      const image = await storedImage(callerProfile()!.id);
      const response = await handlers.patchMe(
        patch({
          bio: 'Updated bio: I now mostly talk about music.',
          languages: ['ta'],
          profileImageId: image.id,
          gender: 'PREFER_NOT_TO_SAY',
          categoryIds: ['catmusic'],
        }),
      );
      expect(response.status).toBe(200);
      const { data } = await response.json();
      expect(data.applicationStatus).toBe('PENDING');
      expect(data.profile).toMatchObject({
        bio: 'Updated bio: I now mostly talk about music.',
        languages: ['ta'],
        profileImageUrl: expect.stringContaining(image.storageKey),
        gender: 'PREFER_NOT_TO_SAY',
        categories: [{ id: 'catmusic', name: 'Music', slug: 'music' }],
      });
      expect(callerProfile()).toMatchObject({
        bio: 'Updated bio: I now mostly talk about music.',
        languages: ['ta'],
        profileImage: image.storageKey,
        verificationStatus: 'PENDING',
      });
      expect(hosts.categoryIdsOf(callerProfile()!.id)).toEqual(['catmusic']);
    });

    it('clears optional fields', async () => {
      const image = await storedImage(callerProfile()!.id);
      await handlers.patchMe(patch({ profileImageId: image.id, gender: 'MALE' }));
      const response = await handlers.patchMe(patch({ profileImageId: null, gender: null, categoryIds: [] }));
      expect(response.status).toBe(200);
      expect((await response.json()).data.profile).toMatchObject({ profileImageUrl: null, gender: null, categories: [] });
      expect(callerProfile()?.profileImage).toBeNull();
      expect(hosts.categoryIdsOf(callerProfile()!.id)).toEqual([]);
    });

    it('updates only the fields sent', async () => {
      const before = callerProfile()!;
      await handlers.patchMe(patch({ languages: ['en', 'fr'] }));
      expect(callerProfile()).toMatchObject({ bio: before.bio, languages: ['en', 'fr'] });
      expect(hosts.categoryIdsOf(before.id)).toEqual(['catmusic', 'cattravel']);
    });

    it.each([
      ['verificationStatus', { verificationStatus: 'APPROVED' }],
      ['isApproved', { isApproved: true }],
      ['monetization status', { monetizationStatus: 'ACTIVE' }],
      ['qualification seconds', { completedSeconds: 3600, requiredSeconds: 0 }],
      ['earnings', { netAmountPaise: 100000 }],
      ['pricing approval', { audioRateCoins: 10, isActive: true }],
      ['rating', { averageRating: 5 }],
      ['presence', { isOnline: true, lastHeartbeatAt: '2026-11-21T00:00:00.000Z' }],
      ['owner', { userId: 'user_2' }],
      ['profile id', { id: 'host_999' }],
      ['protected field next to an allowed one', { bio: 'A perfectly fine new biography.', isApproved: true }],
    ])('rejects attempts to set %s', async (_label, body) => {
      const before = callerProfile();
      const response = await handlers.patchMe(patch(body));
      expect(response.status).toBe(422);
      expect((await response.json()).error.code).toBe('VALIDATION_FAILED');
      expect(callerProfile()).toEqual(before);
    });

    it("cannot reach another user's host profile, even when naming it", async () => {
      signedInAs = OTHER;
      await handlers.apply(post({ ...VALID_APPLICATION, bio: 'The other host has their own biography.' }));
      const theirs = otherProfile();
      signedInAs = CALLER;

      for (const body of [{ hostId: theirs?.id, bio: 'Pwned biography text here.' }, { userId: other.id, bio: 'Pwned biography text here.' }]) {
        expect((await handlers.patchMe(patch(body))).status).toBe(422);
      }
      const plain = await handlers.patchMe(patch({ bio: 'Only my own biography changes.' }));
      expect(plain.status).toBe(200);
      expect((await plain.json()).data.profile.id).toBe(callerProfile()?.id);
      expect(otherProfile()).toEqual(theirs);
    });

    it.each(['PENDING', 'REJECTED'] as const)('lets a %s applicant edit without changing the review outcome', async (status) => {
      signedInAs = OTHER;
      hosts.seedProfile({ userId: other.id, bio: 'Original bio text for review.', verificationStatus: status });
      const response = await handlers.patchMe(patch({ bio: 'Edited bio text after applying.' }));
      expect(response.status).toBe(200);
      expect((await response.json()).data.applicationStatus).toBe(status);
      expect(otherProfile()).toMatchObject({ verificationStatus: status, isApproved: false, bio: 'Edited bio text after applying.' });
    });

    it.each([
      ['empty object', {}],
      ['short bio', { bio: 'short' }],
      ['null bio', { bio: null }],
      ['no languages', { languages: [] }],
      ['bad image', { profileImage: 'ftp://images.example.com/a.jpg' }],
    ])('rejects invalid input: %s', async (_label, body) => {
      const before = callerProfile();
      expect((await handlers.patchMe(patch(body))).status).toBe(422);
      expect(callerProfile()).toEqual(before);
    });

    it('applies nothing when part of the update is invalid', async () => {
      const before = callerProfile();
      const response = await handlers.patchMe(patch({ bio: 'A brand new biography text here.', categoryIds: ['catghost'] }));
      expect(response.status).toBe(422);
      expect(callerProfile()).toEqual(before);
      expect(hosts.categoryIdsOf(before!.id)).toEqual(['catmusic', 'cattravel']);
    });

    it('refuses edits from a restricted account', async () => {
      users.seed({ clerkUserId: 'user_clerk_blocked', status: 'BLOCKED' });
      const blocked = users.all().find((u) => u.clerkUserId === 'user_clerk_blocked')!;
      hosts.seedProfile({ userId: blocked.id, bio: 'Blocked host biography text.', verificationStatus: 'APPROVED', isApproved: true });
      signedInAs = 'user_clerk_blocked';
      const response = await handlers.patchMe(patch({ bio: 'Trying to edit while blocked.' }));
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('ACCOUNT_RESTRICTED');
    });

    it('returns 500 on a database failure and changes nothing', async () => {
      const before = callerProfile();
      hosts.failNextTransaction = new Error('connection reset');
      expect((await handlers.patchMe(patch({ bio: 'A brand new biography text here.' }))).status).toBe(500);
      expect(callerProfile()).toEqual(before);
    });
  });
});
