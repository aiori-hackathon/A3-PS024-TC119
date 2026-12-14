# TokenForge Demo-Flow Upgrade — Architecture & Contract Design (Step 1 of 6)

> **Status:** **UNIMPLEMENTED DESIGN FREEZE (`TF-DEMO-FLOW-1.1.0`, `14 December 2026` — updated after Step 1 review).**
> Companion design contract: [demo-flow-1.json](../contracts/demo-flow-1.json).
> This document freezes the architecture, protocol extension, state machines, accounting/recovery invariants, shared timeline rules, theme-preserving UI layout, build pinning, and acceptance criteria before **Steps 2–6** modify any runtime, SDK, controller, or frontend code.
> Legacy `src/`, `ARC` (explicitly omitted from the new main demo/deck), the immutable `9c8a6f3` / T06 SQLite-only offline kits, and Step 3–6 receipts (`0140842`, `271e9d3`, `39ff4cd`, `b908846`) remain untouched and valid for their recorded scopes.

---

## 1. Current Architecture Baseline & Verified Source Map

The current checkout presenter ([serve-five-clients.mjs](../scripts/serve-five-clients.mjs)) defaults to **Profile `R`** (`--issuer-storage redis`, `15` Docker Compose containers using verified offline `--release` binaries in `product/rust/target/step5-storage/release` stamped by `product/.runtime/issuer-redis-step5-build.json`), with explicit **Profile `S`** (`--issuer-storage sqlite`, `14` Compose containers) sharing the same binaries ([ISSUER_STORAGE_FINAL_DECISION.md](ISSUER_STORAGE_FINAL_DECISION.md)). Two separate Redis containers exist: `issuer-redis` (issuance grants/allocations, `R` only) and `redis` (gateway shared replay `spent` + coordinator lease guard, both `R` and `S`).

| Layer | Inspected Source Paths | Current Verified Behavior | Planned Change (Steps 2–6) |
| --- | --- | --- | --- |
| Wire contracts & codegen | [holder-v2.json](../contracts/holder-v2.json), [holder-v2.schema.json](../contracts/holder-v2.schema.json), [generate-contract-schema.py](../scripts/generate-contract-schema.py), [models.rs](../rust/protocol/src/models.rs), [models.ts](../web/src/models.ts), [protocol.ts](../web/src/protocol.ts), [validation.rs](../rust/protocol/src/validation.rs) | `GrantDescriptor` requires `operation_id` and `batch_digest` at `/app/admit` -> `/v2/private/register-grant` BEFORE `/v2/holder/issue`; `RollingPolicy` (`60s` quota, `30s` voucher, `120s` token, `1h` horizon). | Additive `routes_voucher_extension` v1 + `VoucherDescriptor`, `RegisterVoucher`, `VoucherAck`, `BindIssueRequest`, `BindIssueResponse`; zero mutation to existing `TF-HOLDER-2.0.0` messages or `holder-v2-golden.json`. |
| Client SDK | [sdk.ts](../web/src/sdk.ts), [sdk-clock.ts](../web/src/sdk-clock.ts) | `prepare()` runs `/v2/holder/prepare`, P-256 keygen, and RSA blinding *before* admission (`admit(descriptor)`). Only exposes `acquire`, `readResource`, `checkHolderProof`, `dispose`. | Split into `getVoucher`, `getTokens` (with optional server-side expired-voucher verification), lazy `accessResource` (FIFO wallet + auto `getTokens` when `AVAILABLE` voucher exists), plus retained retired-generation test helper. |
| Admission app & issuer HTTP | [example-app/src/lib.rs](../rust/example-app/src/lib.rs), [example-app/src/server.rs](../rust/example-app/src/server.rs), [issuer/src/server.rs](../rust/issuer/src/server.rs), [issuer/src/signer.rs](../rust/issuer/src/signer.rs) | App validates cookie + CSRF, derives `admission_principal`, forwards `RegisterGrant` -> `/v2/private/register-grant`; issuer forwards `GrantAck`, signs batch in `IssueRequest` -> `/v2/holder/issue`. | Add `/app/admit-voucher` -> `/v2/private/register-voucher`, and CORS-enabled `/v2/holder/bind-issue`; keep `/app/admit`, `/v2/private/register-grant`, `/v2/holder/issue` intact. |
| Issuer storage (`S` & `R`) | [schema.sql](../rust/issuer/src/schema.sql), [ledger.rs](../rust/issuer/src/ledger.rs), [redis_store.rs](../rust/issuer/src/redis_store.rs), [lifecycle.rs](../rust/issuer/src/lifecycle.rs), [register.lua](../rust/issuer/src/lua/register.lua), [reserve.lua](../rust/issuer/src/lua/reserve.lua), [complete.lua](../rust/issuer/src/lua/complete.lua), [lifecycle.lua](../rust/issuer/src/lua/lifecycle.lua) | `grants` requires non-null `operation_id` + `descriptor_json` (`GrantDescriptor`); `reserve()` checks descriptor + `voucher_commitment` and marks `RESERVED`; `complete()` stores full `IssueResponse` before decrementing `pending_op_tokens`. | Bump storage `schema_version = 3` / `user_version = 4` / `redis format_version = 4`; allow unbound `grant_kind = 'voucher'` (`REGISTERED`, nullable `operation_id`), atomically bind `operation_id` + batch on first `bind-issue`; classify mismatched `generation_id` as `GENERATION_RETIRED`. |
| Gateway, TLS & replay | [gateway/src/lib.rs](../rust/gateway/src/lib.rs), [gateway/src/server.rs](../rust/gateway/src/server.rs), [gateway/src/replay.rs](../rust/gateway/src/replay.rs), [separated-claim.lua](../rust/gateway/src/separated-claim.lua), [gateway/src/origin.rs](../rust/gateway/src/origin.rs), [nginx-separated.conf](../deploy/nginx-separated.conf) | Nginx `:8443` load-balances `gateway-a` / `gateway-b`; `spend_id = H(frame('spend', [policy_digest, token[..98]]))` is atomic `SET NX PXAT` in shared `redis`; origin `/v2/private/resource` returns `TokenForge protected research brief`. | Keep `:8443` normal path unchanged; add internal TLS-1.3 ports `:8444` (`gateway-a`) and `:8445` (`gateway-b`) in `nginx-separated.conf` + `egress-network.mjs` strictly for deterministic same-token race delivery across real gateway containers. |
| Coordinator & offline admin | [admin/src/separated.rs](../rust/admin/src/separated.rs), [admin/src/main.rs](../rust/admin/src/main.rs), [separated-fixture.rs](../rust/example-app/examples/separated-fixture.rs) | `Cluster::fence()` fails when `redis` (replay store) loses `:guard`; `offline_retire` acquires kernel `flock` on 5 control dirs (`coordinator`, `issuer-control`, `a-control`, `b-control`, `origin-observer`); `prepare-successor` uses `create_new` once. | Reuse kernel-locked `offline_retire` + `offline_successor` for `Recover`; make `prepare-successor` / runtime subpath staging support multiple recoveries (`G1 -> G2 -> G3`) while preserving `service_id`, rolling `quota_anchor_ms`/`quota_period_ms`, and `allocations`. |
| Controller, actors & UI | [five-client-controller.mjs](../scripts/five-client-controller.mjs), [five-client-runtime.mjs](../scripts/five-client-runtime.mjs), [separated-runtime.mjs](../scripts/separated-runtime.mjs), [egress-client.mjs](../scripts/egress-client.mjs), [demo-events.mjs](../scripts/demo-events.mjs), [index.html](../control/index.html), [control.js](../control/control.js), [control.css](../control/control.css) | Single-step `acquire`, `holder-check`, `access`, `alias`, `observe`, `stop`; 200-row SSE timeline (`tf-demo-event-1`); dark-blue CSS `#071321`/`#0e2033`/`#63e4cb`. | Expose `get-voucher`, `get-tokens`, `access`, `same-token-race`, `issuer-restart`, `loss-replay-redis`, `recover-generation`, `test-retired-token`; add Step 5 timeline filters & autoscroll; apply Step 2–6 UI hierarchy + visual/interaction gates. |

### Why Splitting UI Buttons Alone Would Be Misleading

