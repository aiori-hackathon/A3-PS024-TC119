# Issuer shared Redis backend — Step 2 implementation guide

**Status:** Step 2 Rust backend complete (`13 December 2026`, `TF-ISSUER-REDIS-STORE-1.1.0`);
**Step 3 opt-in 15-container coordinator/Compose/controller integration** is now complete in
[ISSUER_REDIS_DEPLOYMENT.md](ISSUER_REDIS_DEPLOYMENT.md), and **Step 4 correctness &
recovery verification (`RED-01..RED-16`, `16/16 PASS`)** is complete in
[ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md).
**SQLite WAL/FULL (`14` containers) remains the default deployment**; matched
`--release` benchmarks (Step 5) remain unstarted.

Design and policy baseline: [ISSUER_REDIS_DESIGN.md](ISSUER_REDIS_DESIGN.md) ·
Contract: [issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json).

---

## 1. File map and backend boundary

All Redis state transitions live inside `tokenforge-issuer` behind a closed enum
(`LedgerBackend::{Sqlite(Box<SqliteLedger>), Redis(Box<RedisLedger>)}`), keeping
protocol parsing/digests (`tokenforge-protocol`), deterministic blind RSA
(`Signer`), HTTP/1 framing and 1-worker serialization (`server.rs`), and holder
wire messages (`TF-HOLDER-2.0.0`) completely common.

| File | Role |
| --- | --- |
| `product/rust/issuer/Cargo.toml` | Moves existing locked `redis = "=1.8.4"` (`default-features = false`) from dev-dependencies to normal dependencies |
| `product/rust/issuer/src/ledger.rs` | Closed `LedgerBackend` dispatch, `StorageConfig::{Sqlite, Redis { socket }}`, `StorageBackendKind`, `BackendDetails`, `StorageStatus`, `IssuerStoreExpectation`, `IssuerStoreObservation`, `Ledger::offline_retire_faulted` |
| `product/rust/issuer/src/redis_store.rs` | `RedisLedger` (single persistent `Mutex<Connection>` + interior `Mutex<FaultState>` read/write terminal latch), `RedisAnchor`, bounded Unix-socket `connect_unix` (`250ms` timeout, max `4` in-flight connector threads, `0600` socket / non-symlink non-world-writable parent), `inspect_redis` (`appendonly=no`, `save=""`, `maxmemory-policy=noeviction`, `maxmemory>0`, `port=0`, non-empty `unixsocket`, `unixsocketperm=0600`, `role:master`), all 23 contract operations, `coordinator_issuer_store_check` |
| `product/rust/issuer/src/lua/*.lua` | Fixed standalone `EVAL` (`numkeys=0`, keys derived from `ARGV` under single-instance `tf:issuer:v1:{service_id}:*`) Lua scripts concatenated with `preamble.lua`: `create`, `open_check`, `reconcile_grants`, `lifecycle`, `register`, `reserve`, `complete`, `allocation`, `continuity_check` |
| `product/rust/issuer/src/lifecycle.rs` & `separated.rs` | Shared `Ledger` delegation for SQLite and Redis lifecycle/format-3 bindings |
| `product/rust/issuer/src/storage.rs` | Shared `0700`/`0600` regular-file checks and atomic `sync_write_atomic` (`0600` + `.tmp` + `fsync` + `rename` + dir `fsync`) |
| `product/rust/issuer/src/signer.rs` & `main.rs` | `Issuer::open_with_backend`, `Issuer::open_separated_with_backend`, and explicit CLI flags `[--storage-backend sqlite|redis --redis-socket ABS_PATH]` (default `sqlite`) |
| `product/rust/issuer/src/checkpoints.rs` | Test-only (`fault-injection` feature) `BeforeAnchorWrite`, `BeforeRedisPhase3Commit`, `BeforeRedisReservationDispatch`, `AfterRedisReservationReplyUnobserved`, `BeforeRedisResponseDispatch`, `ReservationCommitted`, and `ResponseCommitted` hooks |
| `product/rust/issuer/tests/redis_store.rs` & `product/scripts/check-issuer-redis.mjs` | Path/isolation unit tests and isolated Docker `redis@sha256:7f7d30b...` component acceptance harness |

### Private API and CLI selection

- **SQLite callers unchanged:** `Ledger::create`, `Ledger::open`,
  `Ledger::open_separated`, `Issuer::open`, `Issuer::open_managed`, and
  `Issuer::open_separated` continue to use SQLite exclusively.
- **Explicit backend API:** `Ledger::create_with_backend`,
  `Ledger::open_with_backend`, `Ledger::offline_retire_faulted`,
  `Issuer::open_with_backend`, `Issuer::open_separated_with_backend`,
  `Ledger::backend_kind`, `Ledger::store_lineage`, `Ledger::write_seq`,
  `CoordinatorIssuerStoreObserver` (`open_staged`, `activate_and_pin`,
  `check_active`, plus deterministic `*_with_clock` test helpers), and
  `coordinator_issuer_store_check(socket, &IssuerStoreExpectation)` (alongside
  `coordinator_issuer_store_check_with_clock`).
  *Step 3 follow-up observation refinement:* `IssuerStoreExpectation` omits pre-sampled
  `host_wall_ms`, `IssuerStoreObservation` adds `last_now_ms`, and continuity probes
  compare a fresh post-response trusted clock (`wall_after`) under a `1500ms` op
  deadline against stored `last_now_ms` and `window_end_ms` without skew allowance.
