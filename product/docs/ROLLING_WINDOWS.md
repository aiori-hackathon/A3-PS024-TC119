# Rolling quota, voucher and token clocks

This is the holder product's optional `rolling.version = 1` extension. It keeps
five SDK containers, one shared proxy, two Rust gateways, a separate issuer,
resource, coordinator and shared replay Redis. No container or generation is
replaced at a quota boundary. IP/ARC and the frozen T06 kit are unchanged.

## Three independent clocks

| Clock | Default in the new single-screen controller | Enforcement |
| --- | --- | --- |
| Principal quota period | 60 seconds; five issued tokens per principal per period | Issuer SQLite allocation, selected by authoritative registration time |
| Voucher deadline | 30 seconds after grant registration, capped by the generation horizon | Original durable acknowledgement, checked at registration retry, signing reservation, completion and result retrieval |
| Token validity | 120 seconds from gateway preparation, capped by the generation horizon | Authenticated token context, nonce deadline and gateway checks before spending |

The generation acceptance horizon is separately bounded to one hour for this
local deployment. It is a safety/configuration limit, not a quota reset. Services
remain running when it ends; renewing a fenced/expired generation requires the
existing explicit lifecycle procedure. In rolling mode, the private admission
login session lasts to that horizon, so the earlier 15-minute session does not
silently interrupt this one-hour demo. Logout still removes the session. Legacy
sessions keep their original behavior.

The schedule uses an immutable anchor plus a period. At the exact boundary,
`floor((now - anchor) / period)` selects the next period. No timer job, observer,
button, voucher expiry or token expiry activates it. The UI countdown advances
locally using the server's clock offset; only the issuer decides allocation.

Example: a token prepared at 12:00:40 can remain valid until 12:02:40. A new quota
period begins at 12:01:00 immediately. Redeeming the old token after 12:01 is
allowed, and the new period's allowance can be obtained at the same time.
Consequently five tokens **issued per period** is not a strict limit of five
resource deliveries in that period. This extension intentionally preserves that
distinction; it does not add a separate redemption-rate policy.

## Durable allocation and retries

The descriptor carries the chosen quota epoch ID. For a new registration the
issuer derives the current epoch itself, rejects mismatched epochs, creates or
verifies that period's durable row, and atomically charges its principal's
allocation. A different alias still maps to the same private principal.

An exact registration retry first looks up its original immutable descriptor,
principal and acknowledgement. It can retrieve that same grant across rollover
while its original voucher deadline remains live. It does not debit the new
period. A changed envelope is a conflict. Expiration never refunds allocation.

Issuance reservation and completion both check the stored voucher deadline.
Completed-response recovery retains the original bytes and deadline. Recovery is
not a new grant or a fresh voucher. A pending SDK operation keeps its exact
original batch, voucher and descriptor across rollover. Only a known terminal
operation may be discarded when obtaining an allowance for a later epoch. An
uncertain operation is not silently rewritten into a new one.

Read-only `allocation_at(principal, trusted_now)` selects the current period even
when no request has arrived since rollover. The compatibility `allocation()`
method is explicitly a snapshot at the last durable transaction time.

## Authenticated token deadline

The optional `TokenContext` is `{version: 1, not_before_ms, expires_ms}`. The gateway
chooses the timestamps during preparation; a client cannot request arbitrary
future validity. The holder context MAC covers the rolling marker, stable policy
digest, holder-key hash and canonical context. Its output remains the existing
32-byte challenge context. Standard Type 2 token bytes remain 354 bytes.

The SDK retains that context alongside each fresh per-token holder key. The nonce
request carries it, the returned nonce body includes it under the nonce MAC, and
the holder signature covers that entire nonce. At redemption the gateway checks
time, context binding, token signature and holder proof before the shared atomic
spend. Extending the deadline changes the expected challenge digest.

