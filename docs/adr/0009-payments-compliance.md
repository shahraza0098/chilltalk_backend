# ADR 0009: Payments compliance gate (India) — real payments stay disabled

Status: accepted as a gate; the underlying questions are **open** (2026-11-23)

This is an engineering summary of what must be settled before real money moves. It is not legal or
tax advice, it reflects the team's understanding as of the date above, and every item needs
confirmation by Indian counsel and a tax advisor. Regulations and store policies change.

## Decision
Real-money processing stays off. Only the sandbox provider exists (ADR 0008). Enabling a live
provider requires every item under *Required before going live* to be closed and recorded here.

## Questions that decide the design

1. **Is the coin balance a prepaid payment instrument (PPI)?** RBI's Master Directions on PPIs
   distinguish closed-system PPIs (usable only for the issuer's own goods and services, no cash-out;
   not authorised by RBI) from semi-closed PPIs (usable at a group of merchants; issuer must be
   RBI-authorised, with KYC, limits and escrow rules). Calling-only coins do **not** automatically
   qualify as closed-system: if customers are effectively paying hosts (third parties) through the
   coins, the coins may be treated as semi-closed. Relevant facts the design keeps true so counsel can
   assess the closed-system route: the platform sets all prices; coins buy only the platform's call
   service; coins cannot be transferred between users, withdrawn or converted to cash; hosts never
   receive coins (they earn INR from the platform, separately). Open: who is the merchant of record
   for calls, contract structure with hosts, balance caps, coin expiry.
2. **Payment aggregator.** Card/UPI/net-banking collection must go through an RBI-authorised payment
   aggregator under RBI's PA/PG regulations; the platform should not hold customer funds itself. If
   the platform collects on behalf of hosts and later pays them, counsel must confirm whether that
   requires the platform itself to be authorised, or a nodal/escrow arrangement via the aggregator.
   Merchant onboarding (KYC) with the chosen aggregator is required.
3. **App stores.** Coins bought inside the mobile apps are in-app digital goods/currency:
   - Google Play's payments policy generally requires Google Play Billing for in-app digital goods
     and currency (India has a user-choice/alternative billing option with a reduced service fee).
     Real-time services consumed in the app are not an obvious exception.
   - Apple's guideline 3.1.1 requires In-App Purchase for digital content and in-app currencies;
     guideline 3.1.3(d) allows other payment methods for real-time person-to-person services between
     two individuals, but selling a *currency* rather than the service itself is unlikely to fit it.
   The choice may force store billing in the apps (with store fees and store refund rules) while web
   purchases use the aggregator. The provider abstraction supports both.
4. **Tax.** GST on the call service (an online service) and on coin sales or redemption (treatment of
   prepaid vouchers/coins: tax at sale or at redemption), invoicing, and the GST payable account in
   the journal (today the price is recorded gross). Later, for host payouts: TCS for e-commerce
   operators under GST and TDS under the Income-tax Act for e-commerce participants. Checkout must
   show INR amounts and applicable taxes.
5. **Refunds and consumer protection.** Consumer Protection (E-Commerce) Rules require a published
   refund/cancellation policy and a grievance officer. The refund policy in ADR 0010 (unspent paid
   coins only) must be in the terms. Failed-transaction reversals follow RBI's turnaround-time rules
   via the aggregator.
6. **Data.** Card data never reaches our servers (hosted checkout or SDK, so PCI DSS scope stays
   minimal); payment metadata is personal data under the DPDP Act 2023.

## Required before going live
- [ ] Legal opinion on PPI classification and, if needed, the authorised-issuer or partner route.
- [ ] Aggregator selected, contract signed, merchant KYC complete, settlement/escrow model approved.
- [ ] App-store billing decision per platform.
- [ ] GST treatment decided; tax split in the journal and invoices implemented.
- [ ] Terms of service, refund policy and grievance officer published.
- [ ] Provider implementation written, reviewed, tested against the provider's own sandbox.
- [ ] Explicit written approval to enable the live provider.