- **`StorageStatus` update:** Replaced SQLite-only struct fields on `StorageStatus`
  with `backend: StorageBackendKind` and `details: BackendDetails::{Sqlite { .. }, Redis { .. }}`
  so Redis never claims SQLite version, WAL, or synchronous mode. Updated the
  SQLite assertions in `product/rust/issuer/tests/ledger.rs`.
- **CLI flags (`tokenforge-issuer`):** `init` and `serve-local` default to
  `sqlite` and accept optional `--storage-backend redis --redis-socket ABS_PATH`.
  Bare or invalid backend arguments fail with exit code `78`.

---

## 2. State, four-phase Lua scripts, checkpoints, and bounds

- **Standalone scripting scope (`numkeys = 0`):** All keys reside under
  `tf:issuer:v1:{service_id}:*` in a single standalone dedicated Redis server
  (`--port 0 --databases 1`, no Redis Cluster support). Scripts pass `numkeys = 0`
  and derive dynamic keys from `ARGV` because multi-key open/reconciliation paths
  scan sets/indexes up to `MAX_GRANTS = 10,000` that cannot be enumerated upfront.
  Lua helpers (`preamble.lua`) preserve Lua 5.1-safe decimal formatting up to
  `9007199254740991` after validating key `TYPE`s.
- **Crossed-boundary registration idempotency (`register.lua`):** `register`
  checks exact `idx:reg` idempotency, binding conflict, and original voucher expiry
  *before* rejecting `d.quota_epoch_id != cur_epoch_id` inside `LUA_REGISTER`. An
  exact retry after quota rollover (before `expires_ms`) returns the original
  `GrantAck`, `grant_id`, `expires_ms`, and Epoch 1 charge without allocating in
  the new epoch; brand-new old-epoch requests are refused (`Denied`).
- **Four-phase script discipline & checkpoints:**
  1. Phase 1 validates `pending_mutation` absent, key types, `INFO server run_id`,
     `deployment_id`, `store_lineage`, `faulted == '0'`, monotonic clock/`write_seq`,
     generation state/window, conflicts, and bounded cross-record invariants. Clean
     denials and read-only idempotent hits advance `meta.last_now_ms` + `meta.write_seq`
     via a single atomic `HSET meta` when `now > last_now_ms` without creating
     `pending_mutation`; clock regressions set `faulted='1'` in the same single hash.
  2. Phase 2 writes `tf:issuer:v1:{service_id}:pending_mutation`.
  3. Phase 3 performs domain writes (`epoch`, `alloc`, `grant`, `op`, indexes).
  4. Phase 4 updates `meta.last_now_ms` / `meta.write_seq` and runs `DEL pending_mutation` last.
  - Because single-shot Redis `EVAL` cannot roll back like an open SQLite
    transaction, Redis skips SQLite's `BeforeReservationCommit` and
    `BeforeResponseCommit` rollback checkpoints and instead separates four
    observable states: `BeforeRedisReservationDispatch` (pre-EVAL, zero Redis writes),
    `BeforeRedisPhase3Commit` (script error leaving `pending_mutation`),
    `AfterRedisReservationReplyUnobserved` (Redis committed `RESERVED` + cleared
    `pending_mutation`, faulted before issuer observes reply), and
    `BeforeRedisResponseDispatch` / `ReservationCommitted` / `ResponseCommitted`.
- **Interior read/write fault latch & local anchor:** Any active-ledger Redis
  I/O, transport EOF, `run_id` mismatch, structural/decode failure, or
  `UnsafeClock` on either mutating or `&self` read-only paths (`status`,
  `allocation`, `allocation_at`, `is_managed`, `fence_complete`,
  `generation_state`, `coordinator_binding`, `check_generation_keys`,
  `write_seq`) sets `failed = true` in `Mutex<FaultState>` and best-effort
  persists `terminal_faulted = true` on `issuer-redis-anchor.json` and
  `meta.faulted = '1'` (skipping remote `HSET` on foreign `run_id` mismatch and
  preserving in-memory latch without claiming persisted anchor durability if local
  `write_anchor` fails). HTTP `server.rs` closes `Authority` on
  `Storage | Faulted | UnsafeClock`.
- **Connection & configuration bounds:** `redis = "=1.8.4"` calls blocking
  `UnixStream::connect` on `ConnectionAddr::Unix`. Live `RedisLedger` reuses one
  persistent `Mutex<Connection>` across read and write calls, and `connect_unix`
  caps concurrent connector threads (`MAX_IN_FLIGHT_CONNECTS = 4`, `250ms` timeout)
  while enforcing canonical non-symlink non-world-writable parent + `0600` socket.
  Server `inspect_redis` enforces `unixsocketperm == 0600` and non-empty
  `unixsocket`; keeping `maxmemory <= ~70%` of container `--memory` reduces (does
  not eliminate) kernel OOM risk, with process loss handled by terminal closure.
