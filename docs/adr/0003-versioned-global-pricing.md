# ADR 0003: Global, versioned, admin-controlled pricing

Status: accepted (2026-11-23)

## Context
Prices (audio and video coins per minute) and the platform commission must be configurable by admins,
never by hosts or clients, and calls must keep the prices they started with. Candidate stores: the
existing `PlatformSetting` key/JSON table, the existing per-host `HostPricing` table, or a new table.

## Decision
A new append-only `PricingVersion` table with typed integer columns: coins per minute, INR value of
a coin in paise, commission in basis points, billing interval in seconds, `effectiveFrom`, author and
reason. The current version is the latest whose `effectiveFrom` has passed. Host share is derived
(`10000 − bps`), never stored. Calls snapshot the version into `CallSession`'s existing rate columns
and the new `pricingVersionId`.

Rejected: `PlatformSetting` (untyped JSON, no history, no integrity); `HostPricing` (per-host; the
agreed model is global, and per-host overrides would need limits not yet defined).

## Consequences
- History and audit for free; scheduled changes possible; updates are optimistic (`expectedLatestVersion`).
- No prices exist until an admin creates the first version. Paid calls are ineligible until then.
  The example figures (20/30 coins, 30%) are not in code.
- `HostPricing` and `PlatformSetting` remain unused.
