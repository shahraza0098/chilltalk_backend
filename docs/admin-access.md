# Administrator access: provisioning and authorization

## How admin access is decided

Every `/api/admin/*` request goes through `requireAdmin` (`src/server/admin/admin-access.ts`)
before any input is read. All of these must hold:

1. **Valid Clerk session.** `auth()` verifies the session token (cookie for web, `Authorization: Bearer` for mobile).
2. **Database user with `role = ADMIN`.** Read from Postgres on every request, so granting or revoking
   applies on the next request. Client roles, Clerk public/private metadata, request bodies and URL
   ids are never consulted.
3. **Account in good standing.** Not `SUSPENDED`, `BLOCKED` or deleted.

Decisions re-check the role under the application row lock, and an administrator can never review
their own KYC. A suspended, blocked or deleted administrator who tries an admin API is refused and
recorded in `AdminAuditLog` (`ADMIN_ACCESS_DENIED_RESTRICTED`), at most once per 10 minutes.

| Route | Protection |
|---|---|
| `GET /api/admin/kyc` | `requireAdmin` |
| `GET /api/admin/kyc/:id` (signed document links) | `requireAdmin` |
| `POST /api/admin/kyc/:id/approve` | `requireAdmin` + role re-check under lock + no self-review |
| `POST /api/admin/kyc/:id/reject` | same |
| `POST /api/admin/kyc/:id/request-resubmission` | same |

| `GET /api/admin/hosts` | `requireAdmin` |
| `GET /api/admin/hosts/:hostId` | `requireAdmin` (documents only via the KYC endpoint) |
| `POST /api/admin/hosts/:hostId/approve` | `requireAdmin` + role re-check under lock + no self-review |
| `POST /api/admin/hosts/:hostId/reject` | same |
| `POST /api/admin/hosts/:hostId/request-resubmission` | same |
| `POST /api/admin/hosts/:hostId/reopen` | same (reverses a decision) |
| `POST /api/admin/kyc/:applicationId/reopen` | same (reverses a KYC approval or rejection) |
| `GET /api/admin/host-profile-changes`, `GET …/:revisionId` | `requireAdmin` |
| `POST /api/admin/host-profile-changes/:revisionId/approve`, `…/reject` | same + no self-moderation |
| `POST /api/admin/hosts/:hostId/discovery/hide`, `…/restore` | `requireAdmin` + role re-check under lock + no self-moderation |
| `GET /api/admin/pricing` | `requireAdmin` |
| `POST /api/admin/pricing` | `requireAdmin` + role re-check under lock + `expectedLatestVersion` |
| `GET /api/admin/monetization`, `GET …/:hostId` | `requireAdmin` |
| `POST /api/admin/monetization/:hostId/activate`, `…/reject`, `…/suspend` | `requireAdmin` + role re-check under lock + no self-review + `expectedVersion` |

| `GET`/`POST /api/admin/coin-packages`, `PATCH …/:packageId` | `requireAdmin` + role re-check under lock + `expectedVersion` (edits) |
| `GET /api/admin/wallets/:userId`, `GET …/transactions` | `requireAdmin` |
| `POST /api/admin/wallets/:userId/adjustments` | `requireAdmin` + role re-check under lock + mandatory reason + not own wallet |
| `GET /api/admin/payments/orders`, `…/:orderId`, `/refunds`, `/webhook-events` | `requireAdmin` |
| `POST /api/admin/payments/orders/:orderId/refunds` | `requireAdmin` + role re-check under lock + reason + idempotency key |
| `POST /api/admin/payments/reconcile` | `requireAdmin` (audited) |
| `POST /api/admin/payments/sandbox/events` | `requireAdmin`; sandbox provider only |

`POST /api/webhooks/payments/:provider` is not an admin route: it is authenticated by the provider's
signature (see `system-design.md` §16).

Discovery, availability, pricing, qualification, monetization, wallet and payments are described in
[`system-design.md`](system-design.md).

`/api/internal/kyc/scan-sweep` is not an admin route; it is protected by `KYC_SCAN_SWEEP_SECRET`.

## Admin console (`/admin`)

The web console in `src/app/admin` is a client of the admin API above. It adds no business rules and
no new way to change data. It uses the app's existing Clerk instance and signs in at `/admin/sign-in`.
Signing in grants nothing by itself: only users whose database role is `ADMIN` get past the gate.

### Layers of access control