- **`Allocation.reserved` parity & cross-backend guards:** `alloc.reserved` sums
  `grant.count` across `grant.state == 'RESERVED'` (unchanged on `complete`),
  matching SQLite `Allocation.reserved` identically. Pre-lock directory checks
  forbid mixing `issuer-redis-anchor.json` and `ledger.sqlite3*` (`PolicyMismatch`).

---

## 3. Component checks and build isolation

All Step 2 Cargo builds and tests used the separate target directory
`product/rust/target/step2-redis` via `CARGO_TARGET_DIR`, leaving the normal
debug binaries in `product/rust/target/debug/` untouched (`--locked --offline`
against cached `tokenforge-product-cargo` and `tokenforge-toolchain:rust-1.89.0`).

Commands:

```powershell
# Isolated real-Redis component suite (uses pinned redis@sha256:7f7d30b... and rust-1.89.0 containers)
node product/scripts/check-issuer-redis.mjs
```

Verified behaviors in this step:

- Workspace formatting (`cargo fmt --all -- --check`), strict lint
  (`cargo clippy --workspace --all-targets --locked --offline -- -D warnings`),
  and all existing non-ignored workspace tests (`admin`, `example-app`,
  `gateway`, `issuer` SQLite `ledger`/`separated`/`service`, `operator`,
  `protocol`, `contracts`, `wycheproof`, `transport`) pass cleanly.
- Path/symlink checks and cross-backend SQLite/Redis file isolation pass cleanly.
- Against live isolated `redis-server v=7.4.12` containers:
  - `explicit_create`, duplicate-create refusal, `strict_open` reconciliation,
    `stage_initial`, `enable_separated`, `activate_separated`, `coordinator_binding`,
    read-only `coordinator_issuer_store_check`, `begin_revoke`, `finish_fence`,
    and `stage_successor` (passing `anchor_bounds` for rolling policy epochs).
  - Real `Signer` 2048-bit blind RSA issuance, idempotent `GrantAck` retry,
    byte-identical cached `IssueResponse` retry, SQLite parity for
    `Allocation.reserved` across register/reserve/complete/retry/restart, and
    `400`/`403`/`409` protocol refusal classifications.
  - Voucher `30s` expiry without quota refund, quota `60s` rollover, and
    inconsistent retained accounting detection (deleted `alloc` refused as
    `Storage` instead of rebuilding `0`).
  - Mid-Phase-3 runtime failure (`fault-injection` `WRONGTYPE` after
    `pending_mutation` write) with blocked anchor write: surviving Redis
    `pending_mutation` blocks subsequent `strict_open` even with
    `terminal_faulted=false` on disk; `offline_retire_faulted` seals retirement
    while keeping `meta.faulted='1'`.
  - Clock-regression terminal fault persistence blocking reconnect/restart,
    split anchor failure refusal during `enable_separated`, `allkeys-lru` Redis
    config refusal, and actual Redis container replacement/empty restart refusal.
  - Step 2 follow-up regressions (`10` live-Redis tests + unit socket/slot-cap tests):
    exact rolling registration retry across quota rollover vs SQLite parity,
    read-path structural & Unix-socket transport EOF terminal latching across live
    and reopened ledgers, read-path local anchor write failure in-memory latching,
    `BeforeRedisReservationDispatch` / `BeforeRedisPhase3Commit` /
    `AfterRedisReservationReplyUnobserved` / `BeforeRedisResponseDispatch`
    checkpoint state verification, `0660` socket rejection, and connector slot-cap
    refusal.

---

## 4. Scope limits and Step 3 integration points

- **Status update (`14 December 2026`):** The Step 3 15-container opt-in wiring and
  the Step 4 bounded `RED-01..RED-16` campaign are now complete (`16/16 PASS` on
  `271e9d3`; see [ISSUER_REDIS_DEPLOYMENT.md](ISSUER_REDIS_DEPLOYMENT.md) and
  [ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md));
  matched `--release` benchmarks (Step 5) remain pending, and normal demo topology
  stays at 14 SQLite containers.
- **Required Step 3 wiring:**
  1. Extend `admin/src/separated.rs` role/maintenance config to accept optional
     issuer Redis socket selection (`StorageConfig::Redis { socket }`) and map
     faulted offline retirement to `Ledger::offline_retire_faulted`.
  2. Wire `spawn_issuer_worker` in `admin/src/separated.rs` to initialize
     `observed_write_seq` and run `coordinator_issuer_store_check` periodically
     on a dedicated `/issuer-redis/redis.sock` client separate from gateway
     `Cluster::tick()` and Replay Redis, **propagating any read-only continuity
     or store fault immediately into coordinator authority closure** (do not rely
     solely on issuer-side in-memory latches if the issuer wedged or exited).
  3. Add the opt-in dedicated `issuer-redis` container (`--port 0`,
     `--unixsocketperm 600`, `--save ""`, `--appendonly no`,
     `--maxmemory-policy noeviction`, `--maxmemory` below container `--memory`)
     for the isolated Step 3–5 runtime fixtures.
