# Issuer shared Redis backend — Step 1 design and state contract

**Status:** Steps 1–6 complete (`14 December 2026`, revision `1.1.0`): design/contract ([1.1.0](../contracts/issuer-redis-store-1.json)), [Step 2 Rust backend](./ISSUER_REDIS_IMPLEMENTATION.md), [Step 3 15-container integration](./ISSUER_REDIS_DEPLOYMENT.md), [Step 4 `RED-01..RED-16` correctness (`16/16 PASS`)](./ISSUER_REDIS_CORRECTNESS_RESULTS.md), [Step 5 matched `--release` benchmarks (`PASS`, `target_met: false`)](./ISSUER_REDIS_BENCHMARK_RESULTS.md), and **Step 6 final checkout selection** in [ISSUER_STORAGE_FINAL_DECISION.md](./ISSUER_STORAGE_FINAL_DECISION.md) ([acceptance PASS at `b908846`](./ISSUER_REDIS_FINAL_ACCEPTANCE.md)).
The current checkout presenter defaults to **Profile R** (`15` roles, separate `issuer-redis`) with explicit `--issuer-storage sqlite` (`14` roles, Profile S), while historical offline kits remain SQLite-only; `runtime_migration_implemented: false`, multi-issuer, and HA remain unimplemented.
This document defines the architecture, state map, atomic
script contracts, crash-consistency and bounded cross-record rules, retention policy,
store-loss recovery and fault-retirement boundaries, multi-issuer/concurrency gates,
and verification/benchmark plan before Step 2+ implementation began.

Machine-readable companion contract:
[issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json)
(`TF-ISSUER-REDIS-STORE-1.1.0`, updated during Step 1 review from `1.0.0`, and
versioned independently from the historical
[evaluation contract](../contracts/issuer-storage-evaluation-1.json)).
Neither file modifies `TF-HOLDER-2.0.0`, `TF-LIFECYCLE-2G-1`, the `9c8a6f3` release
bundle, or the accepted `f9cb344` SQLite attribution receipts.

---

## 1. Context, source baseline, and scope

TokenForge is preparing its AIORI-3 national-finals demonstration on branch
`krish/finals-holder-rust` (starting baseline `816b3d2`). Although the sequential
dev-build attribution pilot at `f9cb344` measured a small paired transaction cost
for SQLite (`15.938 ms` median sum of registration + reservation + completion vs.
`118.359 ms` for five-token RSA signing and `586.876 ms` for full SDK acquisition),
shared issuance accounting is an explicit engineering goal for future concurrent
traffic and multi-issuer topologies.

Verified baseline facts from source inspection:

1. **Current container topology (`five-client-runtime.mjs`, `five-compose.mjs`):**
   14 long-running containers (shared gateway replay `redis`, `origin`, `issuer`,
   gateway `a`, gateway `b`, admission/frontend `app`, private `coordinator`, TLS
   ingress `tls`, CONNECT `proxy`, and five isolated SDK actors `client-a`..`client-e`)
   plus one host-side presentation controller window.
   - Adding a dedicated issuer Redis container makes **15 long-running containers**,
     still with **one active issuer** in the initial candidate (**Profile R**).
   - The issuer Redis **MUST NOT** share the gateway replay Redis process;
     key prefixes or logical database numbers do not isolate crashes, memory
     pressure (`maxmemory` / `OOM`), or Lua script execution.
2. **Issuer worker serialization (`product/rust/issuer/src/server.rs`):**
   `server.rs` initializes `worker: Arc::new(Semaphore::new(1))` and wraps `Issuer`
   in `Arc<Mutex<Issuer>>`. `spawn_blocking` acquires that mutex across
   `reserve`/`completed`, `Signer::sign`, and `complete`. Swapping SQLite for
   Redis alone does **not** increase signing parallelism while the single permit and
   issuer-wide mutex remain in place.
3. **Capacity and bounds (`ledger.rs`, `lifecycle.rs`, `schema.sql`, `holder-v2.json`):**
   - `MAX_GRANTS = 10000` enforced in `Ledger::register`; SQLite performs zero
     online grant pruning and fails with `LedgerError::Capacity`.
   - Maximum `256` generation rows enforced in `Ledger::stage_successor` ->
     `LedgerError::Capacity`.
   - Batch/epoch `quota` constrained to `1..=64`; canonical JSON messages bounded
     to `65536` bytes; monotonic timestamps and sequences bounded by safe integer
     `9007199254740991`.
   - Clocks (`ROLLING_WINDOWS.md`, `holder-v2.json`): defaults are `60s` quota
     period, `30s` voucher TTL, `120s` token TTL, `30s` nonce/guard window, and a
     `1h` (`3600000 ms`) generation horizon.
4. **No multi-active issuer implementation exists today:**
   `schema.sql` enforces `one_current_generation` and `one_live_generation`,
   `storage.rs` locks `issuer.lock` exclusively, `admin/src/separated.rs` accepts
   only single roles `["issuer", "a", "b"]`, and `spawn_issuer_worker` tracks one
   `IssuerPeer`.

---

## 2. Backend boundary and complete state map (Section A)

### 2.1 Architecture and process isolation

```text
Private admission (app) ----[/admission/admission.sock]----+
                                                            v
Public TLS ingress ---------[/issuer-public/issuer.sock]--> Rust Issuer (1 process, 1 worker)
                                                            |
Coordinator ----------------[/issuer-control/control.sock]--+  Backend::Sqlite -> /state/ledger.sqlite3*
                                                            |       OR (exclusive static choice)
                                                            +-- Backend::Redis  -> /issuer-redis/redis.sock
                                                                                   + /state/issuer-redis-anchor.json
                                                                                   + /state/issuer.lock

Gateways A & B + Coordinator ------------[/redis/redis.sock]------------> Gateway Replay Redis (unchanged)
```

- **Storage selection point:** Explicit static configuration at provisioning and
  service launch only (`--storage-backend sqlite|redis` with default `sqlite`, plus
  `--issuer-redis-socket ABS_PATH` when `redis` is selected).
- **Forbidden cross-backend behaviors:**
  - **No silent SQLite fallback:** If `--storage-backend redis` cannot connect,
    fails schema/lineage/consistency verification, or hits Redis errors, it closes
    authority and refuses work (`DEPENDENCY_UNCERTAIN`). It never falls back to SQLite.
  - **No split authority or online dual-write:** An active generation uses either
    SQLite OR issuer Redis exclusively. `open` verifies `/state/ledger.sqlite3` is
    absent in Redis mode and `/state/issuer-redis-anchor.json` is absent in SQLite
    mode.
  - **No implicit creation (`no_empty_open_or_reseed`):** `create` runs only in
    explicit provisioning commands (`init` / separated provisioner). `open` and
    `open_separated` strictly require existing initialized state and pinned identity.

### 2.2 Common Rust logic vs. narrow storage adapter boundary

All cryptographic operations, protocol shape/semantic checks, and HTTP/lifecycle
enforcement remain common across both backends:

- **Shared (`tokenforge-protocol`):** `Policy`, `GrantDescriptor`, `RegisterGrant`,
  `GrantAck`, `IssueRequest`, `IssueResponse`, `validate_*`, canonical JSON
  encoding, `operation_digest`, `descriptor_digest`, `policy_digest`, `quota_epoch`,
  `quota_bounds`, `anchor_bounds`, `Authority` lease tracking, `Metrics`.
- **Shared (`tokenforge-issuer`):** `Signer` (PKCS#8 DER loading, blind RSA signing,
  zeroization), `Issuer::register` / `Issuer::issue` / `Issuer::time` flow
  (`reserve/completed -> sign outside storage -> recheck clock & authority -> complete`),
  `server.rs` HTTP/1.1 framing, `65536`-byte caps, 32-connection semaphore,
  1-worker semaphore, `tokio::spawn_blocking`, and error/metric mapping.
- **Shared (`tokenforge-admin/separated.rs`):** `Role` control channel, challenge/grant
  heartbeat loop, drain waits, and OS `flock` discipline.
