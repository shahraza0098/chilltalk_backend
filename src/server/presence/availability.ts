import { z } from 'zod';
import { ApiError } from '@/lib/api/response';
import {
  callTypeEnabled,
  discoveryGaps,
  type CallType,
  type DiscoveryGap,
  type HostCallSettings,
  type HostFacts,
} from '@/server/discovery/discovery-rules';
import type { DiscoveryStore } from '@/server/discovery/discovery-store';
import { requireApprovedHost, requireHostApplicant, type HostAccessDeps } from '@/server/hosts/host-access';
import type { CallSettingsStore } from './call-settings-store';
import { HEARTBEAT_TTL_SECONDS, type HostPresenceState, type PresenceService } from './presence-service';

/**
 * Host availability: the host's call settings (durable) combined with presence (ephemeral) and
 * the visibility rule. Online never implies callable:
 *
 *   DISABLED  the host is not discoverable (not approved, KYC, restricted, removed by an admin, ...)
 *   BUSY      a live reservation holds the host (a call is being set up or in progress)
 *   ONLINE    a heartbeat within HEARTBEAT_TTL_SECONDS
 *   OFFLINE   otherwise
 *
 * `available` additionally needs the host to be accepting calls.
 */

export type AvailabilityState = 'OFFLINE' | 'ONLINE' | 'BUSY' | 'DISABLED';

export type HostAvailability = {
  state: AvailabilityState;
  acceptingCalls: boolean;
  /** Can take a call right now (of at least one enabled type). */
  available: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
};

/** Clients should send a heartbeat this often while the host app is open. */
export const HEARTBEAT_INTERVAL_SECONDS = 30;

export function computeAvailability(facts: HostFacts, presence: HostPresenceState): HostAvailability {
  const { settings } = facts;
  const state: AvailabilityState =
    discoveryGaps(facts).length > 0 ? 'DISABLED' : presence.reserved ? 'BUSY' : presence.online ? 'ONLINE' : 'OFFLINE';
  return {
    state,
    acceptingCalls: settings.acceptingCalls,
    available: state === 'ONLINE' && settings.acceptingCalls && (settings.audioEnabled || settings.videoEnabled),
    audioEnabled: settings.audioEnabled,
    videoEnabled: settings.videoEnabled,
  };
}

/** Whether a call of this type could start now, as far as availability goes. */
export function availableFor(availability: HostAvailability, callType: CallType): boolean {
  return availability.available && callTypeEnabled(availability, callType);
}

export type AvailabilityDeps = HostAccessDeps & {
  discovery: DiscoveryStore;
  presence: PresenceService;
  callSettings: CallSettingsStore;
  now?: () => Date;
};

const now = (deps: Pick<AvailabilityDeps, 'now'>) => deps.now?.() ?? new Date();

export const availabilityUpdateSchema = z
  .strictObject({
    acceptingCalls: z.boolean().optional(),
    audioEnabled: z.boolean().optional(),
    videoEnabled: z.boolean().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, 'Change at least one setting.');

export type AvailabilityUpdate = z.output<typeof availabilityUpdateSchema>;

function hostNotEligible(gaps: DiscoveryGap[]): ApiError {
  return new ApiError(403, 'HOST_NOT_ELIGIBLE', 'You cannot take calls until your host profile is approved and complete.', { gaps });
}

async function factsOf(deps: AvailabilityDeps, hostId: string): Promise<HostFacts> {
  const facts = (await deps.discovery.loadFacts([hostId])).get(hostId);
  if (facts === undefined) throw new Error(`Host ${hostId} has no facts`);
  return facts;
}

async function ownView(deps: AvailabilityDeps, facts: HostFacts) {
  const at = now(deps);
  const presence = (await deps.presence.getMany([facts.hostId], at)).get(facts.hostId)!;
  const gaps = discoveryGaps(facts);
  return {
    ...computeAvailability(facts, presence),
    online: presence.online,
    lastHeartbeatAt: presence.lastHeartbeatAt?.toISOString() ?? null,
    discoverable: gaps.length === 0,
    gaps,
    heartbeatIntervalSeconds: HEARTBEAT_INTERVAL_SECONDS,
    heartbeatTtlSeconds: HEARTBEAT_TTL_SECONDS,
  };
}

/** The caller's own availability, with the reasons they are not discoverable. Any host applicant. */
export async function getMyAvailability(deps: AvailabilityDeps, clerkUserId: string) {
  const { profile } = await requireHostApplicant(deps, clerkUserId);
  return ownView(deps, await factsOf(deps, profile.id));
}

/**
 * Changes the caller's call settings (approved hosts in good standing). Turning on `acceptingCalls`
 * needs the host to be discoverable; turning it off never does. Concurrent updates are serialized on the
 * settings row, so partial updates never lose each other's fields.
 */
export async function updateMyAvailability(deps: AvailabilityDeps, clerkUserId: string, input: AvailabilityUpdate) {
  const { profile } = await requireApprovedHost(deps, clerkUserId);
  await deps.callSettings.transaction(async (tx) => {
    const current = await tx.lockSettings(profile.id);
    const next: HostCallSettings = {
      ...current,
      acceptingCalls: input.acceptingCalls ?? current.acceptingCalls,
      audioEnabled: input.audioEnabled ?? current.audioEnabled,
      videoEnabled: input.videoEnabled ?? current.videoEnabled,
    };
    if (next.acceptingCalls && !next.audioEnabled && !next.videoEnabled) {
      throw new ApiError(422, 'VALIDATION_FAILED', 'Enable audio or video calls to accept calls.', {
        fieldErrors: { acceptingCalls: ['Enable audio or video first.'] },
      });
    }
    if (next.acceptingCalls && !current.acceptingCalls) {
      const gaps = discoveryGaps({ ...(await factsOf(deps, profile.id)), settings: next });
      if (gaps.length > 0) throw hostNotEligible(gaps);
    }
    await tx.saveSettings(profile.id, next);
  });
  return ownView(deps, await factsOf(deps, profile.id));
}

/** Presence heartbeat from the host app. Approved hosts only; a restricted host is refused. */
export async function recordHeartbeat(deps: AvailabilityDeps, clerkUserId: string) {
  const { profile } = await requireApprovedHost(deps, clerkUserId);
  await deps.presence.heartbeat(profile.id, now(deps));
  return ownView(deps, await factsOf(deps, profile.id));
}

/** The host app signed out or closed: offline now rather than after the heartbeat expires. */
export async function goOffline(deps: AvailabilityDeps, clerkUserId: string) {
  const { profile } = await requireHostApplicant(deps, clerkUserId);
  await deps.presence.goOffline(profile.id);
  return ownView(deps, await factsOf(deps, profile.id));
}
