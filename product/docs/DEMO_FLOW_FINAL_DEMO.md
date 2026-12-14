# TokenForge Demo-Flow Presenter Guide

> Current combined IP/finals click sequence and offline commands: [FINALS_LIVE_DEMO.md](FINALS_LIVE_DEMO.md). This guide retains the earlier step-by-step acceptance context.

This guide is the canonical click-by-click runbook for the five-client holder-bound TokenForge demo (`A`–`E` -> shared proxy -> TLS -> Rust Gateways `A`/`B` -> protected origin + separate Rust issuer + storage).

Current log and recovery controls: [Demo controls](DEMO_CONTROLS.md).

Current wallet policy: [Individual vouchers and selective issuance](INDIVIDUAL_VOUCHERS.md). Each voucher authorizes one token. Set **Tokens wanted** before issuance (default 1). Historical batch-era receipts retain their original scope.

## 1. Prerequisites & Startup

- **Working directory:** `D:\aior3\A3-PS024-TC119` (Windows PowerShell).
- **Required environment:** Node `24.22.1`, Docker Desktop Linux engine (`desktop-linux` context), cached runtime/TLS/Node/Redis images, and free loopback port `8787`. Ordinary startup uses cached local images and isolated Docker networks; no external service calls are required once prerequisites are cached.
- **One-time release build (only if binaries are missing or executable source changed):**
  ```powershell
  cd D:\aior3\A3-PS024-TC119
  node product/scripts/build-demo-flow.mjs
  ```
- **Primary checkout launch (Redis issuer store, 15 roles — default):**
  ```powershell
  cd D:\aior3\A3-PS024-TC119
  node product/scripts/serve-five-clients.mjs
  ```
- **Explicit SQLite alternative (14 roles):**
  ```powershell
  node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
  ```
- **Open the UI:** Copy the private `http://127.0.0.1:8787/#<token>` link printed to the terminal into Chrome. Keep the `#<token>` fragment private; the UI exchanges it for an `HttpOnly` loopback session cookie and strips the hash.
- **Healthy idle state:** Top badge shows `IDLE`, `Start lab services` is enabled, and the timeline shows `Showing 0 / 0 · Dropped: 0`.
- **Clean shutdown:** Click **`Stop services`** in the UI (wait for `STOPPED`), then press **`Ctrl+C`** in PowerShell to close the controller and remove `product/.runtime/five-control.lock`. (If you need a fresh run after `STOPPED`, exit the controller with `Ctrl+C` and re-run `node product/scripts/serve-five-clients.mjs`.)

## 2. Core Demo Sequence (Target ~3–4 Minutes Rehearsal Pace)

> **Timing note:** Quota period is `60s` (`5` tokens per principal), voucher deadline is `45s`, token validity is `600s` (10 minutes), and generation horizon is `86400s`. To avoid mid-narration quota rollover during Step 2, check the `Quota period` countdown badge before starting Client A, or keep `1. Get vouchers` -> `2. Get tokens` within `45s`.

1. **Start services:**
   - **Click:** **`Start lab services`**.
   - **Observe:** Top badge moves `STARTING` -> `RUNNING`. `Service status` shows all 7 rows (`Gateway A`, `Gateway B`, `Issuer`, `Protected resource`, `Shared replay Redis`, `Separate issuer Redis`, `Lifecycle coordinator`) as `Process running`, and `Common proxy exit` reads `Same for A–E`.
   - **Say:** *"Five independent client containers exit through one shared proxy into two separate Rust gateways, a separate Rust issuer, and a protected resource."*
   - **Proves:** Shared network exit + live authority without exposing private sockets to clients.

2. **Voucher authorization (`0` tokens, `0` spends):**
   - **Select:** `Client A` -> **Click:** **`1. Get vouchers`**.
   - **Observe:** Client A card shows `Vouchers: 5 available`, wallet tokens stay `0`, and `Redis spends` / `Origin arrivals` stay `0`.
   - **Say:** *"Step 1 authorizes an unbound voucher for Client A’s quota allowance without minting tokens or touching the gateways yet."*
   - **Proves:** Admission authorization is separate from gateway token binding.

3. **Token binding & issuance (`0` extra quota):**
   - **Click:** **`2. Get tokens`**.
   - **Observe:** With Tokens wanted = 1, Client A has 1 token and 4 available vouchers; Redis spends remains 0.
   - **Say:** *"One voucher authorizes one token. I choose how many to exchange, and each token has its own holder key."*
   - **Proves:** Blinded holder-bound issuance against the same allowance.

4. **Protected resource delivery (`+1` spend / arrival / delivery):**
   - **Set:** `Requests to send` = `1` -> **Click:** **`3. Access resource`**.
   - **Observe:** `Protected resource` panel displays `"TokenForge protected research brief"`; `Origin arrivals`, `Resources handled`, and `Redis spends` each increment by `+1`; Client A wallet drops to `0`; four vouchers remain available until their deadline.
   - **Say:** *"Redeeming one token proves holder ownership with a fresh gateway nonce and delivers the protected brief."*
   - **Proves:** End-to-end unlinkable holder-bound redemption.