- **Narrow backend interface (`IssuerStore` / closed `LedgerBackend` enum):**
  Replaces direct SQLite calls inside `Ledger` with explicit domain methods:
  `create`, `open`, `enable_separated`, `stage_initial`, `activate_generation`,
  `activate_separated`, `coordinator_binding`, `check_generation_keys`,
  `is_managed`, `generation_state`, `fence_complete`, `register`,
  `reserve_and_lookup`, `complete`, `begin_revoke`, `finish_fence`, `retire`,
  `stage_successor`, `offline_retire_faulted`, `allocation_at`, `status`,
  `fault`, and read-only `store_continuity_check`. No generic `GET`/`SET`
  methods leak into `Issuer` or HTTP handlers.

### 2.3 Common allocation-counter parity (`Allocation.reserved`)

In existing SQLite (`ledger.rs:503-510`, `ledger.rs:446`), `complete()` transitions
`issuance_operations.state` from `'RESERVED'` to `'COMPLETED'`, while **`grants.state`
remains `'RESERVED'` permanently**. `Ledger::allocation_at()` computes:

- `Allocation.quota`: configured period limit (`policy.quota`, `1..=64`).
- `Allocation.allocated`: sum of `grant.count` over all grants in `(service_id, epoch_id, principal)` regardless of grant state (`'REGISTERED'` or `'RESERVED'`).
- `Allocation.reserved`: sum of `grant.count` over all grants in `(service_id, epoch_id, principal)` whose `grant.state == 'RESERVED'` — i.e., **all tokens for which an issuance operation has entered reservation (including already `COMPLETED` operations; NEVER decremented on `complete`)**.

To maintain exact backend-independent API parity across registration, fresh
reservation, completion, cached retries, and restart:

- `alloc:{epoch_id}:{principal}.reserved` MUST mirror `Allocation.reserved` exactly:
  incremented by `grant.count` ONLY on `grant.state: 'REGISTERED' -> 'RESERVED'`,
  and **never decremented** on `commit_whole_response`.
- Any separate pending-signing metric MUST be stored in an auxiliary non-API field,
  `alloc:{epoch_id}:{principal}.pending_op_tokens` (tokens with `op.state == 'RESERVED'`,
  incremented on reserve and decremented on `commit_whole_response`), and MUST NEVER
  replace `Allocation.reserved` or be added back into remaining quota (`quota - allocated`).

### 2.4 Complete existing operation mapping

| Existing SQLite source (`issuer/src/`) | Proposed Redis store operation | Primary keys & Lua atomicity |
| --- | --- | --- |
| `storage::directory`, `storage::owner` (`issuer.lock`) | Keep `/state` `0700` dir + `issuer.lock` OS exclusive `flock`; store static `issuer-redis-anchor.json` (`0600`) | Local kernel lock + file fsync on `/state` |
| `Ledger::create` (`ledger.rs:112`) | `explicit_create`: inspect Redis (`CONFIG GET`, `INFO server/replication`), fail if prefix keys exist, write `meta`, initial `epoch`, `generation=CURRENT`, indexes, `write_seq=1`; then write local `issuer-redis-anchor.json` (`fsync`) | Single Lua create (`EXISTS == 0` guard) followed by separate non-atomic local anchor fsync (Section 3.3) |
| `Ledger::open` / `open_separated` (`ledger.rs:148-153`) | `strict_open`: read local `issuer-redis-anchor.json` (`terminal_faulted == false`), verify `INFO server run_id`, verify `pending_mutation` absent, verify `schema_version`, `deployment_id`, `store_lineage`, `policy_digest/policy_json`, `faulted==0`, `now >= last_now_ms`, bounded cross-record consistency (Section 2.6), and `separated` binding if `ACTIVE` | Atomic Lua `strict_open_check` (advances `last_now_ms` + `write_seq` or sets `faulted='1'` + `write_seq` on clock regression) + bounded cross-record audit |
| `Ledger::enable_separated` (`separated.rs:12`) | `enable_separated`: require `pending_mutation` absent, `faulted=='0'`, `generation.state == 'STAGED'`, `grants_count == 0`, `separated == '0'`; set `meta.separated = '1'`, `meta.format_version = '3'`, `write_seq += 1`; update local anchor `separated = true` | Atomic Lua mutation + separate local anchor fsync (Section 3.3) |
| `Ledger::stage_initial` (`lifecycle.rs:25`) | `stage_initial`: require `pending_mutation` absent, `faulted=='0'`, `grants_count == 0`, `generation.state == 'CURRENT'`; set `STAGED`, remove `singleton:current_generation`, set `singleton:live_generation`, insert `authority:{gen}`, uniqueness indexes, `write_seq += 1` | 4-phase Lua script with `pending_mutation` fence |
| `Ledger::activate_generation` / `activate_separated` (`lifecycle.rs:36`, `separated.rs:59`) | `activate_*`: require `pending_mutation` absent, `STAGED`, `consumed=='0'`, `fenced=='0'`, `faulted=='0'`, valid window, monotonic clock; set `consumed='1'`, `state='ACTIVE'`, `(coordinator_boot, members_digest)` when separated, `write_seq += 1`; MUST finish before replay Redis claim guard activates | 4-phase Lua script with `pending_mutation` fence |
| `Ledger::coordinator_binding` (`separated.rs:52`) | `coordinator_binding`: `HGETALL authority:{gen}`, validate 32-hex boot & 64-hex members digest if `separated=='1'` | Read-only Redis read + Rust format check |
| `Ledger::is_managed`, `generation_state`, `fence_complete`, `check_generation_keys`, `status` | Read-only typed HGET/HMGET against `meta`, `generation:{gen}`, `authority:{gen}` (plus `pending_mutation` absent check) | Read-only Redis read; checks `faulted=='0'` and `pending_mutation` absent |
| `Ledger::register` (`ledger.rs:311`) | `register_and_allocate`: Rust validates `RegisterGrant` & derives current `(epoch_id, start, end)`; Lua checks `pending_mutation` absent, lineage/`run_id`/fault/clock/window/active, handles idempotent `idx:reg:{id}` retry within original `expires_ms`, checks `operation_id`/`voucher_commitment` conflicts & `MAX_GRANTS`, verifies missing `alloc` iff `alloc_grants` empty, creates/validates `epoch` & `alloc`, atomically increments `alloc.allocated` (`alloc.reserved` stays unchanged at `0` for new grants), writes `grant` (`REGISTERED`), indexes & `write_seq += 1` | 4-phase Lua mutation with `pending_mutation` fence |
| `Ledger::reserve` + `Ledger::completed` (`ledger.rs:348,380`) | `reserve_and_lookup`: Rust computes canonical `descriptor`, `operation_digest`, `batch`; Lua checks `pending_mutation` absent, fault/lineage/`run_id`/clock/window/active, loads `grant` & verifies index links, `voucher_commitment`/`generation_id`/`descriptor_json`/`now < expires_ms`, handles idempotent `op:{grant_id}` (`COMPLETED` -> returns `response_json` without touching `alloc.reserved`; `RESERVED` -> `OK_PENDING`; mismatch -> `ERR_CONFLICT`), else inserts `op` (`RESERVED`), sets `grant.state='RESERVED'`, increments `alloc.reserved += count` and `alloc.pending_op_tokens += count`, `write_seq += 1`; Rust validates any cached `IssueResponse` | 4-phase Lua read-or-reserve; RSA stays **outside** Lua |
| `Signer::sign` (`signer.rs:53`) | **Unchanged in Rust** outside any Redis script or multi-command Redis transaction | Local CPU inside `Issuer::issue` |
| `Ledger::complete` (`ledger.rs:421`) | `commit_whole_response`: Rust validates `IssueResponse` and canonical `wire` bytes; Lua checks `pending_mutation` absent, fault/lineage/`run_id`/clock/window/active/`now < grant.expires_ms`, verifies exact `grant` & `op` consistency, verifies exact `response_json` equality if already `COMPLETED`, else stores `response_json`, `response_digest`, sets `op.state='COMPLETED'`, decrements `alloc.pending_op_tokens -= count` while keeping **`alloc.reserved` unchanged**, `write_seq += 1` | 4-phase Lua commit **before** HTTP `200` release |
| `Ledger::begin_revoke` (`lifecycle.rs:42`) | `begin_revoke`: require `pending_mutation` absent, `faulted=='0'`, `state IN {'STAGED','ACTIVE','REVOKING'}`, transition `generation.state = 'REVOKING'`, advance clock & `write_seq += 1` | 4-phase Lua transition |
| `Ledger::finish_fence` (`lifecycle.rs:61`) | `finish_fence`: require `pending_mutation` absent, `faulted=='0'`, `state == 'REVOKING'`, set `state = 'RETIRED'`, `authority.fenced = '1'`, clear `singleton:live_generation`, clear `owner_boot`, `write_seq += 1` | 4-phase Lua transition (only after confirmed drain) |
| `Ledger::retire` (`ledger.rs:467`) | `retire`: component mode `CURRENT | RETIRED -> RETIRED` (under clean `faulted=='0'`, `pending_mutation` absent) | 4-phase Lua transition |
| `Ledger::stage_successor` (`lifecycle.rs:69`) | `stage_successor`: offline maintenance after all role locks closed & `fence_complete == true` & `faulted=='0'` & `pending_mutation` absent; validates same `service_id`/origins/`resource_id`/unchanged `rolling`, `generations_count < 256`, unique `generation_id`/`issuer_key_id`/`context_hash`/`nonce_hash`, preserves existing `epochs`, `allocations`, and `grants`/`ops`, inserts `STAGED` successor + `meta.current_generation`, `write_seq += 1`; then updates local `issuer-redis-anchor.json` (`fsync`) | 4-phase Lua transition + separate local anchor fsync (Section 3.3) |
| **New (`faulted` decommission)** | `offline_retire_faulted`: offline maintenance ONLY after all role `flock` locks confirmed stopped (`coordinator`, `issuer`, `a`, `b`, `origin`). If Redis reachable & lineage matches: sets `generation.state = 'RETIRED'`, `authority.fenced = '1'`, `meta.retired_under_fault = '1'`, **keeps `meta.faulted = '1'`**, sets `terminal_reason = 'retired-faulted'` on local anchor. If Redis unreachable/lost: seals local anchor `terminal_reason = 'retired-history-lost'` without claiming Redis cleanup. | Separate offline fault-retirement path; NEVER permits reopening same store |
| `Ledger::allocation` / `allocation_at` (`ledger.rs:477,487`) | `allocation_at`: verify `failed==0`, `pending_mutation` absent, `now >= last_now_ms`, compute `epoch_id` in Rust, read `alloc:{epoch_id}:{principal}` -> `(quota, allocated, reserved)` and verify `SCARD alloc_grants == 0` when `alloc` is absent | Read-only Redis read |
| `Ledger::fault` (`ledger.rs:460`) | `latch_fault`: set in-memory `failed=true`, close `Authority`, persist `terminal_faulted=true` to local `issuer-redis-anchor.json` (`fsync`), best-effort `HSET meta faulted 1 write_seq ...` | Local fsync latch + best-effort Redis write |
| New coordinator check (`admin/src/separated.rs`) | `coordinator_issuer_store_check`: read-only Lua script run on `/issuer-redis/redis.sock` by `spawn_issuer_worker` before reattaching restarted issuer and periodically (~250ms); verifies `pending_mutation` absent, `run_id`, `deployment_id`, `store_lineage`, `generation_id`, `policy_digest`, `coordinator_boot`, `members_digest`, `state == ACTIVE`, `faulted == '0'`, and `meta.write_seq >= observed_write_seq` | Read-only Lua script (`EVAL` without mutations) |

