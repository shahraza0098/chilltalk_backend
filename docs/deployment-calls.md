# Deploying calls: LiveKit, Redis, Socket.IO and the worker

Calls need three processes from this repository plus two services:

| Component | Command / service | Purpose |
|---|---|---|
| API (Next.js) | `pnpm build && pnpm start` | Call actions, LiveKit webhook, sweep endpoint |
| Realtime | `pnpm realtime` | Socket.IO notifications (port `REALTIME_PORT`, default 3002) |
| Worker | `pnpm worker` | BullMQ: 10 s call sweep, expiry checks, settlement retries |
| Redis 7+ | managed or container | Presence, host reservations, Socket.IO adapter, BullMQ |
| LiveKit | LiveKit Cloud or self-hosted | Media rooms, participant webhooks |

PostgreSQL (Supabase) remains the source of truth; Redis and LiveKit hold no state that billing depends on.

## Environment variables

| Variable | Used by | Notes |
|---|---|---|
| `LIVEKIT_URL` | API, worker | `wss://<project>.livekit.cloud`; also given to the apps |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | API, worker | Server only. Never in the mobile app. Rotate if exposed |
| `REDIS_URL` | all three | `redis://:<password>@host:port/0` (`rediss://` for TLS) |
| `CLERK_SECRET_KEY` | API, realtime | Realtime verifies session tokens with it |
| `CLERK_AUTHORIZED_PARTIES` | realtime | Optional comma list of allowed `azp` origins |
| `REALTIME_PORT`, `REALTIME_CORS_ORIGINS` | realtime | CORS only matters for browsers; native apps send no origin |
| `CALLS_SWEEP_SECRET` | API | 32+ random chars; enables `POST /api/internal/calls/sweep` |
| `DATABASE_URL` | all three | As before |
| `EXPO_ACCESS_TOKEN` | API, worker | Optional. Only if "enhanced push security" is enabled on Expo. Push goes through Expo's push service to FCM; the Firebase key is stored on EAS, not here |
| `PUSH_NOTIFICATIONS` | API, worker | `off` disables push sending (incoming/missed-call notifications) |

## LiveKit

1. Create a project and an API key (LiveKit Cloud → Settings → API keys). Put the URL, key and secret in
   the server environment. Check them with `pnpm exec tsx scripts/livekit-check.mts` (creates, lists and
   deletes a test room and issues a token; prints no secrets).
2. **Webhooks**: LiveKit Cloud → Settings → Webhooks → add `https://<api-host>/api/webhooks/livekit`,
   signed with the same API key. Events used: `participant_joined`, `participant_left`, `room_finished`.
   The endpoint verifies the signature on the raw body; anything unsigned or altered gets 401.
3. Rooms are created by the API on accept (`maxParticipants: 2`, empty timeout 60 s) and deleted when a
   call ends.

## Redis

- Development: the `chilltalk-redis` container (`redis:7`, bound to `127.0.0.1:6380`, password, AOF on).
  Check with `pnpm redis:check`.
- Production: a managed Redis with TLS and a password, not reachable from the internet, `maxmemory-policy
  noeviction` (BullMQ requires it), persistence on.

## Socket.IO (realtime)

- Run one or more `pnpm realtime` instances behind a load balancer that supports websockets. With several
  instances, enable sticky sessions only if you allow the polling transport; the apps should use the
  `websocket` transport.
- Apps connect with `io(REALTIME_URL, { auth: { token: <Clerk session token> }, transports: ['websocket'] })`
  and listen for `call:*` events. On every connect the server sends `call:sync` with the current call.
- Health: `GET /health` → `{ "ok": true }`.

## Worker

- Run at least one `pnpm worker`. BullMQ keeps a single repeating sweep (`calls-sweep`) however many
  workers run; per-call jobs are deduplicated by job id.
- Without the worker, schedule `POST /api/internal/calls/sweep` every 10–15 s with
  `Authorization: Bearer $CALLS_SWEEP_SECRET`.

## Network

- API: public HTTPS (apps and LiveKit webhooks). Realtime: public WSS. Worker: outbound only.
- Redis and PostgreSQL: private network only. LiveKit Cloud handles media ports (UDP/TCP/TURN); a
  self-hosted LiveKit needs its documented UDP port range and TURN/TLS open.

## Monitoring and recovery

- Logs are JSON lines. Watch for `Settlement failed`, `Call sweep failed for a call`,
  `LiveKit webhook rejected`, `Call settled with an invalid event sequence`.
- Calls stuck open or ended but unsettled are found by the sweep (`listForSweep`) and repaired; after a
  restart nothing else is needed. `CallSession.settlementError` shows calls that need attention.
- Billing reconciliation: every billed interval has a `CallCharge` row and one balanced journal; wallet
  integrity (`GET`-style check via `POST /api/admin/payments/reconcile`) compares wallets with ledger,
  lots and holds.
