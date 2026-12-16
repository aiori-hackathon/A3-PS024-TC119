# TokenForge Single-Host Integration Guide

This guide documents how to run and integrate the existing `createClient`
TypeScript SDK (`product/web/src/sdk.ts`) with a server-side admission adapter
(`product/rust/example-app/` and `product/web/example/main.ts`) against the
packaged single-host Rust services (`product/deploy/compose.yaml`).

No new SDK, protocol, or public control endpoint is introduced.

## 1. Architecture Split & What You Replace

```text
Browser (createClient + app UI)
  ├── GET  https://app.localhost:8443/app/config     -> approved Policy JSON
  ├── POST https://app.localhost:8443/app/login      -> sets __Host-tokenforge-session
  ├── GET  https://app.localhost:8443/app/session    -> { csrf, expires_ms } (no principal)
  ├── POST https://app.localhost:8443/app/admit      -> GrantDescriptor + CSRF -> server derives principal -> admission.sock -> GrantAck
  ├── POST https://app.localhost:8443/app/logout     -> revokes session; UI disposes wallet only on 200 OK
  │
  ├── GET  https://issuer.localhost:8443/v2/holder/config   (credentials: 'omit')
  ├── POST https://issuer.localhost:8443/v2/holder/issue    (credentials: 'omit')
  ├── POST https://gateway.localhost:8443/v2/holder/prepare (credentials: 'omit')
  ├── POST https://gateway.localhost:8443/v2/holder/nonce   (credentials: 'omit')
  └── POST https://gateway.localhost:8443/v2/holder/redeem  (credentials: 'omit')
         └── after atomic Redis claim -> GET /v2/private/resource (origin/resource.sock)
```

**What an integrator replaces:**

1. **Identity & inventory (`example-app` `/app/login` + `/inventory/accounts.json`)**:
   Replace the finite CSPRNG access-code inventory with your authenticated IdP or
   application session layer. Your backend must derive a stable, private 32-hex
   `admission_principal` per user/account per `service_id` and forward
   `RegisterGrant` over the private `/issuer-private/admission.sock` socket
   (`Host: issuer-admission.local`, `POST /v2/private/register-grant`). Never let
   a browser choose `admission_principal` or reach `admission.sock`.
2. **Protected resource (`origin/resource.sock`)**:
   Replace the static `"TokenForge protected research brief"` handler
   (`example-app/src/server.rs`) with your single configured upstream
   empty-body `GET` resource (`Host: protected-origin.local`). Arbitrary-URL /
   general reverse proxying is **not** supplied in `TF-HOLDER-2.0.0`.

## 2. Minimal Runnable Example & SDK Flow

The complete runnable browser integration lives in
[product/web/example/main.ts](../web/example/main.ts) (56 lines) paired with
[product/web/src/sdk.ts](../web/src/sdk.ts) and
[product/web/src/protocol.ts](../web/src/protocol.ts).

1. **Approved policy acquisition & pinning**:
   Fetch canonical bytes from `/app/config`, decode strictly with
   `c.decode<Policy>('Policy', ...)`, and call `createClient({ policy, onState })`.
   `createClient` fetches `policy.issuer_origin + '/v2/holder/config'` (`credentials: 'omit'`)
   and aborts with `POLICY_CHANGED` if bytes differ.
2. **Application login & session/CSRF**:
   `POST /app/login` sets host-only `__Host-tokenforge-session`
   (`Secure; HttpOnly; SameSite=Strict; Path=/`). `GET /app/session` returns
   `{ csrf, expires_ms }`. Mutating app calls send canonical JSON (`c.canonical`),
   `credentials: 'same-origin'`, `redirect: 'error'`, and `x-tokenforge-csrf`.
3. **Server-derived admission adapter**:
   `client.acquire({ admit })` prepares 5 nonextractable P-256 keys, bound
   challenges, blinded requests, and a 32-byte voucher, then invokes `admit(descriptor)`
   with only `GrantDescriptor` (no principal, no plaintext voucher). Your backend
   attaches the session's `principal`, calls `register-grant`, validates `GrantAck`,
   and returns canonical `GrantAck` bytes. Browser-supplied `admission_principal`
   is rejected (`400 INVALID_REQUEST`), and alias logins resolve to the same
   server principal (`403 ADMISSION_DENIED` once exhausted).
4. **Exact issuance retry (no double quota debit)**:
   If `admit` fails with `>= 500` (`ADMISSION_UNCERTAIN`) or `401` (`SIGN_IN_REQUIRED` in
   `main.ts`), if `/v2/holder/issue` returns `202 ISSUANCE_PENDING` or `503 ISSUANCE_BUSY`
   (`retry: "same-issuance"` in `contracts/holder-v2.json`), or if a transport/abort
   failure prevents parsing an `Error` envelope (`TRANSPORT_UNCERTAIN`), the SDK
   transitions to `issuance-retry-available` and preserves the exact `descriptor`,
   `voucher`, and blinded batch in tab memory. Note that protocol errors with
   `retry: "none"` (including `503 DEPENDENCY_UNCERTAIN` and `503 BUSY`) are terminal,
   not retryable. Calling `client.acquire({ admit })` again resends the identical
   envelope and retrieves the durable `IssueResponse` without charging quota a
   second time. (Tab reload loses pending state.)