### 2.5 Redis key structure, canonical encodings, and indexes

All keys live in a dedicated Redis instance under prefix `tf:issuer:v1:{service_id}`:

- **Canonical encodings:** All binary/structural values (`policy_json`, `descriptor_json`,
  `ack_json`, `requests_json`, `response_json`) MUST be serialized via `tokenforge_protocol::canonical`
  (UTF-8, sorted keys, no whitespace/BOM/floats/non-ASCII, `<= 65536` bytes). Digests
  and IDs are exact lowercase hex (`32` hex for `deployment_id`, `store_lineage`,
  `generation_id`, `registration_id`, `operation_id`, `grant_id`, `principal`,
  `coordinator_boot`, `owner_boot`; `40` hex for Redis `run_id`; `64` hex for SHA-256
  digests/commitments/`epoch_id`/`issuer_key_id`; decimal ASCII unsigned integers
  `0..=9007199254740991` for timestamps and counters).
- **Primary hashes and singletons:** `meta`, `pending_mutation`, `epoch:{epoch_id}`,
  `generation:{generation_id}`, `authority:{generation_id}`,
  `alloc:{epoch_id}:{principal}`, `grant:{grant_id}`, `op:{grant_id}`,
  `singleton:current_generation`, `singleton:live_generation`.
- **Exact uniqueness & query indexes (avoiding `KEYS *` scans on runtime paths):**
  - `idx:reg:{registration_id}` -> `grant_id`
  - `idx:op:{operation_id}` -> `grant_id`
  - `idx:vcomm:{voucher_commitment}` -> `grant_id`
  - `idx:epoch_bounds:{start_ms}:{end_ms}` -> `epoch_id`
  - `idx:policy_digest:{policy_digest}` -> `generation_id`
  - `idx:issuer_key:{issuer_key_id}` -> `generation_id`
  - `idx:holder_secret:{sha256}` -> `generation_id` (both `context_hash` and `nonce_hash`)
  - `epochs` (Set of `epoch_id`), `generations` (Set of `generation_id`),
    `idx:grants_by_gen:{generation_id}` (Set of `grant_id`),
    `alloc_grants:{epoch_id}:{principal}` (Set of `grant_id`),
    `idx:grants_by_expiry` (ZSET scored by `expires_ms`).
- **Local anchor (`issuer-redis-anchor.json` on `/state`):** Stores `{schema_version, backend, separated, service_id, deployment_id, store_lineage, redis_run_id, current_generation, policy_digest, window_end_ms, last_known_epoch_end_ms, terminal_faulted, terminal_reason}` under `/state/issuer.lock` (`0600`). Missing or mismatched metadata is always a fatal error (`Uninitialized`/`Storage`), never an invitation to recreate or repair state.

### 2.6 Bounded cross-record invariants and missing-accounting rules

1. **When a missing `alloc:{epoch_id}:{principal}` is legitimate vs. a fault:**
   - A missing `alloc` hash is legitimate **ONLY IF** `alloc_grants:{epoch_id}:{principal}`
     does NOT exist (or `SCARD == 0`) AND no grant/index records reference that `(epoch_id, principal)`.
   - Inside **`register_and_allocate`** and **`allocation_at`**: before treating a missing `alloc` hash as `allocated = 0`, verify `SCARD alloc_grants:{epoch_id}:{principal} == 0`. If `alloc` is absent while `SCARD alloc_grants > 0`, immediately refuse with `ERR_STORAGE` and latch fault — **never recreate `alloc` at zero**.
2. **Per-operation O(1) index & record invariants inside runtime paths:**
   - `register_and_allocate`: checks `pending_mutation` absent; verifies `idx:reg`, `idx:op`, `idx:vcomm` targets actually exist as valid `grant` hashes whenever an index key is present (`ERR_STORAGE` if dangling index); verifies `epoch` and `idx:epoch_bounds` match derived `(start_ms, end_ms, quota)`.
   - `reserve_and_lookup`: verifies `grant:{grant_id}` exists and `idx:reg`/`idx:op`/`idx:vcomm` all agree on `grant_id`; enforces `(grant.state == 'REGISTERED') == (EXISTS op:{grant_id} == 0)` and `(grant.state == 'RESERVED') == (EXISTS op:{grant_id} == 1)` (`ERR_STORAGE` + latch fault on mismatch, never treating an orphaned/missing `op` as a fresh reservation!).
   - `commit_whole_response`: verifies `grant.state == 'RESERVED'`, `op` exists with `op.operation_id == grant.operation_id`, `op.state == 'COMPLETED'` iff `response_json != ''` and `response_digest != ''`.
