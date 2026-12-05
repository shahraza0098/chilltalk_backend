# ADR 0006: Discovery visibility in one SQL statement, mirrored by a TypeScript rule

Status: accepted (2026-11-23)

## Context
Discovery filters across host profile, user, KYC, monetization and availability, plus categories
and blocks, on a text array (languages), and needs a correct total for pagination. The Prisma 8 ORM
lane has no array-contains filter and no joins, and filtering in JavaScript would break pagination
or load whole tables.

## Decision
- The Postgres discovery store uses one raw SQL statement (Prisma's `db.raw.sql`, parameterized)
  with joins, `@>` for languages, `EXISTS` for categories and blocks, a closed set of `ORDER BY`
  clauses, and `COUNT(*) OVER ()` for the total.
- `discoveryGaps()` (TypeScript) is the canonical rule, used for single-host decisions and for
  explaining to a host why they are hidden. The in-memory store uses it for lists.
- A database smoke script runs the SQL against fixtures covering each rule and checks it agrees
  with `discoveryGaps()`.

## Consequences
- The visibility rule is written twice (SQL and TypeScript); the parity check guards it, and any
  change must update both.
- Raw SQL is limited to this read path. Writes use the ORM.
