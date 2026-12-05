import { beforeEach, describe, expect, it } from 'vitest';
import { createHostHandlers } from '@/server/hosts/host-handlers';
import { FakeKycStorage } from '@/server/kyc/testing/fake-kyc-storage';
import { FakeMalwareScanner } from '@/server/security/testing/fake-malware-scanner';
import { isInGoodStanding } from '@/server/hosts/host-access';
import { isPublished } from '@/server/hosts/host-profile';
import { ADMIN, createKycHarness, HOST, json, params, PLAIN_USER, type KycHarness } from '@/server/kyc/testing/kyc-harness';
import { createHostReviewHandlers, createProfileModerationHandlers } from './host-review-handlers';
import { InMemoryHostReviewStore } from './testing/in-memory-host-review-store';

const PUBLISHED_BIO = 'I host relaxed conversations about books and films.';
const NEW_BIO = 'Now I mostly talk about classical music and travel.';
const REASON = 'The new bio contains contact details, which are not allowed.';

describe('host profile moderation and decision reversal', () => {
  let h: KycHarness;
  let reviews: InMemoryHostReviewStore;
  let moderation: ReturnType<typeof createProfileModerationHandlers>;
  let review: ReturnType<typeof createHostReviewHandlers>;
  let hostApi: ReturnType<typeof createHostHandlers>;
  let hostId: string;

  beforeEach(async () => {
    h = createKycHarness();
    reviews = new InMemoryHostReviewStore(h.users, h.hosts, h.kyc, h.adminAudit);
    const deps = { store: h.users, audit: h.adminAudit, requireSession: h.deps.requireSession, reviews, imageStorage: new FakeKycStorage(), now: () => h.state.now };
    moderation = createProfileModerationHandlers(deps);
    review = createHostReviewHandlers(deps);
    hostApi = createHostHandlers({
      store: h.users,
      clerk: h.deps.clerk,
      hosts: h.hosts,
      imageStorage: new FakeKycStorage(),
      scanner: new FakeMalwareScanner(),
      requireClerkUserId: h.deps.requireClerkUserId,
    });
    hostId = h.hostA.hostId;
    h.hosts.seedCategory({ id: 'catmusic', name: 'Music', slug: 'music' });
    h.hosts.seedCategory({ id: 'catbooks', name: 'Books', slug: 'books' });
    // Host A is an approved, published host.
    h.hosts.patchProfile(hostId, { verificationStatus: 'APPROVED', isApproved: true, bio: PUBLISHED_BIO, languages: ['en'], applicationVersion: 2 });
    await h.hosts.transaction((tx) => tx.replaceCategories(hostId, ['catbooks']));
    h.as(HOST);
  });

  const profile = () => h.hosts.profiles().find((p) => p.id === hostId)!;
  const open = () => h.hosts.revisions().filter((r) => r.hostId === hostId && r.supersededAt === null);
  const patch = (body: unknown) => hostApi.patchMe(json('PATCH', body));
  const me = async () => (await h.body(await hostApi.getMe())).data;
  /** What public surfaces read (see discovery-rules): the published columns of an approved host in good standing. */
  const publicView = async () => {
    const owner = h.users.all().find((u) => u.id === h.hostA.user.id)!;
    const published = profile();
    if (!isPublished(published) || !isInGoodStanding(owner)) return null;
    const categories = await h.hosts.transaction((tx) => tx.listCategories(hostId));
    return { hostId, displayName: owner.name, bio: published.bio, profileImageKey: published.profileImage, categories };
  };
  const asAdmin = () => h.as(ADMIN);
  const at = (id: string) => params('revisionId', id);

  describe('host edits after approval', () => {
    it('become a pending revision; the published profile and public view are unchanged', async () => {
      const image = await h.hosts.transaction((tx) =>
        tx.insertProfileImage({ hostId, storageKey: `${hostId}/0b8f5e2a-1c3d-4e5f-9a7b-1234567890ab.jpg`, mimeType: 'image/jpeg', sizeBytes: 5000, sha256: 'a'.repeat(64), scanEngine: 'ClamAV' }),
      );
      const response = await patch({ bio: NEW_BIO, profileImageId: image.id });
      expect(response.status).toBe(200);
      const { data } = await h.body(response);
      expect(data.profile).toMatchObject({ bio: PUBLISHED_BIO, profileImageUrl: null });
      expect(data.profileChanges).toMatchObject({
        status: 'PENDING',
        changedFields: ['bio', 'profileImage'],
        rejectionReason: null,
        proposed: { bio: NEW_BIO, profileImageUrl: expect.stringContaining(image.storageKey), languages: ['en'], categories: [{ id: 'catbooks', name: 'Books', slug: 'books' }] },
      });
      expect(profile()).toMatchObject({ bio: PUBLISHED_BIO, profileImage: null });
      expect(await publicView()).toMatchObject({ bio: PUBLISHED_BIO, profileImageKey: null });
      expect(profile()).toMatchObject({ verificationStatus: 'APPROVED', isApproved: true, applicationVersion: 2 });
    });

    it('accumulate into one pending revision', async () => {
      await patch({ bio: NEW_BIO });
      await patch({ languages: ['en', 'ta'], categoryIds: ['catmusic'] });
      expect(open()).toHaveLength(1);
      expect((await me()).profileChanges).toMatchObject({
        changedFields: ['bio', 'languages', 'categoryIds'],
        proposed: { bio: NEW_BIO, languages: ['en', 'ta'], categories: [{ id: 'catmusic', name: 'Music', slug: 'music' }] },
      });
    });

    it('that return to the published content withdraw the proposal', async () => {
      await patch({ bio: NEW_BIO });
      await patch({ bio: PUBLISHED_BIO });
      expect(open()).toEqual([]);
      expect((await me()).profileChanges).toBeNull();
    });

    it('can be withdrawn; withdrawing nothing is a 404', async () => {
      await patch({ bio: NEW_BIO });
      expect((await hostApi.withdrawChanges()).status).toBe(200);
      expect((await me()).profileChanges).toBeNull();
      expect((await h.body(await hostApi.withdrawChanges())).error?.code).toBe('HOST_PROFILE_CHANGE_NOT_FOUND');
    });

    it('still reject protected fields and invalid content', async () => {
      for (const body of [{ verificationStatus: 'APPROVED' }, { bio: 'short' }, { profileImage: 'http://insecure.example.com/a.jpg' }]) {
        expect((await patch(body)).status).toBe(422);
      }
      expect(open()).toEqual([]);
    });

    it('before approval apply directly, since nothing is public yet', async () => {
      h.hosts.patchProfile(hostId, { verificationStatus: 'PENDING', isApproved: false });
      await patch({ bio: NEW_BIO });
      expect(profile().bio).toBe(NEW_BIO);
      expect(open()).toEqual([]);
      expect(await publicView()).toBeNull();
    });
  });

  describe('admin moderation', () => {
    let revisionId: string;

    beforeEach(async () => {
      await patch({ bio: NEW_BIO, categoryIds: ['catmusic'] });
      revisionId = open()[0]!.id;
      asAdmin();
    });

    it('lists pending changes and shows them next to the published content', async () => {
      const list = (await h.body(await moderation.list(json('GET')))).data;
      expect(list).toMatchObject({ total: 1, items: [{ id: revisionId, hostId, displayName: 'Asha Rao', status: 'PENDING', changedFields: ['bio', 'categoryIds'] }] });
      const detail = (await h.body(await moderation.getOne(json('GET'), at(revisionId)))).data;
      expect(detail).toMatchObject({
        host: { hostId, published: true, applicationStatus: 'APPROVED' },
        published: { bio: PUBLISHED_BIO, categories: [{ id: 'catbooks' }] },
        proposed: { bio: NEW_BIO, categories: [{ id: 'catmusic' }], unavailableCategoryIds: [] },
        canDecide: true,
      });
    });

    it('publishes an approved change without touching the application approval', async () => {
      const response = await moderation.approve(json('POST', {}), at(revisionId));
      expect(response.status).toBe(200);
      expect((await h.body(response)).data).toMatchObject({ status: 'APPROVED', reviewedBy: h.adminUser.id });
      expect(profile()).toMatchObject({ bio: NEW_BIO, verificationStatus: 'APPROVED', isApproved: true, applicationVersion: 3 });
      expect(await publicView()).toMatchObject({ bio: NEW_BIO, categories: [{ id: 'catmusic', name: 'Music', slug: 'music' }] });
      expect(h.adminAudit.entries.at(-1)).toMatchObject({
        action: 'HOST_PROFILE_CHANGES_APPROVED',
        actorId: h.adminUser.id,
        entityType: 'HostProfile',
        entityId: hostId,
        newValues: expect.objectContaining({ revisionId, revisionStatus: 'APPROVED', changedFields: 'bio,categoryIds' }),
      });
      h.as(HOST);
      expect(await me()).toMatchObject({ profile: { bio: NEW_BIO }, profileChanges: null, applicationStatus: 'APPROVED' });
    });

    it('keeps the published content when a change is rejected, and tells the host why', async () => {
      const response = await moderation.reject(json('POST', { reason: REASON }), at(revisionId));
      expect(response.status).toBe(200);
      expect(profile().bio).toBe(PUBLISHED_BIO);
      expect(h.adminAudit.entries.at(-1)).toMatchObject({ action: 'HOST_PROFILE_CHANGES_REJECTED', newValues: expect.objectContaining({ reason: REASON }) });
      h.as(HOST);
      expect((await me()).profileChanges).toMatchObject({ status: 'REJECTED', rejectionReason: REASON });
      expect(JSON.stringify(await me())).not.toContain(h.adminUser.id);
      // A new proposal replaces the rejection notice.
      await patch({ bio: 'A clean new biography without any contact details.' });
      expect((await me()).profileChanges).toMatchObject({ status: 'PENDING', rejectionReason: null });
    });

    it('requires a meaningful rejection reason', async () => {
      for (const body of [{}, { reason: 'no' }, { reason: '!!!!!!!!!!!!' }]) {
        expect((await moderation.reject(json('POST', body), at(revisionId))).status).toBe(422);
      }
      expect(open()[0]?.status).toBe('PENDING');
    });

    it('refuses duplicate decisions and decisions on replaced changes', async () => {
      expect((await moderation.approve(json('POST', {}), at(revisionId))).status).toBe(200);
      const again = await moderation.reject(json('POST', { reason: REASON }), at(revisionId));
      expect((await h.body(again)).error).toMatchObject({ code: 'HOST_PROFILE_CHANGE_CONFLICT', details: { status: 'APPROVED' } });

      h.as(HOST);
      await patch({ bio: 'First proposal after the approval above.' });
      const replaced = open().find((r) => r.status === 'PENDING')!.id;
      await patch({ bio: 'Second proposal that replaces the first one.' });
      asAdmin();
      const stale = await moderation.approve(json('POST', {}), at(replaced));
      expect((await h.body(stale)).error).toMatchObject({ code: 'HOST_PROFILE_CHANGE_CONFLICT', details: { superseded: true } });
      expect(profile().bio).toBe(NEW_BIO);
    });

    it('lets exactly one of two concurrent decisions win', async () => {
      h.users.seed({ clerkUserId: 'user_clerk_admin2', name: 'Admin Two', role: 'ADMIN', status: 'ACTIVE' });
      const first = moderation.approve(json('POST', {}), at(revisionId));
      h.as('user_clerk_admin2');
      const second = moderation.reject(json('POST', { reason: REASON }), at(revisionId));
      expect((await Promise.all([first, second])).map((r) => r.status).sort()).toEqual([200, 409]);
      expect(h.adminAudit.entries.filter((e) => e.action.startsWith('HOST_PROFILE_CHANGES'))).toHaveLength(1);
    });

    it('will not publish for a host who is no longer approved, or with a retired category', async () => {
      h.hosts.patchProfile(hostId, { verificationStatus: 'UNDER_REVIEW', isApproved: false });
      expect((await h.body(await moderation.approve(json('POST', {}), at(revisionId)))).error?.details).toMatchObject({ reason: 'HOST_NOT_APPROVED' });
      h.hosts.patchProfile(hostId, { verificationStatus: 'APPROVED', isApproved: true });
      h.hosts.seedCategory({ id: 'catmusic', name: 'Music', slug: 'music', isActive: false });
      const response = await moderation.approve(json('POST', {}), at(revisionId));
      expect((await h.body(response)).error?.details).toMatchObject({ reason: 'CATEGORY_UNAVAILABLE', unavailableCategoryIds: ['catmusic'] });
      expect(profile().bio).toBe(PUBLISHED_BIO);
    });

    it('forbids moderating your own profile', async () => {
      h.users.patch(h.hostA.user.id, { role: 'ADMIN', status: 'ACTIVE' });
      h.as(HOST);
      expect((await h.body(await moderation.approve(json('POST', {}), at(revisionId)))).error?.code).toBe('HOST_SELF_REVIEW_FORBIDDEN');
    });

    it('refuses non-admins before reading input, and unauthenticated callers', async () => {
      for (const caller of [HOST, PLAIN_USER]) {
        h.as(caller);
        for (const response of [
          await moderation.list(json('GET')),
          await moderation.getOne(json('GET'), at(revisionId)),
          await moderation.approve(json('POST', '{not json'), at(revisionId)),
          await moderation.reject(json('POST', { reason: REASON }), at(revisionId)),
        ]) {
          expect((await h.body(response)).error?.code).toBe('ADMIN_REQUIRED');
        }
      }
      h.as(null);
      expect((await moderation.list(json('GET'))).status).toBe(401);
      expect(profile().bio).toBe(PUBLISHED_BIO);
    });

    it('re-checks admin rights inside the moderation transaction', async () => {
      const original = reviews.transaction.bind(reviews);
      reviews.transaction = ((fn) => {
        h.users.patch(h.adminUser.id, { role: 'CUSTOMER' });
        return original(fn);
      }) as typeof reviews.transaction;
      expect((await h.body(await moderation.approve(json('POST', {}), at(revisionId)))).error?.code).toBe('ADMIN_REQUIRED');
      expect(profile().bio).toBe(PUBLISHED_BIO);
    });

    it('changes nothing when the transaction fails', async () => {
      reviews.failNextTransaction = new Error('connection reset');
      expect((await moderation.approve(json('POST', {}), at(revisionId))).status).toBe(500);
      expect(profile().bio).toBe(PUBLISHED_BIO);
      expect(open()[0]?.status).toBe('PENDING');
    });
  });

  describe('public profile', () => {
    it('exists only for approved hosts in good standing', async () => {
      expect(await publicView()).toMatchObject({ hostId, displayName: 'Asha Rao', bio: PUBLISHED_BIO, categories: [{ id: 'catbooks' }] });
      h.users.patch(h.hostA.user.id, { status: 'SUSPENDED' });
      expect(await publicView()).toBeNull();
      h.users.patch(h.hostA.user.id, { status: 'PENDING' });
      h.hosts.patchProfile(hostId, { isApproved: false });
      expect(await publicView()).toBeNull();
    });
  });

  describe('reversing an application decision (reopen)', () => {
    const reopen = (body: unknown = { expectedVersion: profile().applicationVersion, reason: 'Complaints received; re-checking this host.' }) =>
      review.reopen(json('POST', body), params('hostId', hostId));

    it('revokes an approval: the host is no longer public and pending changes lapse', async () => {
      await patch({ bio: NEW_BIO });
      asAdmin();
      const response = await reopen();
      expect(response.status).toBe(200);
      expect((await h.body(response)).data).toMatchObject({ status: 'UNDER_REVIEW', isApproved: false, version: 3 });
      expect(await publicView()).toBeNull();
      expect(open()).toEqual([]);
      expect(h.adminAudit.entries.at(-1)).toMatchObject({
        action: 'HOST_APPLICATION_REOPENED',
        actorId: h.adminUser.id,
        oldValues: { status: 'APPROVED', isApproved: true, version: 2 },
        newValues: expect.objectContaining({ status: 'UNDER_REVIEW', isApproved: false }),
      });
      h.as(HOST);
      expect(await me()).toMatchObject({
        applicationStatus: 'UNDER_REVIEW',
        access: { isApprovedHost: false, isMonetizationEligible: false },
        review: { nextStep: 'AWAIT_REVIEW', canProceedToNextStage: false },
        profileChanges: null,
      });
    });

    it('lets a rejection be reversed and the application approved', async () => {
      h.hosts.patchProfile(hostId, { verificationStatus: 'PENDING', isApproved: false });
      asAdmin();
      expect((await review.reject(json('POST', { expectedVersion: 2, reason: REASON }), params('hostId', hostId))).status).toBe(200);
      expect((await reopen({ expectedVersion: 3, reason: 'Rejected in error; reviewing again.' })).status).toBe(200);
      // Approval still needs approved KYC.
      h.as(HOST);
      await h.submitComplete();
      asAdmin();
      const kyc = h.kyc.applicationOf(hostId)!;
      await h.admin.approve(json('POST', { expectedVersion: kyc.version }), params('applicationId', kyc.id));
      expect((await review.approve(json('POST', { expectedVersion: 4 }), params('hostId', hostId))).status).toBe(200);
      expect(profile()).toMatchObject({ verificationStatus: 'APPROVED', isApproved: true });
      expect(h.adminAudit.entries.filter((e) => e.entityType === 'HostProfile').map((e) => e.action)).toEqual([
        'HOST_APPLICATION_REJECTED',
        'HOST_APPLICATION_REOPENED',
        'HOST_APPLICATION_APPROVED',
      ]);
    });

    it('requires a reason and the current version, and only reopens decided applications', async () => {
      asAdmin();
      expect((await reopen({ expectedVersion: 2 })).status).toBe(422);
      expect((await reopen({ expectedVersion: 1, reason: 'Complaints received; re-checking this host.' })).status).toBe(409);
      h.hosts.patchProfile(hostId, { verificationStatus: 'PENDING', isApproved: false });
      const pending = await reopen();
      expect((await h.body(pending)).error).toMatchObject({ code: 'HOST_DECISION_CONFLICT', details: { status: 'PENDING' } });
    });

    it('is admin-only and never self-service', async () => {
      expect((await h.body(await reopen())).error?.code).toBe('ADMIN_REQUIRED');
      h.users.patch(h.hostA.user.id, { role: 'ADMIN', status: 'ACTIVE' });
      expect((await h.body(await reopen())).error?.code).toBe('HOST_SELF_REVIEW_FORBIDDEN');
      expect(profile().verificationStatus).toBe('APPROVED');
    });
  });
});