3. **Bounded `strict_open` full-store reconciliation (without `KEYS *`):**
   - `strict_open` (run at startup, outside hot request latency, bounded by `MAX_GENERATIONS <= 256` and `MAX_GRANTS <= 10000`) iterates the explicit sets `epochs`, `generations`, and per-generation `idx:grants_by_gen:{gen}` to mirror SQLite `check_database()` (`ledger.rs:253-254`):
     - `EXISTS pending_mutation == 0` and `meta.faulted == '0'`.
     - `SCARD generations == meta.generations_count <= 256`; `SCARD epochs == meta.epochs_count`; `sum(SCARD idx:grants_by_gen) == ZCARD idx:grants_by_expiry == meta.grants_count <= 10000`.
     - Every `grant_id` has consistent `idx:reg`, `idx:op`, `idx:vcomm`, `alloc_grants`, and ZSET score; every `grant.state == 'RESERVED'` has matching `op:{grant_id}` (`response_json` present iff `op.state == 'COMPLETED'`, matching SHA-256 `response_digest`); and per-`(epoch_id, principal)` sums match `alloc.allocated`, `alloc.reserved`, and `alloc.pending_op_tokens`, and total `op` count equals `meta.operations_count`.
   - Any inconsistency returns `LedgerError::Storage`, latches `terminal_faulted = true`, and refuses open.
4. **Honest corruption/tampering scope:**
   - These checks catch partial writes, deleted/missing keys, dangling indexes, and sum/count drift using bounded indexes up to `MAX_GRANTS`. Because issuer-Redis runs inside the trusted single-host backend role boundary (`network_mode: none`, `0600` Unix socket), these invariants do **not** claim to defeat an adversary with direct root/Redis write access who coherently rewrites all hashes, sets, sums, and metadata simultaneously.

---

## 3. Atomic operations, crash-consistency, and ambiguous outcomes (Section B)

### 3.1 Four-phase atomic script discipline & in-store partial-write detection

Redis executes an `EVAL` Lua script atomically with respect to concurrent clients
(external observers cannot see intermediate states **while** a script is running),
and an issuer crash cannot cancel an already-running `EVAL`. **However, Redis does
not provide SQL-style undo rollback:** if a Lua script fails mid-execution (for example,
with `OOM` under `noeviction` or an unexpected `WRONGTYPE`) after executing write #1,
that partial write persists **after** `EVAL` exits, and the calling issuer might die
(`SIGKILL`) before flushing local or Redis fault latches.

Every multi-key mutating Lua script (`explicit_create`, `enable_separated`,
`stage_initial`, `activate_*`, `register_and_allocate`, `reserve_and_lookup`,
`commit_whole_response`, `begin_revoke`, `finish_fence`, `retire`, `stage_successor`)
MUST follow a strict four-phase discipline using **`tf:issuer:v1:{service_id}:pending_mutation`**:

1. **Phase 1 — Read-only pre-flight validation (zero mutations):**
   - Require `EXISTS pending_mutation == 0` (else immediately exit `ERR_STORAGE` with zero mutations!).
   - Verify `TYPE` of every key to be read or mutated (`meta` = `hash`, `generation` = `hash`, `idx:*` = `none`|`string`, `alloc`/`grant`/`op` = `none`|`hash`).
   - Verify `INFO server run_id == pinned_run_id`, `deployment_id`, `store_lineage`, `meta.faulted == '0'`, safe integers `<= 9007199254740991`, `write_seq < 9007199254740991`, clock monotonicity (`now >= last_now_ms`), generation state/window, idempotency lookups, conflict checks, cross-record invariants (Section 2.6), `MAX_GRANTS`, and `quota`.
   - **Metadata-only clock & fault handling before Phase 2:**
     - If `now < meta.last_now_ms`: execute a single single-key `HSET meta faulted '1' write_seq <next_seq>` (no `pending_mutation` needed because a single-key scalar overwrite on an already type-checked existing hash cannot split across multiple domain keys) and return `ERR_UNSAFE_CLOCK`.
     - If validation produces a clean business denial (`ERR_DENIED`, `ERR_CONFLICT`, `ERR_CAPACITY`, `ERR_WINDOW_CLOSED`, `ERR_RETIRED`) or read-only idempotent retry (`OK_EXISTING`, `OK_PENDING`, `OK_COMPLETED`, identical `OK_COMMITTED`) with `now > meta.last_now_ms`: execute the single atomic `HSET meta last_now_ms <now> write_seq <next_seq>` cleanly and return the denial/cached result — zero domain keys are modified.
2. **Phase 2 — Set in-store crash fence BEFORE first domain write:**
   - Only when domain state will actually mutate: execute `HSET pending_mutation op_name <op> target_seq <next_seq> owner_boot <boot> generation_id <gen> started_now_ms <now>`.
   - If this write fails (`OOM`), **zero domain writes have executed**.
3. **Phase 3 — Execute validated domain writes:**
   - Perform all domain `HSET`/`SET`/`SADD`/`ZADD`/`HINCRBY` updates in order.
   - If **any** Phase 3 command fails with a runtime error (`OOM`, `WRONGTYPE`, etc.), Lua aborts immediately and **`pending_mutation` remains present in Redis**, surviving even if the issuer process dies before receiving the error reply! Any later `open`, `strict_open`, `coordinator_issuer_store_check`, or runtime Lua script detects `pending_mutation` and refuses work (`ERR_STORAGE` / faulted).
4. **Phase 4 — Final commit & clear crash fence:**
   - Update `HSET meta last_now_ms <now> write_seq <next_seq>` (plus any scalar counter fields already allocated/validated) and execute **`DEL pending_mutation`** as the terminal step of the script.
   - `pending_mutation` provides crash detection for partial script execution; it does **not** roll back or repair partial writes, prove host power-loss durability, or create distributed atomicity with `/state/issuer-redis-anchor.json`.

**In-script vs. Rust responsibilities:** JSON parsing, schema validation, digests (`batch_digest`, `descriptor_digest`, `operation_digest`, `voucher_commitment == sha256(voucher)`), epoch derivation, **`Signer::sign` blind RSA (always outside Redis)**, and `IssueResponse` validation run in Rust. Atomicity, `run_id`/`store_lineage`/`pending_mutation` guards, `last_now_ms`/`write_seq` progression, conflict checks, `now < grant.expires_ms`, `allocated + count <= quota`, and `REGISTERED -> RESERVED -> COMPLETED` transitions run inside Lua.

### 3.2 Memory capacity & OOM safety (estimates vs. guarantees)

- Configure Redis with `maxmemory-policy noeviction`.
- **Container vs. `maxmemory` headroom rule:** The container `--memory` limit MUST
  strictly exceed Redis `maxmemory` (e.g., `maxmemory <= 70%` of container
  `--memory`) to leave allocator, client buffer, and Lua execution headroom so Redis
  is much more likely to return clean `OOM` errors under `noeviction` rather than
  triggering Linux kernel cgroup OOM `SIGKILL` (headroom reduces risk without
  guaranteeing kernel OOM immunity; any actual Redis process loss falls under the
  accepted terminal closure policy).
- **Standalone scripting contract (`EVAL`, `numkeys = 0`):** Because standalone
  Profile R runs against one dedicated single-instance Unix-socket Redis server
  (`--port 0 --databases 1`) and `open_check` / `reconcile_grants` scan dynamic
  per-epoch and per-grant sets/indexes up to `MAX_GRANTS = 10,000`, Lua scripts
  pass `numkeys = 0` and construct keys from `ARGV` under `tf:issuer:v1:{service_id}:*`.
  Redis Cluster is explicitly out of scope and incompatible.
- **Illustrative unmeasured memory estimates (not benchmarked capacity):**
  Based solely on field byte sizes of `GrantDescriptor` (~450 B), `GrantAck` (~260 B),
  5 `blinded_requests_b64url` (~1.8 KB), and 5 `responses_b64url` (~1.9 KB), plus
  keys/indexes, an average 5-token grant + operation + indexes is estimated around
  `~5–7 KB` raw payload + Redis metadata (~`50–70 MiB` before allocator overhead at
  `MAX_GRANTS = 10000`), while worst-case `count = 64` payloads (~45 KB payload alone)
  would reach `> 450 MiB` at 10,000 entries. Exact `used_memory` / `used_memory_peak`
  depend on jemalloc fragmentation and listpack vs. hashtable encodings, so Step 5
  MUST report measured Redis memory and container cgroup RSS rather than treating
  these design estimates as guaranteed capacity.
- Any `OOM` error during a script leaves `faulted = true` (and `pending_mutation` if
  mid-Phase-3), closing issuance authority cleanly with `DEPENDENCY_UNCERTAIN`.

### 3.3 Non-atomicity between Redis mutations and local anchor writes

