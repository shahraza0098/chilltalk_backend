/**
 * Live integration test of host profile photos: real private Supabase bucket (host-profile-images)
 * and real ClamAV, through the real host handlers. Users and hosts live in in-memory stores. Every
 * object created is removed afterwards.  Run with `pnpm test:live`.
 */
import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/response';
import { ClamdScanner } from '@/server/security/malware-scanner';
import { createSupabaseBucketStorage } from '@/server/storage/bucket-storage';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { createHostHandlers } from './host-handlers';
import { MAX_PROFILE_IMAGE_BYTES } from './profile-image-content';
import { PROFILE_IMAGE_BUCKET } from './profile-images';
import { InMemoryHostStore } from './testing/in-memory-host-store';
import { contains, jpeg } from './testing/image-fixtures';

const storage = createSupabaseBucketStorage(PROFILE_IMAGE_BUCKET);
const scanner = new ClamdScanner({
  host: process.env.CLAMD_HOST ?? '127.0.0.1',
  port: Number(process.env.CLAMD_PORT ?? 3310),
  timeoutMs: 30_000,
  maxBytes: MAX_PROFILE_IMAGE_BYTES,
});

describe('profile photos (live Storage + ClamAV)', () => {
  const users = new InMemoryUserStore();
  const hosts = new InMemoryHostStore(users);
  const created: string[] = [];
  let hostId: string;
  const api = createHostHandlers({
    store: users,
    clerk: { getUser: vi.fn(async () => null), updateName: vi.fn() } as ClerkUserGateway,
    hosts,
    imageStorage: storage,
    scanner,
    requireClerkUserId: async () => {
      if (!hostId) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
      return 'user_live_photo_host';
    },
  });
  const json = (body: unknown, method = 'POST') =>
    new Request('https://app.test', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  beforeAll(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const owner = users.seed({ clerkUserId: 'user_live_photo_host', name: 'Live Photo Host' });
    hostId = hosts.seedProfile({ userId: owner.id, bio: 'Live photo test host biography.', languages: ['en'], verificationStatus: 'PENDING' }).id;
  });

  afterAll(async () => {
    await storage.remove(created);
  });

  it('uploads through a signed URL, scans, strips metadata and stores an immutable copy', async () => {
    const original = jpeg({ exif: 'GPSLatitude=25.5941N GPSLongitude=85.1376E', comment: 'taken at home' });
    const issued = await api.profileImageUploadUrl(json({ mimeType: 'image/jpeg', sizeBytes: original.byteLength, fileName: 'me.jpg' }));
    expect(issued.status).toBe(201);
    const { data: upload } = await issued.json();
    created.push(upload.storagePath);
    const put = await fetch(upload.uploadUrl, { method: 'PUT', headers: upload.headers, body: Buffer.from(original) });
    expect(put.status).toBe(200);

    const confirmed = await api.confirmProfileImage(json({ storagePath: upload.storagePath }));
    expect(confirmed.status).toBe(201);
    const { data } = await confirmed.json();
    const image = hosts.images()[0]!;
    created.push(image.storageKey);
    expect(image.scanEngine).toMatch(/^ClamAV /);
    expect(await storage.stat(upload.storagePath)).toBeNull(); // raw upload removed

    const downloaded = await fetch(data.url);
    expect(downloaded.status).toBe(200);
    const stored = new Uint8Array(await downloaded.arrayBuffer());
    expect(contains(stored, 'GPSLatitude')).toBe(false);
    expect(contains(stored, 'taken at home')).toBe(false);
    expect(contains(stored, 'JFIF')).toBe(true);

    // The stored photo cannot be overwritten, by the server or through a signed URL.
    await expect(storage.upload(image.storageKey, jpeg(), 'image/jpeg')).rejects.toThrow();
    let overwriteRefused = false;
    try {
      const again = await storage.createUploadUrl(image.storageKey);
      overwriteRefused = (await fetch(again.uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: Buffer.from(jpeg()) })).status >= 400;
    } catch {
      overwriteRefused = true;
    }
    expect(overwriteRefused).toBe(true);
    expect((await storage.read(image.storageKey, MAX_PROFILE_IMAGE_BYTES))!.byteLength).toBe(stored.byteLength);

    // Using it: the profile stores only the fixed key.
    const patched = await api.patchMe(json({ profileImageId: data.imageId }, 'PATCH'));
    expect(patched.status).toBe(200);
    expect(hosts.profiles().find((p) => p.id === hostId)?.profileImage).toBe(image.storageKey);
  });

  it('is private: no public URL and no anonymous read', async () => {
    const key = hosts.images()[0]!.storageKey;
    const base = process.env.SUPABASE_URL!;
    expect((await fetch(`${base}/storage/v1/object/public/${PROFILE_IMAGE_BUCKET}/${key}`)).status).toBeGreaterThanOrEqual(400);
  });

  it('signs several photos in one request (discovery pages)', async () => {
    const key = hosts.images()[0]!.storageKey;
    const missing = `${hostId}/0b8f5e2a-1c3d-4e5f-9a7b-000000000000.jpg`;
    const urls = await storage.createDownloadUrls([key, missing], 60);
    expect(urls.size).toBe(2);
    expect((await fetch(urls.get(key)!)).status).toBe(200);
    expect(urls.get(missing)).toBeNull();
  });
});
