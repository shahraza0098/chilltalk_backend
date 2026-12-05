# ADR 0004: Qualification computed from trusted connection events

Status: accepted (2026-11-23)

## Context
Monetization requires 3,600 seconds of verified free conversation. Client timers cannot be trusted;
webhooks can be duplicated, replayed or reordered; only the time both people were connected counts.

## Decision
- The calling module records raw participant JOINED/LEFT events, server side, as `CallEvent` rows
  keyed by the provider's event id (`eventKey`, unique). Duplicates are ignored at insert.
- When the call ends, `settleQualificationCall(callId)` rebuilds each participant's intervals from the
  events sorted by time, rejects invalid sequences, clips to the call's connected window, and counts
  the overlap of host and customer intervals.
- The result is one `HostQualificationEntry` per call (unique `callId`), including 0-second entries
  for excluded calls with the reason in `flags`. `completedSeconds` is incremented under a row lock
  on `HostQualification`.
- Fraud signals (`REPEATED_CUSTOMER`, `NEW_CUSTOMER_ACCOUNT`) are flagged for the admin, not
  auto-penalized, because no rule for them has been agreed.

## Consequences
- Settlement is deterministic and idempotent, whatever order events arrived in.
- Qualification depends on the future calling module writing `CallSession` rows and events; until
  then only test fixtures exercise it. No production call has been settled.