Updating Redis state and updating `/state/issuer-redis-anchor.json` are **two separate
local/IPC steps, never a distributed atomic transaction**:

- **`explicit_create`:** Creates Redis keys (`meta`, `epoch`, `generation`, `write_seq=1`)
  first, then writes `/state/issuer-redis-anchor.json.tmp` -> `fsync` -> `rename` -> dir `fsync`.
  If the anchor write fails after Redis committed: Redis refuses duplicate `create` (`EXISTS meta == 1`),
  and `strict_open` refuses startup (`Uninitialized` due to missing anchor). The operator must
  abandon/discard that unused provisioning instance and provision fresh lineage.
- **`enable_separated` / `stage_successor`:** Mutates Redis first, then atomically updates local
  `issuer-redis-anchor.json`. If the local anchor update fails after Redis succeeded: `strict_open`
  verifies exact equality between `anchor.{separated, current_generation, policy_digest, store_lineage}`
  and Redis `meta`/`generation` — any mismatch fails closed (`Storage`/`PolicyMismatch`), requiring
  offline inspection/fault-retirement rather than auto-repairing the local anchor from Redis.

### 3.4 Pseudocode / decision specifications

Result vocabulary mapped to HTTP/wire errors in
[issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json):

- Success codes: `OK_NEW`, `OK_EXISTING`, `OK_RESERVED`, `OK_PENDING`, `OK_COMPLETED`,
  `OK_COMMITTED`, `OK_TRANSITION`.
- Refusal / fault codes: `ERR_DENIED` (`403 ADMISSION_DENIED`), `ERR_CONFLICT` (`409 ISSUANCE_CONFLICT`),
  `ERR_CAPACITY` (`503 BUSY` / `ISSUANCE_BUSY`), `ERR_WINDOW_CLOSED` (`410 EXPIRED`),
  `ERR_RETIRED` (`410 GENERATION_RETIRED`), `ERR_UNSAFE_CLOCK` (latches fault -> `503 DEPENDENCY_UNCERTAIN`),
  `ERR_STORAGE` (latches fault -> `503 DEPENDENCY_UNCERTAIN`), `ERR_FAULTED` (`503 DEPENDENCY_UNCERTAIN`).
  Shape/digest/JSON/protocol validation errors in Rust return `LedgerError::InvalidInput` (`400 INVALID_REQUEST`).

#### Operation 1: `register_and_allocate(request, derived_epoch_id, start_ms, end_ms, now)`
- **Phase 1 (Validation):** Check `pending_mutation` absent, `TYPE`s, `meta` (`run_id`, `deployment_id`, `store_lineage`, `faulted == '0'`, `write_seq < MAX_SAFE`), `now >= last_now_ms`, generation `ACTIVE|CURRENT`, window `[window_start_ms, window_end_ms)`. Look up `idx:reg:{registration_id}`:
  - If exists: require `grant:{gid}` exists (`ERR_STORAGE` if dangling); check `principal`, `descriptor_json`, `ack_json`; if mismatch -> advance `last_now_ms` + `write_seq` (if `now > last_now_ms`) and return `ERR_CONFLICT`; if `now >= grant.expires_ms` -> advance clock/`write_seq` and return `ERR_WINDOW_CLOSED`; else return `OK_EXISTING(ack_json)`.
  - If absent: verify `idx:op` and `idx:vcomm` absent (if present with valid target -> `ERR_CONFLICT`; if dangling -> `ERR_STORAGE`), `grants_count < 10000` (`ERR_CAPACITY`), `epoch_id == derived_epoch_id` (`ERR_DENIED`), `epoch`/`idx:epoch_bounds` match `(start_ms, end_ms, quota)` (`ERR_STORAGE` if corrupt), if `alloc` missing verify `SCARD alloc_grants == 0` (`ERR_STORAGE` if non-empty), verify `allocated + count <= quota` (`ERR_DENIED`).
- **Phase 2–4 (Mutations & Linearization):** Set `pending_mutation` -> create/update `epoch`, create/update `alloc` (`allocated += count`, `reserved` unchanged at `0`), create `grant` (`REGISTERED`, original `expires_ms`), add indexes (`idx:reg`, `idx:op`, `idx:vcomm`, `alloc_grants`, `idx:grants_by_gen`, `idx:grants_by_expiry`), `grants_count += 1` -> update `meta.last_now_ms`, `meta.write_seq += 1`, `DEL pending_mutation` -> return `OK_NEW(ack_json)`.

#### Operation 2: `reserve_and_lookup(request, digest, canonical_descriptor, canonical_batch, now)`
- **Phase 1 (Validation):** Check `pending_mutation` absent, `meta`, clock, `ACTIVE|CURRENT`, window. Load `grant:{grant_id}` (`ERR_DENIED` if absent). Verify `idx:reg`/`idx:op`/`idx:vcomm` match `grant_id` (`ERR_STORAGE` if mismatch). Verify `voucher_commitment == req.voucher_commitment` (`ERR_DENIED`), `generation_id` and `descriptor_json` match (`ERR_CONFLICT`), `now < grant.expires_ms` (`ERR_WINDOW_CLOSED`). Inspect `op:{grant_id}`:
  - Enforce `(grant.state == 'REGISTERED') == (EXISTS op == 0)` (`ERR_STORAGE` on inconsistency).
  - If `op` exists: verify `op.operation_digest == digest` and `op.requests_json == canonical_batch` (`ERR_CONFLICT` if changed). If `op.state == 'COMPLETED'`, advance clock/`write_seq` if `now > last_now_ms` and return `OK_COMPLETED(op.response_json)` (**zero mutation to `alloc.reserved` or `pending_op_tokens`**). If `op.state == 'RESERVED'`, advance clock/`write_seq` if needed and return `OK_PENDING`.
- **Phase 2–4 (Fresh Reservation):** Set `pending_mutation` -> verify `grant.operation_id == req.operation_id`, insert `op:{grant_id}` (`RESERVED`), set `grant.state = 'RESERVED'`, increment `alloc.reserved += count` and `alloc.pending_op_tokens += count`, `operations_count += 1` -> update `meta.last_now_ms`, `meta.write_seq += 1`, `DEL pending_mutation` -> return `OK_RESERVED`.

#### Operation 3: `commit_whole_response(request, digest, batch, wire_response, now)`
- **Phase 1 (Validation after `Signer::sign` + rechecking `Authority` & `clock`):** Check `pending_mutation` absent, `meta`, clock, `ACTIVE|CURRENT`, window, `grant:{grant_id}` (`now < expires_ms` -> `ERR_WINDOW_CLOSED`, `grant.state == 'RESERVED'`), `op:{grant_id}` matching `(operation_id, digest, batch)`. If `op.state == 'COMPLETED'`: verify `op.response_json == wire_response` (`OK_COMMITTED` or `ERR_STORAGE`).
- **Phase 2–4 (Mutations & Linearization):** Set `pending_mutation` -> set `op.response_json = wire_response`, `op.response_digest = sha256(wire_response)`, `op.state = 'COMPLETED'`, `op.completed_at_ms = now`, decrement **`alloc.pending_op_tokens -= count` ONLY (leaving `alloc.reserved` intact)** -> update `meta.last_now_ms`, `meta.write_seq += 1`, `DEL pending_mutation` -> return `OK_COMMITTED`.
- **Response release invariant:** `server.rs` MUST receive `OK_COMMITTED` from Redis **before** writing HTTP `200 OK` bytes.

#### Operation 4: Lifecycle transitions (`stage_initial`, `activate_*`, `begin_revoke`, `finish_fence`, `stage_successor`, `offline_retire_faulted`)
- All clean lifecycle mutations enforce the same 4-phase `pending_mutation` discipline, check `meta.faulted == '0'`, and advance `meta.write_seq += 1`.
- **`offline_retire_faulted` (explicit recovery/decommission for an already-faulted store):** Allowed ONLY in offline maintenance after kernel `flock` checks confirm all role processes (`coordinator`, `issuer`, `a`, `b`, `origin`) are stopped. Bypasses `faulted == '0'` and `pending_mutation == absent` refusal ONLY to transition `generation.state -> 'RETIRED'`, `authority.fenced -> '1'`, clear `singleton:live_generation`, and set `meta.retired_under_fault -> '1'` **while preserving `meta.faulted = '1'`** (`terminal_faulted = true`, blocking in-place `open` or `stage_successor` on that damaged store).

