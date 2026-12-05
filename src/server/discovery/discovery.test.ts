import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMarketplaceWorld, jsonRequest, params, type MarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import { discoveryGaps, type HostFacts } from './discovery-rules';
import { createDiscoveryAdminHandlers, createDiscoveryHandlers } from './discovery-handlers';

const PRIVATE_KEYS = ['email', 'phone', 'dateOfBirth', 'userId', 'kycStatus', 'verificationStatus', 'accountStatus', 'status', 'storageKey', 'profileImage', 'history', 'clerkUserId'];

/** Every key anywhere in a JSON value. */
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysOf(v, out);
    }
  }
  return out;
}

describe('discovery visibility rule', () => {
  const base: HostFacts = {
    hostId: 'host1',
    userId: 'user_1',
    displayName: 'Asha',
    ownerStatus: 'ACTIVE',
    ownerDeletedAt: null,
    verificationStatus: 'APPROVED',
    isApproved: true,
    approvedAt: new Date(),
    kycStatus: 'APPROVED',
    discoveryHiddenAt: null,
    bio: 'A bio that is long enough to publish.',
    languages: ['en'],
    profileImage: 'host1/a.jpg',
    monetizationStatus: null,
    settings: { acceptingCalls: false, audioEnabled: true, videoEnabled: true, acceptPaidCalls: true },
  };

  it('accepts a complete, approved, verified host in good standing', () => {
    expect(discoveryGaps(base)).toEqual([]);
  });

  it.each<[string, Partial<HostFacts>, string]>([
    ['pending application', { verificationStatus: 'PENDING', isApproved: false }, 'APPLICATION_NOT_APPROVED'],
    ['APPROVED without the approval flag', { isApproved: false }, 'APPLICATION_NOT_APPROVED'],
    ['approval flag without APPROVED status', { verificationStatus: 'UNDER_REVIEW' }, 'APPLICATION_NOT_APPROVED'],
    ['KYC pending', { kycStatus: 'PENDING' }, 'KYC_NOT_APPROVED'],
    ['KYC never started', { kycStatus: null }, 'KYC_NOT_APPROVED'],
    ['KYC rejected', { kycStatus: 'REJECTED' }, 'KYC_NOT_APPROVED'],
    ['suspended owner', { ownerStatus: 'SUSPENDED' }, 'ACCOUNT_RESTRICTED'],
    ['blocked owner', { ownerStatus: 'BLOCKED' }, 'ACCOUNT_RESTRICTED'],
    ['deleted owner', { ownerDeletedAt: new Date() }, 'ACCOUNT_RESTRICTED'],
    ['removed by an admin', { discoveryHiddenAt: new Date() }, 'REMOVED_BY_ADMIN'],
    ['short bio', { bio: '  too short   ' }, 'BIO_MISSING'],
    ['no bio', { bio: null }, 'BIO_MISSING'],
    ['no languages', { languages: [] }, 'LANGUAGES_MISSING'],
    ['no photo', { profileImage: null }, 'PHOTO_MISSING'],
    ['monetization suspended', { monetizationStatus: 'SUSPENDED' }, 'MONETIZATION_SUSPENDED'],
  ])('excludes a host with %s', (_label, change, gap) => {
    expect(discoveryGaps({ ...base, ...change })).toContain(gap);
  });

  it('does not exclude hosts whose monetization is pending, rejected or active', () => {
    for (const status of ['PENDING_REVIEW', 'REJECTED', 'ACTIVE'] as const) {
      expect(discoveryGaps({ ...base, monetizationStatus: status })).toEqual([]);
    }
  });
});

