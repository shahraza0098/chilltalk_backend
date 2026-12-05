# ADR 0005: Monetization decision separate from qualification

Status: accepted (2026-11-23)

## Context
The initial schema stored one combined lifecycle in `HostQualification.status`
(`NOT_STARTED → QUALIFYING → QUALIFICATION_COMPLETED → PENDING_APPROVAL → ACTIVE → SUSPENDED`), with
`approvedAt/approvedBy` on the same row. Qualification progress and the admin decision change for
different reasons, by different actors, and need different fields (reason, version, reviewer).
Rejection had no state at all.

## Decision
- New `HostMonetization` table (one row per host once they request review) with its own enum
  `PENDING_REVIEW | ACTIVE | REJECTED | SUSPENDED`, a `version` for optimistic concurrency, the
  deciding admin, the reason and the activation time.
- `HostQualification.status` keeps only qualification values (`NOT_STARTED`, `QUALIFYING`,
  `QUALIFICATION_COMPLETED`), written only by settlement.
- `isMonetizationEligible` reads `HostMonetization.status = ACTIVE`.

## Consequences
- Statuses cannot drift into each other; each has one writer.
- The unused enum values and `HostQualification.approvedAt/approvedBy` remain (narrowing would need
  a destructive migration). There were no rows to migrate.