### 3.5 Ambiguous-outcome classification and safe-retry table

To avoid contradictory recovery rules, this design adopts one consistent conservative policy: **once an issuer detects a Redis error/timeout/EOF/`OOM`/`WRONGTYPE` and persists `terminal_faulted=true` locally, that instance/anchor is terminally faulted and cannot auto-reattach on reconnect or restart.** Conversely, an issuer process killed *before* observing or latching a Redis fault (and leaving no `pending_mutation` marker) CAN safely reattach while Redis, Coordinator, Gateways A/B, and Replay Redis stay continuous.

| Outcome scenario | External / store evidence | Exact client retry allowed? | Auto issuer reattachment allowed? | Authorized action / operator path |
| --- | --- | --- | --- | --- |
| **1. Client/admission response dropped after healthy Redis commit** (`register`, `reserve`, or `complete` succeeded; HTTP response lost) | Issuer alive, `faulted=0`, `pending_mutation` absent | **Yes** (exact `RegisterGrant` or `IssueRequest` within `ack.expires_ms`; `OK_EXISTING` / `OK_COMPLETED`, zero extra quota) | N/A (issuer stayed up) | Normal client exact retry (`retry: "same-issuance"` on `TRANSPORT_UNCERTAIN`) |
| **2. Issuer killed (`SIGKILL`) before observing Redis reply, and Redis script either never started or finished cleanly** | `anchor.terminal_faulted=false`; Coordinator `coordinator_issuer_store_check` confirms `run_id`, `store_lineage`, `faulted='0'`, `pending_mutation` absent, `write_seq >= observed_write_seq`, `ACTIVE` | **Yes** (once restarted issuer reattaches, client exact retry completes or reads `OK_EXISTING` / `OK_COMPLETED`) | **Yes** (strictly via **original continuously running** coordinator; no re-activation or quota refill) | Automatic coordinator reattachment; A/B token redemption continues uninterrupted during outage |
| **3. Issuer killed (`SIGKILL`) while a failed Redis script exited mid-mutation** (`OOM` / `WRONGTYPE` in Phase 3) | `tf:issuer:v1:{svc}:pending_mutation` survives in Redis | **No** (`503 DEPENDENCY_UNCERTAIN`, `retry: "none"`) | **No** (`strict_open` and `coordinator_issuer_store_check` see `pending_mutation` and refuse) | Terminal issuance closure (`close` gateways/coordinator fence); confirm all stops via `flock`; `offline_retire_faulted` + epoch-safe recovery |
| **4. Living issuer observes Redis timeout, EOF, `OOM`, `WRONGTYPE`, clock regression, or invariant mismatch** | Issuer latches `failed=true`, closes `Authority`, persists `anchor.terminal_faulted=true` (`fsync`), best-effort `meta.faulted='1'` | **No** (`503 DEPENDENCY_UNCERTAIN`, `retry: "none"`) | **No** (even if Redis reconnects or restarts issuer, local `anchor.terminal_faulted=true` blocks `strict_open`) | Terminal issuance closure; A/B redemption stays live until fence/expiry; decommission via `offline_retire_faulted` after confirmed process stops |
| **5. Redis Lua returns a defined business denial** (`ERR_DENIED`, `ERR_CONFLICT`, `ERR_CAPACITY`, `ERR_WINDOW_CLOSED`, `ERR_RETIRED`) | Store healthy (`faulted='0'`, `pending_mutation` absent; only `last_now_ms` / `write_seq` updated if clock advanced) | **No** (`retry: "none"` for `403/409/410`; caller decides for `503 BUSY`/`ISSUANCE_BUSY`) | N/A (store & issuer remain healthy `ACTIVE`) | Mapped HTTP refusal returned cleanly; other valid requests unaffected |
| **6. Issuer Redis restarted, replaced empty, or rolled back (`run_id` / `write_seq` / `store_lineage` mismatch)** | Coordinator detects mismatch in `coordinator_issuer_store_check`; old issuer fails `run_id` check inside Lua; `strict_open` fails against anchor | **No** (`503 DEPENDENCY_UNCERTAIN` / `410 GENERATION_RETIRED`) | **No** (coordinator marks `issuer_available=false` terminally; never creates empty store) | Gateways A/B keep redeeming already-issued tokens until fence/expiry; confirm stops + seal faulted anchor + wait past lost epoch horizon (Section 5.1) |

---

## 4. Retention and cleanup policy (Section C)

### 4.1 Independent clocks (never collapse into one Redis TTL)

- **Quota epoch (`60s` default):** Governed by `floor((now - anchor) / quota_period_ms)`
  for rolling mode or `[window_start_ms, window_end_ms)` for fixed mode.
- **Voucher deadline (`30s` default, capped at `window_end_ms`):** Frozen into `grant.expires_ms`
  and `ack_json`. **Voucher expiry never restores quota.**
- **Token validity (`120s` default from gateway preparation, capped at `window_end_ms`):**
  Enforced by gateways + replay Redis (`PXAT` on spend keys through generation end + 30s).
  **Token expiry alone is NOT the issuer response-cache lifetime**: finalized tokens redeem
  against gateways independently, while the issuer response cache serves retries bound by `ack.expires_ms`.
- **Generation horizon (`1h` / `3600000 ms` default):** Global upper bound on clocks for that generation.

### 4.2 State category retention and bounds table

> **Important cleanup invariant:** `grant.state == 'RESERVED'` records that issuance entered
> reservation (`Allocation.reserved`) and stays `'RESERVED'` permanently after completion; it
> does **NOT** prove an active signing worker is running. In-flight protection for any future
> compaction MUST inspect `op:{grant_id}.state == 'RESERVED'` AND live runtime `Authority::active_work == 0`
> / worker `Permit` drain, never `grant.state`.

| State category | Minimum lifetime | Cleanup eligibility condition | In-flight protection | Compact history / tombstone left | Behavior at configured bound |
| --- | --- | --- | --- | --- | --- |
| `meta`, `pending_mutation`, & lineage (`deployment_id`, `store_lineage`, `redis_run_id`) | Entire store lifetime (`pending_mutation` lives only during Phase 2–4 or until faulted retirement) | Offline decommission only | Never removed online | Singleton metadata (`faulted` / `retired_under_fault` preserved on decommission) | Singleton O(1); `write_seq` overflow (`> 9007199254740991`) closes cleanly |
| `epochs`, `idx:epoch_bounds` | Until `now >= epoch.end_ms + guard_ms` AND zero retained grants remain; **initial Step 2: full store lifetime** | Future post-expiry compaction after all referencing grants/ops are compacted/retired | Blocked if any grant in epoch has `now < expires_ms` or active `op.state == 'RESERVED'` or worker `Permit > 0` | Retained up to `MAX_GENERATIONS = 256` | Retained; runtime accepts within `256` generations |
| `generations`, `authority`, `idx:policy_digest`, `idx:issuer_key`, `idx:holder_secret` | Full store lineage (`MAX_GENERATIONS = 256`) | Offline store replacement only | Required while active AND across rotations for key non-reuse | Full generation/authority record | Refuses `stage_successor` at `256` (`LedgerError::Capacity`) |
| `alloc:{epoch_id}:{principal}` & `alloc_grants` | At least until `now >= epoch.end_ms` + retry/in-flight completion; **never** when 30s voucher expires! | Future online compaction only after `now >= epoch.end_ms + guard_ms` AND `pending_op_tokens == 0` AND all referencing grants compacted; **initial Step 2: full store lifetime** | Blocked if `pending_op_tokens > 0`, any `op.state == 'RESERVED'`, active worker `Permit > 0`, or `now < max(grant.expires_ms)` | Store epoch watermark prevents re-opening expired epochs | Retained; bounded by `MAX_GRANTS=10000` (`quota <= 64`) |
| `grant:{grant_id}` + `idx:reg` / `idx:op` / `idx:vcomm` | Until `now >= max(grant.expires_ms, epoch.end_ms)`; commitment indexes MUST survive voucher expiry AND stay consistent with `Allocation.allocated`/`reserved` | **Initial Step 2 adapter: NO online deletion** (matches SQLite retention). Future compaction: eligible only after `now >= epoch.end_ms + guard_ms` and `op.state != 'RESERVED'` with drained `Permit`, preserving commitment tombstones | Blocked if `op.state == 'RESERVED'` OR active worker `Permit > 0` OR `now < grant.expires_ms` | Commitment indexes (`idx:reg`, `idx:op`, `idx:vcomm`) + epoch count tombstone block rebinding/duplicate quota | Hard cap `grants_count >= 10000` returns `LedgerError::Capacity` (`503 BUSY` / `ISSUANCE_BUSY`) |
| `op:{grant_id}` (`requests_json`, `response_json` payloads) | Exact `grant.expires_ms` (plus in-flight signing/completion completion); **never** evicted early | Future payload-only compaction eligible once `now >= grant.expires_ms` AND `op.state == 'COMPLETED'` AND `Authority::active_work == 0` (`Permit` drained); clears large `requests_json` / `response_json` blobs only. **Initial Step 2 adapter: retained until decommission** | Blocked if `now < grant.expires_ms` OR `op.state == 'RESERVED'` OR active `Permit > 0` | Retains `operation_digest`, `response_digest`, `completed_at_ms`, `payload_compacted='1'` tombstone so late retries fail deterministically without losing binding | Bounded by `MAX_GRANTS=10000`; `noeviction` + `maxmemory` latches fault cleanly on OOM |

