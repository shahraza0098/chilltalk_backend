import { z } from 'zod';
import { getOrProvisionUser, type UserProfileDeps } from '@/server/users/user-profile';
import { accountRestricted, isInGoodStanding } from '@/server/hosts/host-access';
import type { DeviceStore } from './device-store';

/**
 * `POST`/`DELETE /api/users/me/devices`: the caller registers or removes this install's Expo push
 * token. Identity comes only from the Clerk session; a token is moved to whoever registers it last.
 */

export type DeviceDeps = UserProfileDeps & { devices: DeviceStore; now?: () => Date };

/** `ExponentPushToken[...]` (current) or `ExpoPushToken[...]`. Anything else is not an Expo token. */
const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/;

export const registerDeviceSchema = z.strictObject({
  pushToken: z.string().max(256).regex(EXPO_TOKEN, 'Not an Expo push token.'),
  platform: z.enum(['android', 'ios']),
});

export const unregisterDeviceSchema = z.strictObject({
  pushToken: z.string().max(256).regex(EXPO_TOKEN, 'Not an Expo push token.'),
});

export async function registerDevice(deps: DeviceDeps, clerkUserId: string, input: z.output<typeof registerDeviceSchema>) {
  const user = await getOrProvisionUser(deps, clerkUserId);
  if (!isInGoodStanding(user)) throw accountRestricted();
  const { id } = await deps.devices.register(user.id, input.platform, input.pushToken, deps.now?.() ?? new Date());
  return { deviceId: id, active: true };
}

export async function unregisterDevice(deps: DeviceDeps, clerkUserId: string, input: z.output<typeof unregisterDeviceSchema>) {
  const user = await getOrProvisionUser(deps, clerkUserId);
  const changed = await deps.devices.deactivate(user.id, input.pushToken);
  return { removed: changed > 0 };
}
