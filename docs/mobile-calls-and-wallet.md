# Mobile app contract: calls, Free Mode and wallet (Step 15.1)

The Expo app does not exist yet (`E:\ChillTalk\mobileapp` is empty). This is the backend contract the
screens below must be built against, plus the checklist for testing on two physical devices. Every
endpoint takes the Clerk session token (`Authorization: Bearer <token>`); responses are `{ data }` or
`{ error: { code, message, details? } }`. The server decides billing; the app only displays it.

## Customer screens

### Wallet (balance and history)
- `GET /api/wallet/me` → `{ availableCoins, heldCoins, paidCoins, bonusCoins, currency: 'COINS' }`.
  Show `availableCoins` as the balance; `heldCoins` is "reserved for your current call".
- `GET /api/wallet/transactions?page=&pageSize=` → `items[{ type, bucket, coins, balanceAfter, reference, createdAt }]`.
  When `reference.sandbox` is true, show a **TEST** badge on the row.

### Coin packages
- `GET /api/wallet/packages` → `items[{ packageId, name, pricePaise, currency, coins, bonusCoins, totalCoins }]`.
  Show INR as `pricePaise / 100`. 503 `PAYMENTS_DISABLED` means "purchases unavailable".

### Checkout (test checkout in development only)
1. `POST /api/payments/orders` `{ packageId, idempotencyKey }` (one key per attempt; retries reuse it)
   → order `{ orderId, status, amountPaise, coins, bonusCoins, sandbox, live, testCheckout }`.
2. If `testCheckout` is non-null (development/testing only): show the simulated checkout with
   `testCheckout.notice` (**"Test payment only. No actual money will be transferred."**), the INR amount
   and the coins, and buttons for the outcomes: "Simulate successful payment" (SUCCESS), FAILED,
   CANCELLED, DELAYED, DUPLICATE_WEBHOOK →
   `POST /api/payments/orders/:orderId/test-checkout` `{ outcome }` → `{ outcome, notice, webhooks, order }`.
   Never render this screen when `testCheckout` is null; the server answers 404 there anyway, and in
   production always.
3. After any outcome, poll `GET /api/payments/orders/:orderId` until `status` is not `PENDING`
   (DELAYED stays PENDING: show "Confirming payment…", with a "Deliver delayed confirmation" button that
   sends SUCCESS). Then refresh the wallet. `credited: true` means the coins are in.

### Host list and profile: FREE or PAID label
- `GET /api/hosts` / `GET /api/hosts/:hostId` → `pricing: { billingMode, audioCoinsPerMinute, videoCoinsPerMinute }`.
  `FREE_QUALIFICATION` or `FREE_HOST_MODE` → **FREE** label; `PAID` → "N coins/min".
- Before calling: `GET /api/hosts/:hostId/call-eligibility?callType=AUDIO|VIDEO` →
  `{ eligible, reasons, billingMode, free, ratePerMinuteCoins, billingIntervalSeconds, requiresBalanceCheck }`.

### Call confirmation
- Free: "This call is free." Paid: "N coins per minute. Each started minute is charged. Your balance: B
  coins (about ⌊B/N⌋ minutes)." Require an explicit confirm for paid calls.
- `POST /api/calls` `{ hostId, callType, idempotencyKey, expectedBillingMode }`. Always send the
  `billingMode` you displayed. `409 BILLING_MODE_CHANGED` (`details.billingMode`,
  `details.ratePerMinuteCoins`): show the new terms and ask again. `409 INSUFFICIENT_COINS`: "Not enough
  coins for one minute" with a link to packages. `409 CALL_NOT_ALLOWED` (`details.reasons`): host busy,
  offline, and so on.

### During the call
- Socket.IO (`REALTIME` server, `auth: { token }`): `call:sync` on every (re)connect is the truth;
  `call:accepted`, `call:connecting`, `call:started` (`connectedAt`), `call:billing-update`
  (`billedMinutes`, `chargedCoins`, or `lowBalance: true` with `endsAtConnectedSeconds`), `call:ended`,
  `call:failed`, `call:cancelled`, `call:rejected`, `call:participant-status`.
