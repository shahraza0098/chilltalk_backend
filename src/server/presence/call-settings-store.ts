import { db } from '@/prisma/db';
import type { HostCallSettings } from '@/server/discovery/discovery-rules';

/** Persistence for the host's own call settings (`HostAvailability`). Durable, unlike presence. */

export interface CallSettingsTx {
  /** The host's settings, row-locked until the transaction ends; created with the defaults if missing. */
  lockSettings(hostId: string): Promise<HostCallSettings>;
  saveSettings(hostId: string, settings: HostCallSettings): Promise<HostCallSettings>;
}

export interface CallSettingsStore {
  transaction<T>(fn: (tx: CallSettingsTx) => Promise<T>): Promise<T>;
}

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const COLUMNS = ['acceptingCalls', 'audioEnabled', 'videoEnabled', 'acceptPaidCalls'] as const;

export function prismaCallSettingsTx(tx: PrismaTx): CallSettingsTx {
  const { HostAvailability } = tx.orm.public;
  return {
    async lockSettings(hostId) {
      await HostAvailability.select('id').upsert({ create: { hostId }, update: {}, conflictOn: { hostId } });
      const row = await HostAvailability.select(...COLUMNS).where({ hostId }).forNoKeyUpdate().first();
      if (row === null) throw new Error('Host availability row disappeared inside its own transaction');
      return row;
    },
    async saveSettings(hostId, settings) {
      const row = await HostAvailability.where({ hostId }).select(...COLUMNS).update({ ...settings });
      if (row === null) throw new Error('Host availability row disappeared inside its own transaction');
      return row;
    },
  };
}

export const prismaCallSettingsStore: CallSettingsStore = {
  transaction(fn) {
    return db.transaction((tx) => fn(prismaCallSettingsTx(tx)));
  },
};
