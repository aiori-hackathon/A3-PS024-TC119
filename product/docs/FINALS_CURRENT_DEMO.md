# TokenForge Current Checkout — Six-Minute Finals Presenter Guide

This guide covers the **current repository checkout** using the primary **15-role Redis issuer (`Profile R`)** deployment (`14 December 2026`, `krish/finals-holder-rust`). For immutable historical T06 fixed-window offline kits (SQLite-only, `14` roles), see [FINALS_TOPOLOGY_RUNBOOK.md](FINALS_TOPOLOGY_RUNBOOK.md).

---

## 1. One Preparation Command & One Presenter Start Command

**Prerequisites:** Docker Desktop (Linux engine, `--context desktop-linux` on Windows), Node `>=24 <25`, existing cached Rust 1.89 toolchain image + Cargo volume + pinned service images (`node`, `tokenforge-product`, `tokenforge-product-tls`, `redis@sha256:7f7d30b...`), Chromium/Chrome/Edge, and no stale controller lock at `product/.runtime/five-control.lock`. Startup performs **zero compilation and zero downloads**.

1. **Prepare/verify the isolated checkout `--release` build once before going on stage:**
   ```powershell
   node product/scripts/build-issuer-redis-step5.mjs
   ```
   Produces offline locked `--release` binaries (no `fault-injection`, no `storage-measurement`) under `product/rust/target/step5-storage/release` and stamps `product/.runtime/issuer-redis-step5-build.json`, leaving `product/rust/target/debug/` untouched.

2. **Start the primary 15-role presenter (Profile R — separate `issuer-redis`, default):**
   ```powershell
   node product/scripts/serve-five-clients.mjs
   ```
   - Open the private loopback URL (`http://127.0.0.1:8787/#...`) printed in the terminal (the auth fragment disappears automatically). Do not publish or screen-share that raw terminal URL.
   - Explicit SQLite alternative (`14` roles, WAL/FULL, using the exact same release binaries):
     ```powershell
     node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
     ```
   - Clean teardown at end of demo: click **Stop services** in the UI (wait for `STOPPED`), then press `Ctrl+C` in the terminal (confirms `fence` and removal of all owned containers/volumes/networks; inspect leftovers with `docker --context desktop-linux ps -a --filter label=tokenforge.owner`).

3. **Before the stage timer starts:** Click **Start lab services** once, wait for `RUNNING`, check `#backend-mode` shows `separate memory-only Redis (15 roles · terminal closure on store loss · one active issuer)`, and check there are at least ~25s remaining on the 60s rolling window timer (wait cleanly if < 15s remain before clicking Client A).

---

## 2. Six-Minute Live Click Sequence (15-Role Primary Demo)

| Target Time | Live Click / Screen | Exact Talking Points & Technical Boundaries |
| --- | --- | --- |
| **0:00 – 0:45** | Show UI header, **Service status**, and optionally `docker compose` / container list | Five isolated SDK client containers (`A–E`) share one CONNECT proxy to TLS 1.3 ingress and two Rust gateways (`A`/`B`), separate from the Rust issuer, dedicated **Separate issuer Redis** (`15th` container over `0600` UDS), **Shared replay Redis** (for gateways only), protected resource, and lifecycle coordinator. Independent clocks: `60s` quota, `30s` voucher, `120s` token, `1h` generation horizon. |
| **0:45 – 1:40** | Client **A** → **Get allowance**. Select **A**, set Requests = **`6`**, click **Access resource**. | Client A receives `5` P-256 holder-bound Privacy Pass Type 2 tokens and successfully fetches `"TokenForge protected research brief"` `5` times (**Protected resource** panel updates live). Attempt #6 stops locally with `NO_TOKEN` (`0` extra network redemption sent). Independent observations show `5 / 5 / 5` (`origin_arrivals / origin_served / spends`) and `Same for A–E` proxy exit. |
| **1:40 – 2:30** | Click **A → Get allowance** again → `ALLOWANCE_REFUSED`. Click **Use A's alias with fresh wallet**, then **A → Get allowance** → `ALLOWANCE_REFUSED`. | Proves remote allocation is keyed to the admitted principal (`403` refusal), not IP or holder public key: rotating keys or alias logins still cannot exceed `5` tokens in the quota period. |
| **2:30 – 3:15** | Client **B** → **Get allowance**, select **B**, Requests = **`1`**, click **Access resource**. | Client B acquires and redeems cleanly behind the exact same proxy IP (`6 / 6 / 6`). Shared egress IP does not block independent users — explicitly note this proves per-account backend accounting, **not** unique-human Sybil verification. |
| **3:15 – 4:10** | Click **Run holder protection** (Client E). | Runs a controlled unrelated-key simulation on `E`: unrelated P-256 signature fails before replay spend (`6 -> 6` arrivals/spends unchanged), then `E`'s legitimate key succeeds (`6 -> 7`). Scope carefully: stolen token bytes alone cannot replay without `E`'s non-extractable private key; a full device/private-key compromise is not prevented. |
| **4:10 – 4:50** | Optional **rollover / overlap observation** (only if the `60s` clock rolls naturally) **OR** click **Show recorded topology evidence** / **Show verified component evidence**. | Do **not** stall waiting a full minute if time is tight, and never reset containers mid-talk to fake a quota reset. Show saved receipts truthfully as separate verified `Step 4` (`16/16` RED matrix) and `Step 5` (`PASS`, `target_met: false`) evidence, alongside SQLite vs Redis recovery contracts. |
| **4:50 – 5:30** | Click **Stop services** → wait for `STOPPED` (or after Q&A). | Coordinator drains in-flight work, fences the generation, and removes all `15` owned containers, volumes, and networks (`cleanup` confirmed). Termination ends this synthetic run (no fake quota reset presented as recovery). |