In [sdk.ts](../web/src/sdk.ts) lines 50–98 today, `prepare()` generates 5 P-256 keys, requests 5 `/v2/holder/prepare` challenges from the gateway, blinds 5 RSA-PSS requests, and hashes them into `GrantDescriptor.batch_digest` **before** `/app/admit` executes. Merely relabeling `acquire` into three buttons without changing the protocol would mint keys and talk to the gateway during **Get voucher** (or fabricate a dummy batch digest). The additive extension below cleanly separates admission authorization from batch binding.

---

## 2. Protocol Compatibility & Wire Extension Plan

To keep all legacy `TF-HOLDER-2.0.0` contracts, `holder-v2-golden.json`, `check-contracts.mjs`, `check-issuer-redis-step4.mjs`, `step5-lane-a-driver.mjs`, and frozen `9c8a6f3` kits intact, Steps 2–6 use an **explicit additive extension** (`routes_voucher_extension` v1) following the same pattern as `RollingPolicy` / `TokenContext` in [ROLLING_WINDOWS.md](ROLLING_WINDOWS.md):

1. **Unchanged Cryptographic Core:** RFC 9578 Type 2 tokens (`354` bytes, RSA-2048 exponent `65537`, SHA-384/MGF1-SHA384, `48`-byte PSS salt), `/v2/holder/prepare`, `/v2/holder/nonce`, `/v2/holder/redeem`, `TokenContext` (`{version:1, not_before_ms, expires_ms}`), `spend_id`, and `TF-LIFECYCLE-2G-1` coordinator leases remain bit-for-bit unchanged.
2. **Additive Routes & Messages:**
   - **Domain additions (`holder-v2.json`):**
     - `voucher_descriptor`: `"tf-holder-2:voucher-descriptor:v1"`
     - `bind_operation`: `"tf-holder-2:bind-operation:v1"`
   - **New message `VoucherDescriptor` (strict canonical JSON, `deny_unknown_fields`):**
     `{ profile: "TF-HOLDER-2.0.0", version: 1, registration_id, service_id, generation_id, quota_epoch_id, policy_digest, issuer_key_id, suite, authorized_count, voucher_commitment }`
     *(Explicitly omits `operation_id`, `batch_digest`, `blinded_requests_b64url`, `holder_key_spki_b64url`, and raw `voucher_b64url`.)*
   - **`RegisterVoucher`:** `{ profile: "TF-HOLDER-2.0.0", admission_principal, descriptor: VoucherDescriptor }` sent privately over UDS from `example-app` (`POST /app/admit-voucher`) to `issuer` (`POST /v2/private/register-voucher`).
   - **`VoucherAck`:** `{ profile: "TF-HOLDER-2.0.0", registration_id, grant_id, policy_digest, descriptor_digest, authorized_count, expires_ms }` where `descriptor_digest = H(frame('voucher_descriptor', [VoucherDescriptor]))`.
   - **`BindIssueRequest`:** `{ profile: "TF-HOLDER-2.0.0", grant_id, operation_id, descriptor: VoucherDescriptor, voucher_b64url, batch_digest, blinded_requests_b64url }` sent anonymously (no cookies, no `admission_principal`, exact origin CORS) to `POST /v2/holder/bind-issue`.
   - **`BindIssueResponse`:** `{ profile: "TF-HOLDER-2.0.0", grant_id, operation_id, policy_digest, descriptor_digest, batch_digest, responses_b64url }`.
   - **`operation_digest` for `bind_operation`:** `H(frame('bind_operation', [grant_id, operation_id, VoucherDescriptor, batch_digest, blinded_requests_b64url]))`.
3. **Storage Versioning & Mixed-Mode Accounting / Uniqueness Rules:**
   - SQLite bumps base `schema_version` (`2 -> 3`) and separated `user_version` (`3 -> 4`) with `SCHEMA_FINGERPRINT` check; Redis bumps `format_version` (`3 -> 4`).
   - Opening a stale `v2/v3` volume/anchor with the updated binary refuses cleanly (`Storage` / `PolicyMismatch`, exit `78`) — zero silent schema mixing.
   - **Shared allocation budget across modes:** One authoritative `(service_id, quota_epoch_id, admission_principal)` row/hash (`allocations` in SQLite; `alloc:<epoch_id>:<principal>` in Redis) is shared by BOTH `batch_bound` (`/app/admit` -> `/v2/private/register-grant`) and `voucher_unbound` (`/app/admit-voucher` -> `/v2/private/register-voucher`) grants. Both registration routes charge `allocations.allocated += count` (`<= quota`) atomically; `/v2/holder/bind-issue` adds `0` to `allocated`.
   - **Global uniqueness & idempotency across modes:** `registration_id`, `grant_id`, `voucher_commitment`, and `operation_id` share ONE global uniqueness namespace across both modes (`grants.registration_id`, `grants.grant_id`, `grants.voucher_commitment`, `grants.operation_id` / `issuance_operations.operation_id` in SQLite; `idx:reg:<id>`, `grant:<id>`, `idx:vcomm:<hex>`, `idx:op:<id>` in Redis):
     - Exact same-mode retry with identical `(registration_id, admission_principal, descriptor)` returns original `GrantAck` / `VoucherAck` (`now < expires_ms`) or `410 EXPIRED`.
     - Reusing `registration_id` on the wrong registration route or with changed descriptor/principal fails shape check (`400 INVALID_REQUEST`) or returns `409 ISSUANCE_CONFLICT`.
     - Reusing `voucher_commitment` or `operation_id` across modes or across grants returns `409 ISSUANCE_CONFLICT`. An `operation_id` allocated at `bind-issue` MUST NOT collide with any existing `batch_bound` or `voucher_unbound` operation.
   - **Endpoint-to-mode enforcement & storage constraints:**
     - `/v2/holder/issue` (`IssueRequest`) accepts ONLY `grant_mode == 'batch_bound'` grants (`voucher_unbound` -> `409 ISSUANCE_CONFLICT`); it never consumes an unbound voucher by bypassing binding rules.
     - `/v2/holder/bind-issue` (`BindIssueRequest`) accepts ONLY `grant_mode == 'voucher_unbound'` grants (`batch_bound` -> `409 ISSUANCE_CONFLICT`); it never reinterprets a legacy grant as fresh authorization.
     - SQLite enforces `grant_mode TEXT NOT NULL CHECK(grant_mode IN ('batch_bound','voucher_unbound'))`, `operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) = 32)`, and `CHECK((grant_mode='batch_bound' AND operation_id IS NOT NULL) OR (grant_mode='voucher_unbound' AND ((state='REGISTERED' AND operation_id IS NULL) OR (state='RESERVED' AND operation_id IS NOT NULL))))`. Redis stores `grant_mode` + `operation_id` (`''` while `voucher_unbound && state=='REGISTERED'`) and rejects missing/corrupt `grant_mode`, dangling `idx:reg`/`idx:vcomm`/`idx:op`, or mismatched `alloc.reserved` as `ERR_STORAGE` (`503 DEPENDENCY_UNCERTAIN`, `retry: "none"` + terminal fault latch).

---

## 3. Voucher-First Acquisition, Accounting, Identity & Expiry Decisions

### 3.1 Voucher Secret & Authority Storage Choice

- **Decision:** **Client-generated 32-byte CSPRNG secret (`voucher_b64url`); authority stores ONLY its SHA-256 digest (`voucher_commitment`).**
- **Rationale & privacy boundaries:**
  - `example-app` (`/app/admit-voucher`) sees `admission_principal` (from authenticated session cookie + CSRF) and `VoucherDescriptor` (`voucher_commitment = H(voucher)`), forwarding `RegisterVoucher` to private `issuer`. Neither `example-app` nor `issuer` ever generates or stores the raw voucher secret at admission.
  - `gateway`, `replay-redis`, and `origin` NEVER receive `admission_principal`, cookies, `grant_id`, `registration_id`, or `voucher_commitment`.
  - When `Get tokens` sends `BindIssueRequest` to public `/v2/holder/bind-issue`, it carries ZERO cookies and ZERO `admission_principal`; the issuer validates `H(unb64(voucher_b64url, 32)) == grant.voucher_commitment`, keeps the raw secret strictly in memory during validation, and stores only `operation_digest` + `requests_json` (`blinded_requests_b64url`).
- **Pre-Bind Bearer Threat Scope & Limitations:**
  - An unbound voucher (`AVAILABLE` before first `BindIssueRequest` binding) is **bearer admission authorization** within its `30s` deadline: any party holding raw `voucher_b64url`, `grant_id`, and `VoucherDescriptor` before first binding could race to bind its own batch.
  - Post-issuance P-256 holder-proof protection does **not** protect an intercepted/stolen raw `voucher_b64url` prior to binding. Protection relies on keeping `voucher_b64url` strictly in client memory over verified TLS 1.3 and never logging/exporting it. No new voucher holder-key signature protocol is requested for Step 2 (if ever added later, it is a separate future design gate).

