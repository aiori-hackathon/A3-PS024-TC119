# Issuer shared Redis backend — Step 2 implementation guide

**Status:** Step 2 Rust backend and isolated Redis component checks complete
(`13 December 2026`, `TF-ISSUER-REDIS-STORE-1.1.0`). **SQLite WAL/FULL remains
the default deployment**, the 14-container demo topology is unchanged, and
integrated 15-container coordinator/Compose work remains Step 3+.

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
| `product/rust/issuer/src/redis_store.rs` | `RedisLedger`, `RedisAnchor`, bounded Unix-socket client (`250ms` connect/read/write), Redis config verification (`appendonly=no`, `save=""`, `maxmemory-policy=noeviction`, `maxmemory>0`, `port=0`, `role:master`), all 23 contract operations, `coordinator_issuer_store_check` |
| `product/rust/issuer/src/lua/*.lua` | Fixed `EVAL` Lua scripts concatenated with `preamble.lua`: `create`, `open_check`, `reconcile_grants`, `lifecycle`, `register`, `reserve`, `complete`, `allocation`, `continuity_check` |
| `product/rust/issuer/src/lifecycle.rs` & `separated.rs` | Shared `Ledger` delegation for SQLite and Redis lifecycle/format-3 bindings |
| `product/rust/issuer/src/storage.rs` | Shared `0700`/`0600` regular-file checks and atomic `sync_write_atomic` (`0600` + `.tmp` + `fsync` + `rename` + dir `fsync`) |
| `product/rust/issuer/src/signer.rs` & `main.rs` | `Issuer::open_with_backend`, `Issuer::open_separated_with_backend`, and explicit CLI flags `[--storage-backend sqlite|redis --redis-socket ABS_PATH]` (default `sqlite`) |
| `product/rust/issuer/src/checkpoints.rs` | Test-only (`fault-injection` feature) `BeforeAnchorWrite` and `BeforeRedisPhase3Commit` hooks |
| `product/rust/issuer/tests/redis_store.rs` & `product/scripts/check-issuer-redis.mjs` | Path/isolation unit tests and isolated Docker `redis@sha256:7f7d30b...` component acceptance harness |

### Private API and CLI selection

- **SQLite callers unchanged:** `Ledger::create`, `Ledger::open`,
  `Ledger::open_separated`, `Issuer::open`, `Issuer::open_managed`, and
  `Issuer::open_separated` continue to use SQLite exclusively.
- **Explicit backend API:** `Ledger::create_with_backend`,
  `Ledger::open_with_backend`, `Ledger::offline_retire_faulted`,
  `Issuer::open_with_backend`, `Issuer::open_separated_with_backend`,
  `Ledger::backend_kind`, `Ledger::store_lineage`, `Ledger::write_seq`, and
  `coordinator_issuer_store_check(socket, &IssuerStoreExpectation)`.
- **`StorageStatus` update:** Replaced SQLite-only struct fields on `StorageStatus`
  with `backend: StorageBackendKind` and `details: BackendDetails::{Sqlite { .. }, Redis { .. }}`
  so Redis never claims SQLite version, WAL, or synchronous mode. Updated the
  SQLite assertions in `product/rust/issuer/tests/ledger.rs`.
- **CLI flags (`tokenforge-issuer`):** `init` and `serve-local` default to
  `sqlite` and accept optional `--storage-backend redis --redis-socket ABS_PATH`.
  Bare or invalid backend arguments fail with exit code `78`.

---

## 2. State, four-phase Lua scripts, and anchor behavior

- **Prefix & Lua compatibility:** All keys reside under `tf:issuer:v1:{service_id}:*`.
  Fixed `EVAL` scripts use `preamble.lua` helpers with Lua 5.1-safe decimal
  formatting (`string.format('%.0f', n)` up to `9007199254740991`) and exact Lua
  string pattern checks (`s == '0' or ^[1-9][0-9]*$`) after validating key `TYPE`s.
- **4-phase script discipline:**
  1. Phase 1 validates `pending_mutation` absent, key types, `INFO server run_id`,
     `deployment_id`, `store_lineage`, `faulted == '0'`, monotonic clock/`write_seq`,
     generation state/window, conflicts, and bounded cross-record invariants. Clean
     denials and read-only idempotent hits advance `meta.last_now_ms` + `meta.write_seq`
     via a single atomic `HSET meta` when `now > last_now_ms` without creating
     `pending_mutation`; clock regressions set `faulted='1'` in the same single hash.
  2. Phase 2 writes `tf:issuer:v1:{service_id}:pending_mutation`.
  3. Phase 3 performs domain writes (`epoch`, `alloc`, `grant`, `op`, indexes).
  4. Phase 4 updates `meta.last_now_ms` / `meta.write_seq` and runs `DEL pending_mutation` last.
- **`Allocation.reserved` parity:** `alloc.reserved` sums `grant.count` across
  grants in `grant.state == 'RESERVED'` (unchanged by `commit_whole_response`),
  matching SQLite `Ledger::allocation_at` identically. Pending in-flight
  operations track separately in `alloc.pending_op_tokens`.
- **Local anchor (`issuer-redis-anchor.json`):** Protected under `0700` state
  directory and `/state/issuer.lock` (`0600` OS `flock`). Cross-backend guards
  forbid opening or creating SQLite when `issuer-redis-anchor.json` exists or
  Redis when `ledger.sqlite3*` exists (`PolicyMismatch`). Split failures where
  Redis mutates before anchor replacement fails leave mismatched state that
  `strict_open` refuses (`Uninitialized`/`PolicyMismatch`) without auto-repair.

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

---

## 4. Scope limits and Step 3 integration points

- **Not yet integrated or run:** The 15th `issuer-redis` container in
  `separated-runtime.mjs` / `five-client-runtime.mjs` / `five-compose.mjs`,
  live coordinator sampling in `admin/src/separated.rs`, the 16 full-topology
  `RED-01..RED-16` campaigns (Step 4), and matched `--release` benchmarks (Step 5)
  remain pending. Normal demo topology stays at 14 SQLite containers.
- **Required Step 3 wiring:**
  1. Extend `admin/src/separated.rs` role/maintenance config to accept optional
     issuer Redis socket selection (`StorageConfig::Redis { socket }`) and map
     faulted offline retirement to `Ledger::offline_retire_faulted`.
  2. Wire `spawn_issuer_worker` in `admin/src/separated.rs` to initialize
     `observed_write_seq` and run `coordinator_issuer_store_check` periodically
     on a dedicated `/issuer-redis/redis.sock` client separate from gateway
     `Cluster::tick()` and Replay Redis.
  3. Add the opt-in dedicated `issuer-redis` container (`--port 0`,
     `--save ""`, `--appendonly no`, `--maxmemory-policy noeviction`,
     headroom below container `--memory`) for the isolated Step 3–5 runtime fixtures.
