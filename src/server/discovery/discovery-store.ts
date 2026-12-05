import { and, or } from '@prisma/orm-postgres/orm-client';
import { db } from '@/prisma/db';
import type { AdminAuditEntry } from '@/server/admin/admin-audit';
import { BIO_MIN_LENGTH } from '@/server/hosts/host-profile';
import type { HostCategoryRef } from '@/server/hosts/host-store';
import type { StoredUser } from '@/server/users/user-store';
import { DEFAULT_CALL_SETTINGS, type CallType, type HostFacts } from './discovery-rules';

/**
 * Persistence for discovery. Search applies the visibility rule of `discovery-rules.ts` in SQL so
 * that paging and totals are exact; everything else loads `HostFacts` in a fixed number of batched
 * queries (no per-host queries).
 */

export type DiscoverySort = 'newest' | 'name';

export type DiscoverySearch = {
  /** The signed-in customer: their own host profile and hosts they block (or that block them) are excluded. */
  viewerUserId: string;
  /** Substring of the display name, case-insensitive. */
  q?: string;
  categorySlug?: string;
  language?: string;
  callType?: CallType;
  /** When set, only these hosts (e.g. the hosts currently online). */
  hostIds?: readonly string[];
  /** Only hosts whose call settings accept calls. */
  acceptingCallsOnly?: boolean;
  sort: DiscoverySort;
  limit: number;
  offset: number;
};

export type DiscoveryOwner = Pick<StoredUser, 'id' | 'role' | 'status' | 'deletedAt'>;

export type DiscoveryHiddenState = {
  discoveryHiddenAt: Date | null;
  discoveryHiddenBy: string | null;
  discoveryHiddenReason: string | null;
};

export interface DiscoveryTx {
  /** The user, row-locked until the transaction ends, or null. */
  lockUser(userId: string): Promise<DiscoveryOwner | null>;
  /** The host profile's discovery state, row-locked, or null. */
  lockHost(hostId: string): Promise<({ id: string; userId: string } & DiscoveryHiddenState) | null>;
  setDiscoveryHidden(hostId: string, values: DiscoveryHiddenState): Promise<void>;
  appendAudit(entry: AdminAuditEntry): Promise<void>;
}

export interface DiscoveryStore {
  /** One page of discoverable host ids in display order, and the total across pages. */
  search(filter: DiscoverySearch): Promise<{ hostIds: string[]; total: number }>;
  /** Facts for each existing host among `hostIds`. */
  loadFacts(hostIds: readonly string[]): Promise<Map<string, HostFacts>>;
  findHostIdByUser(userId: string): Promise<string | null>;
  /** Active categories per host, by name. */
  listActiveCategories(hostIds: readonly string[]): Promise<Map<string, HostCategoryRef[]>>;
  /** True when either user blocks the other. */
  isBlockedBetween(userA: string, userB: string): Promise<boolean>;
  transaction<T>(fn: (tx: DiscoveryTx) => Promise<T>): Promise<T>;
}

type PrismaTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Queryable = Pick<typeof db, 'orm' | 'raw' | 'query'>;

function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The discovery query. Optional filters are passed as '' when unused so the statement text is
 * fixed; ORDER BY is chosen from a closed set by the `sort` parameter, never from request text.
 */