### 3.2 Exact Stage Execution & Independent Clocks

All four rolling clocks preserve independent enforcement (`60s` quota epoch, `30s` voucher TTL, `120s` token TTL, `1h` generation horizon):

| Step | Network & Crypto Executed | Server State & Quota Effect |
| --- | --- | --- |
| **A. `Get voucher`** | Generates local `registration_id` + 32-byte `voucher` + `voucher_commitment`; `POST /app/admit-voucher` -> `/v2/private/register-voucher`. **0 gateway calls, 0 P-256 keys, 0 blinding, 0 RSA signs, 0 tokens.** | `epochs` row created/checked for authoritative `quota_epoch(policy, now)`; `allocations.allocated += 5` (`<= quota`); `grants` inserted as `'REGISTERED'` (`voucher_unbound`), `expires_ms = min(now + 30000, window_end_ms)`; `allocations.reserved` remains `0`. |
| **B. `Get tokens`** | Generates `5` fresh nonextractable P-256 keypairs; `5 x POST /v2/holder/prepare` (gets `TokenChallenge` + signed `TokenContext` valid `min(now + 120000, window_end_ms)`); creates `5` RSA-BSSA blinded requests; computes `operation_id` + `batch_digest`; `POST /v2/holder/bind-issue`. | **0 extra quota debited.** Atomically verifies `grant.generation_id == policy.generation_id` (`GENERATION_RETIRED` if retired), `now < grant.expires_ms` (`410 EXPIRED` with zero refund), `H(voucher) == voucher_commitment`, `batch_count == authorized_count`, binds `operation_id` + batch (`'REGISTERED' -> 'RESERVED'`, `Allocation.reserved += 5`, `pending_op_tokens += 5`), drops TX/Lua lock for `5` RSA blind signs, commits complete `BindIssueResponse` (`op.state = 'COMPLETED'`, `pending_op_tokens -= 5`, `Allocation.reserved` stays `5`). Client verifies all 5 signatures and appends FIFO to wallet. |
| **C. `Access resource`** | Uses earliest-expiring valid token in wallet (`wallet[0]`): `POST /v2/holder/nonce` -> signs `proofInput` with matching P-256 private key -> `POST /v2/holder/redeem` -> `GET /v2/private/resource` on origin. | Atomic `SET NX PXAT` spend in shared replay `redis` BEFORE origin fetch; `+1 spends`, `+1 origin_arrivals`, `+1 origin_served` on `200 OK`. If wallet has `0` tokens and an `AVAILABLE` voucher (`now < voucher_expires_ms`), **lazy `Access resource`** runs Step B (`Get tokens`) then redeems one token, logging both phases distinctly. Never auto-calls Step A (`Get voucher`). |

### 3.3 Voucher State Machine

```text
  [NONE]
    |  Get voucher (create secret, POST /app/admit-voucher)
    v
  [PENDING_ADMISSION] --(TRANSPORT_UNCERTAIN / retry:same-issuance)--> [PENDING_ADMISSION] (idempotent retry)
    |  \--(503 DEPENDENCY_UNCERTAIN retry:none / invalid 200)--> [TERMINAL_UNCERTAIN] (no auto retry)
    |--(403 ADMISSION_DENIED / 400 / 410)--> stays prior valid state (or NONE; never over quota)
    v
  [AVAILABLE] (30s countdown; 0 tokens)
    |  \--(now >= expires_ms; 1 bounded expired voucher retained, 0 refund)
    |     v
    |   [EXPIRED] --(explicit "Get tokens (test expired)" -> /v2/holder/bind-issue)--> Server 410 EXPIRED (0 refund, stays EXPIRED)
    |
    |  Get tokens (prepare x5 + blind x5 + bind-issue)
    v
  [BOUND_PENDING] --(TRANSPORT_UNCERTAIN / retry:same-issuance)--> [BOUND_PENDING] (idempotent exact retry)
    |  \--(503 DEPENDENCY_UNCERTAIN retry:none / decode fail)--> [TERMINAL_UNCERTAIN] (no auto retry)
    |  \--(changed batch)--> 409 ISSUANCE_CONFLICT
    |--(BindIssueResponse finalized & all 5 tokens RSA-verified)
    v
  [USED] (5 tokens in FIFO wallet; exact retry inside voucher deadline still reads cached BindIssueResponse)

  Any voucher state on G_next Recover --> [RETIRED_GENERATION] (G_next /bind-issue refuses 410 GENERATION_RETIRED, 0 refund)
  Terminal store fault / finalization verification error --> [TERMINAL_UNCERTAIN] (retry:none; awaits authorized recovery boundary; old tokens unaffected)
```

### 3.4 Accounting, Concurrency, Retries, Rollover & Overlap Rules Matrix

| Scenario | Client Action / Wire Behavior | Issuer / Gateway Server Result | Wallet & Accounting Effect |
| --- | --- | --- | --- |
| **Repeated `Get voucher` while `PENDING_ADMISSION` (uncertain)** | Re-sends identical `(registration_id, descriptor)` to `/app/admit-voucher`. | Returns original `VoucherAck` if `now < expires_ms`, or `410 EXPIRED` (`0` new charge). | Idempotent recovery; no double debit. |
| **Second `Get voucher` after `AVAILABLE`/`USED`/`EXPIRED` (same `60s` epoch)** | Sends fresh `registration_id` + commitment for `5` tokens. | Issuer checks `allocated + 5 <= 5` -> fails atomically **`403 ADMISSION_DENIED`**. | **`ALLOWANCE_REFUSED`** recorded; **existing `AVAILABLE` voucher and existing wallet tokens remain intact and usable**. |
| **Alias login / fresh wallet / browser reset on A** | Disposes/replaces local client using A's alias login `code` (`same principal`). | App maps alias to identical `admission_principal`; issuer rejects `403 ADMISSION_DENIED`. | Secret loss / alias does **not** restore quota. |
| **Concurrent `Get voucher` / click spam** | Controller `busy` guard + `sdk.ts` `busy` lock + atomic SQLite `BEGIN IMMEDIATE` / Redis Lua. | Serialized `409 CLIENT_BUSY` / single `200`, rest `403 ADMISSION_DENIED`. | At most `1` grant (`5/5`) per epoch per principal. |
| **Exact retry of `Get tokens` (`BOUND_PENDING`) within `30s` deadline** | Re-sends identical `BindIssueRequest` (`grant_id, operation_id, voucher, exact batch`). | Returns cached `BindIssueResponse` (`COMPLETED`) or re-signs `RESERVED` batch if issuer restarted (`pending_mutation` clear). | `0` additional quota charge; finishes all `5` tokens. |
| **Different batch / spoofed commitment on same `grant_id`** | Modified `blinded_requests_b64url`, `batch_digest`, or `operation_id`. | `409 ISSUANCE_CONFLICT` (`403 ADMISSION_DENIED` on wrong voucher secret). | Voucher remains bound only to original batch; rejects substitute. |
| **Explicit `Get tokens` after `30s` voucher expiry** | Sends real `Prepare` x5 + expired retained voucher `BindIssueRequest` to `/v2/holder/bind-issue`. | Authoritative issuer checks `now >= grant.expires_ms` -> returns **`410 EXPIRED`** before RSA signing. | `0` RSA signs, `0` tokens, `0` refund; proves server validation (never local hide-and-pretend). |
| **`Get voucher` after `60s` Epoch Rollover while `3` Epoch-1 tokens remain valid** | User clicks `Get voucher` in Epoch `k+1` (e.g., `t=65s` while Epoch-1 tokens expire at `t=160s`). | Epoch `k+1` quota allocated (`5/5`); Epoch-2 voucher granted (`30s` TTL). | **Deterministic dual retention:** `3` Epoch-1 tokens stay in wallet; new Epoch-2 voucher sits alongside them (bounded FIFO voucher slot `<= 2`). |
| **`Access resource` when old tokens AND `AVAILABLE` new voucher coexist** | Wallet sorts valid tokens by `expires_ms` ascending (FIFO). | Redeems `3` Epoch-1 tokens directly (`0` issuance); request `#4` finds wallet empty + `AVAILABLE` voucher -> **automatically executes `Get tokens`, then redeems `#4`** (`4` left). | Zero tokens silently dropped; both issuance & redemption stages appear cleanly on timeline. |
| **`Access resource` with `0` tokens and `EXPIRED` or `NONE` voucher** | Local pre-check finds no valid token and no `AVAILABLE` voucher. | Zero `/v2/holder/nonce` or `/app/admit-voucher` sent. | Refuses locally (`VOUCHER_EXPIRED` or `NO_TOKEN`); **never invisibly mints a voucher**. |