### 4.3 No eviction and no TTLs

- `maxmemory-policy noeviction` is mandatory and verified on `create`, `open`, and coordinator checks.
- Redis `EX`/`PX` TTLs are **forbidden** on all issuer state (`grant`, `alloc`, `op`, `pending_mutation`, `authority`). Voucher expiration is checked explicitly against `grant.expires_ms`, and owner/worker draining uses `Authority::drain` + `REVOKING -> RETIRED`, never lock-key expiry.

---

## 5. Continuity, outage/restart, and future HA boundary (Section D)

### 5.1 Unified sequence vocabulary and continuity checks

Use ONE unambiguous counter pair across the entire codebase and contract:

- **Store sequence counter:** `meta.write_seq` (integer `1..=9007199254740991`, initialized to `1` at `explicit_create`). Attempted overflow past `9007199254740991` refuses cleanly (`ERR_CAPACITY` / `UnsafeClock`) without wraparound.
  - **Advances by `+1` on every mutating transition:** `enable_separated`, `stage_initial`, `activate_*`, `begin_revoke`, `finish_fence`, `retire`, `stage_successor`, `offline_retire_faulted`, `strict_open` (when advancing `last_now_ms` or setting `faulted='1'`), `register_and_allocate`, `reserve_and_lookup`, `commit_whole_response` (when changing domain state OR advancing `last_now_ms > previous`), and metadata-only `last_now_ms` updates on clean denials/clock-faults.
  - **Never advances on read-only queries:** `coordinator_issuer_store_check`, `allocation_at`, `status`, `generation_state`, `coordinator_binding`.
    (`continuity_check.lua` returns stored `last_now_ms` and generation bounds `[ws, we)` so the caller compares a fresh **post-response** trusted clock under a `1500ms` op deadline against `last_now_ms`, `wall_before`, and `we`, eliminating concurrent-writer clock-ordering false positives while strictly refusing true clock rollbacks and mid-RPC window expiry.)
- **Coordinator independent high-water mark:** `observed_write_seq` (in Coordinator RAM only).
  - **Initialized:** at `serve_coordinator` startup from Redis `meta.write_seq` (after verifying `pending_mutation` absent and `faulted=='0'`).
  - **Updated:** immediately after `activate_separated` completes, on periodic read-only `coordinator_issuer_store_check` runs (~250ms in `spawn_issuer_worker`, strictly isolated from `Cluster::tick()` replay Redis renewal), and before approving any restarted-issuer reattachment: coordinator requires `returned_write_seq >= observed_write_seq`, then updates `observed_write_seq = max(observed_write_seq, returned_write_seq)`.

**Distinction & honest continuity limits (never promise infallible rollback detection):**
1. `redis_run_id` identifies the **Redis process incarnation** (new 40-hex ID on every `redis-server` startup); `deployment_id` + `store_lineage` identify the **provisioned store generation**; `write_seq`/`observed_write_seq` bound **coarse monotonic counter progress**; `strict_open` checks **bounded structural consistency** — none of these alone provides a cryptographic integrity proof over every record if Redis itself was maliciously edited.
2. **Unobserved-write gap:** Because Coordinator samples `observed_write_seq` asynchronously (~every `250ms`), a sub-`250ms` rollback that happened to preserve `run_id` and keep `write_seq >= last sampled observed_write_seq` would not trigger a sequence-regression failure.
3. **Simultaneous snapshot rollback & reconnect:** A simultaneous host/VM memory snapshot restore reverting Redis RAM (`run_id` included), Coordinator RAM, and Issuer `/state` together cannot be defeated by in-band counters. A Unix-socket reconnect **never** establishes history continuity by itself.

### 5.2 Dual restart and gateway independence rules (Profile R)

- **Dual restart (issuer + memory-only Redis lost):** `strict_open` refuses startup (`Uninitialized` / `Storage`) against missing or mismatched `redis_run_id` / `store_lineage` and seals local anchor `terminal_reason = "history-lost"`. Offline decommission confirms all role stops via kernel `flock`. Because Profile R does not flush every rolling quota allocation to disk, same-`service_id` successor staging MUST preserve `rolling` (`quota_anchor_ms`, `quota_period_ms`, `quota`) unchanged and MUST wait until **`now >= protocol::quota_bounds(old, old.window_end_ms - 1).1`** (the end of the last reachable epoch inside `[old.window_start_ms, old.window_end_ms)`) before provisioning a fresh `deployment_id`, `store_lineage`, `redis_run_id`, and fresh keys.
- **Gateway redemption independence (`admin/src/separated.rs`):** `Cluster::tick()` renews gateways `a`, `b`, and Replay Redis (`/redis/redis.sock`) only. `Role::handle` (`challenge`/`grant`) MUST NEVER touch issuer Redis or wait on the issuer storage mutex, and `spawn_issuer_worker` MUST keep its `250ms`-bounded `/issuer-redis/redis.sock` client completely separate from Replay Redis connections so issuer-store outages only set `issuer_available = false` while already-issued tokens continue redeeming on A/B until fence or window expiry.

### 5.3 Future production HA / persistence option (Profile D — unimplemented)

Optional **Profile D** (persistent/replicated Redis) is explicitly **unimplemented** and excluded from Step 2–5 Profile R evaluation:

