# TokenForge Step 2: Voucher-First Acquisition & Mixed-Mode Accounting

This document covers the **Step 2 of 6** implementation (`14 December 2026`, `krish/finals-holder-rust`) of the three-stage holder journey (**`1. Get voucher -> 2. Get tokens -> 3. Access resource`**) on top of [DEMO_FLOW_DESIGN.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEMO_FLOW_DESIGN.md) and [demo-flow-1.json](../contracts/demo-flow-1.json) (`TF-DEMO-FLOW-1.1.0`).

> **Scope status:** Step 2 (voucher-first acquisition, mixed legacy/new accounting, error/`retry:none` preservation, `R` and `S` parity, Step 2 UI) is implemented and verified. Steps 3–6 (same-token cross-gateway double-spend race, issuer restart / replay-Redis-loss recovery UI controls, unified timeline filters/autoscroll, and final media/rehearsal) remain pending.

---

## 1. Isolated Build & Launch Commands (Old vs. New Checkout Flow)

The new checkout build writes `--release` binaries into **`product/rust/target/demo-flow/release`** stamped by `product/.runtime/demo-flow-build.json`, leaving **`product/rust/target/step5-storage/release`** (`product/.runtime/issuer-redis-step5-build.json`), **`product/rust/target/debug/`**, and immutable T06 offline kits completely untouched.

### Step 2+ Voucher-First Checkout Launch

1. **Build / verify the isolated `--release` binaries once:**
   ```powershell
   node product/scripts/build-demo-flow.mjs --allow-dirty
   ```
   *(Omit `--allow-dirty` when executable/config files are committed cleanly; pre-existing user edits in `FINALS_TOPOLOGY_RUNBOOK.md` and `FIVE_CLIENT_CONTROL.md` are explicitly excluded from executable dirtiness checks.)*
2. **Start the primary 15-role presenter (`Profile R`, separate `issuer-redis`, default):**
   ```powershell
   node product/scripts/serve-five-clients.mjs
   ```
   - Explicit 14-role SQLite WAL/FULL alternative (`Profile S`, identical release binaries):
     ```powershell
     node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
     ```
   - `serve-five-clients.mjs` verifies `product/.runtime/demo-flow-build.json` contract digests (`holder-v2.json`, `holder-v2.schema.json`, `demo-flow-1.json`) and binary SHA-256s before launch and refuses startup rather than mixing mismatched SDK/UI with old binaries.
   - Clean stop: click **Stop services** (wait for `STOPPED`), then `Ctrl+C` in the terminal.

### Preserved Historical Release Artifacts

- `product/rust/target/step5-storage/release` + `product/.runtime/issuer-redis-step5-build.json` (`b908846` Step 6 acceptance) remain preserved untouched on disk.
- Immutable T06 offline release bundles remain `sqlite`-only (`14` roles) and refuse `--issuer-storage redis` and `--binaries-dir`.

---

## 2. Implemented Three-Stage Flow & State Machine

1. **`1. Get voucher`** (`POST /app/admit-voucher` -> private `POST /v2/private/register-voucher`):
   - Generates client 32-byte CSPRNG `voucher_b64url` and `registration_id` in SDK memory; sends `VoucherDescriptor` containing only `voucher_commitment = H(voucher)`.
   - **Zero** `/v2/holder/prepare` calls, **zero** P-256 keys, **zero** blinding/RSA signing, **zero** tokens.
   - Charges `(service_id, current_epoch_id, admission_principal)` once (`5` tokens per `60s` epoch) and returns `VoucherAck` with `30s` deadline (`expires_ms = min(now + 30000, window_end_ms)`).
2. **`2. Get tokens`** (`5 x POST /v2/holder/prepare` -> `POST /v2/holder/bind-issue`):
   - Generates `5` fresh nonextractable P-256 keys, fetches gateway challenges/`TokenContext` (`120s` TTL), blinds `5` requests, and submits `BindIssueRequest`.
   - Atomically transitions the `voucher_unbound` grant `REGISTERED -> RESERVED` with **zero extra quota charge**, drops SQLite/Lua locks for `5` RSA blind signs, commits `BindIssueResponse`, and appends verified tokens FIFO by `expires_ms`.
   - **Real server expiry test:** Client retains `1` bounded expired voucher (`state: EXPIRED`); clicking **`2. Test expired voucher (410)`** sends a real `BindIssueRequest` to `/v2/holder/bind-issue` and receives authoritative **`410 EXPIRED`** (`0` RSA signs, `0` tokens, `0` refund).
