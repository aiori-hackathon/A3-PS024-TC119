# TokenForge Step 4: Issuer-Only Restart, Replay-Redis Loss & Coordinated Generation Recovery

This document covers **Step 4 of 6** (`14 December 2026`, `krish/finals-holder-rust`) of the TokenForge demo-flow upgrade on top of [DEMO_FLOW_DESIGN.md](DEMO_FLOW_DESIGN.md), [DEMO_FLOW_ACQUISITION.md](DEMO_FLOW_ACQUISITION.md), [DEMO_FLOW_STEP3.md](DEMO_FLOW_STEP3.md), and [demo-flow-1.json](../contracts/demo-flow-1.json).

> **Scope status:** Steps 1–4 (`Get voucher -> Get tokens -> Access resource`, repeatable Client E holder protection, two-gateway same-token race, issuer-only restart, replay-Redis loss, offline-locked resumable generation recovery, and retired-credential `410 GENERATION_RETIRED` classification) are implemented. Steps 5–6 (timeline filters/autoscroll, final media, and offline packaging) remain pending.

---

## 1. Isolated Build & Launch Commands

Step 4 uses `product/rust/target/demo-flow/release` (`product/.runtime/demo-flow-build.json`), leaving `product/rust/target/step5-storage/release`, `product/rust/target/debug`, and frozen `9c8a6f3` kits untouched.

1. **Build / verify isolated `--release` binaries:**
   ```powershell
   node product/scripts/build-demo-flow.mjs
   ```
2. **Start primary 15-role presenter (`Profile R`, separate `issuer-redis`, default):**
   ```powershell
   node product/scripts/serve-five-clients.mjs
   ```
   - Explicit 14-role SQLite alternative (`Profile S`):
     ```powershell
     node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
     ```
3. **Run Step 4 offline regressions & live R/S acceptance:**
   ```powershell
   node product/scripts/check-demo-flow-step4-unit.mjs
   node product/scripts/check-demo-flow-step4.mjs
   node product/scripts/verify-demo-flow-step4.mjs product/docs/step4-demo-flow-receipt.json --require-pass
   ```

---

## 2. Step 4 Operations & Guarantees

1. **`Kill & restart issuer` (`restart-issuer`, Issuer process only):**
   - Stops ONLY the owned `issuer` container while keeping `issuer-redis`/SQLite, gateways `a`/`b`, `replay` Redis, `origin`, `app`, and `coordinator` running.
   - Coordinator reports `issuer_available: false` while existing healthy gateway authority stays `ACTIVE` so already-issued valid wallet tokens can still redeem; new admissions/issuances are refused temporarily.
   - Removes ONLY stale issuer socket files (`/issuer-public/issuer.sock`, `/admission/admission.sock`, `/issuer-control/control.sock`) and restarts `issuer` with matching release binaries, mounts, and policy.
   - Coordinator reattaches `issuer` only if storage, anchor, `write_seq`, `pending_mutation`, fault latch, and authority checks pass; terminal store faults report `ISSUER_FAULTED_TERMINAL` without clearing the fault or retrying.
   - **Not HA / multi-issuer:** Single active issuer process; outage interrupts new admissions/issuances until restart completes.
2. **`Lose replay Redis` (`lose-replay-redis`, Gateway replay store only):**
   - Replaces ONLY the owned `replay` Redis container with a fresh empty instance (new container ID and `run_id`), preserving `issuer-redis`/SQLite accounting and configuration.
   - Coordinator and gateways detect the lost replay guard and close the old generation (`REPLAY_LOST`). Online fence may report `fence_complete: false` because the original guard is gone (never forged `true`).
   - Old spent/unspent tokens cannot reopen or redeem under the closed generation.
3. **`Recover generation` (`recover-generation`, Offline kernel locks & resumable successor):**
   - Verifies all old authority-serving roles (`coordinator`, `a`, `b`, `issuer`, `origin`, `app`, `tls`) are stopped while keeping `issuer-redis` running in `R`.
   - Acquires kernel `flock`s across all role directories (`retire-separated-after-stop`) and offline-retires the old generation in the intact issuer ledger (preserving epochs, grants, allocations, and faults). Refuses if any role still holds a lock, if issuer history is lost, or if remaining generation horizon is insufficient (`< 120s`).
   - Stages fresh successor policy/keys into immutable `candidates/<candidate_generation_id>/{config,issuer-key,holder}` paths and atomically persists `recovery-candidate.json` (`PREPARED` -> `STAGED` -> `ACTIVATED`) via `.tmp` + `fsync` + `rename`. Interrupted retries reconcile ledger state and reuse the exact staged candidate (`G1 -> G2 -> G3` without fixed-path collisions).
   - Removes stale sockets only, starts and activates successor services with a fresh replay guard, and adopts `G_new` across all five client actors with the same principal sessions.
4. **`Test retired credentials` (`test-retired`):**
   - Uses bounded private actor-memory test probes from `G_old` (never exported to UI/logs/receipts): old spent/unspent tokens are refused under `G_new` with `0` spends/arrivals/served; an old-generation `BindIssueRequest` receives authoritative **`410 GENERATION_RETIRED`** (`generations` / `generation:<id>` lookup validated against `retired_policy` in [ledger.rs](../rust/issuer/src/ledger.rs) and [redis_store.rs](../rust/issuer/src/redis_store.rs)), while wrong `service_id`, unknown `generation_id`, and malformed JSON receive `400 INVALID_REQUEST`.
   - Previously exhausted principal `A` remains exhausted in the same quota epoch; unused principal `D` can immediately obtain its allowance.

---

## 3. Source Map & Limitations

- **Rust issuer & admin:** [ledger.rs](../rust/issuer/src/ledger.rs), [redis_store.rs](../rust/issuer/src/redis_store.rs), [allocation.lua](../rust/issuer/src/lua/allocation.lua), [separated.rs](../rust/admin/src/separated.rs)
- **Runtime, SDK, actor, controller & UI:** [separated-runtime.mjs](../scripts/separated-runtime.mjs), [five-client-runtime.mjs](../scripts/five-client-runtime.mjs), [sdk.ts](../web/src/sdk.ts), [egress-client.mjs](../scripts/egress-client.mjs), [five-client-controller.mjs](../scripts/five-client-controller.mjs), [index.html](../control/index.html), [control.css](../control/control.css), [control.js](../control/control.js)
- **Acceptance & verifier:** [check-demo-flow-step4.mjs](../scripts/check-demo-flow-step4.mjs), [verify-demo-flow-step4.mjs](../scripts/verify-demo-flow-step4.mjs), [check-demo-flow-step4-unit.mjs](../scripts/check-demo-flow-step4-unit.mjs)
- **Limitations:** Single active issuer (not HA); issuer-store history loss (`issuer-redis` or SQLite loss) is terminal and non-recoverable; `human_visual_approval: false` (manual review pending); Steps 5–6 remain unstarted.