### 3.5 Outcome & Error Classification (`Get voucher` & `Get tokens` — Preserving `retry` Semantics)

HTTP `503` alone never determines safe retryability (`holder-v2.json` defines `ISSUANCE_BUSY` `503` with `retry: "same-issuance"`, versus `DEPENDENCY_UNCERTAIN` `503` and `BUSY` `503` with `retry: "none"`). `example-app` and client adapters (`sdk.ts`, `egress-client.mjs`) MUST decode canonical `WireError` JSON (`{ code, retry }`) and **never widen `retry: "none"` into `retry: "same-issuance"`**:

| Condition (`Get voucher` or `Get tokens`) | Wire / Client Classification | Allowed Retry & State Transition | UI Display |
| --- | --- | --- | --- |
| Network drop / timeout before canonical `WireError` decoded | `TRANSPORT_UNCERTAIN` (`retry: "same-issuance"`) | Retains exact pending `registration_id` / `BindIssueRequest` for idempotent retry; **never mints a fresh operation/voucher**. | `PENDING_ADMISSION` / `BOUND_PENDING` (retry same operation) |
| Temporary issuer-only process outage (`example-app` UDS connect/RPC fails cleanly) | `503` / `TRANSPORT_UNCERTAIN` (`retry: "same-issuance"` when mapped from UDS connect loss, or `DEPENDENCY_UNCERTAIN` only when issuer returned terminal store fault) | Distinguished from store fault: `Get voucher`/`Get tokens` may retry exact same pending envelope once coordinator reattaches `issuer_available: true`. | `ISSUER_UNAVAILABLE (PROCESS OUTAGE)` |
| `503 ISSUANCE_BUSY` or `202 ISSUANCE_PENDING` | Server `retry: "same-issuance"` | Retains exact pending envelope for authorized retry inside deadline. | `BUSY / PENDING` (retryable) |
| **`503 DEPENDENCY_UNCERTAIN` (`retry: "none"`)** (store fault, `pending_mutation`, clock rollback, `faulted=1`) | Preserved verbatim (`DEPENDENCY_UNCERTAIN`, `retry: "none"`) — **app/SDK must not rewrite to `ADMISSION_UNAVAILABLE`** | Moves voucher/op to **`TERMINAL_UNCERTAIN`**; automatic/ordinary retry **forbidden** until authorized recovery boundary. | `TERMINAL_STORE_FAULT (NO RETRY)` |
| `503 BUSY` (`retry: "none"`), `400 INVALID_REQUEST`, `403 ADMISSION_DENIED`, `409 ISSUANCE_CONFLICT` | Server `retry: "none"` | Refused cleanly; existing valid voucher/tokens stay intact; zero new allocation. | Explicit refusal code |
| `410 EXPIRED` / `410 GENERATION_RETIRED` | Server `retry: "none"` | Authoritative refusal; **never refunds quota** or silently rotates into a new voucher/generation. | `EXPIRED` / `RETIRED_GENERATION` |
| Client `200` JSON decode failure or RSA signature verification error | `INVALID_RESPONSE` / `FINALIZATION_FAILED` (`retry: "none"`) | Marks local operation `TERMINAL_UNCERTAIN`; forbids automatic retry. | `TERMINAL_UNCERTAIN` |

---

## 4. Controlled Demonstration Designs (Steps 3 & 4)

All demonstration endpoints remain strictly loopback-authenticated (`127.0.0.1`, session cookie + `x-tokenforge-csrf` + `Host`/`Origin` verification), operate exclusively on owned container/volume resources (`tokenforge.owner=<prefix>`), and reject arbitrary commands or paths.

### 4.1 Holder Protection (`holder-check`, Client E — Step 3)

- **Flow:** Checks Client E's state. If E has `>= 1` valid token, uses E's next valid FIFO token (`holderProbeEntry`); if `0` tokens and `AVAILABLE` voucher exists, calls `Get tokens`; if neither exists and E has Epoch quota remaining, runs normal `Get voucher -> Get tokens` (subject to normal refusal if E exhausted quota — never hidden quota refill).
- **Execution:**
  1. Captures independent `before` (`origin_arrivals`, `origin_served`, `spends`).
  2. Negative probe (`checkHolderProof()`): builds fresh `/v2/holder/nonce` binding E's token + E's real `holder_key_spki_b64url`, signs `proofInput` with a **fresh unrelated nonextractable P-256 private key**, sends `/v2/holder/redeem`. Gateway verifies ECDSA signature BEFORE calling `replay.claim(...)` -> returns `403 ACCESS_DENIED`.
  3. Captures `after_probe`: requires **exact invariant** `origin_arrivals === before.origin_arrivals`, `origin_served === before.origin_served`, `spends === before.spends`.
  4. Positive owner (`readResource()`): redeems **that exact surviving token** with E's matching P-256 private key -> `200 OK`, body `TokenForge protected research brief`.
  5. Captures `after_owner`: requires `+1` across `origin_arrivals`, `origin_served`, and `spends`.
- **Verdict & Scope:** `PASS` only if all independent counts match; otherwise `INCONCLUSIVE` (no automatic retry on uncertain probe). Repeatable across warm tokens in E's wallet. Explicitly states it proves resistance to token-only theft, **not** compromise of both token and holder private key/device.

### 4.2 Same-Token Concurrent Double-Spend Race (`same-token-race` across Gateways A & B — Step 3)

- **Requirement:** Must hit **both actual separate gateway containers (`a` and `b`) concurrently** with the **SAME valid token** and valid cryptographic proofs/nonces so refusal proves atomic Redis `SET NX PXAT`, not signature failure or same-process locking.
- **Deterministic Routing Design (Zero Protocol Weakening):**
  - [nginx-separated.conf](../deploy/nginx-separated.conf) preserves normal round-robin `https://gateway.localhost:8443` untouched.
  - Add two internal TLS 1.3 virtual server blocks (`tls:8444 -> unix:/gateway-a/gateway.sock`, setting `X-TokenForge-Gateway: a`; `tls:8445 -> unix:/gateway-b/gateway.sock`, setting `X-TokenForge-Gateway: b`) using identical TLS 1.3 SAN `gateway.localhost`, CORS, anonymous-credential checks, `Host: gateway.localhost:8443`, `proxy_next_upstream off`, and `Connection: close`.
  - [egress-network.mjs](../scripts/egress-network.mjs) allows CONNECT to `gateway.localhost:{8443,8444,8445}` when race-routing is active (internal `egress` network only; no host ports). Rust `gateway` inspects NO routing header and retains identical validation rules.
- **Execution (`egress-client.mjs` `same-token-race`):**
  1. Removes `1` valid token `entry` atomically from selected client wallet (never reused later); controller records `before` observation.
  2. Fetches **two distinct valid nonces** (`nonce_a` via `:8444` [Gateway A], `nonce_b` via `:8445` [Gateway B]) — OR shares one — Wait: **fetching two distinct valid nonces (`nonce_a` on A, `nonce_b` on B) and signing TWO valid ECDSA P-256 holder proofs for the EXACT SAME `token`** proves even stronger: distinct nonces for the same token collide on `spend_id = H(frame('spend', [policy_digest, token[..98]]))` in shared replay `redis`!
  3. Fires `Promise.all` sending `RedeemRequest_A -> :8444` and `RedeemRequest_B -> :8445` concurrently over two independent proxy/TLS connections.
- **Independent Verification & Uncertainty Handling:**
  - Verify response header `X-TokenForge-Gateway` confirms one response came from `a` and one from `b` (and both emitted `tf-demo-event-1` proof verification events).
  - Verify shared `replay-redis` `spends === before.spends + 1`.
  - **Normal `PASS`:** `(1 x 200 OK [winner], 1 x 403 ALREADY_SPENT [loser])` AND `origin_arrivals === before.origin_arrivals + 1` AND `origin_served === before.origin_served + 1`.
  - **Uncertain upstream caveat (`RESOURCE_OUTCOME_UNCERTAIN`):** If winner received `502 RESOURCE_OUTCOME_UNCERTAIN` after `SET NX` claim succeeded (e.g., transient origin failure) while loser received `403 ALREADY_SPENT`, UI/controller explicitly marks race outcome **`CLAIM_ONCE_ORIGIN_UNCERTAIN`** (reporting exact HTTP statuses and observed origin arrival count `0` vs `1`), never claiming guaranteed exactly-once upstream execution!

