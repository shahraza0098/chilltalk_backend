import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError } from '@/lib/api/response';
import type { CallNotifier } from '@/server/calls/call-signals';
import type { ClerkUserGateway } from '@/server/users/clerk-gateway';
import { snapshotFromClerkUser } from '@/server/users/clerk-user';
import { clerkUser } from '@/server/users/testing/fixtures';
import { InMemoryUserStore } from '@/server/users/testing/in-memory-user-store';
import { syncClerkUser } from '@/server/users/user-sync';
import { createDeviceHandlers } from './device-handlers';
import { createExpoPushSender, EXPO_PUSH_URL, type PushMessage } from './expo-push';
import { PushCallNotifier } from './push-call-notifier';
import { InMemoryDeviceStore } from './testing/in-memory-device-store';

const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

function request(method: string, body: unknown): Request {
  return new Request('https://app.test/api/users/me/devices', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

describe('/api/users/me/devices', () => {
  let users: InMemoryUserStore;
  let devices: InMemoryDeviceStore;
  let signedInAs: string | null;
  let handlers: ReturnType<typeof createDeviceHandlers>;

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    users = new InMemoryUserStore();
    devices = new InMemoryDeviceStore();
    await syncClerkUser(users, snapshotFromClerkUser(clerkUser({ id: 'clerk_1' })));
    await syncClerkUser(users, snapshotFromClerkUser(clerkUser({ id: 'clerk_2', email: 'b@example.com' })));
    signedInAs = 'clerk_1';
    const clerk = { getUser: vi.fn<ClerkUserGateway['getUser']>(async () => null), updateName: vi.fn<ClerkUserGateway['updateName']>() };
    handlers = createDeviceHandlers({
      store: users,
      clerk,
      devices,
      requireClerkUserId: async () => {
        if (signedInAs === null) throw new ApiError(401, 'UNAUTHENTICATED', 'You must be signed in.');
        return signedInAs;
      },
    });
  });

  const userIdOf = async (clerkId: string) => (await users.findByClerkId(clerkId))!.id;

  it('registers the caller’s token', async () => {
    const res = await handlers.register(request('POST', { pushToken: TOKEN_A, platform: 'android' }));
    expect(res.status).toBe(200);
    expect(await devices.activeTokens(await userIdOf('clerk_1'))).toEqual([TOKEN_A]);
  });

  it('moves a token to whoever registers it last (account switch on one phone)', async () => {
    await handlers.register(request('POST', { pushToken: TOKEN_A, platform: 'android' }));
    signedInAs = 'clerk_2';
    await handlers.register(request('POST', { pushToken: TOKEN_A, platform: 'android' }));
    expect(await devices.activeTokens(await userIdOf('clerk_1'))).toEqual([]);
    expect(await devices.activeTokens(await userIdOf('clerk_2'))).toEqual([TOKEN_A]);
  });

  it('unregisters only the caller’s own token', async () => {
    await handlers.register(request('POST', { pushToken: TOKEN_A, platform: 'android' }));
    signedInAs = 'clerk_2';
    const other = await handlers.unregister(request('DELETE', { pushToken: TOKEN_A }));
    expect((await other.json()).data).toEqual({ removed: false });
    signedInAs = 'clerk_1';
    const own = await handlers.unregister(request('DELETE', { pushToken: TOKEN_A }));
    expect((await own.json()).data).toEqual({ removed: true });
    expect(await devices.activeTokens(await userIdOf('clerk_1'))).toEqual([]);
  });

  it('refuses anything that is not an Expo push token, extra fields, and anonymous callers', async () => {
    expect((await handlers.register(request('POST', { pushToken: 'fcm-raw-token', platform: 'android' }))).status).toBe(422);
    expect((await handlers.register(request('POST', { pushToken: TOKEN_A, platform: 'android', userId: 'someone' }))).status).toBe(422);
    signedInAs = null;
    expect((await handlers.register(request('POST', { pushToken: TOKEN_A, platform: 'android' }))).status).toBe(401);
  });
});

