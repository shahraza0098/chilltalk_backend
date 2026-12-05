# ADR 0002: Presence behind an interface, Postgres adapter now, Redis later

Status: accepted (2026-11-23)

## Context
Hosts need online/offline presence, a "busy" state while in a call, and an atomic way for the
future call system to claim a host. The project has no Redis and no Socket.IO. `HostProfile` already
had `isOnline` and `lastHeartbeatAt` columns.

## Decision
- Split durable **call settings** (`HostAvailability`: accepting calls, audio, video) from ephemeral
  **presence** (heartbeats and reservations).
- Presence is a `PresenceService` interface: `heartbeat`, `getMany`, `listOnlineHostIds`, `reserve`,
  `extend`, `release`, `sweep`. The only implementation today stores rows in a new `HostPresence`
  table and evaluates expiry at read time. Reservations are one conditional `UPDATE`.
- `HostProfile.isOnline` / `lastHeartbeatAt` are not used: writing a heartbeat every 30 s to the main
  profile row would bump its `updatedAt` and contend with admin decisions that lock it. They stay in
  place (no destructive migrations) and are documented as legacy.
- The mobile app can send heartbeats and settings only. Busy/free is set by server-side call code.

## Consequences
- Correct expiry and atomic reservations today, but not real-time: clients poll and every heartbeat
  is a database write. Fine for development and low volume.
- Production at scale needs a `RedisPresenceService` (TTL keys, `SET NX PX` reservations, a set of
  online hosts for discovery) and Socket.IO push. The interface and tests are written for that swap.