### 4.3 Issuer-Only Controlled Restart (`issuer-restart` — Step 4)

- **Applies identically to Profile `R` (`15` roles) and Profile `S` (`14` roles).**
- **Exact Sequence:**
  1. Controller verifies `phase === 'RUNNING'` and snapshots `coreServiceIdentity()` (`a`, `b`, `origin`, `redis`, `coordinator`) plus in `R` mode **`issuerRedis` identity (`Id`, `StartedAt`, `Pid`)**.
  2. Kills ONLY `this.runtime.issuer` (`docker kill --signal=SIGKILL` by default, or optional clean `docker stop --time 3`), confirms `State.Running === false`, waits `>= 600ms` for coordinator `spawn_issuer_worker` to poll and flip `issuer_available: false`.
     - **During outage (observable & testable):** `authority === 'ACTIVE'`, `processes.issuer === false`, `processes.issuer-redis === true`, existing wallet tokens redeem (`200 OK` on A/B); any `get-voucher` / `get-tokens` fails cleanly while issuer is down.
     - **Important consistency rule (no inferred cleanliness):** A Lua script runtime failure in `issuer-redis` can exit after Phase 2 `begin_pending` and partial Phase 3 writes, leaving `pending_mutation` present. Restarted `issuer` MUST NOT assume cleanliness from Lua atomicity; it MUST explicitly verify: `pending_mutation` absent, `meta.faulted == '0'`, `meta.retired_under_fault == '0'`, intact `issuer-redis-anchor.json` (`deployment_id`, `store_lineage`, `redis_run_id`, `current_generation`, `policy_digest`), `observed_write_seq` continuity, and valid original coordinator/gateway/replay authority.
     - **Refusal on marker or fault:** If `pending_mutation` is present, `faulted == '1'`, or anchor/sequence checks fail, restarted `issuer` refuses (`LedgerError::Storage`/`Faulted`, exit `78`), coordinator latches `issuer_available: false`, and UI displays **`ISSUER_FAULTED_TERMINAL`** (no automatic repair or rollback), while healthy gateways `a` & `b` independently continue redeeming existing valid tokens where original authority remains intact.
  3. Removes dead `issuer` container (`docker rm -f`), cleans ONLY stale `/issuer-public/issuer.sock` and `/issuer-control/control.sock` via `removeSockets(...)` (preserving `/state` ledger / `issuer-redis-anchor.json`, `/issuer-redis/redis.sock`, `/issuer-key`, `/config`), and starts fresh `issuer` container from identical release binary & mounts (`role: 'issuer'`).
  4. Coordinator `spawn_issuer_worker` discovers new `issuer.boot`, verifies store continuity (`write_seq` / `redis_run_id` / `store_lineage` untouched), calls `enroll` & `renew`, and restores `issuer_available: true` **without reactivation, key rotation, or quota reset**.
  5. Post-restart checks confirm unchanged `coreServiceIdentity()` & `issuerRedis` PID, preserved allocations (`5/5` stays `5/5`), and safe recovery of any retained `BOUND_PENDING`/`USED` batch response inside voucher TTL.

### 4.4 Replay Redis Loss & Explicit Coordinated Recovery (`loss-replay-redis` + `recover-generation` — Step 4)

