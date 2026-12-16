# Issuer shared Redis deployment — Step 3 operational guide

**Status (`14 December 2026`, `TF-ISSUER-REDIS-STORE-1.1.0`):** Steps 3–6 complete. The
current repository checkout presenter (`serve-five-clients.mjs`) now uses **Profile R
(`redis`, `15` roles)** by default with prepared `--release` binaries
(`product/rust/target/step5-storage/release`), retaining explicit `--issuer-storage sqlite`
(`14` roles); immutable T06 offline kits remain SQLite-only. See
[ISSUER_STORAGE_FINAL_DECISION.md](ISSUER_STORAGE_FINAL_DECISION.md),
[FINALS_CURRENT_DEMO.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINALS_CURRENT_DEMO.md),
[ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md) (`16/16 PASS`),
[ISSUER_REDIS_BENCHMARK_RESULTS.md](ISSUER_REDIS_BENCHMARK_RESULTS.md) (`target_met: false`),
and [ISSUER_REDIS_FINAL_ACCEPTANCE.md](ISSUER_REDIS_FINAL_ACCEPTANCE.md) (`PASS` at `b908846`).

Related specifications and prior steps:

- Design & state contract: [ISSUER_REDIS_DESIGN.md](ISSUER_REDIS_DESIGN.md)
- Machine-readable contract: [issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json)
- Step 2 backend implementation: [ISSUER_REDIS_IMPLEMENTATION.md](ISSUER_REDIS_IMPLEMENTATION.md)
- Step 3 controller & five-client guide: [FIVE_CLIENT_CONTROL.md](FIVE_CLIENT_CONTROL.md)

---

## 1. 14-container default vs. 15-container opt-in topology

The default topology runs **14 long-running containers** with SQLite WAL (`synchronous = FULL`) on the issuer's private `/issuer-state` volume (`sqlite` backend).

Opting into `--issuer-storage redis` adds **one dedicated `issuer-redis` container (`15` total)** running `redis-server` (`redis@sha256:7f7d30b...`) inside the isolated deployment:

```text
Gateway A / Gateway B / Coordinator ----[/redis/redis.sock]---------> redis (Replay & guard; NEVER mounted on issuer)

app (admission) ---[/admission/admission.sock]----+
tls (ingress) -----[/issuer-public/issuer.sock]---+--> issuer (1 worker)
                                                       |--[/issuer-state/issuer-redis-anchor.json, issuer.lock]
                                                       '--[/issuer-redis/redis.sock]---> issuer-redis (volatile memory-only)
                                                                                          ^
coordinator -------[/issuer-control/control.sock]---> issuer                              |
             '-----[/issuer-state:ro/issuer-redis-anchor.json]                            |
             '-----[/issuer-redis/redis.sock] (read-only continuity poll) --------------+
```

### Hardening & isolation boundaries

- **Dedicated volatile Redis (`issuer-redis`):** Launched with `--port 0`, `--unixsocket /issuer-redis/redis.sock`, `--unixsocketperm 600`, `--save ""`, `--appendonly no`, `--maxmemory 33554432` (32 MiB inside a `64m` container limit with `no-new-privileges:true`, `--cap-drop ALL`, `--pids-limit 128`, `--networks none`), and `--maxmemory-policy noeviction`. Keeping `maxmemory` well below container `--memory` reduces kernel OOM-kill probability without guaranteeing OOM immunity.
- **Volume & mount isolation:**
  - `/issuer-redis` is mounted ONLY on `issuer-redis`, `issuer`, `coordinator`, and ephemeral offline maintenance containers (`provision`, `retire`). Gateways `a`/`b`, `app`, `origin`, `tls`, `proxy`, and `client-a`..`client-e` NEVER mount `/issuer-redis` or `/issuer-state`.
  - Replay `/redis` is NEVER mounted on `issuer` or `issuer-redis`.
  - Coordinator mounts `/issuer-state:ro` (read-only) solely to load the pinned `RedisStoreIdentity` from `/issuer-state/issuer-redis-anchor.json` (`store_lineage`, `deployment_id`, `redis_run_id`).
- **Pre-creation provisioning order:** `issuer-redis` MUST be started before separated provisioning runs so `explicit_create` can verify live `maxmemory-policy=noeviction` / `0600` Unix socket settings and pin `redis_run_id` into both Redis metadata and `issuer-redis-anchor.json`.