describe('GET /api/hosts', () => {
  let w: MarketplaceWorld;
  let api: ReturnType<typeof createDiscoveryHandlers>;
  const list = async (query = '') => {
    const res = await api.list(jsonRequest(`https://app.test/api/hosts${query}`));
    return { status: res.status, body: await res.json() };
  };

  beforeEach(() => {
    w = createMarketplaceWorld();
    api = createDiscoveryHandlers(w.deps);
    w.signIn(w.user({ name: 'Customer' }));
  });

  it('requires a signed-in user', async () => {
    w.signIn(null);
    expect((await list()).status).toBe(401);
  });

  it('refuses customers whose account is restricted', async () => {
    w.signIn(w.user({ status: 'BLOCKED' }));
    const { status, body } = await list();
    expect(status).toBe(403);
    expect(body.error.code).toBe('ACCOUNT_RESTRICTED');
  });

  it('lists only discoverable hosts', async () => {
    const visible = w.host({ name: 'Visible Host' });
    w.host({ name: 'Pending Host', profile: { verificationStatus: 'PENDING', isApproved: false } });
    w.host({ name: 'KYC Pending', kyc: 'PENDING' });
    w.host({ name: 'No KYC', kyc: null });
    w.host({ name: 'Suspended Host', owner: { status: 'SUSPENDED' } });
    w.host({ name: 'Hidden Host', hidden: true });
    w.host({ name: 'No Photo', profile: { profileImage: null } });
    w.host({ name: 'Monetization Suspended', monetization: 'SUSPENDED' });
    w.host({ name: 'Rejected', profile: { verificationStatus: 'REJECTED', isApproved: false } });
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([visible.hostId]);
    expect(body.data.total).toBe(1);
  });

  it('returns public fields only', async () => {
    w.hosts.seedCategory({ id: 'cat1', name: 'Music', slug: 'music' });
    w.host({ name: 'Asha', owner: { email: 'asha@example.com', phone: '+919999999999', dateOfBirth: new Date('1990-01-01') }, categories: ['cat1'] });
    const { body } = await list();
    const [item] = body.data.items;
    expect(Object.keys(item).sort()).toEqual(['availability', 'bio', 'categories', 'displayName', 'hostId', 'languages', 'pricing', 'profileImageUrl']);
    for (const key of PRIVATE_KEYS) expect(keysOf(body)).not.toContain(key);
    const text = JSON.stringify(body);
    expect(text).not.toContain('asha@example.com');
    expect(text).not.toContain('+919999999999');
    expect(text).not.toContain('1990-01-01');
    expect(item.profileImageUrl).toMatch(/^https:\/\/storage\.test\//);
    expect(item.categories).toEqual([{ id: 'cat1', name: 'Music', slug: 'music' }]);
  });

  it('signs every photo on a page in one Storage request', async () => {
    for (let i = 0; i < 5; i++) w.host();
    const spy = vi.spyOn(w.imageStorage, 'createDownloadUrls');
    const signOne = vi.spyOn(w.imageStorage, 'createDownloadUrl');
    await list();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(signOne).not.toHaveBeenCalled();
  });

  it('degrades photos to null when Storage is down', async () => {
    w.host();
    w.imageStorage.unavailable = true;
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.data.items[0].profileImageUrl).toBeNull();
  });

  it('searches by display name, case-insensitively', async () => {
    const asha = w.host({ name: 'Asha Kumar' });
    w.host({ name: 'Bilal' });
    const { body } = await list('?q=ASHA');
    expect(body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([asha.hostId]);
  });

  it('filters by language, category and call type', async () => {
    w.hosts.seedCategory({ id: 'cat1', name: 'Music', slug: 'music' });
    w.hosts.seedCategory({ id: 'cat2', name: 'Retired', slug: 'retired', isActive: false });
    const tamil = w.host({ profile: { languages: ['ta'] }, categories: ['cat1'] });
    const audioOnly = w.host({ settings: { videoEnabled: false }, categories: ['cat2'] });
    expect((await list('?language=ta')).body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([tamil.hostId]);
    expect((await list('?category=music')).body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([tamil.hostId]);
    expect((await list('?category=retired')).body.data.total).toBe(0);
    const video = (await list('?callType=VIDEO')).body.data.items.map((h: { hostId: string }) => h.hostId);
    expect(video).toContain(tamil.hostId);
    expect(video).not.toContain(audioOnly.hostId);
  });

  it('filters to hosts available now: online, accepting calls and not busy', async () => {
    const ready = w.host({ settings: { acceptingCalls: true } });
    const offline = w.host({ settings: { acceptingCalls: true } });
    const notAccepting = w.host({ settings: { acceptingCalls: false } });
    const busy = w.host({ settings: { acceptingCalls: true } });
    for (const h of [ready, notAccepting, busy]) await w.online(h.hostId);
    await w.presence.reserve(busy.hostId, 'call_busy', w.clock(), 60);
    const { body } = await list('?available=true');
    expect(body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([ready.hostId]);
    expect(body.data.items[0].availability).toEqual({ state: 'ONLINE', available: true, audio: true, video: true });
    expect(offline.hostId).toBeDefined();
  });

  it('pages with a bounded page size and stable totals', async () => {
    for (let i = 0; i < 7; i++) w.host();
    const first = (await list('?pageSize=3&page=1')).body.data;
    const third = (await list('?pageSize=3&page=3')).body.data;
    expect(first.items).toHaveLength(3);
    expect(third.items).toHaveLength(1);
    expect(first.total).toBe(7);
    expect(first.totalPages).toBe(3);
    expect((await list('?pageSize=51')).status).toBe(422);
    expect((await list('?page=101')).status).toBe(422);
  });

  it('sorts by a closed set of keys only', async () => {
    const b = w.host({ name: 'bilal' });
    const a = w.host({ name: 'Asha' });
    expect((await list('?sort=name')).body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([a.hostId, b.hostId]);
    expect((await list('?sort=newest')).body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([a.hostId, b.hostId]);
    expect((await list('?sort=createdAt')).status).toBe(422);
    expect((await list('?sort=name;drop')).status).toBe(422);
    expect((await list('?orderBy=email')).status).toBe(422);
  });

  it("excludes the viewer's own host profile and hosts in a block relationship", async () => {
    const me = w.host({ name: 'Me' });
    const blockedByMe = w.host();
    const blockedMe = w.host();
    const other = w.host();
    w.market.block(me.owner.id, blockedByMe.owner.id);
    w.market.block(blockedMe.owner.id, me.owner.id);
    w.signIn(me.owner);
    expect((await list()).body.data.items.map((h: { hostId: string }) => h.hostId)).toEqual([other.hostId]);
  });

  it('shows free qualification pricing until monetization is active, then the current rates', async () => {
    w.host({ name: 'Free' });
    w.host({ name: 'Paid', monetization: 'ACTIVE' });
    w.host({ name: 'Pending', monetization: 'PENDING_REVIEW' });
    let items = (await list('?sort=name')).body.data.items;
    expect(items.map((i: { pricing: unknown }) => i.pricing)).toEqual([
      { billingMode: 'FREE_QUALIFICATION', audioCoinsPerMinute: 0, videoCoinsPerMinute: 0 },
      { billingMode: 'PAID', audioCoinsPerMinute: null, videoCoinsPerMinute: null },
      { billingMode: 'FREE_QUALIFICATION', audioCoinsPerMinute: 0, videoCoinsPerMinute: 0 },
    ]);
    await w.seedPricing({ audioCoinsPerMinute: 20, videoCoinsPerMinute: 30 });
    items = (await list('?sort=name')).body.data.items;
    expect(items[1].pricing).toEqual({ billingMode: 'PAID', audioCoinsPerMinute: 20, videoCoinsPerMinute: 30 });
  });
});

describe('GET /api/hosts/:hostId and /availability', () => {
  let w: MarketplaceWorld;
  let api: ReturnType<typeof createDiscoveryHandlers>;

  beforeEach(() => {
    w = createMarketplaceWorld();
    api = createDiscoveryHandlers(w.deps);
    w.signIn(w.user());
  });

  it('returns the public profile of a discoverable host', async () => {
    const h = w.host({ name: 'Asha' });
    const res = await api.getOne(jsonRequest('https://app.test'), params({ hostId: h.hostId }));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.displayName).toBe('Asha');
    expect(data.availability.state).toBe('OFFLINE');
  });

  it.each<[string, Parameters<MarketplaceWorld['host']>[0]]>([
    ['pending', { profile: { verificationStatus: 'PENDING', isApproved: false } }],
    ['KYC pending', { kyc: 'PENDING' }],
    ['suspended', { owner: { status: 'SUSPENDED' } }],
    ['removed', { hidden: true }],
  ])('is 404 for a %s host, the same as for a missing one', async (_label, options) => {
    const h = w.host(options);
    for (const id of [h.hostId, 'nosuchhost', 'BAD ID']) {
      const res = await api.getOne(jsonRequest('https://app.test'), params({ hostId: id }));
      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe('HOST_NOT_FOUND');
      expect((await api.availability(jsonRequest('https://app.test'), params({ hostId: id }))).status).toBe(404);
    }
  });

  it('hides hosts in a block relationship as not found', async () => {
    const viewer = w.user();
    const h = w.host();
    w.market.block(h.owner.id, viewer.id);
    w.signIn(viewer);
    expect((await api.getOne(jsonRequest('https://app.test'), params({ hostId: h.hostId }))).status).toBe(404);
  });

  it('reports public availability without private presence details', async () => {
    const h = w.host({ settings: { acceptingCalls: true } });
    await w.online(h.hostId);
    const res = await api.availability(jsonRequest('https://app.test'), params({ hostId: h.hostId }));
    expect((await res.json()).data).toEqual({ hostId: h.hostId, state: 'ONLINE', available: true, audio: true, video: true });
  });
});

describe('admin removal from discovery', () => {
  let w: MarketplaceWorld;
  let admin: ReturnType<MarketplaceWorld['admin']>;
  let api: ReturnType<typeof createDiscoveryAdminHandlers>;
  let customerApi: ReturnType<typeof createDiscoveryHandlers>;
  const reason = { reason: 'Profile photo violates the content policy.' };

  beforeEach(() => {
    w = createMarketplaceWorld();
    admin = w.admin();
    api = createDiscoveryAdminHandlers(w.deps);
    customerApi = createDiscoveryHandlers(w.deps);
  });

  it('removes a host from discovery and restores them, with audit entries', async () => {
    const h = w.host();
    w.signIn(admin);
    const hidden = await api.hide(jsonRequest('https://app.test', reason), params({ hostId: h.hostId }));
    expect(hidden.status).toBe(200);
    expect((await hidden.json()).data).toMatchObject({ hostId: h.hostId, hidden: true });

    w.signIn(w.user());
    expect((await (await customerApi.list(jsonRequest('https://app.test/api/hosts'))).json()).data.total).toBe(0);

    w.signIn(admin);
    expect((await api.restore(jsonRequest('https://app.test', reason), params({ hostId: h.hostId }))).status).toBe(200);
    expect(w.market.audit().map((a) => [a.action, a.entityId, a.actorId])).toEqual([
      ['HOST_DISCOVERY_HIDDEN', h.hostId, admin.id],
      ['HOST_DISCOVERY_RESTORED', h.hostId, admin.id],
    ]);
  });

  it('refuses a second removal, a removal without a reason, and self-moderation', async () => {
    const h = w.host();
    w.signIn(admin);
    await api.hide(jsonRequest('https://app.test', reason), params({ hostId: h.hostId }));
    const again = await api.hide(jsonRequest('https://app.test', reason), params({ hostId: h.hostId }));
    expect(again.status).toBe(409);
    expect((await api.restore(jsonRequest('https://app.test', {}), params({ hostId: h.hostId }))).status).toBe(422);

    const adminHost = w.hosts.seedProfile({ userId: admin.id, verificationStatus: 'APPROVED', isApproved: true });
    expect((await api.hide(jsonRequest('https://app.test', reason), params({ hostId: adminHost.id }))).status).toBe(403);
  });

  it('is admin-only, checked before the body is read', async () => {
    const h = w.host();
    w.signIn(w.user());
    const res = await api.hide(jsonRequest('https://app.test', 'not json at all'), params({ hostId: h.hostId }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('ADMIN_REQUIRED');
    w.signIn(null);
    expect((await api.hide(jsonRequest('https://app.test', reason), params({ hostId: h.hostId }))).status).toBe(401);
    expect(w.market.audit()).toEqual([]);
  });

  it('re-checks the admin role inside the transaction', async () => {
    const h = w.host();
    w.signIn(admin);
    const original = w.market.discovery.transaction.bind(w.market.discovery);
    vi.spyOn(w.market.discovery, 'transaction').mockImplementationOnce((fn) => {
      w.users.patch(admin.id, { role: 'CUSTOMER' });
      return original(fn);
    });
    const res = await api.hide(jsonRequest('https://app.test', reason), params({ hostId: h.hostId }));
    expect(res.status).toBe(403);
    expect(w.market.audit()).toEqual([]);
  });
});