| Layer | Where | What it does |
|---|---|---|
| Proxy | `src/proxy.ts` | `clerkMiddleware` authenticates the request. A signed-out visitor to a console page is redirected to `/admin/sign-in?redirect_url=…`. `/admin/sign-in` (and its sub-paths) is excluded, so it cannot loop. This is a convenience, not the access control. |
| Console gate | `src/app/admin/(console)/layout.tsx` → `requireConsoleAdmin` → `requireAdmin` | Runs `requireAdmin` before anything console-specific renders, including the navigation. Signed out → sign-in; any other refusal → the ordinary 404 page, so customers cannot tell the console exists. |
| Page gate | `src/app/admin/_components/admin-only.tsx` | Next.js renders a page alongside its layouts, not after the layout gate, so a page's static text would otherwise be sent (hidden) to a signed-in non-admin. Every console page wraps all its content in `<AdminOnly>`, which runs the same check; the layout and page share one decision per request (React `cache`). A test fails if a page skips it. |
| Every read | `invokeAdminRead` (`src/app/admin/_lib/invoke-admin-read.ts`) | Server Components call the existing `/api/admin/*` GET handlers in-process, so `requireAdmin` runs on every read, including after client-side navigations that keep the layout mounted. |
| Every write | `adminMutation` (`src/app/admin/_lib/admin-mutation.ts`) | The browser calls the existing `/api/admin/*` routes, so their checks (role re-check under lock, self-review, `expectedVersion`, idempotency, audit) apply unchanged. |
| CSRF guard | `src/proxy.ts` + `src/server/admin/admin-origin-guard.ts` | Cookie-authenticated mutations must come from this origin (below). |

**Known limitation: the 404 status.** With Cache Components the prerendered shell is sent first, which
commits a `200`. A gate that runs while the page renders therefore shows the 404 page with status
`200` (plus `<meta name="robots" content="noindex">`). The body matches an ordinary 404, and no console
markup is sent, because the shell and navigation render only after the gate. A true `404` status
needs the check to run in `src/proxy.ts` before rendering (not implemented).

**Why in-process handler calls preserve authentication.** Clerk's `auth()` builds its request from
`next/headers`, that is, the page request that `clerkMiddleware` already authenticated. It never
reads the `Request` object passed to the handler. `invokeAdminRead` builds that object from the URL
alone (no cookies, headers or body), calls only GET handlers, and refuses non-admin paths. So the
handler sees the real caller's session and cannot be given someone else's. Handlers end with
`toErrorResponse`, which re-throws Next.js control-flow signals rather than turning them into 500s.
Both `invokeAdminRead` and the console gate call `connection()` first. That keeps admin reads out of
Next's runtime prerender. Without it, the prerender carries the request's cookies, so it can reach the
database, and Prisma's per-query `crypto.randomUUID()` then raises a Cache Components error.

### CSRF / origin validation

The console authenticates with Clerk's session cookie, which browsers attach to cross-site requests
too. The proxy therefore rejects (403 `ORIGIN_REJECTED`) any `POST`/`PUT`/`PATCH`/`DELETE` to
`/api/admin/*` that has **no `Authorization` header** unless:

1. `Sec-Fetch-Site`, when present, is `same-origin`; and
2. `Origin` is present (not `null`) and its host equals the request's `X-Forwarded-Host` or `Host`,
   or the origin is listed in `ADMIN_ALLOWED_ORIGINS` (comma-separated; only needed when a proxy
   rewrites the host). This is the rule Next.js applies to Server Actions.

**Scope.** The guard covers `/api/admin/*` only. Customer routes (`/api/users/*`, `/api/hosts/*`,
`/api/calls/*`, `/api/payments/*`, `/api/wallet/*`) also accept Clerk's session cookie, because Clerk
reads the `Authorization` header first and falls back to the `__session` cookie. The mobile app always
sends Bearer tokens, so no current client depends on cookie authentication there. Extending the guard
or requiring Bearer on those routes is a separate decision.

The admin path match ignores case, repeated slashes, backslashes and percent-encoding, and treats an
undecodable path as admin (fail closed). Requests with an `Authorization` header (the mobile app's
Bearer token) carry no ambient credential and are not affected. Neither are GETs, non-admin routes or
webhooks. The guard only adds rejections; `requireAdmin` still decides access. Clerk's session cookie
is also `SameSite=Lax`, which is a second layer of protection.