---

## 3. Concise Judge Q&A Reference

- **Why pick separate issuer Redis when the Step 5 full speed gate (`target_met: false`) missed?**
  We chose `Profile R` as an architectural decision for shared issuer-state groundwork and observed latency/contention gains on non-RSA & `c=5` workloads (`register_c1`: `5.198 -> 1.367 ms` p50, `3.33x`; `cached_retry_b5_c1`: `3.23x`; `c=5` `503 BUSY` cut `102 -> 2`, `131 -> 17`, `75 -> 11`), while openly keeping `target_met: false` on record because `issue_b5_c1` client-paced wall throughput rose `+12.70%` vs `>= 20%` and the two small end-to-end SDK slices (`352 ms` S vs `487 ms` R) showed no end-to-end Redis speedup. SQLite WAL/FULL (`--issuer-storage sqlite`) remains a supported explicit option.
- **Which Redis does what?**
  They are completely isolated containers and Unix sockets: `issuer-redis` stores issuer allocations, grants, and exact batch responses (`32 MiB noeviction`), while `redis` stores gateway single-use token replay markers (`spent` / `guard`). Neither accesses the other.
- **What happens on `issuer` crash vs `issuer-redis` loss vs gateway/replay loss?**
  On `issuer`-only `SIGKILL` (`RED-06`), coordinator and gateways keep serving existing tokens (`200 OK`), and a restarted issuer reattaches safely if `pending_mutation` is clear and Redis stays continuous. On `issuer-redis` loss/corruption/OOM (`RED-07..RED-09`), issuance latches terminally closed (`history-lost` / `retired-history-lost`) without resetting quotas while already-issued valid tokens continue until expiry. On `coordinator`, `replay-redis`, or gateway `continuity` loss (`RED-12`), the entire generation closes.
- **Why only ONE active issuer today, and what bounds apply?**
  Keeping `Semaphore(1)` and `Mutex<Issuer>` equal isolated storage behavior cleanly in benchmarks. Multiple active issuers separately require multi-slot coordinator enrollment, Lua per-owner fencing (`owner_boot`, `owner_fence_seq`), coordinated multi-issuer key/drain handling, and routing (`future_gates_out_of_initial_scope`). Current bounds remain `MAX_GRANTS = 10,000`, `MAX_GENERATIONS = 256`, and `32 MiB noeviction` headroom on `issuer-redis`.
- **How would future persistent/replicated Redis (`Profile D`) differ?**
  Redis `WAIT` alone does not guarantee failover safety or zero acknowledged-write loss, and an already-running promoted replica can retain its existing `run_id`. `Profile D` requires explicit synchronous persistence validation, replication-term fencing, and write-loss reconciliation before claiming disk durability parity.
- **Is this Cloudflare's internal Privacy Pass architecture or a new RFC token type?**
  No. Wire messages reuse standard Blind RSA (`0x0002`, RFC 9576/9578) with an application-level `TF-HOLDER-2.0.0` P-256 holder-proof envelope validated at the gateway; it does not modify RFC 9578 cryptographic types or claim Cloudflare internals or novelty patents.

---

## 4. Appendix: Optional Crash / Store-Loss Checks (Offline Dev Only — Never Run Live on Stage)

Never add fault buttons to the UI or run manual container `docker kill` improvisation on stage. If judges ask for crash/history-loss mechanics, cite verified Step 4 results ([ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md), `step4-issuer-redis-correctness-receipt.json`) or reproduce offline in the isolated dev fixture (`product/scripts/check-issuer-redis-step4.mjs`, which builds `fault-injection` into a separate dev target directory only).