- `POST /api/calls/:callId/token` → LiveKit `url` and a 10-minute `token`; ask again to reconnect.
- Duration: count from `connectedAt`. Paid: show "Minute k · C coins charged". On `lowBalance`, show the
  insufficient-balance warning and when the call will end.
- End: `POST /api/calls/:callId/end`; cancel before connection: `POST /api/calls/:callId/cancel`.

### Completion summary
- `GET /api/calls/:callId` → `connectedSeconds`, `billedMinutes`, `chargedCoins`, `billingMode`, `free`,
  `endReason` (`INSUFFICIENT_BALANCE`, `DISCONNECTED`, `CUSTOMER_ENDED`, `HOST_ENDED`, …).

## Host screens

### "Accept paid calls" switch (profile/settings)
- `GET /api/hosts/me/call-preferences` → `{ acceptPaidCalls, monetizationStatus, canChange, newCallBillingMode }`.
- `PATCH /api/hosts/me/call-preferences` `{ acceptPaidCalls }`.
- Switch label **Accept paid calls**. ON: "Customers pay the configured coin rate for calls." OFF:
  "Customers can call you for free. You will not earn from these calls."
- `canChange: false` → disable the switch. If `monetizationStatus` is not `ACTIVE`: "Paid calls become
  available once your monetization is active." Note under the switch: "Changes apply to new calls only."

### Incoming call
- `call:incoming` payload is the host's call view: show **FREE** (`free: true`, `billingMode`
  `FREE_QUALIFICATION`/`FREE_HOST_MODE`) or **PAID** on each request. Accept: `POST /api/calls/:id/accept`;
  reject: `/reject`.

### Current call and summary
- Same socket events; the host view has `earningsPaise` (show ₹`earningsPaise/100` after settlement,
  "No earnings: free call" for free calls).
- Every call view has `counterpart`: the host's public name for the customer, the customer's first name
  for the host (`name: null` for a deleted account; show "Host" / "Customer").

### Earnings
- `GET /api/hosts/me/earnings` → net paise for today (IST), last 7 / 30 days, lifetime and by status.
  Payouts are not available yet (`payoutsAvailable: false`).

## Physical-device test checklist (two devices: one host, one customer)

Not yet executed: no app exists. Run each item on Android (and iOS when supported), record device model,
OS version, network and result. Push notifications must not be reported as working until they are
configured and tested on devices.

1. **Permissions**: first-call microphone prompt (and camera for video); deny → clear explanation and a
   settings shortcut; grant later from settings → the next call works without reinstalling.
2. **Audio routing**: earpiece vs speaker toggle; wired headset; **Bluetooth headset** connect and
   disconnect mid-call; audio returns to the right output.
3. **Incoming call, app in foreground**: ring UI with FREE/PAID label within 2 s of the request.
4. **Incoming call, app in background**: what the host sees (requires notifications; record as "not
   supported" until push is configured).
5. **Screen lock** during an active call: audio continues; unlock returns to the call screen.
6. **App killed / restarted** mid-call: on relaunch `call:sync` restores the call; a fresh token
   rejoins; billing continues only while both are connected.
7. **Network switch** Wi-Fi ↔ mobile data mid-call: LiveKit reconnects; disconnected time is not billed.
8. **Temporary network loss** under 60 s: reconnect continues the call. Over 60 s: the call ends
   (`DISCONNECTED`) and both see the summary.
9. **LiveKit reconnection**: token refresh after 10 minutes on long calls.
10. **Customer ends** and **host ends**: both devices show the same summary and charges.
11. **Timeouts**: unanswered request → `MISSED` after 45 s; accepted but never connected → `FAILED`
    after 90 s; held coins released in both cases.
12. **Socket reconnection**: kill the realtime connection; on reconnect the UI matches `GET /api/calls/current`.
13. **UI vs server state**: after each scenario compare the app screens with `GET /api/calls/:id` and
    the wallet endpoints.
14. **Free Mode**: host turns paid calls off → customer sees FREE; host turns them on mid-call → that
    call stays free; the next call shows the rate.
15. **Paid call and low balance**: a 40-coin wallet at 20 coins/min ends at 2 minutes with the warning.
16. **Test checkout**: buy a package with each outcome; wallet and history show TEST rows; the checkout
    screen never appears in a production build.
