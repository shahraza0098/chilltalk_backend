import { and } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';

/**
 * Push tokens of users' devices (`UserDevice`). A token identifies one app install; it belongs to
 * whoever signed in on that install last, so registering a known token moves it to the caller.
 */

export type DevicePlatform = 'android' | 'ios';

export interface DeviceStore {
  /** Upserts the token for this user, active, and returns the row id. */
  register(userId: string, platform: DevicePlatform, pushToken: string, at: Date): Promise<{ id: string }>;
  /** Deactivates this user's token (sign-out). Returns rows changed. */
  deactivate(userId: string, pushToken: string): Promise<number>;
  /** Deactivates tokens the push service reported as no longer valid. Returns rows changed. */
  deactivateTokens(pushTokens: string[]): Promise<number>;
  /** The user's active tokens. */
  activeTokens(userId: string): Promise<string[]>;
}

export const prismaDeviceStore: DeviceStore = {
  async register(userId, platform, pushToken, at) {
    return db.orm.public.UserDevice.select('id').upsert({
      create: { userId, platform, pushToken, isActive: true, lastUsedAt: at },
      update: { userId, platform, isActive: true, lastUsedAt: at },
      conflictOn: { pushToken },
    });
  },
  deactivate(userId, pushToken) {
    return db.orm.public.UserDevice.where({ userId, pushToken }).updateAndCount({ isActive: false });
  },
  deactivateTokens(pushTokens) {
    if (pushTokens.length === 0) return Promise.resolve(0);
    return db.orm.public.UserDevice.where((d) => and(d.pushToken.in(pushTokens), d.isActive.eq(true))).updateAndCount({ isActive: false });
  },
  async activeTokens(userId) {
    const rows = await db.orm.public.UserDevice.select('pushToken').where({ userId, isActive: true }).all();
    return rows.map((row) => row.pushToken);
  },
};
