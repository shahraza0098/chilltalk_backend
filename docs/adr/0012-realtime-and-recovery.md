# ADR 0012: LiveKit for media, Socket.IO for notifications, PostgreSQL for truth, BullMQ for recovery

Status: accepted (2026-11-24)

## Context
Calls need media (audio/video), real-time call notifications, distributed host reservations, and
recovery when a process dies mid-call. Next.js route handlers cannot hold websockets.

## Decision
- **PostgreSQL is the only source of truth** for calls and money. Every transition happens in a
  transaction with the call row locked. Two partial unique indexes refuse a second open call for one
  host or one customer at the database level.
- **LiveKit** carries media. Rooms are named from the server-generated call id; only the two
  participants get tokens (10 minutes, one room, no admin/create rights, microphone only for audio
  calls, camera too for video). The API secret never leaves the server. Webhooks are verified (JWT
  signed with the secret, carrying the body's SHA-256) before anything is read.
- **Socket.IO** runs as its own process (`pnpm realtime`) and only *notifies*. Sockets authenticate with
  the Clerk session token, verified server-side; the server alone joins each socket to `user:<id>`.
  The API publishes through `@socket.io/redis-emitter`; the server instances share events through the
  Redis adapter. On every (re)connection the server sends `call:sync` with the current call, so
  missed events cost nothing. Socket messages are never treated as proof of anything.
- **Redis** holds presence and host reservations (Lua scripts, TTLs) and backs Socket.IO and BullMQ.
  Losing Redis loses no call or money state.
- **BullMQ** (`pnpm worker`) runs the call sweep every 10 s plus per-call jobs (expiry checks,
  settlement with retries). Every job is idempotent. `POST /api/internal/calls/sweep` (bearer secret)
  runs the same sweep for environments without the worker.

## Consequences
- Three processes to deploy (Next.js, realtime, worker) plus Redis and LiveKit.
- After any restart, the sweep resumes every open call from PostgreSQL and settles any that ended.