describe('PushCallNotifier', () => {
  const now = new Date('2026-12-04T10:00:00.000Z');
  let devices: InMemoryDeviceStore;
  let sent: PushMessage[];
  let inner: { toUser: Mock<CallNotifier['toUser']> };
  let notifier: PushCallNotifier;

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(async () => {
    devices = new InMemoryDeviceStore();
    await devices.register('host-user', 'android', TOKEN_A, now);
    await devices.register('customer-user', 'android', TOKEN_B, now);
    sent = [];
    inner = { toUser: vi.fn<CallNotifier['toUser']>() };
    notifier = new PushCallNotifier(inner, {
      devices,
      push: { send: async (messages) => void sent.push(...messages) },
      customerIdOf: async () => 'customer-user',
      now: () => now,
    });
  });

  it('always forwards to the socket notifier', () => {
    notifier.toUser('host-user', 'call:started', { callId: 'c1' });
    expect(inner.toUser).toHaveBeenCalledWith('host-user', 'call:started', { callId: 'c1' });
  });

  it('pushes an incoming call to the host that expires with the ring', async () => {
    notifier.toUser('host-user', 'call:incoming', { callId: 'c1', callType: 'VIDEO', free: true, expiresAt: '2026-12-04T10:00:45.000Z', billingMode: 'FREE_QUALIFICATION' });
    await flush();
    expect(sent).toEqual([
      expect.objectContaining({
        to: TOKEN_A,
        title: 'Incoming video call',
        priority: 'high',
        ttl: 45,
        channelId: 'incoming_calls',
        data: { type: 'incoming_call', callId: 'c1', callType: 'VIDEO', expiresAt: '2026-12-04T10:00:45.000Z' },
      }),
    ]);
  });

  it('never pushes an already expired incoming call', async () => {
    notifier.toUser('host-user', 'call:incoming', { callId: 'c1', callType: 'AUDIO', free: false, expiresAt: '2026-12-04T09:59:59.000Z' });
    await flush();
    expect(sent).toEqual([]);
  });

  it('tells only the host about a missed call', async () => {
    notifier.toUser('customer-user', 'call:cancelled', { callId: 'c1', status: 'MISSED', reason: 'NO_ANSWER' });
    notifier.toUser('host-user', 'call:cancelled', { callId: 'c1', status: 'MISSED', reason: 'NO_ANSWER' });
    notifier.toUser('host-user', 'call:cancelled', { callId: 'c2', status: 'CANCELLED', reason: 'CUSTOMER_CANCELLED' });
    await flush();
    expect(sent.map((m) => [m.to, m.title])).toEqual([[TOKEN_A, 'Missed call']]);
  });

  it('a failing push never breaks the call notification', async () => {
    const failing = new PushCallNotifier(inner, { devices, push: { send: async () => Promise.reject(new Error('down')) }, customerIdOf: async () => null, now: () => now });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => failing.toUser('host-user', 'call:incoming', { callId: 'c1', expiresAt: '2026-12-04T10:00:45.000Z' })).not.toThrow();
    await flush();
    expect(inner.toUser).toHaveBeenCalled();
  });
});

describe('Expo push sender', () => {
  it('posts to Expo and deactivates tokens reported as unregistered', async () => {
    const devices = new InMemoryDeviceStore();
    await devices.register('u1', 'android', TOKEN_A, new Date());
    await devices.register('u1', 'android', TOKEN_B, new Date());
    const fetchMock = vi.fn(async () =>
      Response.json({ data: [{ status: 'ok', id: 't1' }, { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }] }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sender = createExpoPushSender({ devices, accessToken: 'expo-token', fetch: fetchMock as unknown as typeof fetch });
    const base = { title: 't', body: 'b', data: {}, channelId: 'incoming_calls', priority: 'high' as const, ttl: 30 };
    await sender.send([{ ...base, to: TOKEN_A }, { ...base, to: TOKEN_B }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(EXPO_PUSH_URL);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer expo-token');
    expect(await devices.activeTokens('u1')).toEqual([TOKEN_A]);
  });

  it('swallows network failures', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sender = createExpoPushSender({ devices: new InMemoryDeviceStore(), fetch: (async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch });
    await expect(sender.send([{ to: TOKEN_A, title: 't', body: 'b', data: {}, channelId: 'x', priority: 'high', ttl: 10 }])).resolves.toBeUndefined();
  });
});
