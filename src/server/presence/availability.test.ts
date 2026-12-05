import { beforeEach, describe, expect, it } from 'vitest';
import { createMarketplaceWorld, jsonRequest, type MarketplaceWorld } from '@/server/testing/marketplace-fixtures';
import { createAvailabilityHandlers } from './availability-handlers';
import { HEARTBEAT_MIN_INTERVAL_SECONDS, HEARTBEAT_TTL_SECONDS, presenceStateOf } from './presence-service';
import { InMemoryPresenceService } from './testing/in-memory-presence';

const AT = new Date('2026-11-23T10:00:00.000Z');
const later = (seconds: number) => new Date(AT.getTime() + seconds * 1000);

describe('presence (in-memory adapter, same contract as Postgres)', () => {
  let presence: InMemoryPresenceService;
  beforeEach(() => {
    presence = new InMemoryPresenceService();
  });

  it('is online after a heartbeat and offline once it expires', async () => {
    await presence.heartbeat('h1', AT);
    expect((await presence.getMany(['h1'], later(HEARTBEAT_TTL_SECONDS))).get('h1')!.online).toBe(true);
    expect((await presence.getMany(['h1'], later(HEARTBEAT_TTL_SECONDS + 1))).get('h1')!.online).toBe(false);
  });

  it('reports hosts never seen as offline', async () => {
    expect((await presence.getMany(['nobody'], AT)).get('nobody')).toEqual({ online: false, reserved: false, lastHeartbeatAt: null });
  });

  it('goes offline immediately on sign-off', async () => {
    await presence.heartbeat('h1', AT);
    await presence.goOffline('h1');
    expect((await presence.getMany(['h1'], AT)).get('h1')!.online).toBe(false);
  });

  it('throttles heartbeat writes', async () => {
    await presence.heartbeat('h1', AT);
    await presence.heartbeat('h1', later(1));
    await presence.heartbeat('h1', later(HEARTBEAT_MIN_INTERVAL_SECONDS - 1));
    expect(presence.heartbeatWrites).toBe(1);
    await presence.heartbeat('h1', later(HEARTBEAT_MIN_INTERVAL_SECONDS + 1));
    expect(presence.heartbeatWrites).toBe(2);
  });

  it('reserves only an online host, once', async () => {
    expect(await presence.reserve('h1', 'call_a', AT, 60)).toEqual({ ok: false, reason: 'OFFLINE' });
    await presence.heartbeat('h1', AT);
    expect(await presence.reserve('h1', 'call_a', AT, 60)).toEqual({ ok: true });
    expect(await presence.reserve('h1', 'call_b', AT, 60)).toEqual({ ok: false, reason: 'BUSY' });
    expect(await presence.reserve('h1', 'call_a', later(1), 60)).toEqual({ ok: true }); // idempotent
    expect((await presence.getMany(['h1'], AT)).get('h1')!.reserved).toBe(true);
  });

  it('lets exactly one of many concurrent reservations win', async () => {
    await presence.heartbeat('h1', AT);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => presence.reserve('h1', `call_${i}`, AT, 60)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === 'BUSY')).toHaveLength(19);
  });

  it('refuses to hold two hosts with one reservation id', async () => {
    await presence.heartbeat('h1', AT);
    await presence.heartbeat('h2', AT);
    await presence.reserve('h1', 'call_a', AT, 60);
    await expect(presence.reserve('h2', 'call_a', AT, 60)).rejects.toThrow();
  });

  it('expires reservations, extends and releases them only for their holder', async () => {
    await presence.heartbeat('h1', AT);
    await presence.reserve('h1', 'call_a', AT, 30);
    expect(await presence.extend('h1', 'call_b', later(10), 600)).toBe(false);
    expect(await presence.extend('h1', 'call_a', later(10), 600)).toBe(true);
    expect((await presence.getMany(['h1'], later(300))).get('h1')!.reserved).toBe(true);
    expect(await presence.release('h1', 'call_b')).toBe(false);
    expect(await presence.release('h1', 'call_a')).toBe(true);
    expect(await presence.release('h1', 'call_a')).toBe(false); // idempotent
    await presence.reserve('h1', 'call_c', later(10), 30);
    expect((await presence.getMany(['h1'], later(41))).get('h1')!.reserved).toBe(false);
    expect(await presence.extend('h1', 'call_c', later(41), 60)).toBe(false); // expired: cannot revive
  });

  it('rejects invalid reservation arguments', async () => {
    await presence.heartbeat('h1', AT);
    await expect(presence.reserve('h1', 'bad id!', AT, 60)).rejects.toThrow();
    await expect(presence.reserve('h1', 'call_a', AT, 0)).rejects.toThrow();
    await expect(presence.reserve('h1', 'call_a', AT, 5 * 60 * 60)).rejects.toThrow();
  });

  it('sweeps stale heartbeats and expired reservations', async () => {
    await presence.heartbeat('h1', AT);
    await presence.reserve('h1', 'call_a', AT, 30);
    await presence.heartbeat('h2', later(HEARTBEAT_TTL_SECONDS));
    expect(await presence.sweep(later(HEARTBEAT_TTL_SECONDS + 1))).toBe(2);
    expect(presence.rowOf('h1')).toMatchObject({ lastHeartbeatAt: null, reservationId: null });
    expect(presence.rowOf('h2')!.lastHeartbeatAt).not.toBeNull();
    expect(await presence.listOnlineUnreservedHostIds(later(HEARTBEAT_TTL_SECONDS + 1), 10)).toEqual(['h2']);
  });

  it('computes state from a stored row the same way for every adapter', () => {
    expect(presenceStateOf({ hostId: 'h', lastHeartbeatAt: AT, reservationId: 'c', reservationExpiresAt: later(1) }, AT)).toEqual({
      online: true,
      reserved: true,
      lastHeartbeatAt: AT,
    });
    expect(presenceStateOf({ hostId: 'h', lastHeartbeatAt: AT, reservationId: 'c', reservationExpiresAt: AT }, AT).reserved).toBe(false);
  });
});

