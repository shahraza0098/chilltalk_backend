import type { DevicePlatform, DeviceStore } from '../device-store';

type Row = { id: string; userId: string; platform: DevicePlatform; pushToken: string; isActive: boolean; lastUsedAt: Date };

/** In-memory `DeviceStore` with the same semantics as the Prisma one (unique token, moved on re-register). */
export class InMemoryDeviceStore implements DeviceStore {
  readonly rows = new Map<string, Row>();
  private nextId = 1;

  async register(userId: string, platform: DevicePlatform, pushToken: string, at: Date) {
    const existing = this.rows.get(pushToken);
    const row: Row = { id: existing?.id ?? `dev${this.nextId++}`, userId, platform, pushToken, isActive: true, lastUsedAt: at };
    this.rows.set(pushToken, row);
    return { id: row.id };
  }

  async deactivate(userId: string, pushToken: string) {
    const row = this.rows.get(pushToken);
    if (!row || row.userId !== userId || !row.isActive) return 0;
    row.isActive = false;
    return 1;
  }

  async deactivateTokens(pushTokens: string[]) {
    let changed = 0;
    for (const token of pushTokens) {
      const row = this.rows.get(token);
      if (row?.isActive) {
        row.isActive = false;
        changed += 1;
      }
    }
    return changed;
  }

  async activeTokens(userId: string) {
    return [...this.rows.values()].filter((r) => r.userId === userId && r.isActive).map((r) => r.pushToken);
  }
}