function searchPlan(q: Queryable, filter: DiscoverySearch) {
  const term = filter.q ?? '';
  const ids = filter.hostIds === undefined ? '' : filter.hostIds.join(',');
  return q.raw.sql`
    SELECT h."id" AS "hostId", COUNT(*) OVER () AS "total"
    FROM "HostProfile" h
    JOIN "User" u ON u."id" = h."userId"
    JOIN "HostKycApplication" k ON k."hostId" = h."id"
    LEFT JOIN "HostMonetization" m ON m."hostId" = h."id"
    LEFT JOIN "HostAvailability" a ON a."hostId" = h."id"
    WHERE h."verificationStatus" = 'APPROVED' AND h."isApproved" AND h."discoveryHiddenAt" IS NULL
      AND k."status" = 'APPROVED'
      AND u."deletedAt" IS NULL AND u."status" NOT IN ('SUSPENDED', 'BLOCKED')
      AND h."bio" IS NOT NULL AND char_length(btrim(h."bio", ' ' || chr(9) || chr(10) || chr(13))) >= ${BIO_MIN_LENGTH}
      AND cardinality(h."languages") > 0
      AND h."profileImage" IS NOT NULL
      AND (m."status" IS NULL OR m."status" <> 'SUSPENDED')
      AND h."userId" <> ${filter.viewerUserId}
      AND NOT EXISTS (
        SELECT 1 FROM "UserBlock" b
        WHERE (b."blockerId" = ${filter.viewerUserId} AND b."blockedId" = h."userId")
           OR (b."blockerId" = h."userId" AND b."blockedId" = ${filter.viewerUserId}))
      AND (${term} = '' OR u."name" ILIKE ${likePattern(term)})
      AND (${filter.language ?? ''} = '' OR h."languages" @> ARRAY[${filter.language ?? ''}]::text[])
      AND (${filter.categorySlug ?? ''} = '' OR EXISTS (
        SELECT 1 FROM "HostCategory" hc JOIN "Category" c ON c."id" = hc."categoryId"
        WHERE hc."hostId" = h."id" AND c."slug" = ${filter.categorySlug ?? ''} AND c."isActive"))
      AND (${filter.callType ?? ''} = ''
        OR (${filter.callType ?? ''} = 'AUDIO' AND COALESCE(a."audioEnabled", true))
        OR (${filter.callType ?? ''} = 'VIDEO' AND COALESCE(a."videoEnabled", true)))
      AND (${ids} = '' OR h."id" = ANY(string_to_array(${ids}, ',')))
      AND (${filter.acceptingCallsOnly ? 'yes' : ''} = '' OR COALESCE(a."acceptingCalls", false))
    ORDER BY
      CASE WHEN ${filter.sort} = 'name' THEN lower(u."name") END ASC,
      CASE WHEN ${filter.sort} = 'newest' THEN h."applicationReviewedAt" END DESC NULLS LAST,
      h."id" ASC
    LIMIT ${filter.limit} OFFSET ${filter.offset}`
    .returnsRow({ hostId: 'pg/text@1', total: 'pg/int8@1' })
    .build();
}

/** Facts for each existing host among `hostIds`, in five batched queries. Works inside a transaction. */
export async function loadHostFacts(q: Queryable, hostIds: readonly string[]): Promise<Map<string, HostFacts>> {
  const facts = new Map<string, HostFacts>();
  if (hostIds.length === 0) return facts;
  const ids = [...new Set(hostIds)];
  const { User, HostProfile, HostKycApplication, HostMonetization, HostAvailability } = q.orm.public;
  const profiles = await HostProfile.select(
    'id',
    'userId',
    'bio',
    'profileImage',
    'languages',
    'verificationStatus',
    'isApproved',
    'applicationReviewedAt',
    'discoveryHiddenAt',
  )
    .where((h) => h.id.in(ids))
    .all();
  if (profiles.length === 0) return facts;
  const users = await User.select('id', 'name', 'status', 'deletedAt')
    .where((u) => u.id.in(profiles.map((p) => p.userId)))
    .all();
  const kyc = await HostKycApplication.select('hostId', 'status').where((k) => k.hostId.in(ids)).all();
  const monetization = await HostMonetization.select('hostId', 'status').where((m) => m.hostId.in(ids)).all();
  const settings = await HostAvailability.select('hostId', 'acceptingCalls', 'audioEnabled', 'videoEnabled', 'acceptPaidCalls')
    .where((a) => a.hostId.in(ids))
    .all();

  const userById = new Map(users.map((u) => [u.id, u]));
  const kycByHost = new Map(kyc.map((k) => [k.hostId, k.status]));
  const monetizationByHost = new Map(monetization.map((m) => [m.hostId, m.status]));
  const settingsByHost = new Map(settings.map((s) => [s.hostId, s]));
  for (const profile of profiles) {
    const owner = userById.get(profile.userId);
    if (owner === undefined) continue;
    const s = settingsByHost.get(profile.id);
    facts.set(profile.id, {
      hostId: profile.id,
      userId: profile.userId,
      displayName: owner.name,
      ownerStatus: owner.status,
      ownerDeletedAt: owner.deletedAt,
      verificationStatus: profile.verificationStatus,
      isApproved: profile.isApproved,
      approvedAt: profile.applicationReviewedAt,
      kycStatus: kycByHost.get(profile.id) ?? null,
      discoveryHiddenAt: profile.discoveryHiddenAt,
      bio: profile.bio,
      languages: [...profile.languages],
      profileImage: profile.profileImage,
      monetizationStatus: monetizationByHost.get(profile.id) ?? null,
      settings: s
        ? { acceptingCalls: s.acceptingCalls, audioEnabled: s.audioEnabled, videoEnabled: s.videoEnabled, acceptPaidCalls: s.acceptPaidCalls }
        : { ...DEFAULT_CALL_SETTINGS },
    });
  }
  return facts;
}