### Other console protections

- Headers on `/admin/*` (`next.config.ts`): `X-Frame-Options: DENY`, `frame-ancestors 'none'`,
  `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: same-origin`, `nosniff`, a restrictive
  `Permissions-Policy`. Console pages read the session, so they are rendered per request and never
  cached in the static shell.
- The sign-in page accepts only `/admin…` paths on this origin as `redirect_url`
  (`safeAdminReturnPath`), so it cannot be used as an open redirect. It has no sign-up link.
- KYC documents: see "Review modules" below. They are never proxied, stored or cached by the console.
- Console code reaching the database is marked `server-only`. The browser gets what the API returns,
  and the shell receives only the administrator's display name.

### Review modules (Phase 2)

| Page | Reads (in-process, `requireAdmin`) | Actions (browser → existing route) |
|---|---|---|
| `/admin/hosts`, `/admin/hosts/[hostId]` | `GET /api/admin/hosts`, `GET /api/admin/hosts/:hostId` | `approve`, `request-resubmission`, `reject` |
| `/admin/kyc`, `/admin/kyc/[applicationId]` | `GET /api/admin/kyc`, `GET /api/admin/kyc/:applicationId` | `approve`, `request-resubmission`, `reject` |
| `/admin/monetization`, `/admin/monetization/[hostId]` | `GET /api/admin/monetization`, `GET /api/admin/monetization/:hostId` | `activate`, `reject` |

- Whether a decision is offered comes only from the server's response (`canDecide`, `canApprove`,
  `canActivate`, `canReject`, checks and gaps). Every decision sends the `expectedVersion` the admin
  looked at, so a stale page gets the route's 409 instead of overwriting. Reasons are checked in the
  dialog with the server's own `decisionReasonInput` and again by the route.
- Rejections (host and KYC) and monetization activation require typing a confirmation word.
- Not offered in the console yet, though the routes exist: reopening a decision, suspending
  monetization, hiding or restoring a host in discovery.
- Response types are derived from the server functions (`src/app/admin/_lib/review-types.ts`), so a
  changed response breaks the console's build rather than its display.
- Detail links use `prefetch={false}`: a detail page is read only when an administrator opens it.
  This matters for KYC, where opening the page is itself an audited access.

**KYC documents.** Opening `/admin/kyc/[applicationId]` calls the KYC detail endpoint, which records
`DOCUMENTS_ACCESSED` in the KYC audit trail and issues five-minute signed links, only for current
documents that passed the malware scan. The page shows document metadata only. A document is fetched
only when the administrator clicks **View** (`src/app/admin/_lib/kyc-document-loader.ts`):