Nonce expiration is the earliest of its normal 30-second deadline, token deadline
and generation horizon. Expired tokens do not close otherwise healthy authority.
Wallets retain valid old-period entries, prune expired entries, and can hold old
and new allowances together. The controller displays public expiration times,
allowing the browser to update wallet counts without polling or displaying keys.

Validity starts at **preparation**, not exact signing time. A blind issuer cannot
inspect the hidden challenge. A voucher may therefore still be live when a
prepared token context has expired; signing such a batch does not make expired
tokens useful or restore allowance. The SDK rejects an expired context. The
existing bounded clock-skew rule also applies when accepting preparation times.

## Compatibility and lifecycle

An absent extension preserves the old v2 canonical bytes, MAC/proof inputs and
behavior. Unknown versions, explicit null and legacy/rolling context mixing are
rejected. Older clients reject the extended policy instead of silently falling
back. Optional fields are generated from one schema for both languages.

A quota boundary does not replace the generation policy digest, signing keys,
replay namespace, Redis guard or coordinator membership. Replay records remain
retained through the generation horizon plus the existing guard interval. Lease
and fail-closed behavior are unchanged.

An explicit recovery rotation must preserve the rolling schedule and quota for
the same service; it cannot move the anchor to obtain a fresh budget. A valid
successor may extend the generation horizon after the old generation is fully
fenced, with fresh keys. It still uses the same durable active-period allocation.
Changing the quota/schedule requires an explicit separately configured service;
this prototype does not implement live policy reconfiguration.

## Live updates

`GET /api/events` is an authenticated same-origin SSE stream. Existing commands
remain CSRF-protected POSTs. Initial connection and reconnection receive a current
snapshot, not replayed commands. Monotonic revisions prevent a late state fetch
from overwriting a newer pushed snapshot. Eight streams are allowed; slow
consumers are disconnected rather than accumulating unbounded queues.

Wallet/action outcomes publish before slow Docker diagnostics. Periodic
independent observations do not take the action lock or use actor RPC. An explicit
Refresh observations still refreshes actors under that lock. Independent counters
are timestamped samples and can lag the confirmed action history. SSE does not
make those samples instantaneous or turn them into per-request receipts.

## Checks

From the repository checkout, with the cached Docker toolchain and binaries built:

```powershell
node product/scripts/check-five-control.mjs
node product/scripts/check-five-live-ui.mjs
node product/scripts/check-contracts.mjs
node product/scripts/check-rolling-contracts.mjs
node product/scripts/check-rolling-sdk.mjs
node product/scripts/check-five-rolling.mjs
```

The final command starts the actual local topology, waits for a real quota
boundary, confirms the old token works afterwards, obtains a fresh allowance,
checks alias accounting and independent origin/spend counts, verifies process
identities did not change, then fences and removes its owned resources. It writes
a bounded JSON receipt and checksum under `product/evidence/five-rolling-*`.
Synthetic controller/contract/SDK checks are labelled separately from that run.
The frozen T06 kit and its receipts remain valid for their original fixed-window
implementation, not evidence that this new extension passed.
## Recorded acceptance — 13 December 2026

The real run at source `7321ec99239aac77795824a8064d836909017d2a` passed all
13 assertions with a clean source tree. Its [original public receipt](rolling-window-acceptance.json)
and [checksum](rolling-window-acceptance.sha256) are preserved byte-for-byte.
A delivered 6 resources over two quota periods, B delivered 7 using old and new
tokens, and independent origin arrivals / handled resources / Redis spends were
13 / 13 / 13. The observed issuer, two gateways, resource, Redis and coordinator
process identities stayed unchanged. All five clients retained the shared proxy
path. The test then confirmed fencing and removal of its owned resources.

Chrome UI checks use a separately labelled synthetic runtime to verify streaming,
input preservation, slow-observation independence and automatic displayed token
expiry. They do not substitute for the real cryptographic/container receipt.
Rebuilding the frozen offline kit and refreshing its recorded video are separate
delivery tasks; the old kit remains the fixed-window fallback.