---

## 2. Commands: build, start, stop, inspect, and checks

### Build isolated Step 3 Rust artifacts (leaves `product/rust/target/debug/` untouched)

From a clean committed product tree with the cached `tokenforge-product-cargo` volume and `tokenforge-product-toolchain:rust-1.89.0` image:

```powershell
# Runs cargo fmt --check, clippy -- -D warnings, and offline locked build into target/step3-redis/debug
# and writes provenance manifest product/.runtime/issuer-redis-step3-build.json
node product/scripts/build-issuer-redis-step3.mjs
```

### Start the five-client presentation controller

- **Default (14 containers, SQLite):**

  ```powershell
  node product/scripts/serve-five-clients.mjs
  ```

- **Opt-in 15-container Issuer Redis mode:**

  ```powershell
  node product/scripts/serve-five-clients.mjs --issuer-storage redis
  ```

  Optional `--binaries-dir product/rust/target/<dir>/debug` overrides the binary directory (in `redis` mode without `--binaries-dir`, the launcher defaults to `product/rust/target/step3-redis/debug` and refuses packaged `packagedOffline` kits or missing binaries cleanly). Unknown flags, invalid `--issuer-storage` values, or traversal paths exit non-zero cleanly without launching Docker.

### Stop and inspect

- Clicking **Stop & Fence** in the controller (or running the runtime `fence()` / `finish()`) runs coordinator revocation (`Cluster::fence`), confirms shutdown of all runtime containers via kernel `flock`, and removes containers, volumes, and networks cleanly.
- If the controller receives `SIGINT`/`SIGTERM` or exits early, `close()` stops active workloads and removes owned Docker resources.
- Container logs are read directly from Docker per service (`docker compose -p <project> logs <service>`), without shipping application secrets.

### Component & Step 3 integration verification commands

```powershell
# Isolated Rust workspace + unit/contract tests (target/step3-redis)
# Controller state machine & HTTP/SSE/CLI flag checks (64 checks)
node product/scripts/check-five-control.mjs

# Compose translation & hardening contract checks (17 checks)
node product/scripts/check-five-compose.mjs

# Step 3 provenance & receipt verifier offline checks (18 checks)
node product/scripts/check-issuer-redis-verifier.mjs

# Isolated live-Redis component suite (Step 2 + concurrency/clock continuity regressions)
node product/scripts/check-issuer-redis.mjs

# Integrated 14-vs-15 container Step 3 acceptance suite (requires clean product tree + matching build manifest)
node product/scripts/check-issuer-redis-integration.mjs

# Verify the tracked Step 3 acceptance receipt against SHA-256 & clean-source/build invariants
node product/scripts/verify-issuer-redis-step3.mjs product/docs/step3-issuer-redis-acceptance-receipt.json --require-pass
```

---

## 3. Immutability, restart continuity, and failure/retirement semantics

1. **Deployment-scoped backend selection:** Backend choice (`sqlite` or `redis`) is selected once at deployment/controller startup via `--issuer-storage`. Cross-backend opening (`issuer-redis-anchor.json` vs `ledger.sqlite3`) is refused, silent SQLite fallback is forbidden, and `runtime_migration_implemented` remains `false`.
2. **Coordinator-pinned continuity (`CoordinatorIssuerStoreObserver`):** Before `activate_separated`, the coordinator reads pinned `store_lineage`, `deployment_id`, and `redis_run_id` from read-only `/issuer-state/issuer-redis-anchor.json` and verifies Redis `STAGED` state. After activation, `spawn_issuer_worker` polls read-only `check_active` periodically on its dedicated `/issuer-redis/redis.sock` handle—completely isolated from `Cluster::tick()` gateway/replay Redis renewals—updating in-RAM `observed_write_seq` and `observed_wall_ms`.
   To avoid false clock-regression termination when a valid concurrent issuer write advances `meta.last_now_ms` between coordinator timestamp capture and Redis execution, `LUA_CONTINUITY` returns stored `last_now_ms`, `window_start_ms`, and `window_end_ms`, and Rust compares a **fresh post-response** trusted wall clock (`wall_after`) against `store_last_now_ms` (`wall_after >= store_last_now_ms`), `wall_before`/`observed_wall_ms`, a `1500ms` operation deadline, and `window_end_ms` (without any arbitrary skew allowance; generation expiry or clock rollback occurring mid-RPC is still refused).