- **Target Distinction:** Stops/replaces **`redis`** (the gateways' replay store) ONLY — **`issuer-redis` (`R`) and SQLite `/state` (`S`) remain intact and continuous.**
  *(Contrast explicitly in UI/docs: **issuer-store loss** is a separate, non-recoverable failure that latches issuance terminally closed with `history-lost` / `retired-history-lost`; no transparent HA/failover is claimed.)*

| Step | Action / Actor | Exact Mechanism & Source Boundary | State / Observable Result |
| --- | --- | --- | --- |
| **1. `loss-replay-redis`** | Recreate empty `redis` container on `/redis` (`run_id` changes, `:guard` and `spent:*` gone). Keep `issuer-redis` / SQLite untouched. | Coordinator `renew_members` & gateway `separated-claim.lua` detect missing `:guard` / `run_id` mismatch and invoke `close()`. | Controller `phase -> 'REPLAY_LOST'`; `authority: 'CLOSED'`; `a`, `b`, `issuer` stopped serving; existing tokens & fresh `/v2/holder/nonce` requests refuse fail-closed (`DEPENDENCY_UNCERTAIN`). |
| **2. Why normal fence fails honestly** | Online `coordinator.fence()` (`separated.rs:909`) is NOT faked. | `self.guard("close", 0)` returns failure because `replay-redis` lost `:guard`; `fence_complete` stays `false`. | UI marks old generation `REPLAY_LOST (REQUIRES KERNEL-LOCKED OFFLINE RECOVERY)`. |
| **3. `recover-generation` — Phase 1: Kernel-locked stop & offline retire** | Confirm `docker stop` / inspect `Running === false` on `coordinator`, `a`, `b`, `issuer`, `origin`, `app`, `tls` (**NOT `issuer-redis`!**). Run `offline_retire_with_storage`. | `offline_retire` acquires kernel `flock` (`owner.lock`) on all 5 role dirs (`/coordinator`, `/issuer-control`, `/a-control`, `/b-control`, `/origin-observer`) and atomically transitions durable generation `ACTIVE/REVOKING -> RETIRED` (`authority.fenced = 1`) in intact `issuer-redis` or SQLite. | Zero old-generation processes alive (kernel-enforced); `epochs`, `allocations`, and `grants` 100% preserved. If any role process held a lock, `offline_retire` aborts exit `78`. |
| **4. `recover-generation` — Phase 2: Resumable successor staging (same service/schedule/budget)** | Check horizon (`now + 120000 < window_end_ms`; else refuse `HORIZON_EXHAUSTED`); read `/state/recovery-candidate.json` (`{ old_generation_id, candidate_generation_id, candidate_policy_digest, phase: 'PREPARED' \| 'STAGED' \| 'ACTIVATED' }`) under 5 offline locks. | **Generation-specific immutable paths:** `candidates/<candidate_generation_id>/{config,issuer-key,holder}` (never overwrites `next-*` or an existing candidate). If `ledger` already committed `STAGED` (`current_generation == candidate_generation_id`), retry **MUST reuse that exact candidate**; never regenerate or overwrite after `stage_successor`. Ambiguity refuses (`RECOVERY_AMBIGUOUS`). Preserves **exact** `service_id`, `rolling` (`quota_anchor_ms`, `quota_period_ms: 60000`, `voucher_ttl_ms: 30000`, `token_ttl_ms: 120000`), `[window_start_ms, window_end_ms]`, and `allocations`. | `G_next` persisted as `STAGED` and `recovery-candidate.json` atomically updated (`fsync` + rename) to `STAGED`; `allocations` untouched (`A` still `5/5`); multi-recovery (`G1 -> G2 -> G3`) uses distinct `candidates/<G_k>` subpaths. |
| **5. `recover-generation` — Phase 3: Clean sockets, restart & activate** | Remove stale `.sock` files ONLY (preserve `candidates/*`, `.lock`, `/state`, `/issuer-redis`); start `origin`, `issuer`, `a`, `b`, `app`, `tls`, `coordinator` pinning `candidates/<candidate_generation_id>/`; run `activate`. | New coordinator creates fresh `:guard` in `replay-redis`, binds new `coordinator_boot` + `[a.boot, b.boot]` in `issuer-redis`/SQLite, activates `G_next`, and marks `recovery-candidate.json` `ACTIVATED`. | `phase -> 'RUNNING'`, `authority: 'ACTIVE'`, `issuer_available: true`, same `service_id` & quota countdown. |
| **6. `recover-generation` — Phase 4: Client sync & old credential handling** | Controller calls `adopt-successor` on client actors `A..E` with `G_next` policy (re-logging in if `app` session cleared, same principal code). | **Conservative safe rule:** Clients move all `G_prev` tokens to `retiredTokens` (`available = 0`) and transition any `G_prev` unbound/pending voucher to `RETIRED_GENERATION` (**no silent quota refund**). | Old `G_prev` tokens + fresh `G_next` nonce **OR** old nonce fail gateway (`400`/`403`/`410 GENERATION_RETIRED`, `0` spends/arrivals). Old `G_prev` vouchers sent to `/v2/holder/bind-issue` return **`410 GENERATION_RETIRED`** (`0` refund). Exhausted A waits for natural `60s` Epoch `k+1`; B with free quota works immediately! |

### 4.5 Backend Parity (`R` vs `S`)

Both **Profile `R`** (`redis`, `15` roles) and **Profile `S`** (`sqlite`, `14` roles) support ALL 4 demonstrations cleanly (`offline_retire_with_storage` and `offline_successor_with_storage` exist for both `StorageConfig::Redis` and `StorageConfig::Sqlite` in [separated.rs](../rust/admin/src/separated.rs)). If a recovery or race precondition cannot be satisfied (e.g., generation horizon exhausted or `issuer-redis` itself lost in `R`), controller surfaces an explicit truthful state/reason rather than switching backends or faking recovery.

---

## 5. Shared Timeline & Privacy Boundaries (Step 5)

- **One Unified Timeline:** Preserve the single chronological table in [index.html](../control/index.html) (`#events`, bounded `200`-row ring buffer with explicit visible `Dropped: N` counter). Never add a second competing log panel.
- **Explicit Source & Attribution Labels:**
  - `client:A..E` *(SDK/actor milestones: `voucher_prepared`, `voucher_admitted`, `voucher_expired_detected`, `holder_key_prepared`, `challenge_received`, `request_blinded`, `voucher_bind_sent`, `issuance_response_received`, `tokens_finalized`, `nonce_received`, `holder_proof_created`, `unrelated_proof_created`, `unrelated_proof_refused`, `resource_response_received`, `race_dispatched`, `race_result`)*
  - `issuer`, `a`, `b`, `origin` *(native `tf-demo-event-1` events over stderr JSON: adds `voucher_registered`, `voucher_bound`, `retired_generation_refused`)*
  - `coordinator`, `controller` *(authoritative cluster/lifecycle observations, e.g., `ISSUER_KILLED`, `ISSUER_REATTACHED`, `REPLAY_REDIS_LOST`, `GENERATION_RECOVERED`)*
- **Ordering, Time & Status Badges (Not Color Alone):**
  - Monotonically increasing `controller` sequence `id`, wall timestamp (`ISO`), monotonic elapsed delta where measured inside an action (`elapsed_ms`), and explicit status token badge: `PENDING | CONFIRMED | REFUSED | UNCERTAIN | INFO`.
  - **Filters & Autoscroll (Step 5):** Dropdowns for `Source/Client (All, A..E, Services)` and `Category/Outcome (All, Acquisition, Access, Security/Race, Recovery, Refusals)` plus an `Auto-scroll` checkbox that automatically pauses when scrolled up and restores smoothly without losing SSE snapshots.
  - **Reconnect Behavior:** On SSE `/api/events` reconnect, client receives complete current bounded `events` (up to `200`) + `dropped_events` total without triggering any control action.
- **Strict Redaction & No Cross-Party Tracking Identifier:**
  - Native service events (`tf-demo-event-1`) MUST keep the fixed 6-field schema and NEVER add a tracking ID correlating `admission_principal` (`/app/admit-voucher`) with redemption (`/v2/holder/redeem`).
  - Controller-local `demo_ref` (e.g., `op-012`) correlates only controller/client milestones initiated by one operator button click; it is never transmitted over HTTP/TLS to issuer, gateway, or origin.
  - **Distinction between private control protocol CSRF and displayed/exported data:** `serve-five-clients.mjs` transmits session `csrf` inside the authenticated private `/api/state` and SSE snapshot so the loopback operator browser can send `X-TokenForge-CSRF` on `POST /api/action` without breaking legitimate requests.
  - **Forbidden fields in `#events` timeline, stderr logs, screenshots, diagnostic exports, and public receipts:** `voucher_b64url`, `voucher_commitment`, `token_b64url`, `token_hash`, `blinded_requests_b64url`, `responses_b64url`, `holder_key_spki_b64url`, private keys, session cookies, CSRF tokens, login codes, `admission_principal`, and raw HTTP bodies.
  - **Operator Trust Caveat:** The trusted loopback controller manages all 5 synthetic containers and inspects host/Docker counters; operator correlation is never presented as a protocol privacy guarantee ([PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md)).

---

## 6. Frontend Design Baseline, Wireframe & Usability Diff (Steps 2–6)

### 6.1 Theme & Design Continuity Rules

Preserve [control.css](../control/control.css) visual identity verbatim:
- Palette: page background `#071321`, cards/panels `#0e2033` (`1px solid #254059`), text `#ecf4ff` / muted `#9eb3cb`, brand/teal accent `#63e4cb`, primary CTA `#66e3ca` (text `#062525`), secondary buttons `#183149` (`border #345370`), notices `#ffd486`.
- Typography, border-radius rhythm, single-screen layout (`max-width: 1200px`), non-blocking SSE updates, stable input focus/cursor (numeric `Requests` input & filters must NEVER reset on incoming SSE messages), and zero external CDN fonts/frameworks.

### 6.2 Proposed Wireframe (Projector / `1440x900` Laptop First)

```text
+---------------------------------------------------------------------------------------------------+
| TOKENFORGE HOLDER DEMO   [Backend: Issuer Redis (15 roles)] [Authority: ACTIVE] [Issuer: READY]    |
| [Start lab services] [Stop services] [Refresh status]   | Quota Epoch #2: 43s | Gen Horizon: 58m  |
+---------------------------------------------------------------------------------------------------+
| #notice banner (clear state/warning text, e.g. Replay store lost - run Coordinated Recovery)        |
+---------------------------------------------------------------------------------------------------+
|  ORIGIN ARRIVALS: 6   |  ORIGIN DELIVERED: 6  |  REPLAY SPENDS: 6   |  PROXY EXIT: Same for A-E  |
|  Issuer Ledger (safe aggregate): Active Gen: g1.. | Current Epoch Allocated: A:5/5, B:5/5 ...     |
+---------------------------------------------------------------------------------------------------+
|  CLIENT CARDS (5-column row - click any card to select; active card has strong #63e4cb border)    |
|  +---------------+ +---------------+ +---------------+ +---------------+ +---------------+        |
|  | [*] CLIENT A  | | [ ] CLIENT B  | | [ ] CLIENT C  | | [ ] CLIENT D  | | [ ] CLIENT E  |        |
|  | Quota: 5/5    | | Quota: 5/5    | | Quota: 0/5    | | Quota: 0/5    | | Quota: 0/5    |        |
|  | Voucher: USED | | Voucher: AVAIL| | Voucher: NONE | | Voucher: NONE | | Voucher: NONE |        |
|  |               | |   TTL: 21s    | |               | |               | |               |        |
|  | Tokens: 2 val | | Tokens: 0 val | | Tokens: 0 val | | Tokens: 0 val | | Tokens: 0 val |        |
|  |  exp 114s     | |  (lazy ready) | |               | |               | |               |        |
|  | Deliv:3 Ref:1 | | Deliv:0 Ref:0 | | Deliv:0 Ref:0 | | Deliv:0 Ref:0 | | Deliv:0 Ref:0 |        |
|  +---------------+ +---------------+ +---------------+ +---------------+ +---------------+        |
+---------------------------------------------------------------------------------------------------+
| LEFT PANE: NORMAL JOURNEY (Selected: Client B)   | RIGHT PANE: RESOURCE & LIVE SERVICE HEALTH     |
|                                                  |                                                |
|  Step 1 -> [ Get voucher ] (charges 5/5 · 30s)   |  Protected resource                            |
|            Voucher: AVAILABLE · 21s remaining    |   Status: DELIVERED (from A at 14:22:09)       |
|                                                  |   Body: "TokenForge protected research brief"  |
|  Step 2 -> [ Get tokens ] (or "Test expired 410")|                                                |
|            Wallet: 0 valid · Ready to bind       |  Service status (Project: tokenforge-...)      |
|                                                  |   [OK] origin  [OK] issuer  [OK] issuer-redis  |
|  Step 3 -> Requests [ 1 ] [ Access resource ]    |   [OK] gw-a    [OK] gw-b    [OK] replay-redis  |
|            (Redeems FIFO token, or lazy Step 2+3)|   [OK] coordinator                              |
|                                                  |                                                |
|  Secondary: [Test A alias (empty wallet)]        |  SECURITY & RACE DEMOS (compact panel)         |
|                                                  |   [Run holder check (E)]                       |
|  > Expand: Process Crash & Recovery Controls     |    Last: PASS (probe +0/+0/+0, owner +1/+1/+1) |
|    [Kill & Restart Issuer]                       |   [Race same token across GW A & GW B]         |
|    [Simulate Replay Redis Loss]                  |    Last: PASS (A: 200, B: 403, spends +1)      |
|    [Recover Generation (Same Service/Quota)]     |                                                |
|    [Test Old-Gen Token After Recovery]           |                                                |
+---------------------------------------------------------------------------------------------------+
| LIVE PROCESS TIMELINE (Single shared table · 200 max · Dropped: 0)                                |
|  Filter Client: [All v]  Filter Type: [All v]  [x] Auto-scroll                                    |
|  Seq | Time (+ms) | Source   | Ref    | Event / Stage             | Status    | Detail            |
+---------------------------------------------------------------------------------------------------+
```

### 6.3 Short Current-to-Proposed Visual Diff & Justification

| Baseline Element | Proposed Refinement | Concrete Usability Problem Solved |
| --- | --- | --- |
| Generic `Get allowance` + opaque `available` integer on cards | 3-step `1. Get voucher -> 2. Get tokens -> 3. Access resource` panel + separate `Quota / Voucher / Tokens` lines per card | Separates admission (`30s` voucher) from token preparation (`120s` tokens) and lazy redemption without inflating height. |
| Single `#clocks` line mixes period & horizon | Dedicated top-bar pills for `Quota Epoch (60s)` vs `Gen Horizon (1h)` + selected-card `30s` / `120s` timers | Prevents confusing `60s` rolling quota renewal with `1h` generation retirement during live Q&A. |
| Client selection & action bar separated across grids | Explicit active-client card highlight + border badge synced with Left Pane (`Selected: Client X`) | Projector viewers immediately see which actor owns the active voucher/wallet/click. |
| Failure/fault actions mixed or absent | Compact Security/Race group on right + `<details>` collapsible **Process Crash & Recovery** section | Exposes real issuer restart & replay-loss recovery without crowding primary controls above the fold. |
| Unfiltered `200`-row `#events` table | Inline single-row filter bar (`Source`, `Category`, `Auto-scroll` + `Dropped: N`) on the **same** table | Enables reading individual multi-phase traces during live multi-client demos without splitting logs. |
| Color-implied status cues | Explicit text status tokens (`[OK]`, `[AVAIL]`, `[USED]`, `[EXPIRED]`, `[REFUSED]`, `[UNCERTAIN]`) alongside dark-blue palette | Guarantees legibility on washed-out projectors and satisfies non-color accessibility. |

### 6.4 Mandatory Visual & Interaction Gates Carried into Steps 2–6

Implementation steps that alter `product/control/` MUST satisfy all of the following before acceptance:
1. **Before/After Screenshots:** Capture current baseline UI at `1440x900` BEFORE modifying frontend files, then capture comparable after-screenshots for: `running`, `voucher-available`, `voucher-expired`, `wallet-usable`, `refusal`, `holder/race-result`, and `replay-loss/recovered` states (never exposing loopback auth URLs or credentials).
2. **Real Browser Interaction Checks:** Verify under live SSE updates that numeric `Requests` inputs keep cursor/focus without resetting, filters/autoscroll toggles respond cleanly, horizontal overflow is `0`, no controls clip at `1440x900` or `1280x720`, and all status indicators carry readable text labels.
3. **Revert Criterion:** Any cosmetic adjustment that hurts scannability, contrast, scrolling, or layout stability must be reverted back toward the dark-blue baseline while retaining required functional controls. Krish's visual inspection remains an explicit manual acceptance gate (`human_rehearsal_completed: false` until confirmed).

---

## 7. Finite Acceptance Matrix (Exact Observed Counts & Evidence Layers)

Every row below uses explicit observable invariants and independent counters — never bare `PASS` strings without counts. Verification spans **isolated component/contract tests**, **Docker multi-container fixture checks (`R` & `S`)**, and **headless browser + SSE control checks**.

| ID | Criterion | Steps Executed | Required Exact Counts & Independent Evidence | Verification Layer(s) |
| --- | --- | --- | --- | --- |
| `ACC-01` | Voucher-only creates 0 tokens | Click `A -> Get voucher` | `tokens.available=0`; `voucher.state='AVAILABLE'`; `gateway prepare/nonce/redeem = 0`; `issuer.allocated=5`, `issuer.reserved=0`; `origin_arrivals=0`, `spends=0`. | Rust unit + SDK unit + Controller `R`/`S` |
| `ACC-02` | `Get tokens` atomic bind, 0 extra charge | Click `A -> Get tokens` with `AVAILABLE` voucher | `tokens.available=5`; `voucher.state='USED'`; `issuer.allocated=5` (unchanged), `issuer.reserved=5`, `pending_op_tokens=0`; `origin_arrivals=0`, `spends=0`. | Rust unit + SDK + Controller `R`/`S` |
| `ACC-03` | Exact retry & batch-change conflict | Drop `BindIssueResponse` -> retry same batch; separately mutate batch -> `409` | Dropped retry recovers `5` valid tokens, `allocated=5` unchanged; modified batch refused `409 ISSUANCE_CONFLICT`; second `BindIssueResponse` byte-identical. | Rust SQLite+Redis harness + TS SDK |
| `ACC-04` | Authoritative server expiry & 0 refund | Wait `>30s` past voucher expiry -> click `Get tokens (test expired)` | Request reaches `/v2/holder/bind-issue`; issuer returns **`410 EXPIRED`**; `RSA signs=0`; `tokens=0`; `issuer.allocated=5` (`0` refund); works across `60s` boundary too. | Rust clock test + live real-wait `R`/`S` fixture |
| `ACC-05` | Repeated voucher / alias / concurrency | Repeat `A -> Get voucher` (active/used); run `Alias A`; run `B -> Get voucher` | Extra A & Alias A both return `403 ADMISSION_DENIED` (`allocated=5`); A's valid voucher/tokens stay intact; B gets `5/5` via same proxy. | Concurrent Promise test + Controller `R`/`S` |
| `ACC-06` | Lazy `Access resource` & dual-epoch overlap | Test `Access(1)` with `0` tokens + `AVAIL` voucher; test `Access(1)` with `0` tokens + `EXPIRED`/`NONE`; test `3` Epoch-1 tokens + Epoch-2 `AVAIL` voucher with `Access(4)` | `0+AVAIL` runs `Get tokens` + `Redeem` (`4` left, `+1/+1`); `0+EXPIRED/NONE` stops locally (`0` network); overlap consumes `3` Epoch-1 tokens FIFO then lazily binds Epoch-2 voucher on `#4` (`4` left, `+4/+4`, `0` lost tokens). | SDK unit + Controller live rollover check |
| `ACC-07` | Independent clocks & no-refund rollover | Wait across `60s` quota boundary with valid Epoch-1 tokens & an abandoned expired Epoch-1 voucher | Epoch-2 `Get voucher` succeeds (`allocated_epoch1=5`, `allocated_epoch2=5`); remaining Epoch-1 tokens stay redeemable until `120s`. | Real-wall rollover test (`R` & `S`) |
| `ACC-08` | Holder protection (`Client E`) | Click `Run holder check` cleanly (repeatable while E has warm tokens/quota) | Unrelated P-256 key probe -> `403 ACCESS_DENIED`, `origin_arrivals +0`, `spends +0`; owner -> `200 OK`, `origin_arrivals +1`, `origin_served +1`, `spends +1`. | Live Chrome + `R`/`S` Compose |
| `ACC-09` | Same-token concurrent double-spend across A & B | Click `Race same token (GW A & B)` on 1 valid token | Gateway headers prove both `a` and `b` executed concurrently; `spends +1`; normal outcome `(1 x 200 OK, 1 x 403 ALREADY_SPENT)` with `origin_arrivals +1`; origin-uncertain reports `(502, 403)` truthfully. | Live proxy/TLS `:8444/:8445` race (`R` & `S`) |
| `ACC-10` | Issuer-only `SIGKILL` & clean reattachment | Kill `issuer` (`SIGKILL`); redeem existing token; restart `issuer` | `a/b/redis/origin/coordinator/issuer-redis` keep identical container PIDs; existing token redeems `+1/+1`; restarted `issuer` verifies `pending_mutation` absent, `faulted=0`, continuous anchor/`write_seq`, and reattaches `issuer_available=true` without reactivation or quota reset. | Live Docker `SIGKILL` test (`R` & `S`) |
| `ACC-10b` | Interrupted issuer restart with `pending_mutation` / faulted store | Inject `pending_mutation` or `faulted=1` -> `SIGKILL` & restart `issuer` | Restarted `issuer` refuses cleanly (`exit 78`, `issuer_available=false`), UI shows `ISSUER_FAULTED_TERMINAL` (`0` silent repair), while healthy `a`/`b` continue redeeming valid tokens (`+1/+1`). | Live Redis fault-injection (`R`) |
| `ACC-11` | Replay Redis loss + coordinated recovery | Kill/restart `redis` (replay store); attempt old token + fresh nonce; run `Recover`; test old-gen token, old-gen voucher, A exhausted vs B free | Authority closes (`CLOSED`); old tokens & fresh nonces refused (`+0/+0`); `Recover` executes kernel-locked retire + successor stage + activation preserving `service_id`, `quota_anchor_ms`, `allocations`; old tokens & old vouchers fail vs `G_next` (`410 GENERATION_RETIRED` on old voucher, `0` refund); A waits until next epoch while B acquires cleanly. | Live Docker replay-loss recovery (`R` & `S`) |
| `ACC-11b` | Multi-recovery & interrupted `stage_successor` resume | Run `G1 -> G2 -> G3` AND interrupt `Recover` AFTER `stage_successor` (`G2 STAGED`) BEFORE role startup, then retry `Recover` | Interrupted retry reuses exact `candidates/<G2>` (`generation_id`, `policy_digest`, `issuer_key_id` identical), does not overwrite staged keys or reset `allocations`, activates `G2`, and succeeds through `G3`. | Live interrupted-recovery test (`R` & `S`) |
| `ACC-12` | Timeline, privacy, build pinning, UI & cleanup | Exercise filters/autoscroll, mismatched build refusal, secret regex scan, `Stop services` | Single `#events` table (`<=200` + `Dropped`); `0` forbidden secret patterns in `#events`/exports/logs (`csrf` retained only on private `/api/state`); native logs carry no `admission_principal`/tracking ID; stale binary/contract digest refused closed; before/after screenshots + `STOPPED` (`fence=true`, `0` Docker leftovers). | Offline verifiers + Chrome headless + `docker inspect` |
| `ACC-13` | Mixed old/new shared quota accounting | `batch_bound` acquire (`5`) -> `voucher_unbound` `Get voucher`; reverse order; concurrent mixed admission | Both modes share ONE `(service_id, epoch, principal)` `allocated` counter (`<=5`); second registration fails `403 ADMISSION_DENIED`; concurrent mixed admission allows at most `1` grant (`allocated=5`, `0` double allowance). | Rust unit + concurrent SQLite/Redis harness |
| `ACC-14` | Cross-mode ID uniqueness & wrong-mode refusal | Reuse `registration_id`/`vcomm`/`operation_id` across modes; send `/v2/holder/issue` on `voucher_unbound`; send `/v2/holder/bind-issue` on `batch_bound`; verify exact retries | Cross-mode ID/commitment reuse & wrong-mode issue/bind endpoints return `409 ISSUANCE_CONFLICT` (`400 INVALID_REQUEST` on wrong shape); valid exact retries on each route succeed unchanged. | Rust unit + HTTP protocol suite |
| `ACC-15` | Retryable response loss vs terminal `DEPENDENCY_UNCERTAIN` | Drop `200` ACK (`TRANSPORT_UNCERTAIN`); separately inject `503 DEPENDENCY_UNCERTAIN` (`retry:none`) at issuer -> verify app/SDK | Dropped ACK recovers idempotently with same `registration_id`/`operation_id` (`0` extra charge); `503 DEPENDENCY_UNCERTAIN` preserves `retry: "none"` through `example-app` and `egress-client`/`sdk.ts` into `TERMINAL_UNCERTAIN` (`0` auto retries). | Rust HTTP + SDK/app unit tests |

---

## 8. Build & Version Pinning Strategy (Preserving Verified `step5-storage` Until Acceptance)

1. **Preserve Existing Verified Artifacts:** Keep `product/rust/target/step5-storage/release`, `product/.runtime/issuer-redis-step5-build.json`, `product/rust/target/debug`, and frozen `9c8a6f3` / T06 offline kits completely untouched during Steps 2–5.
2. **Isolated Demo-Flow Build Target & Manifest:** Compile Steps 2–6 Rust changes into a dedicated isolated release directory `product/rust/target/demo-flow/release` using offline `--locked --offline` Cargo builds, writing `product/.runtime/demo-flow-build.json` (`schema: "tf-demo-flow-build-1"`, contract digest of `holder-v2.json` + `holder-v2.schema.json` + `demo-flow-1.json`, source commit/dirty hashes, exact binary SHA-256s, and client esbuild bundle SHA-256).
3. **Fail-Closed Startup Pinning:** `serve-five-clients.mjs` (once updated in Step 6, or explicitly pointed at `demo-flow-build.json`) verifies BOTH actual binary SHA-256s AND embedded contract/schema digests against the checkout's `holder-v2.json` / `demo-flow-1.json` before spawning containers — preventing silent mixing of old Rust binaries with the new voucher-first SDK/controller. Packaged T06 offline kits remain `isPackaged: true` SQLite-only and reject any dev/demo overrides cleanly.

---

## 9. Implementable Step-by-Step Roadmap (Steps 2–6)

- **Step 2 (Voucher-First Core):** Implement additive `VoucherDescriptor` / `RegisterVoucher` / `VoucherAck` / `BindIssueRequest` / `BindIssueResponse` across `holder-v2.json`, `generate-contract-schema.py`, Rust `protocol`/`issuer`/`example-app`, SQLite (`schema_version=3`/`user_version=4`), Redis Lua (`register_voucher.lua`, `bind_reserve_and_lookup.lua`, `format_version=4`), TS `sdk.ts` (`getVoucher`, `getTokens`, lazy `accessResource`, FIFO overlap), `egress-client.mjs`, `five-client-controller.mjs`, and Step 2 UI (`Get voucher -> Get tokens -> Access resource`, independent countdowns, expired-voucher server test). Capture `before` UI baseline screenshots at `1440x900` first! Verify `ACC-01..ACC-07`.
- **Step 3 (Holder Protection & Cross-Gateway Double-Spend Race):** Add TLS `:8444` (`gateway-a`) and `:8445` (`gateway-b`) ingress in `nginx-separated.conf` + `egress-network.mjs`; add deterministic two-nonce `same-token-race` in `egress-client.mjs` and repeatable `holder-check` / `same-token-race` controller + Step 3 UI controls. Verify `ACC-08..ACC-09`.
- **Step 4 (Issuer Restart & Replay-Loss Recovery):** Add `issuer-restart` (`SIGKILL`/stop + socket cleanup + continuous `issuer-redis`/coordinator reattachment) and `loss-replay-redis` + `recover-generation` (kernel-locked stop -> `offline_retire_with_storage` -> multi-recovery-safe `prepare-successor` -> `offline_successor_with_storage` -> clean socket wipe -> fresh coordinator/gateway/app/tls start -> client `adopt-successor` retiring old tokens/vouchers without quota refund) across both `R` and `S` backends, plus `test-retired-token` UI button. Verify `ACC-10..ACC-11`.
- **Step 5 (Unified Shared Timeline & Counters):** Finalize fixed event stages across `demo_events.rs`, `demo-events.mjs`, and `five-client-controller.mjs`; add `demo_ref` grouping (controller-local only), `Source` / `Category` filters, `Auto-scroll` pause/resume toggle, explicit `Dropped: N` display, and independent origin/spend/issuer aggregate cards in `index.html`/`control.js`. Verify `ACC-12` logging/privacy checks.
- **Step 6 (Release Acceptance & Presenter Instructions):** Build isolated release `demo-flow/release` + build manifest, run full headless Chrome (`R` 15-role and `S` 14-role) live verification against `ACC-01..ACC-12`, complete before/after `1440x900` visual & interactive checks, update [FINALS_CURRENT_DEMO.md](FINALS_CURRENT_DEMO.md) and presenter guides, and leave Krish's manual laptop review explicitly marked required.