3. **`3. Access resource`** (`POST /v2/holder/nonce` -> `POST /v2/holder/redeem`):
   - Redeems the earliest-expiring valid token FIFO.
   - If the wallet is empty and an `AVAILABLE` voucher is valid (`now < expires_ms`), transparently executes `getTokens` then redeems `1` token, logging both phases distinctly.
   - If neither a valid token nor an `AVAILABLE` voucher exists, refuses locally (`NO_TOKEN` or `VOUCHER_EXPIRED`) without auto-calling `Get voucher`.

### Implemented Voucher States

`NONE` · `PENDING_ADMISSION` · `AVAILABLE` · `BOUND_PENDING` · `USED` · `EXPIRED` · `RETIRED_GENERATION` · `TERMINAL_UNCERTAIN`

---

## 3. Mixed Legacy/New Accounting & Retry Preservation

- **One shared quota budget:** Legacy `/app/admit` (`batch_bound`) and `/app/admit-voucher` (`voucher_unbound`) charge the same `(service_id, epoch_id, principal)` `allocations` record (`<= quota`).
- **Global uniqueness across modes:** `registration_id`, `grant_id`, `voucher_commitment`, and `operation_id` cannot collide across modes (`409 ISSUANCE_CONFLICT`).
- **Strict endpoint-to-mode enforcement:** `/v2/holder/issue` refuses `voucher_unbound` grants (`409`); `/v2/holder/bind-issue` refuses `batch_bound` grants (`409`).
- **Storage schema version bump:** SQLite `schema_version = 3` (separated `user_version = 4`); Redis `format_version = 4`. Stale pre-Step-2 state refuses open (`exit 78`).
- **Error & `retry` preservation:** `example-app`, `egress-client.mjs`, and `sdk.ts` decode canonical `WireError` (`{ profile, code, retry }`) and preserve `retry: "none"` on `503 DEPENDENCY_UNCERTAIN` (store fault / `pending_mutation` / clock rollback -> `TERMINAL_UNCERTAIN`) while retaining `retry: "same-issuance"` only for transport drops, `503 ISSUANCE_BUSY`, and `202 ISSUANCE_PENDING`.
- **Transport uncertainty vs. invalid completed responses:** `sdk.ts` (`request`, `decodeResponse`, `getVoucher`, `getTokens`, `acquire`, `readResource`) and `egress-client.mjs` (`postAdmit`) restrict `TRANSPORT_UNCERTAIN` (`retry: "same-issuance"`) to `fetch`/stream transport failures. Any completed HTTP response whose JSON, canonical encoding, schema, `VoucherAck`, `PrepareResponse`, `BindIssueResponse`, `IssueResponse`, `Nonce`, or `Error` payload fails validation produces `INVALID_RESPONSE` (`retry: "none"`) and marks the affected operation terminal (`TERMINAL_UNCERTAIN`) so retries in the same epoch cannot replace it or obtain extra allowance.
- **Partial voucher retention:** `sdk.ts` retains all accepted live vouchers up to `maxRetainedVouchers = policy.quota * (Math.ceil(voucher_ttl_ms / quota_period_ms) + 1)` in rolling mode (`policy.quota` otherwise) and rejects pre-admission overflow with `VOUCHER_CAPACITY_REACHED` (`retry: "none"`) before invoking `admitVoucher`, never silently evicting a live or uncertain voucher. Used and expired vouchers are pruned (`1` bounded expired voucher retained for the `410 EXPIRED` demonstration).

---

## 4. Verified Source Map & Acceptance Scope