3. **Clean issuer process restart under continuous store:** If the `issuer` container stops/restarts while `issuer-redis`, `coordinator`, gateways `a`/`b`, and replay `redis` remain up without pending/faulted state, `issuer_available` transitions to `false` during the outage while gateways `a` and `b` stay `ACTIVE` so clients with already-issued tokens still redeem them at `origin`. On `issuer` restart, coordinator re-verifies the pinned store (`pending_mutation` absent, `faulted == '0'`, matching `run_id`/`store_lineage`, `write_seq >= observed_write_seq`) and reattaches `issuer` without resetting quota epochs.
4. **Store loss / replacement / faulted retirement:** If `issuer-redis` stops, loses state, restarts empty with a new `run_id`, or triggers a fault latch, coordinator continuity fails closed: `issuer_available` is terminally latched `false` without dropping healthy `a`/`b` redemptions for already-issued tokens, `Cluster::fence` refuses to fabricate issuer retirement against an unavailable store (`fence_complete` remains honest `false` until offline retirement), and healthy `offline_retire` refuses the broken store. After confirming all 5 role `flock` locks (`coordinator`, `issuer-control`, `a-control`, `b-control`, `origin-observer`) stopped, `tokenforge-admin retire-faulted-separated-after-stop --storage-backend redis --redis-socket /issuer-redis/redis.sock` seals `/issuer-state/issuer-redis-anchor.json` explicitly (`local-anchor-sealed-history-lost` when Redis history disappeared, or `redis-records-retired` when intact Redis accepts `offline_retire_faulted`).

---

## 4. Scope limits & Step 3 observed test outcomes

- **Honest continuity bounds:** `coordinator_issuer_store_check` samples periodically; a sub-interval memory rollback preserving `run_id` and `write_seq >= observed_write_seq` or a simultaneous VM snapshot revert of Redis RAM, Coordinator RAM, and `/issuer-state` is out of band.
- **Same-process client/UI note:** Controller UI presentation fields (`issuer_storage`, `issuer-redis` service badge, degraded issuer outage observation) were verified end-to-end across HTTP/SSE and simulated outage unit checks (`check-five-control.mjs`) plus headless Docker/CLI controller driving (`check-issuer-redis-integration.mjs`). Those HTTP/controller checks are **not** a desktop human-browser click rehearsal of the UI panel, which remains a separate Step 6 presentation check.
- **Step 3 clean-source acceptance outcome ([step3-issuer-redis-acceptance-receipt.json](step3-issuer-redis-acceptance-receipt.json), SHA-256 [step3-issuer-redis-acceptance-receipt.sha256](step3-issuer-redis-acceptance-receipt.sha256)):** `55/55` assertions `PASS` (`tf-issuer-redis-step3-2`) built from clean commit `01408424d2460ef3cf0bb163596ad56177649065` (`dirty: false`, `unchanged_at_finish: true`, `normal_binaries_unchanged: true`, verifying `product/rust/target/step3-redis/debug` mounts on the 14-container SQLite smoke lane as well as the 15-container Redis lanes, plus 0/0/0 leftover inspection across all 3 owned Docker prefixes). Earlier pre-follow-up development runs (`product/evidence/issuer-redis-step3-1a270bbecd0/report.json` under `3422e00` `dirty: true` and diagnostic failures `1a270b4ab41`, `1a270b6d800`, `1a270fc31c9`) are retained locally in `product/evidence/` as historical development records rather than clean-commit acceptance.
- **Step 4 correctness & recovery (`14 December 2026`, [ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md)):** Bounded verification of `RED-01..RED-16` (`16/16 PASS` on clean commit `271e9d34d56f9ea07fb1c8f76130fbbc2f238f38`, receipt [step4-issuer-redis-correctness-receipt.json](step4-issuer-redis-correctness-receipt.json), SHA-256 `f876ed4ebd6f06c031b1182e79dede47b17c71dc5be972dc8b0c6bcf374c1a66`) completed across component tests, process `SIGKILL`/HTTP recovery, and 15-container `SIGKILL`/continuity fixtures, reusing frozen Step 3 `0140842` for `RED-04`, lost-history `RED-07`, and empty-swap `RED-08`.
- **Next stage (`Step 5`):** Matched `--release` S-vs-R throughput/latency benchmarks and `Profile R` delta evaluation remain unstarted.