- straight from private storage, never through our server;
- `cache: 'no-store'` (not written to the browser's HTTP cache), `credentials: 'omit'`,
  `referrerPolicy: 'no-referrer'`, `redirect: 'error'`; HTTPS links only;
- refused unless storage returns the recorded MIME type (PDF, JPEG or PNG) and at most the 10 MB upload limit;
- shown from memory through an object URL that is revoked when the viewer closes. There is no
  download button, and the link is never rendered as an `<a>`;
- an expired link asks the admin to reload, which issues (and audits) new links.

The signed links are part of the admin's own page response, exactly as the API returns them to an
admin. They name the object's storage path, expire after five minutes, and are never logged by the
console.

### Pricing and coin packages (Phase 3)

| Page | Reads (in-process, `requireAdmin`) | Actions (browser → existing route) |
|---|---|---|
| `/admin/pricing` | `GET /api/admin/pricing` (current, scheduled, latest 50 versions) | `POST /api/admin/pricing`: a new version, never an edit |
| `/admin/coin-packages`, `/new`, `/[packageId]` | `GET /api/admin/coin-packages` (all packages, unpaginated; the detail page picks one from it, as there is no single-package endpoint) | `POST /api/admin/coin-packages`, `PATCH /api/admin/coin-packages/:id` (field edits, and activate/deactivate via `status`) |

- **Same validation as the server.** The forms check input with the routes' own zod schemas:
  `createPricingSchema` (`src/server/pricing/pricing-rules.ts`) and the package schemas, which live in
  `src/server/payments/package-rules.ts` (moved verbatim out of `packages.ts`, which re-exports them, so
  the browser can import them without server code; a test checks they are the same objects). Numbers
  are sent exactly as typed; blank and non-numeric input is never coerced. The server validates again.
- **No financial arithmetic in the console.** Amounts are displayed with formatting only (paise as INR,
  basis points as %). The host share shown is the server's `hostShareBps`. Nothing computes charges,
  totals or splits; the package's total coins come from the API.
- **Stale-view protection.** Pricing sends `expectedLatestVersion`; package edits send `expectedVersion`
  and only the changed fields. A concurrent change gets the route's 409.
- **Confirmation.** Every change opens a dialog with a before/after table and a required reason (audit
  log). Typed confirmation: `PRICING` for a pricing version, `ACTIVATE` to activate a package or create
  one as active, `UPDATE` to change price or coins of an active package.
- **Not protected against double submission:** package creation has no idempotency key on the server.
  The dialog disables its button while the request runs, but two separate submissions create two packages.
- Package audit history is not shown: no endpoint returns it yet (planned with the audit log page).

### Payments, refunds, wallets and reconciliation (Phase 4)

| Page | Reads (in-process, `requireAdmin`) | Actions (browser → existing route) |
|---|---|---|
| `/admin/payments`, `/admin/payments/[orderId]` | `GET /api/admin/payments/orders` (status, exact `userId`, pages), `GET /api/admin/payments/orders/:id` (order, refunds, provider events, journals) | `POST /api/admin/payments/orders/:id/refunds` |
| `/admin/payments/events` | `GET /api/admin/payments/webhook-events` (errors only, exact order id, pages) | none |
| `/admin/refunds` | `GET /api/admin/payments/refunds` (status, pages) | none (refunds are requested from the payment) |
| `/admin/wallets?userId=` | `GET /api/admin/wallets/:userId`, `GET /api/admin/wallets/:userId/transactions` (pages) | `POST /api/admin/wallets/:userId/adjustments` |
| `/admin/reconciliation` | open orders, refunds in progress and event errors from the list endpoints above | `POST /api/admin/payments/reconcile` |

- **No money arithmetic in the console.** Amounts are formatted, never derived. What is refundable is
  decided by the server when a refund is requested; its 409 `REFUND_NOT_ALLOWED` states the current
  maximum, which the console shows. Adjustments show the server's resulting balance, never a computed one.
- **Server rules in the browser.** `refundRequestSchema` (`src/server/payments/refund-rules.ts`) and
  `adjustmentSchema` / `MAX_ADJUSTMENT_COINS` (`src/server/wallet/wallet-rules.ts`) were moved verbatim
  out of `refunds.ts` and `wallet.ts`, which re-export them (tests check they are the same objects).
- **Idempotency.** Refunds and adjustments carry a new key per opening of the confirmation dialog, so a
  retried submission returns the first result instead of acting twice.
- **Typed confirmation.** `REFUND`, `ADJUST`, `RECONCILE`; refunds and adjustments also require a reason.
- **Personal data.** Customers appear by user ID only; no name, email or phone is read. Provider events
  are rendered from a whitelist of fields (`safeEventFields`); stored payloads are already normalized
  (no signatures or raw provider data).
- **Reconciliation changes records** (credits captured orders, cancels expired ones, resubmits or settles
  refunds, releases expired holds) and is kept apart from the read-only status on its page. It runs only
  when an administrator starts it; there is no scheduled run, and past runs (recorded in the audit log)
  have no read endpoint yet.
- **Not in the console:** the sandbox event simulator (`POST /api/admin/payments/sandbox/events`), because
  it fakes provider payments and credits coins.
- **Backend gaps:** no customer name/email lookup for payments (the approved `GET /api/admin/users/:userId`
  is not built), no wallet list or search, no single-refund read, no "refundable now" read, no ledger
  filters, no reconciliation history or dry run.

### Users and audit log (Phase 5)

Three read-only endpoints, added for this phase (`src/server/admin-directory/`). There are no write
endpoints: accounts and audit entries cannot be changed from the console.

| Endpoint | Purpose | Input |
|---|---|---|
| `GET /api/admin/users` | Accounts, newest first | `q` (exact user or Clerk id, exact email or phone, or part of the name), `status` (`ALL` or a list), `role`, `kind` (`host`: has a host profile, `customer`: has none), `sort` (`-createdAt`, `createdAt`, `name`), `page`, `pageSize` (≤ 100) |
| `GET /api/admin/users/:userId` | One account | |
| `GET /api/admin/audit-log` | Audit entries, newest first | `category` (`FINANCIAL`, `HOST_REVIEW`, `MONETIZATION`, `CONFIGURATION`, `ACCESS`, or `KYC` for the KYC trail), `action`, `actorId`, `entityType`, `entityId` (the KYC application id for `KYC`), `from` / `to` (whole days in IST), `page`, `pageSize` |

- **Personal data.** Email and phone are masked on the server (`b•••1@gmail.com`, `•••••••••210`);
  a date of birth is reported only as provided or not. The Clerk id is never returned. Names are
  shown (they identify the account) and are blurred by screenshot tooling.
- **User detail** composes existing rules: `isInGoodStanding` for the customer side, the discovery
  rules (`discoveryGaps`) for the host side, plus host application, KYC and monetization status, a
  calls summary (totals and the latest ten, as customer and as host) and the read-only wallet and
  payment endpoints from Phase 4.
- **Audit values** are returned only from an allow-list per trail; anything else (for example the
  Clerk id and the provisioning operator's environment stored by `ADMIN_ROLE_CONFIRMED`, or KYC storage
  paths if ever stored) is counted as withheld, never shown. Actor names are shown for administrators
  only; hosts and the system are shown by role and id.
- **Searching by email or phone puts the term in the page URL** (and so in browser history and request
  logs), like every console filter. Prefer the user id when possible.
- **Earnings** (originally grouped with these modules) moved to the next phase.

### Earnings (Phase 6)

All pages are read-only and reuse the existing earnings endpoints; no API was added.

| Page | Reads |
|---|---|
| `/admin/earnings?range=&from=&to=` | `GET /api/admin/earnings` (totals by status for the period, all-time ledger position) and `GET /api/admin/earnings/hosts` (per-host totals for the period) |
| `/admin/earnings/hosts/[hostId]` | `GET /api/admin/earnings/hosts/:hostId` (totals by status, earning entries), the per-host totals endpoint for today / 7 / 30 days, `GET /api/admin/monetization/:hostId` (host exists, name, user id) and `GET /api/admin/users/:userId` (recent calls with billing mode and duration) |
| `/admin/earnings/reconciliation` | `GET /api/admin/earnings/reconcile?limit=500` (per-call checks and the ledger position) |

- **Definitions (all from the server):** customer charges = gross INR value of the coins spent on
  settled paid calls; host earnings = the hosts' share (net); platform share = gross − net as stored on
  each earning (nominal commission); ledger commission revenue and bonus-coin subsidy are account
  balances. The share is priced at the pricing's coin value, while the ledger books what customers
  actually paid for the coins spent (packages can price coins differently; bonus coins carry no money),
  so ledger revenue can differ from the share; that gap is expected, not a discrepancy. In the
  development data it is ₹4.80: 480 coins at ₹1.00 nominal, ₹475.20 actually paid. Coin purchases are
  not treated as revenue.
- **Periods** use the backend's own IST day boundaries (`startOfIstDay`); custom ranges are whole IST
  days. Earnings are dated by settlement.
- **Payouts are not built.** Every earning stays pending; the console shows "paid out" from the
  server's PAID status (₹0.00) and offers no payout action.
- **Gaps in the backend:** total coins spent and total connected duration of paid calls; per-host
  pending/paid split, search and sorting in the hosts list; billing mode and duration on earning entries
  (the host page shows them for the latest calls only); per-host period totals other than by scanning
  the per-host list; an existence check on `GET /api/admin/earnings/hosts/:hostId` (it answers zeros for
  any well-formed id, so the page checks the host through the monetization endpoint).

## Host application review




Host application approval, KYC verification and monetization are separate processes.

```
PENDING / UNDER_REVIEW --approve--> APPROVED               (sets isApproved)
                       --reject---> REJECTED               (final: the host cannot reapply)
                       --request--> RESUBMISSION_REQUIRED  (host edits, then POST /api/hosts/apply -> PENDING)
```

- **Approval requires:** KYC `APPROVED`; the applicant's account not suspended, blocked or deleted;
  a complete application (bio of 20+ characters, at least one language, a date of birth, 18+); not
  the reviewer's own application. It never changes KYC, monetization, qualification, earnings,
  payouts or wallets.
- **Reject and request resubmission** need a reason (10–1000 characters, real words). They are
  allowed whatever the KYC status.
- **Version check:** every decision sends `expectedVersion` (from the detail view). Host edits,
  resubmissions and decisions bump the version, so a decision on content the admin has not seen,
  or a second decision on the same version, is refused (`HOST_DECISION_CONFLICT`).
- **Audit:** each decision is written with an `AdminAuditLog` entry (entity `HostProfile`: actor,
  previous and new status and version, reason, applicant) in the same transaction. KYC history stays
  in `HostKycAuditEvent`.
- **What the host sees:** `GET /api/hosts/me` includes a `review` block (submitted and reviewed
  times, rejection or resubmission reason, `canResubmit`, `canProceedToNextStage`, `nextStep`). It
  never includes the reviewer's identity.
- **Reapplication policy:** a host cannot reapply after a rejection; this is the existing
  host-module rule. A reviewer who wants changes should request resubmission rather than reject.
  An admin can still reverse the rejection (below).

### Reversing a KYC decision

`POST /api/admin/kyc/:applicationId/reopen` with `{ "expectedVersion", "reason" }` moves an `APPROVED` or
`REJECTED` KYC application back to `PENDING`, with its documents back to `PENDING`, so it can be decided
again. It is recorded in the KYC audit trail (`REOPENED`, with the reason). Applications in
`RESUBMISSION_REQUIRED` are not reopened, because the host is already correcting them. Reopening KYC
does not change the host application. If identity is in doubt for an approved host, also reopen the
host application, which removes public visibility.

### Reversing a host application decision

`POST /api/admin/hosts/:hostId/reopen` with `{ "expectedVersion", "reason" }` moves an `APPROVED`,
`REJECTED` or `RESUBMISSION_REQUIRED` application back to `UNDER_REVIEW` and clears `isApproved`.
That ends public visibility and monetization eligibility immediately (`isApprovedHost` becomes
false) and withdraws the host's pending profile changes. An admin then decides again with the usual
endpoints, so this both revokes an approval and un-rejects. It is recorded as `HOST_APPLICATION_REOPENED`,
with the previous status, and self-review is forbidden. The host sees `UNDER_REVIEW`, not the admin's reason.

## Host profile content moderation

`HostProfile`'s own columns (bio, profile image, gender, languages, categories) are the **published**
content. Public surfaces use the discovery module (`src/server/discovery/`), which reads published
columns only, and only for hosts that pass the visibility rule in `discovery-rules.ts` (approved,
KYC approved, good standing, not removed, complete profile).

- **Before approval**, `PATCH /api/hosts/me` changes the profile directly; nothing is public, and the
  content is reviewed with the application.
- **After approval**, `PATCH /api/hosts/me` stores a **pending revision** (`HostProfileRevision`) holding
  the full proposed content and the changed fields. The published profile does not change. There is at
  most one pending revision per host; a new edit replaces it, and an edit back to the published content
  withdraws it. `DELETE /api/hosts/me/profile-changes` withdraws it explicitly. `GET /api/hosts/me`
  shows the published `profile` plus `profileChanges` (pending, or the latest rejection with its reason).
- **Admins:** `GET /api/admin/host-profile-changes` (queue), `GET …/:revisionId` (published vs
  proposed), `POST …/:revisionId/approve` (publishes it atomically; needs the host to still be approved
  and every category still active) and `POST …/:revisionId/reject` (`reason` required). Each decision is
  audited (`HOST_PROFILE_CHANGES_APPROVED` / `_REJECTED`) and self-moderation is forbidden. Approving
  changes never alters the application approval.
- **Profile photos live in our own storage.** Hosts upload with `POST /api/hosts/profile-image/upload-url`
  (a one-time signed URL under `<hostId>/uploads/`), then `POST /api/hosts/profile-image/confirm`. The
  server checks the real bytes (JPEG or PNG, 1 KB–5 MB, 100–6000 px), **strips metadata** (EXIF incl. GPS,
  XMP, comments, PNG text and time chunks), **scans for malware** (ClamAV, fail closed: no clean verdict,
  no photo), and stores the cleaned copy under a new server-chosen key in the private
  `host-profile-images` bucket, which is never overwritten. The host then sets `profileImageId` with
  `PATCH /api/hosts/me`; profiles and revisions store that key, never a URL. An approved photo
  therefore cannot change. Every response shows photos as short-lived signed links (1 hour).
  Unconfirmed uploads and replaced photos stay in the private bucket until a cleanup job removes them.