/** Exported for database smoke checks; application code goes through `prismaDiscoveryStore`. */
export function prismaDiscoveryQueries(q: Queryable): Omit<DiscoveryStore, 'transaction'> {
  const { HostProfile, HostCategory, Category, UserBlock } = q.orm.public;
  return {
    async search(filter) {
      if (filter.hostIds !== undefined && filter.hostIds.length === 0) return { hostIds: [], total: 0 };
      const rows = await q.query(searchPlan(q, filter));
      return { hostIds: rows.map((r) => r.hostId), total: rows.length === 0 ? 0 : Number(rows[0]!.total) };
    },
    loadFacts(hostIds) {
      return loadHostFacts(q, hostIds);
    },
    async findHostIdByUser(userId) {
      const row = await HostProfile.select('id').where({ userId }).first();
      return row?.id ?? null;
    },
    async listActiveCategories(hostIds) {
      const result = new Map<string, HostCategoryRef[]>();
      if (hostIds.length === 0) return result;
      const links = await HostCategory.select('hostId', 'categoryId')
        .where((hc) => hc.hostId.in([...hostIds]))
        .all();
      if (links.length === 0) return result;
      const categories = await Category.select('id', 'name', 'slug')
        .where((c) => and(c.id.in([...new Set(links.map((l) => l.categoryId))]), c.isActive.eq(true)))
        .all();
      const byId = new Map(categories.map((c) => [c.id, c]));
      for (const link of links) {
        const category = byId.get(link.categoryId);
        if (category === undefined) continue;
        result.set(link.hostId, [...(result.get(link.hostId) ?? []), category]);
      }
      for (const list of result.values()) list.sort((a, b) => a.name.localeCompare(b.name));
      return result;
    },
    async isBlockedBetween(userA, userB) {
      const row = await UserBlock.select('id')
        .where((b) => or(and(b.blockerId.eq(userA), b.blockedId.eq(userB)), and(b.blockerId.eq(userB), b.blockedId.eq(userA))))
        .first();
      return row !== null;
    },
  };
}

export function prismaDiscoveryTx(tx: PrismaTx): DiscoveryTx {
  const { User, HostProfile, AdminAuditLog } = tx.orm.public;
  return {
    lockUser(userId) {
      return User.select('id', 'role', 'status', 'deletedAt').where({ id: userId }).forNoKeyUpdate().first();
    },
    lockHost(hostId) {
      return HostProfile.select('id', 'userId', 'discoveryHiddenAt', 'discoveryHiddenBy', 'discoveryHiddenReason')
        .where({ id: hostId })
        .forNoKeyUpdate()
        .first();
    },
    async setDiscoveryHidden(hostId, values) {
      await HostProfile.where({ id: hostId }).updateAndCount(values);
    },
    async appendAudit(entry) {
      await AdminAuditLog.create({
        adminId: entry.actorId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        oldValues: entry.oldValues ?? null,
        newValues: entry.newValues ?? null,
      });
    },
  };
}

export const prismaDiscoveryStore: DiscoveryStore = {
  ...prismaDiscoveryQueries(db),
  transaction(fn) {
    return db.transaction((tx) => fn(prismaDiscoveryTx(tx)));
  },
};