5. **Resource access, expiry, refusal & uncertain outcome**:
   `client.readResource()` fetches a 30s `Nonce`, signs the canonical proof,
   and shifts the token out of the tab wallet **before** sending `/v2/holder/redeem`.
   - `200 text/plain` returns the protected body.
   - `403`/`410`/`400`/`503` protocol refusals (`ACCESS_DENIED`, `ALREADY_SPENT`,
     `EXPIRED`, `GENERATION_RETIRED`, `INVALID_REQUEST`, `BUSY`, and
     `DEPENDENCY_UNCERTAIN`, e.g. from a lost Redis claim ACK) set `state = 'refused'`
     (or `'expired'`) and rethrow that `TokenForgeError` — note that if
     `DEPENDENCY_UNCERTAIN` occurred during a claim ACK loss, the token was still
     removed from the wallet and may already be spent in Redis.
   - Origin failure after confirmed claim (`502 RESOURCE_OUTCOME_UNCERTAIN`) or a
     transport drop/timeout after dispatch (`attempted && !refused`) sets
     `state = 'resource-outcome-uncertain'` and throws
     `TokenForgeError('RESOURCE_OUTCOME_UNCERTAIN')` with zero automatic retry or
     refund.
6. **Safe logout & wallet disposal**:
   In the current source ([main.ts](../web/example/main.ts), updated in F01 `3e17fde`),
   clicking Sign out sends `POST /app/logout` with CSRF (`AbortSignal.timeout(5000)`),
   calls `client.dispose()` and clears session/resource state **only** on HTTP `2xx`,
   and preserves the tab wallet with an unconfirmed warning on refusal or timeout.
   Note: the packaged `tokenforge-product:finals` image (`9c8a6f3`) still carries
   the pre-F01 compiled frontend bundle until a replacement freeze is built in F06.

## 3. Prerequisites & Operating Commands (Single-Host Package)

Prerequisites: Docker Desktop Linux engine (`--context desktop-linux` on
Windows), Node 24 (`>=24 <25`), locked web dependencies installed
(`npm.cmd --prefix product/web ci --ignore-scripts`), cached release images
matching `product/.runtime/release-build.json`, free loopback port `8443`, and
DNS/loopback resolution for `app.localhost`, `issuer.localhost`, and
`gateway.localhost`.

### Start and operate the packaged deployment

```powershell
# 1. Provision fresh synthetic deployment once (creates private volumes & CA)
node product/scripts/deploy.mjs init

# 2. Start Redis, app/origin, managed issuer/gateway, and Nginx TLS (STAGED)
node product/scripts/deploy.mjs start

# 3. Print synthetic access codes (keep private; never publish)
node product/scripts/deploy.mjs codes

# 4. Run 60s VM clock check and activate generation (STAGED -> ACTIVE)
node product/scripts/deploy.mjs activate

# 5. Check durable state and read-only preflight
node product/scripts/deploy.mjs status
node product/scripts/preflight.mjs
```

Trust `product/.runtime/tokenforge-product/ca.crt` in a dedicated browser profile
only after verifying its SHA-256 fingerprint, then open `https://app.localhost:8443`.
When running the `9c8a6f3` packaged image, note that its compiled frontend asset
bundle predates F01 (`3e17fde` logout confirmation fix in `web/example/main.ts`);
a replacement package freeze belongs to F06.

```powershell
# Controlled stop (fences workers before stopping containers)
node product/scripts/deploy.mjs stop

# Optional offline key/generation rotation (preserves current real-epoch allocations)
node product/scripts/deploy.mjs rotate
```

Restarting or rotating does **not** reset quota inside the active 15-minute UTC
window (`quota: 5`). See [DEPLOYMENT.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md) and [LIFECYCLE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/LIFECYCLE.md)
for recovery (`recover-retire`) and operational bounds.

## 4. Executable Integration & Sink Verification

Run the minimal executable integration against the real packaged TLS/Rust/Redis
deployment (isolated `tokenforge-check-*` project; requires >=5 min remaining in
current 15-minute quota epoch and free port `8443`):

```powershell
node product/scripts/check-integration-sinks.mjs
node product/scripts/verify-integration-sinks.mjs product/evidence/integration-sinks-RUN_ID/report.json
node product/scripts/verify-integration-sinks.mjs --self-test
# or via npm scripts:
npm.cmd --prefix product/web run test:integration-sinks
npm.cmd --prefix product/web run verify:integration-sinks
```

This script compiles `product/web/src/sdk.ts` with `esbuild`, exercises
`createClient` over TLS 1.3 through the real Nginx/example-app/managed/Redis
stack (including direct-origin `403` isolation, CORS preflight checks,
browser-supplied `admission_principal` `400` refusal, simulated lost issuance
response + exact retry recovery, 5 resource deliveries, alias non-refill, and
confirmed logout), audits live/shutdown container logs, Nginx config, Redis keys
and guard/spent values, and `metrics.sock`, then fences/stops the fixture before
auditing the quiescent SQLite ledger for absence of 24 synthetic canary markers.
Receipt verification (`verify-integration-sinks.mjs`) checks schema, expected
checks, counts, and SHA-256 checksum (not third-party execution attestation).

Browser-level UI tests (using Chrome `158.0.8127.108`) remain available via:

```powershell
npm.cmd --prefix product/web run test:logout
node product/scripts/check-browser-journey.mjs
node product/scripts/check-native-deployment.mjs
```