- Running two Redis containers on one laptop host does **not** provide fault-independent HA.
- Persistence (`AOF`/`fsync`), replication acknowledgments (`WAIT`), and safe failover/promotion are distinct problems: **Redis `WAIT` acknowledgments alone do NOT guarantee strongly consistent failover or prevent acknowledged-write loss.**
- Replication role (`role:master` / `role:slave`), process incarnation (`run_id`), and coordinator-authorized term are distinct facts that must not be conflated: an already-running replica promoted to primary can **retain its existing `run_id`** (which differs from the former pinned primary's `run_id` even though its own process ID did not reset on `REPLICAOF NO ONE`). Any future HA profile requires explicit primary term fencing and coordinator/ledger write-loss reconciliation.

---

## 6. Multi-issuer and signing concurrency boundaries (Section E)

1. **Initial Step 2–5 parity:** Keep **1 active issuer process**, **`worker = Semaphore(1)`**, and **`Mutex<Issuer>`** spanning `issue()`/`sign()` identical across SQLite (Profile S) and Redis (Profile R). Never enable parallel signing only for Redis and attribute the RSA gain to storage.
2. **Separate Multi-Issuer Gate:** Shared Redis enables multi-process state access, but safe multiple active issuers separately require: (a) Coordinator multi-slot enrollment `(issuer-1..issuer-k)` & extended `TF-LIFECYCLE-2G-1` contract; (b) per-operation `(owner_boot, owner_fence_seq)` ownership checks inside `reserve_and_lookup` and `commit_whole_response` Lua scripts so paused slow workers cannot overwrite successors; (c) guarded key distribution or per-signer `issuer_key_id` enrollment; (d) private admission/issuance request routing; and (e) coordinated drain across all `k` issuers before `RETIRED`.
3. **Separate Signing-Pool Gate:** Unlocking concurrent RSA inside 1 issuer (`Signer` shared outside `Mutex<IssuerStore>` behind bounded semaphore `K`) requires a separate explicitly labelled concurrency benchmark lane after single-worker S-vs-R storage attribution completes.

---

## 7. Finite verification matrix and benchmark handoff (Section F)

### 7.1 Finite correctness test matrix (Step 4 — verified cleanly on `271e9d3`, see [ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md))

All tests run in isolated local synthetic fixtures with no public ports or production fault endpoints:

| Matrix ID | Scenario & injection checkpoint | Code boundary exercised | Independent observation required for PASS |
| --- | --- | --- | --- |
| `RED-01` | Grant registration ACK lost before admission receives HTTP `200` | `register_and_allocate`, `app` retry | Exactly **1** `alloc.allocated` debit, identical `GrantAck` JSON on exact retry, `grants_count += 1`. |
| `RED-02` | Exact issuance crash recovery across all 9 checkpoints (`before-reservation` through `mid-delivery`, repeating `before-response-commit` 3x) | `reserve_and_lookup`, `Signer::sign`, `commit_whole_response`, `Authority` | Batch sizes `1` and `5`; exact bytes returned on retry; `0` new signings after `response-committed`; origin arrivals == redeemed tokens. |
| `RED-03` | Changed or invalid request inputs on registration/issuance (`A`: malformed/wrong shape/policy/digest/batch digest -> `400 INVALID_REQUEST`; `B`: unknown `grant_id` or wrong `voucher` -> `403 ADMISSION_DENIED`; `C`: valid shape & grant/voucher but conflicting `descriptor`/`operation_id`/batch bytes -> `409 ISSUANCE_CONFLICT`) | `protocol::validate_*`, `register_and_allocate`, `reserve_and_lookup` | Exact status matches existing Rust validator/server (`400`, `403`, or `409`), **`0` extra quota debit**, **`0` RSA signings**, existing `grant`/`op` bytes unaltered. |
| `RED-04` | Same-principal alias accounts (`accounts.json` distinct login codes -> same `admission_principal`) | `app` admission -> `register_and_allocate` | Alias cannot exceed shared `quota` (`5` tokens per period) -> `403 ADMISSION_DENIED`. |
| `RED-05` | Three independent clocks (`60s` quota, `30s` voucher, `120s` token, `1h` horizon) | `grant.expires_ms`, `quota_epoch`, gateway `TokenContext` | Expired voucher -> `410 EXPIRED` with **0** quota refund; valid retry across rollover charges original epoch; old valid `120s` token redeems while new epoch acquires. |
| `RED-06` | Issuer killed (`SIGKILL`) before observing any Redis error (`pending_mutation` absent) while `issuer-redis`, `coordinator`, `a`, `b`, `replay-redis`, `origin` stay continuous | `strict_open`, `spawn_issuer_worker`, `coordinator_issuer_store_check` | Gateways remain `200 ready` during issuer outage; old tokens redeem to `origin`; restarted issuer reattaches without re-activating/refilling and completes pending batch. |
| `RED-07` | Living issuer hits Redis timeout/EOF/`OOM`/`WRONGTYPE` -> durable `terminal_faulted=true`, plus faulted store retirement | `latch_fault`, `anchor`, `offline_retire_faulted` | Issuer closes `Authority` (`503 DEPENDENCY_UNCERTAIN`, `retry: "none"`); reconnect & issuer restart refuse `open`; A/B redemption stays `200 OK`; after `flock`-verified stop, `offline_retire_faulted` retires generation while keeping `meta.faulted='1'`. |
| `RED-08` | Redis restarted empty, OR injected lower `write_seq < observed_write_seq` / mismatched `run_id` | `coordinator_issuer_store_check`, Lua `run_id`/`store_lineage` guard | Coordinator disables `issuer_available` terminally; old & restarted issuers refuse all requests; no silent create/refill (within stated >250ms sampling bounds). |
| `RED-09` | Stop/restart **both** `issuer` and `issuer-redis` | `strict_open` + `/state/issuer-redis-anchor.json` + offline recovery | Startup fails closed (`history-lost`); offline successor refused while `now < quota_bounds(old, old.window_end_ms - 1).1`; `quota_anchor_ms` / `service_id` bypass rejected. |
| `RED-10` | `MAX_GRANTS` bound AND `noeviction` `maxmemory` `OOM` | `register_and_allocate`, `maxmemory` headroom | `MAX_GRANTS` -> `503 BUSY`/`ISSUANCE_BUSY`; `OOM` -> `503 DEPENDENCY_UNCERTAIN` + fault latch, **0** evicted keys, **0** partial response release. |
| `RED-11` | `fence` / `begin_revoke` during in-flight signing + paused stale issuer resume | `Authority::drain`, `finish_fence`, Lua `state` guard | `fence` waits for active worker; stale worker waking after `REVOKING`/`RETIRED` cannot commit or send HTTP `200`. |
| `RED-12` | Stop `a`, `b`, `coordinator`, or `replay-redis` | `Cluster::tick`, `separated-guard.lua`, origin barrier | Entire generation closes (`503`/`410`); origin barrier confirms `acceptance_closed=true`. |
| `RED-13` | Post-completion **`Allocation.reserved` parity** across lifecycle stages | `allocation_at`, `register`, `reserve`, `complete`, restart | After `register`: `allocated=count, reserved=0`. After `reserve`, after `complete`, after cached retry, and after clean issuer restart: **`allocated=count, reserved=count`** (`pending_op_tokens=0`), matching SQLite identically. |
| `RED-14` | Failed mid-script Phase-3 mutation + immediate issuer `SIGKILL` before local anchor write | `pending_mutation` in-store fence | Partial write aborts after setting `pending_mutation`; even without local `terminal_faulted`, `strict_open` and `coordinator_issuer_store_check` refuse startup/reattachment; `offline_retire_faulted` preserves `faulted='1'`. |
| `RED-15` | Inconsistent retained accounting & dangling indexes (deleted `alloc` with non-empty `alloc_grants`, dangling `idx:reg`/`op`/`vcomm`, `REGISTERED` grant with existing `op`, `COMPLETED` op with empty `response_json`) | `strict_open`, `register_and_allocate`, `reserve_and_lookup`, `allocation_at` | Every tested operation refuses with `ERR_STORAGE` and latches fault; zero silent re-creation at `0` quota or re-signing. |
| `RED-16` | Split anchor update failure after Redis `create` / `enable_separated` / `stage_successor` commit | `strict_open` vs `issuer-redis-anchor.json` | Simulated local disk failure leaves missing/stale anchor; `strict_open` fails closed without auto-repairing local anchor from Redis. |

### 7.2 Matched release-build workload manifest (Step 5 handoff)

- **Build equivalence:** Matched Cargo `--release` binaries built offline from identical verified source commits.
- **Container & resource accounting:** Report exact Docker CPU quotas, container `--memory` limits, Redis `maxmemory`, `128` PID limits, cgroup CPU + `memory.peak`, and Redis `used_memory`/`used_memory_peak` for **both `issuer` AND added `issuer-redis`** (plus driver CPU/RSS).
- **Workload parameters:** Batch sizes `1` and `5`; initial concurrencies `1` and `5` (optional `8` only if 250ms/1500ms supervision stays healthy without widening leases); five alternating paired batches (`<= 60s` per batch, `<= 45m` campaign total); explicitly labelled synthetic benchmark principals keeping normal 5-client demo quotas (`5`) untouched.
- **Required telemetry & provenance:** Offered, accepted, refused by exact code, timeout/`UNCERTAIN` counts; separate **new issuances/sec**, **cached exact retries/sec**, and **tokens/sec**; exact sample counts and non-averaged `p50`/`p95`/`max` per stage; source commit/dirty/bundle/image hashes.

### 7.3 Pre-scoring target freeze process

1. **Separate criteria:** Evaluate shared-state architectural correctness (`RED-01..RED-16` + declared `Profile R` loss contract) independently from raw throughput/latency.
2. **Collect matched `Profile S` release baseline first** (`--release`, single worker).
3. **Freeze the concrete minimum useful delta** in Step 5 config **before** executing/scoring `Profile R` batches; never adjust targets after observing outcomes, and publish failed/inconclusive batches verbatim.
