import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import { FakeKycStorage } from '@/server/kyc/testing/fake-kyc-storage';
import { EICAR } from '@/server/security/testing/fake-malware-scanner';
import { FakeMalwareScanner } from '@/server/security/testing/fake-malware-scanner';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { createHostHandlers } from './host-handlers';
import { PROFILE_IMAGE_UPLOADS_PER_HOUR } from './profile-images';
import { InMemoryHostStore } from './testing/in-memory-host-store';
import { contains, jpeg, png } from './testing/image-fixtures';

const HOST = 'user_clerk_img_host';
const OTHER = 'user_clerk_img_other';
const NO_PROFILE = 'user_clerk_img_none';

describe('host profile photos', () => {
  let users: InMemoryUserStore;
  let hosts: InMemoryHostStore;
  let storage: FakeKycStorage;
  let scanner: FakeMalwareScanner;
  let signedInAs: string | null;
  let now: Date;
  let api: ReturnType<typeof createHostHandlers>;
  let hostId: string;
  let otherHostId: string;

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    now = new Date('2026-11-22T10:00:00.000Z');
    users = new InMemoryUserStore();
    hosts = new InMemoryHostStore(users, () => now);
    storage = new FakeKycStorage();
    scanner = new FakeMalwareScanner();
    signedInAs = HOST;
    api = createHostHandlers({
      store: users,
      clerk: { getUser: vi.fn(async () => null), updateName: vi.fn() } as ClerkUserGateway,
      hosts,
      imageStorage: storage,
      scanner,
      now: () => now,
      requireClerkUserId: async () => {
        if (signedInAs === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return signedInAs;
      },
    });
    const owner = users.seed({ clerkUserId: HOST, name: 'Img Host', dateOfBirth: new Date('1990-01-01T00:00:00.000Z') });
    hostId = hosts.seedProfile({ userId: owner.id, bio: 'A host bio that is long enough.', languages: ['en'], verificationStatus: 'PENDING' }).id;
    const other = users.seed({ clerkUserId: OTHER, name: 'Other Host' });
    otherHostId = hosts.seedProfile({ userId: other.id, bio: 'Another host bio long enough.', languages: ['en'], verificationStatus: 'PENDING' }).id;
    users.seed({ clerkUserId: NO_PROFILE, name: 'No Profile' });
  });

  const json = (body: unknown, method = 'POST') =>
    new Request('https://app.test', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const body = async (response: Response) => (await response.json()) as { data?: any; error?: { code: string; details?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const profile = (id = hostId) => hosts.profiles().find((p) => p.id === id)!;

  /** Upload URL + client upload of `bytes`; returns the issued path. */
  async function upload(bytes: Uint8Array, mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg') {
    const response = await api.profileImageUploadUrl(
      json({ mimeType, sizeBytes: bytes.byteLength, fileName: mimeType === 'image/jpeg' ? 'me.jpg' : 'me.png' }),
    );
    const { data, error } = await body(response);
    if (response.status !== 201) throw new Error(`upload-url ${response.status} ${error?.code}`);
    storage.put(data.storagePath, bytes);
    return data.storagePath as string;
  }
  const confirm = (storagePath: string) => api.confirmProfileImage(json({ storagePath }));

  describe('upload URL', () => {
    it("issues a one-time URL under the host's own upload prefix", async () => {
      const response = await api.profileImageUploadUrl(json({ mimeType: 'image/png', sizeBytes: 5000, fileName: 'me.png' }));
      expect(response.status).toBe(201);
      const { data } = await body(response);
      expect(data).toMatchObject({ method: 'PUT', headers: { 'content-type': 'image/png', 'x-upsert': 'false' }, maxBytes: 5 * 1024 * 1024 });
      expect(data.storagePath).toMatch(new RegExp(`^${hostId}/uploads/[0-9a-f-]{36}\\.png$`));
    });

    it.each([
      ['a GIF', { mimeType: 'image/gif', sizeBytes: 5000, fileName: 'me.gif' }],
      ['an oversized file', { mimeType: 'image/jpeg', sizeBytes: 6 * 1024 * 1024, fileName: 'me.jpg' }],
      ['a mismatched extension', { mimeType: 'image/jpeg', sizeBytes: 5000, fileName: 'me.png' }],
      ['a URL instead of a file', { url: 'https://evil.example.com/a.jpg' }],
    ])('rejects %s', async (_label, input) => {
      expect((await api.profileImageUploadUrl(json(input))).status).toBe(422);
    });

    it('requires a signed-in host with a profile whose application was not rejected', async () => {
      signedInAs = null;
      expect((await api.profileImageUploadUrl(json({ mimeType: 'image/jpeg', sizeBytes: 5000, fileName: 'a.jpg' }))).status).toBe(401);
      signedInAs = NO_PROFILE;
      expect((await body(await api.profileImageUploadUrl(json({ mimeType: 'image/jpeg', sizeBytes: 5000, fileName: 'a.jpg' })))).error?.code).toBe('HOST_PROFILE_NOT_FOUND');
      signedInAs = HOST;
      hosts.patchProfile(hostId, { verificationStatus: 'REJECTED' });
      expect((await body(await api.profileImageUploadUrl(json({ mimeType: 'image/jpeg', sizeBytes: 5000, fileName: 'a.jpg' })))).error?.code).toBe('HOST_APPLICATION_REJECTED');
    });
  });

  describe('confirm', () => {
    it('stores a cleaned copy under a new fixed key, records it and removes the upload', async () => {
      const original = jpeg({ exif: 'GPSLatitude=25.59N', comment: 'home' });
      const path = await upload(original);
      const response = await confirm(path);
      expect(response.status).toBe(201);
      const { data } = await body(response);
      const [image] = hosts.images();
      expect(image).toMatchObject({ id: data.imageId, hostId, mimeType: 'image/jpeg', scanEngine: 'ClamAV 1.4.3/27512' });
      expect(image!.storageKey).toMatch(new RegExp(`^${hostId}/[0-9a-f-]{36}\\.jpg$`));
      expect(image!.storageKey).not.toContain('uploads');
      expect(data).toMatchObject({ width: 400, height: 300, url: expect.stringContaining(image!.storageKey) });
      const stored = storage.objects.get(image!.storageKey)!;
      expect(contains(stored, 'GPSLatitude')).toBe(false);
      expect(contains(stored, 'home')).toBe(false);
      expect(storage.objects.has(path)).toBe(false);
      expect(scanner.scans).toBe(1);
    });

    it("cannot confirm another host's upload, and leaves it alone", async () => {
      signedInAs = OTHER;
      const theirs = await upload(png());
      signedInAs = HOST;
      const response = await confirm(theirs);
      expect((await body(response)).error?.code).toBe('PROFILE_IMAGE_UPLOAD_NOT_FOUND');
      expect(storage.objects.has(theirs)).toBe(true);
      expect(hosts.images()).toEqual([]);
    });

    it.each([
      `${'host1'}/../other/uploads/x.jpg`,
      'https://evil.example.com/a.jpg',
      `HOSTID/0b8f5e2a-1c3d-4e5f-9a7b-1234567890ab.jpg`, // a final key, not an upload
    ])('rejects a forged path: %s', async (path) => {
      expect((await confirm(path.replace('HOSTID', hostId))).status).toBe(404);
    });

    it.each([
      ['an executable', new Uint8Array(4096).fill(0x4d), 'UNSUPPORTED_FORMAT'],
      ['a truncated photo', jpeg().slice(0, 1100), 'MALFORMED'],
      ['a tiny picture', jpeg({ width: 40, height: 40 }), 'BAD_DIMENSIONS'],
    ])('rejects %s and deletes the upload', async (_label, bytes, reason) => {
      const path = await upload(jpeg());
      storage.put(path, bytes);
      const response = await confirm(path);
      expect(response.status).toBe(422);
      expect((await body(response)).error).toMatchObject({ code: 'PROFILE_IMAGE_INVALID', details: { reason } });
      expect(storage.objects.has(path)).toBe(false);
      expect(hosts.images()).toEqual([]);
    });

    it('rejects malware (EICAR in a JPEG comment) and deletes the upload', async () => {
      const path = await upload(jpeg({ comment: EICAR }));
      const response = await confirm(path);
      expect((await body(response)).error).toMatchObject({ code: 'PROFILE_IMAGE_INVALID', details: { reason: 'MALWARE_DETECTED' } });
      expect(storage.objects.has(path)).toBe(false);
      expect(hosts.images()).toEqual([]);
    });

    it.each(['UNAVAILABLE', 'TIMEOUT', 'NOT_CONFIGURED'] as const)('fails closed when the scanner is %s, and can be retried', async (code) => {
      const path = await upload(jpeg());
      scanner.failNext(code);
      expect((await confirm(path)).status).toBe(503);
      expect(hosts.images()).toEqual([]);
      expect(storage.objects.has(path)).toBe(true);
      expect((await confirm(path)).status).toBe(201);
    });

    it('returns 503 when storage is unavailable', async () => {
      const path = await upload(jpeg());
      storage.failNext('read');
      expect((await confirm(path)).status).toBe(503);
      expect(hosts.images()).toEqual([]);
    });

    it('removes the stored copy if the database write fails', async () => {
      const path = await upload(jpeg());
      const keysBefore = [...storage.objects.keys()];
      const original = hosts.transaction.bind(hosts);
      let calls = 0;
      hosts.transaction = ((fn) => (++calls === 2 ? Promise.reject(new Error('connection reset')) : original(fn))) as typeof hosts.transaction;
      expect((await confirm(path)).status).toBe(500);
      hosts.transaction = original;
      expect([...storage.objects.keys()]).toEqual(keysBefore);
      expect(hosts.images()).toEqual([]);
    });

    it('rate-limits stored photos per host', async () => {
      for (let i = 0; i < PROFILE_IMAGE_UPLOADS_PER_HOUR; i++) expect((await confirm(await upload(jpeg()))).status).toBe(201);
      const limited = await api.profileImageUploadUrl(json({ mimeType: 'image/jpeg', sizeBytes: 5000, fileName: 'a.jpg' }));
      expect(limited.status).toBe(429);
      now = new Date(now.getTime() + 2 * 60 * 60 * 1000);
      expect((await api.profileImageUploadUrl(json({ mimeType: 'image/jpeg', sizeBytes: 5000, fileName: 'a.jpg' }))).status).toBe(201);
    });
  });

  describe('using a photo', () => {
    async function storedImageId() {
      return (await body(await confirm(await upload(jpeg())))).data.imageId as string;
    }

    it('sets the profile photo by id before approval, storing only the fixed key', async () => {
      const imageId = await storedImageId();
      const response = await api.patchMe(json({ profileImageId: imageId }, 'PATCH'));
      expect(response.status).toBe(200);
      const key = hosts.images()[0]!.storageKey;
      expect(profile().profileImage).toBe(key);
      expect((await body(response)).data.profile.profileImageUrl).toContain(key);
    });

    it("refuses another host's photo and unknown ids", async () => {
      signedInAs = OTHER;
      const theirs = await storedImageId();
      signedInAs = HOST;
      for (const id of [theirs, 'nosuchimage']) {
        expect((await body(await api.patchMe(json({ profileImageId: id }, 'PATCH')))).error?.code).toBe('PROFILE_IMAGE_NOT_FOUND');
      }
      expect(profile().profileImage).toBeNull();
      expect(profile(otherHostId).profileImage).toBeNull();
    });

    it('refuses a URL in place of an uploaded photo', async () => {
      expect((await api.patchMe(json({ profileImage: 'https://evil.example.com/a.jpg' }, 'PATCH'))).status).toBe(422);
    });

    it('for an approved host, a new photo is a pending change until moderated; the published photo never changes', async () => {
      const first = await storedImageId();
      await api.patchMe(json({ profileImageId: first }, 'PATCH'));
      const publishedKey = profile().profileImage!;
      hosts.patchProfile(hostId, { verificationStatus: 'APPROVED', isApproved: true });

      const second = await storedImageId();
      const response = await api.patchMe(json({ profileImageId: second }, 'PATCH'));
      const { data } = await body(response);
      expect(profile().profileImage).toBe(publishedKey);
      expect(data.profile.profileImageUrl).toContain(publishedKey);
      expect(data.profileChanges).toMatchObject({ status: 'PENDING', changedFields: ['profileImage'] });
      expect(data.profileChanges.proposed.profileImageUrl).not.toContain(publishedKey);

      // The published object is still exactly what was approved.
      expect(storage.objects.has(publishedKey)).toBe(true);
    });
  });
});