- **Contracts & codegen:** [holder-v2.json](../contracts/holder-v2.json), [holder-v2.schema.json](../contracts/holder-v2.schema.json), [generate-contract-schema.py](../scripts/generate-contract-schema.py), [demo-flow-1.json](../contracts/demo-flow-1.json)
- **Rust protocol / issuer / app:** [validation.rs](../rust/protocol/src/validation.rs), [demo_events.rs](../rust/protocol/src/demo_events.rs), [schema.sql](../rust/issuer/src/schema.sql), [storage.rs](../rust/issuer/src/storage.rs), [ledger.rs](../rust/issuer/src/ledger.rs), [redis_store.rs](../rust/issuer/src/redis_store.rs), [signer.rs](../rust/issuer/src/signer.rs), [issuer/src/server.rs](../rust/issuer/src/server.rs), [example-app/src/server.rs](../rust/example-app/src/server.rs), [register_voucher.lua](../rust/issuer/src/lua/register_voucher.lua), [bind_reserve.lua](../rust/issuer/src/lua/bind_reserve.lua)
- **SDK, runtime & UI:** [sdk.ts](../web/src/sdk.ts), [protocol.ts](../web/src/protocol.ts), [egress-client.mjs](../scripts/egress-client.mjs), [five-client-controller.mjs](../scripts/five-client-controller.mjs), [build-demo-flow.mjs](../scripts/build-demo-flow.mjs), [serve-five-clients.mjs](../scripts/serve-five-clients.mjs), [index.html](../control/index.html), [control.css](../control/control.css), [control.js](../control/control.js)
- **Acceptance & verifier:** [check-demo-flow-step2.mjs](../scripts/check-demo-flow-step2.mjs), [verify-demo-flow-step2.mjs](../scripts/verify-demo-flow-step2.mjs), [check-demo-flow-step2-unit.mjs](../scripts/check-demo-flow-step2-unit.mjs), [check-demo-flow-step2-sdk.mjs](../scripts/check-demo-flow-step2-sdk.mjs)

### Scope, Receipt Semantics & Step 4 Carry-Forward

- An `AVAILABLE` pre-bind voucher is **bearer admission authorization** until first `BindIssueRequest`; holder-bound P-256 protection applies to issued tokens after Step 2, not against theft of raw `voucher_b64url` prior to binding.
- Headless Chrome UI inspection (`1440x900`) checks automated interactions and before/after screenshots; Krish's manual visual approval remains required (`human_visual_approval: false`).
- **Historical `step2-demo-flow-receipt.json` (`tf-demo-flow-step2-1`) correction:** In that immutable historical receipt, `response_loss_idempotent_voucher` and `response_loss_idempotent_bind` only observed repeated identical requests (exact retry), not suppression of a committed server response; `redis_bind_partial_mutation_refused` only observed manual `pending_mutation` hash injection + admission refusal (marker detection), not mid-Lua crash or rollback. The follow-up receipt [step2-demo-flow-followup-receipt.json](step2-demo-flow-followup-receipt.json) (`tf-demo-flow-step2-2`) adds real committed-response-loss fixtures on both Redis and SQLite (`committed_response_loss_recovery`) and explicitly marks `redis_pending_mutation_marker_refused` as `marker_detection_only: true`.
- **Follow-up receipt (`tf-demo-flow-step2-2`) observation scope:** In `step2-demo-flow-followup-receipt.json`, `no_second_signing: true` reflects identical RSA-PSS `BindIssueResponse` bytes (cached-result reuse) rather than a live issuer signing-counter observation (`signCalls === 1` was measured only in the separate mocked SDK fixture `check-demo-flow-step2-sdk.mjs`), and `alloc_unchanged: true` reflects a refused extra `403 ADMISSION_DENIED` admission (no renewed allowance / no over-issuance) rather than a direct storage allocation-counter delta. Future collector runs (`tf-demo-flow-step2-3`) record `no_over_issuance_extra_admit_refused: true` and `signing_count_measured: false` directly.
- **Carry-forward for Step 4 (`410 GENERATION_RETIRED`):** Old-generation voucher requests currently fail `generation_id` equality in protocol validation before reaching the issuer ledger's retired classification (failing closed today). Step 4 must implement and test `410 GENERATION_RETIRED` during explicit generation recovery.