describe('host availability endpoints', () => {
  let w: MarketplaceWorld;
  let api: ReturnType<typeof createAvailabilityHandlers>;
  const body = async (res: Response) => ({ status: res.status, json: await res.json() });
  const patch = (values: unknown) => api.patchMine(jsonRequest('https://app.test', values, 'PATCH'));

  beforeEach(() => {
    w = createMarketplaceWorld();
    api = createAvailabilityHandlers(w.deps);
  });

  it('moves OFFLINE → ONLINE (available) → BUSY → ONLINE → OFFLINE', async () => {
    const h = w.host();
    w.signIn(h.owner);
    expect((await body(await api.getMine())).json.data).toMatchObject({ state: 'OFFLINE', available: false, discoverable: true });
    expect((await body(await patch({ acceptingCalls: true }))).json.data).toMatchObject({ acceptingCalls: true, state: 'OFFLINE' });
    expect((await body(await api.heartbeat())).json.data).toMatchObject({ state: 'ONLINE', available: true, online: true });

    await w.presence.reserve(h.hostId, 'call_1', w.clock(), 60);
    expect((await body(await api.getMine())).json.data).toMatchObject({ state: 'BUSY', available: false });
    await w.presence.release(h.hostId, 'call_1');
    expect((await body(await api.getMine())).json.data).toMatchObject({ state: 'ONLINE', available: true });

    w.advance((HEARTBEAT_TTL_SECONDS + 1) * 1000);
    expect((await body(await api.getMine())).json.data).toMatchObject({ state: 'OFFLINE', available: false });
    await api.heartbeat();
    expect((await body(await api.offline())).json.data).toMatchObject({ state: 'OFFLINE', online: false });
  });

  it('keeps online separate from callable: online but not accepting calls is not available', async () => {
    const h = w.host();
    w.signIn(h.owner);
    expect((await body(await api.heartbeat())).json.data).toMatchObject({ state: 'ONLINE', acceptingCalls: false, available: false });
  });

  it('refuses to accept calls while the host is not discoverable, and says why', async () => {
    const h = w.host({ kyc: 'PENDING', profile: { profileImage: null } });
    w.signIn(h.owner);
    const res = await body(await patch({ acceptingCalls: true }));
    expect(res.status).toBe(403);
    expect(res.json.error).toMatchObject({ code: 'HOST_NOT_ELIGIBLE', details: { gaps: ['KYC_NOT_APPROVED', 'PHOTO_MISSING'] } });
    expect(w.market.settingsOf(h.hostId)?.acceptingCalls ?? false).toBe(false);
  });

  it('lets an approved host turn calls off even while not discoverable', async () => {
    const h = w.host({ settings: { acceptingCalls: true }, hidden: true });
    w.signIn(h.owner);
    expect((await body(await patch({ acceptingCalls: false }))).status).toBe(200);
    expect(w.market.settingsOf(h.hostId)?.acceptingCalls).toBe(false);
  });

  it('shows DISABLED when an accepting host loses eligibility, without changing their stored preference', async () => {
    const h = w.host({ settings: { acceptingCalls: true } });
    w.signIn(h.owner);
    await api.heartbeat();
    w.market.setHidden(h.hostId, true);
    const data = (await body(await api.getMine())).json.data;
    expect(data).toMatchObject({ state: 'DISABLED', available: false, acceptingCalls: true, gaps: ['REMOVED_BY_ADMIN'] });
  });

  it('refuses heartbeats and settings from suspended or unapproved hosts', async () => {
    const suspended = w.host({ owner: { status: 'SUSPENDED' } });
    w.signIn(suspended.owner);
    expect((await api.heartbeat()).status).toBe(403);
    expect((await patch({ acceptingCalls: true })).status).toBe(403);
    expect(w.presence.rowOf(suspended.hostId)).toBeUndefined();

    const pending = w.host({ profile: { verificationStatus: 'PENDING', isApproved: false } });
    w.signIn(pending.owner);
    const res = await body(await api.heartbeat());
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe('HOST_NOT_APPROVED');
    // An applicant can still see why they are disabled.
    expect((await body(await api.getMine())).json.data).toMatchObject({ state: 'DISABLED' });
  });

  it('requires at least one call type while accepting calls', async () => {
    const h = w.host({ settings: { acceptingCalls: true } });
    w.signIn(h.owner);
    expect((await patch({ audioEnabled: false })).status).toBe(200);
    expect((await patch({ videoEnabled: false })).status).toBe(422);
    expect((await patch({ acceptingCalls: false, videoEnabled: false })).status).toBe(200);
    expect((await patch({})).status).toBe(422);
    expect((await patch({ acceptingCalls: 'yes' })).status).toBe(422);
    expect((await patch({ busy: true })).status).toBe(422);
  });

  it('serializes concurrent partial updates so neither is lost', async () => {
    const h = w.host();
    w.signIn(h.owner);
    await Promise.all([patch({ audioEnabled: false }), patch({ acceptingCalls: true }), patch({ videoEnabled: true })]);
    expect(w.market.settingsOf(h.hostId)).toEqual({ acceptingCalls: true, audioEnabled: false, videoEnabled: true, acceptPaidCalls: true });
  });

  it('requires a session', async () => {
    expect((await api.getMine()).status).toBe(401);
    expect((await api.heartbeat()).status).toBe(401);
  });
});
