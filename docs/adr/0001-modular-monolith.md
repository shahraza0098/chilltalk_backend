# ADR 0001: Modular monolith with store ports

Status: accepted (2026-11-23)

## Context
Steps 9–13 add six domains (discovery, presence, pricing, call eligibility, qualification,
monetization) that share transactions with existing ones (hosts, KYC, admin audit). Calling, wallet,
payments and payouts follow.

## Decision
Keep one Next.js application. Each domain is a folder under `src/server/` with handlers, a service,
a store interface with a Prisma implementation, and an in-memory test double. Cross-domain calls are
plain function calls; domains share the database and transactions. No message bus, no separate
services.

## Consequences
- Rules that span domains (e.g. monetization activation re-checking KYC, application and qualification)
  run in one Postgres transaction with row locks instead of distributed coordination.
- Services are unit-tested against in-memory stores; Prisma stores are checked with rolled-back
  database smoke scripts.
- Socket.IO and LiveKit webhooks will be new entry points into the same services. If a Socket.IO
  server must run as a separate process, it gets its own entry point that imports these modules.