5. **Exhaustion refusal vs independent client:**
   - **Click:** **`1. Get vouchers`** on `Client A` -> **Observe:** Notice `ALLOWANCE_REFUSED` (existing vouchers and tokens stay intact).
   - **Select:** `Client D` -> **Click:** **`1. Get vouchers`** -> **`2. Get tokens`** -> **Observe:** Client D receives five vouchers and exchanges the selected number for tokens independently.
   - **Say:** *"Client A’s quota is already exhausted for this period, while Client D independently receives its own five-token allowance."*
   - **Proves:** Per-principal quota isolation behind the shared proxy.

6. **Holder-bound theft protection (Client D attempts, Client E owns):**
   - **Click:** **`Run holder protection`** (runs on `Client E`).
   - **Observe:** `PASS · Thief refused -> Owner accepted` (`Unrelated key: REFUSED_WITHOUT_SPEND` with `+0` arrivals/spends; `Owner: DELIVERED` with `+1/+1`).
   - **Say:** *"An attacker with a copied token but the wrong private key is refused without spending the token; the real owner still succeeds."*
   - **Proves:** Possession of token bytes alone cannot redeem without the bound P-256 private key.

7. **Same-token concurrent double-spend race:**
   - **Select:** `Client B` -> **`1. Get vouchers`** -> **`2. Get tokens`** -> **Click:** **`Race same token (GW A & B)`**.
   - **Observe:** One gateway box shows `HTTP 200 · RESOURCE_DELIVERED`, the other shows `HTTP 403 · ALREADY_SPENT`, and `Deltas: spends +1 · arrivals +1 · handled +1`.
   - **Say:** *"Racing the exact same token concurrently against Gateway A and Gateway B succeeds once and refuses the duplicate in shared replay Redis."*
   - **Proves:** Atomic single-claim replay protection across both gateways.

## 3. Optional Extended Sequence (Crash Recovery & Timeline Filters)

1. **Expand `Process crash & recovery`:**
   - **Click:** **`Kill & restart issuer`** -> **Observe:** Issuer container is replaced and reattaches (`REATTACHED`) with preserved store/core authority.
   - **Select:** `Client C` -> **Click:** **`1. Get vouchers`** (creates an unbound `G1` voucher for the `410` check).
   - **Click:** **`Lose replay Redis`** -> **Observe:** Phase becomes `REPLAY_LOST` (`online fence incomplete — guard lost`); old-generation tokens are refused.
   - **Click:** **`Recover generation`** -> **Observe:** Phase returns to `RUNNING`, `Recovery: SYNCHRONIZED · generations 2`, and `Service status` is healthy.
   - **Click:** **`Test retired credentials`** (on `Client C`) -> **Observe:** `Retired check (C): PASS · old voucher HTTP 410 GENERATION_RETIRED · deltas 0/0/0`.
   - **Say:** *"Issuer restart preserves quota accounting, replay-Redis loss closes the old generation safely, coordinated recovery stages a successor with the same schedule and allocations, and old-generation vouchers are rejected with HTTP 410 GENERATION_RETIRED."*
2. **Timeline filters & evidence:**
   - Use **`Source`** (`Services (all)` / `Client A..E`) and **`Category`** (`Acquisition`, `Access`, `Holder/race`, `Recovery`, `Refusals`, `Failures`) above `#events`.
   - Native service events (`Gateway A/B`, `Issuer`, `Protected resource`) show `svc <time>` without client attribution; controller/client rows show local `op-NNN` references and monotonic `elapsed_ms`.
   - Click **`Show recorded topology evidence`** or **`Show verified component evidence`** for recorded proofs, and see [DEMO_FLOW_EVIDENCE_INDEX.md](DEMO_FLOW_EVIDENCE_INDEX.md) for all verified JSON receipts.

## 4. Troubleshooting

- **`Start lab services` stays idle or fails:** Check `notice` for `Startup failed at <stage>`. Confirm Docker Desktop (`desktop-linux`) is running and cached images exist; never run `docker system prune` blindly.
- **`Prepared checkout release binaries are missing or out of date`:** Run `node product/scripts/build-demo-flow.mjs`.
- **Port `8787` or `five-control.lock` conflict:** Inspect `product/.runtime/five-control.lock` and check whether the printed PID is still running before stopping it or removing a dead-PID lock. Never delete an active owner lock.
- **SSE shows `Live updates reconnecting…`:** Wait 1s for automatic `EventSource` reconnect; it reconciles missed events without issuing any control action.

## 5. Completed vs Manual / Deferred Items

- **Technically verified:** Steps 1–6 (`step2`–`step6` clean-source receipts, `tf-demo-flow-step6-1`).
- **Pending manual / deferred by user:** Human visual sign-off (`human_visual_approval: false`), timed human rehearsal, fallback video recording. The new presentation, offline packaging and repository integration are tracked in [FINAL_DELIVERY.md](FINAL_DELIVERY.md).
