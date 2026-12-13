# Issuer shared Redis backend — Step 1 design and state contract

**Status:** Step 1 design and contract freeze (`13 December 2026`). **Unimplemented.**
SQLite WAL/FULL (`product/rust/issuer/src/ledger.rs`, `storage.rs`) remains the
working default backend. This document defines the architecture, state map, atomic
script contracts, retention rules, store-loss recovery boundaries, multi-issuer/concurrency
gates, and verification/benchmark plan before any Step 2 implementation begins.

Machine-readable companion contract:
[issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json)
(`TF-ISSUER-REDIS-STORE-1.0.0`, versioned independently from the historical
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
     to `65536` bytes; monotonic timestamps bounded by safe integer `9007199254740991`.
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
    fails schema/lineage verification, or hits Redis errors, it closes authority and
    refuses work (`DEPENDENCY_UNCERTAIN`). It never falls back to SQLite.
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
  `stage_successor`, `allocation_at`, `status`, `fault`, and read-only
  `store_continuity_check`. No generic `GET`/`SET` methods leak into `Issuer` or HTTP
  handlers.

### 2.3 Complete existing operation mapping

| Existing SQLite source (`issuer/src/`) | Proposed Redis store operation | Primary keys & Lua atomicity |
| --- | --- | --- |
| `storage::directory`, `storage::owner` (`issuer.lock`) | Keep `/state` `0700` dir + `issuer.lock` OS exclusive `flock`; store static `issuer-redis-anchor.json` (`0600`) | Local kernel lock + file fsync on `/state` |
| `Ledger::create` (`ledger.rs:112`) | `explicit_create`: inspect Redis (`CONFIG GET`, `INFO server/replication`), fail if prefix keys exist, write `meta`, initial `epoch`, `generation=CURRENT`, indexes, `write_seq=1`; write local `issuer-redis-anchor.json` | Single Lua create script (`EXISTS == 0` guard) + local anchor fsync |
| `Ledger::open` / `open_separated` (`ledger.rs:148-153`) | `strict_open`: read local `issuer-redis-anchor.json`, verify `INFO server run_id`, verify `schema_version`, `deployment_id`, `store_lineage`, `policy_digest/policy_json`, `faulted==0`, `now >= last_now_ms`, `epochs` invariant, `separated` binding if `ACTIVE` | Atomic Lua `strict_open_check` (updates `last_now_ms` or sets `faulted=1` on clock regression) |
| `Ledger::enable_separated` (`separated.rs:12`) | `enable_separated`: require `generation.state == 'STAGED'`, `grants_count == 0`, `separated == '0'`; set `meta.separated = '1'`, `meta.format_version = '3'`, update local anchor `separated = true` | Atomic Lua check-and-set + anchor sync |
| `Ledger::stage_initial` (`lifecycle.rs:25`) | `stage_initial`: verify `grants_count == 0` and `generation.state == 'CURRENT'`; set `STAGED`, remove `singleton:current_generation`, set `singleton:live_generation`, insert `authority:{gen}` and key uniqueness indexes | Single atomic Lua transition |
| `Ledger::activate_generation` / `activate_separated` (`lifecycle.rs:36`, `separated.rs:59`) | `activate_*`: require `STAGED`, `consumed=='0'`, `fenced=='0'`, `faulted=='0'`, valid window, monotonic clock; set `consumed='1'`, `state='ACTIVE'`, `(coordinator_boot, members_digest)` when separated; MUST finish before Redis claim guard activates | Single atomic Lua transition |
| `Ledger::coordinator_binding` (`separated.rs:52`) | `coordinator_binding`: `HGETALL authority:{gen}`, validate 32-hex boot & 64-hex members digest if `separated=='1'` | Read-only Redis read + Rust format check |
| `Ledger::is_managed`, `generation_state`, `fence_complete`, `check_generation_keys`, `status` | Read-only typed HGET/HMGET against `meta`, `generation:{gen}`, `authority:{gen}` | Read-only Redis read; checks `faulted==0` first |
| `Ledger::register` (`ledger.rs:311`) | `register_and_allocate`: Rust validates `RegisterGrant` & derives current `(epoch_id, start, end)`; Lua checks lineage/`run_id`/fault/clock/window/active, handles idempotent `idx:reg:{id}` retry within original `expires_ms`, checks `operation_id`/`voucher_commitment` conflicts & `MAX_GRANTS`, lazily creates/validates `epoch:{epoch_id}` & `alloc:{epoch_id}:{principal}`, atomically increments `allocated` iff `allocated + count <= quota`, writes `grant` (`REGISTERED`), indexes & `write_seq` | Single atomic Lua mutation (`register_and_allocate`) |
| `Ledger::reserve` + `Ledger::completed` (`ledger.rs:348,380`) | `reserve_and_lookup`: Rust computes canonical `descriptor`, `operation_digest`, `batch`; Lua checks fault/lineage/`run_id`/clock/window/active, loads `grant`, verifies `voucher_commitment`/`generation_id`/`descriptor_json`/`now < expires_ms`, handles idempotent existing `op:{grant_id}` (`COMPLETED` -> returns `response_json`; `RESERVED` -> `Pending`; mismatch -> `Conflict`), else inserts `op` as `RESERVED`, updates `grant.state='RESERVED'` and `alloc.reserved_tokens += count`; Rust validates any cached `IssueResponse` | Single atomic Lua read-or-reserve; RSA stays **outside** Lua |
| `Signer::sign` (`signer.rs:53`) | **Unchanged in Rust** outside any Redis script or multi-command Redis transaction | Local CPU inside `Issuer::issue` |
| `Ledger::complete` (`ledger.rs:421`) | `commit_whole_response`: Rust validates `IssueResponse` and canonical `wire` bytes; Lua checks fault/lineage/`run_id`/clock/window/active/`now < grant.expires_ms`, verifies exact `(grant_id, operation_id, operation_digest, requests_json)`, verifies exact `response_json` equality if already `COMPLETED`, else stores `response_json`, `response_digest`, sets `op.state='COMPLETED'`, decrements `alloc.reserved_tokens -= count` | Single atomic Lua commit **before** HTTP `200` release |
| `Ledger::begin_revoke` (`lifecycle.rs:42`) | `begin_revoke`: require `state IN {'STAGED','ACTIVE','REVOKING'}`, transition `generation.state = 'REVOKING'`, advance clock/seq | Atomic Lua transition |
| `Ledger::finish_fence` (`lifecycle.rs:61`) | `finish_fence`: require `state == 'REVOKING'`, set `state = 'RETIRED'`, `authority.fenced = '1'`, clear `singleton:live_generation`, clear active owner boot | Atomic Lua transition (only after confirmed drain) |
| `Ledger::retire` (`ledger.rs:467`) | `retire`: component mode `CURRENT | RETIRED -> RETIRED` | Atomic Lua transition |
| `Ledger::stage_successor` (`lifecycle.rs:69`) | `stage_successor`: offline maintenance after all role locks closed & `fence_complete == true`; checks same `service_id`/origins/`resource_id`/unchanged `rolling`, `generations_count < 256`, unique `generation_id`/`issuer_key_id`/`context_hash`/`nonce_hash`, preserves existing `epochs`, `allocations`, and `grants`/`ops`, inserts `STAGED` successor + `meta.current_generation`; updates `issuer-redis-anchor.json` | Atomic Lua transition + local anchor fsync |
| `Ledger::allocation` / `allocation_at` (`ledger.rs:477,487`) | `allocation_at`: verify `failed==0`, `now >= last_now_ms`, compute `epoch_id` in Rust, read `alloc:{epoch_id}:{principal}` -> `(quota, allocated, reserved_tokens)` | Read-only Redis read |
| `Ledger::fault` (`ledger.rs:460`) | `latch_fault`: set in-memory `failed=true`, close `Authority`, persist `terminal_faulted=true` to local `issuer-redis-anchor.json` (fsync), best-effort `HSET meta faulted 1` | Local fsync latch + best-effort Redis write |
| New coordinator check (`admin/src/separated.rs`) | `coordinator_issuer_store_check`: read-only Lua script run on `/issuer-redis/redis.sock` by `spawn_issuer_worker` before reattaching restarted issuer; verifies `run_id`, `deployment_id`, `store_lineage`, `generation_id`, `policy_digest`, `coordinator_boot`, `members_digest`, `state == ACTIVE`, `faulted == 0`, `write_seq >= last_seen_seq` | Read-only Lua script (`EVAL` without mutations) |

### 2.4 Redis key structure, canonical encodings, and indexes

All keys live in a dedicated Redis instance under prefix `tf:issuer:v1:{service_id}`:

- **Canonical encodings:** All binary/structural values (`policy_json`, `descriptor_json`,
  `ack_json`, `requests_json`, `response_json`) MUST be serialized via `tokenforge_protocol::canonical`
  (UTF-8, sorted keys, no whitespace/BOM/floats/non-ASCII, `<= 65536` bytes). Digests
  and IDs are exact lowercase hex (`32` hex for `deployment_id`, `store_lineage`,
  `generation_id`, `registration_id`, `operation_id`, `grant_id`, `principal`,
  `coordinator_boot`, `owner_boot`; `40` hex for Redis `run_id`; `64` hex for SHA-256
  digests/commitments/`epoch_id`/`issuer_key_id`; decimal ASCII unsigned integers
  `0..=9007199254740991` for timestamps and counters).
- **Primary hashes and singletons:** `meta`, `epoch:{epoch_id}`, `generation:{generation_id}`,
  `authority:{generation_id}`, `alloc:{epoch_id}:{principal}`, `grant:{grant_id}`,
  `op:{grant_id}`, `singleton:current_generation`, `singleton:live_generation`.
- **Exact uniqueness & query indexes (avoiding `KEYS *` scans on runtime paths):**
  - `idx:reg:{registration_id}` -> `grant_id` (prevents duplicate registration & supports idempotent `GrantAck` retry)
  - `idx:op:{operation_id}` -> `grant_id` (prevents reusing `operation_id` across grants)
  - `idx:vcomm:{voucher_commitment}` -> `grant_id` (enforces 1:1 voucher-to-grant commitment)
  - `idx:epoch_bounds:{start_ms}:{end_ms}` -> `epoch_id`
  - `idx:policy_digest:{policy_digest}` -> `generation_id`
  - `idx:issuer_key:{issuer_key_id}` -> `generation_id`
  - `idx:holder_secret:{sha256}` -> `generation_id` (protects both `context_hash` and `nonce_hash` against reuse)
  - `idx:grants_by_gen:{generation_id}` (Set of `grant_id`), `alloc_grants:{epoch_id}:{principal}` (Set of `grant_id`), `idx:grants_by_expiry` (ZSET scored by `expires_ms`, ready for explicit bounded compaction without TTLs).
- **Local anchor (`issuer-redis-anchor.json` on `/state`):** Stores `{schema_version, backend, separated, service_id, deployment_id, store_lineage, redis_run_id, current_generation, policy_digest, window_end_ms, last_known_epoch_end_ms, terminal_faulted, terminal_reason}` under `/state/issuer.lock` (`0600`). Missing or mismatched metadata is always a fatal error (`Uninitialized`/`Storage`), never an invitation to recreate state.

---

## 3. Atomic operations, idempotency, and ambiguous outcomes (Section B)

### 3.1 Common atomic script discipline

1. **Validate-before-mutate:** Every mutating Lua script performs ALL type checks
   (`TYPE key`), `INFO server` `run_id` verification, `deployment_id`/`store_lineage`
   verification, `faulted == '0'` check, clock monotonicity (`now >= last_now_ms`,
   `now <= 9007199254740991`), generation/window checks, uniqueness/conflict lookups,
   and `MAX_GRANTS`/`quota` bounds checks **before** executing the first business
   mutation (`HINCRBY`, `HSET`, `SET`, `SADD`, `ZADD`).
2. **In-script vs. Rust checks:**
   - **In Rust (before Lua):** JSON canonical decoding, schema shape validation,
     cryptographic checks (`batch_digest`, `descriptor_digest`, `operation_digest`,
     `voucher_commitment == sha256(voucher)`), epoch derivation from policy, `Signer::sign`,
     and `IssueResponse` response validation.
   - **Inside atomic Lua:** `run_id` / `store_lineage` match, `faulted` state, clock
     monotonicity & window boundaries, `generation.state == ACTIVE/CURRENT`,
     idempotency lookup (`idx:reg`, `op:{grant_id}`), conflict verification
     (`principal`, `descriptor_json`, `operation_digest`, `requests_json`), original
     `expires_ms` check (`now < expires_ms`), atomic `allocated + count <= quota`
     debit, `MAX_GRANTS` guard, and `REGISTERED -> RESERVED -> COMPLETED` transitions.
3. **Why SQLite-style rollback does not exist in Redis Lua:** Redis scripts execute
   atomically with respect to concurrent commands, **not** transactionally with undo
   rollback on mid-script errors (e.g., `OOM` under `noeviction` or `WRONGTYPE`
   after a prior write). Therefore:
   - Validate all key types and headroom before writing.
   - Configure container memory and Redis `maxmemory` with safety margin above
     `MAX_GRANTS * max_entry_footprint` (for `count=5`, 10,000 entries + indexes
     ~ 50–70 MiB; if configured up to `count=64`, memory budget scales to ~512 MiB
     or `MAX_GRANTS` is bounded proportionally) and enforce `grants_count < MAX_GRANTS`
     in Lua before writes.
   - Any runtime script error (`OOM`, `WRONGTYPE`, `NOSCRIPT`, socket timeout, EOF,
     truncated reply, or decoded corruption) triggers `Ledger::fault()`, persists
     `terminal_faulted=true` locally, closes `Authority`, and returns `DEPENDENCY_UNCERTAIN`
     (`503`, `retry: "none"`). It **never** falls back or continues.
4. **No RSA inside Redis:** All blind RSA-PSS operations run purely in Rust (`Signer::sign`)
   between `reserve_and_lookup` and `commit_whole_response`.

### 3.2 Pseudocode / decision specifications

Common atomic script result vocabulary (mapped by Rust to `LedgerError` / HTTP codes in
[issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json)):

- Success codes: `OK_NEW` (new registration), `OK_EXISTING` (idempotent registration),
  `OK_RESERVED` (fresh batch reservation), `OK_PENDING` (existing `RESERVED` batch),
  `OK_COMPLETED` (cached `IssueResponse`), `OK_COMMITTED` (response committed or identical
  already committed), `OK_TRANSITION` (lifecycle state transition committed).
- Refusal / fault codes: `ERR_DENIED`, `ERR_CONFLICT`, `ERR_CAPACITY`, `ERR_WINDOW_CLOSED`,
  `ERR_RETIRED`, `ERR_UNSAFE_CLOCK` (latches fault), `ERR_STORAGE` (latches fault),
  `ERR_FAULTED` (latches fault).

#### Operation 1: `register_and_allocate(request, derived_epoch_id, start_ms, end_ms, now)`
- **Preconditions & Reads:** Verify `meta` (`run_id`, `deployment_id`, `store_lineage`, `faulted == '0'`), generation `state IN {'CURRENT','ACTIVE'}`, `window_start_ms <= now < window_end_ms`, `now >= last_now_ms`. Look up `idx:reg:{registration_id}`.
- **Decision branches:**
  - If clock `now < last_now_ms` -> `HSET meta faulted 1`, return `ERR_UNSAFE_CLOCK` (latches local fault).
  - If `idx:reg:{registration_id}` exists -> load `grant:{gid}`; verify `principal`, `descriptor_json`, `ack_json` integrity; if `now >= grant.expires_ms` commit monotonic `last_now_ms` and return `ERR_WINDOW_CLOSED`; else commit `last_now_ms` and return `OK_EXISTING(ack_json)` (**zero extra quota**). Conflict on any mismatch -> `ERR_CONFLICT`.
  - If new `registration_id` -> check `EXISTS idx:op:{operation_id} == 0` and `EXISTS idx:vcomm:{voucher_commitment} == 0` (else `ERR_CONFLICT`), `grants_count < 10000` (else `ERR_CAPACITY`), `epoch_id == derived_epoch_id` (else `ERR_DENIED`). Validate existing `epoch:{epoch_id}` or `idx:epoch_bounds:{start_ms}:{end_ms}` matches `(start_ms, end_ms, quota)` (`ERR_STORAGE` on mismatch). Read `alloc:{epoch_id}:{principal}.allocated` (default `0`); if `allocated + batch_count > quota`, commit `last_now_ms` and return `ERR_DENIED`.
- **Linearization point:** Atomic Lua commit creating/updating `epoch`, `alloc` (`+batch_count`), `grant` (`REGISTERED`, original `expires_ms = min(now + voucher_ttl_ms, window_end_ms)` or `window_end_ms`), indexes, `grants_count += 1`, `write_seq += 1`.

#### Operation 2: `reserve_and_lookup(request, digest, canonical_descriptor, canonical_batch, now)`
- **Preconditions & Reads:** Verify `meta` (`run_id`, `lineage`, `faulted=='0'`), `now >= last_now_ms`, `state IN {'CURRENT','ACTIVE'}`, `window_start_ms <= now < window_end_ms`. Load `grant:{grant_id}` (`ERR_DENIED` if absent). Verify `voucher_commitment == req.voucher_commitment` (`ERR_DENIED`), `generation_id` and `descriptor_json` match (`ERR_CONFLICT`), `now < grant.expires_ms` (`ERR_WINDOW_CLOSED`). Inspect `op:{grant_id}`.
- **Decision branches:**
  - If `op:{grant_id}` exists: require `grant.state == 'RESERVED'` (`ERR_STORAGE` if not); require `operation_digest == digest` and `requests_json == canonical_batch` (`ERR_CONFLICT` if changed). If `op.state == 'COMPLETED'`, update `last_now_ms` and return `OK_COMPLETED(response_json)`. If `op.state == 'RESERVED'`, update `last_now_ms` and return `OK_PENDING`.
  - If `op:{grant_id}` absent: require `grant.state == 'REGISTERED'` and `grant.operation_id == req.operation_id`. Create `op:{grant_id}` (`RESERVED`, `requests_json`, `operation_digest`), set `grant.state = 'RESERVED'`, increment `alloc.reserved_tokens += grant.count`, `operations_count += 1`, `write_seq += 1`, return `OK_RESERVED`.
- **Linearization point:** Transition to `RESERVED` in `op:{grant_id}` + `grant.state = 'RESERVED'`.

#### Operation 3: `commit_whole_response(request, digest, batch, wire_response, now)`
- **Preconditions & Reads (after `Signer::sign` + rechecking `Issuer::authority` & `clock`):** Verify `meta` (`run_id`, `lineage`, `faulted=='0'`), `now >= last_now_ms`, `state IN {'CURRENT','ACTIVE'}`, `window_start_ms <= now < window_end_ms`. Load `grant:{grant_id}` (`now < expires_ms`, else `ERR_WINDOW_CLOSED`). Load `op:{grant_id}`; verify `operation_id`, `operation_digest`, `requests_json` match.
- **Decision branches:**
  - If `op.state == 'COMPLETED'`: verify `op.response_json == wire_response` -> `OK_COMMITTED`, else `ERR_STORAGE` (latches fault).
  - If `op.state == 'RESERVED'`: store `response_json = wire_response`, `response_digest = sha256(wire_response)`, `state = 'COMPLETED'`, `completed_at_ms = now`, decrement `alloc.reserved_tokens -= grant.count`, increment `write_seq += 1`, return `OK_COMMITTED`.
- **Response release invariant:** `server.rs` MUST receive `OK_COMMITTED` from Redis **before** serializing and writing HTTP `200 OK` bytes to the client/ingress socket.

#### Operation 4: Lifecycle transitions (`stage_initial`, `activate_*`, `begin_revoke`, `finish_fence`, `stage_successor`)
- **Preconditions & Reads:** Verify `meta` (`run_id`, `deployment_id`, `store_lineage`, `faulted=='0'`), clock `now >= last_now_ms`, current `generation:{gen_id}.state`, and `authority:{gen_id}` (`consumed`, `fenced`, `issuer_key_id`, `context_hash`, `nonce_hash`).
- **Decision branches:**
  - `stage_initial`: require `grants_count == 0`, `generation.state == 'CURRENT'`, unused `issuer_key_id`/`context_hash`/`nonce_hash`; transition `CURRENT -> STAGED`, clear `singleton:current_generation`, set `singleton:live_generation`, insert `authority:{gen}`, return `OK_TRANSITION`.
  - `activate_generation` / `activate_separated`: require `state == 'STAGED'`, `consumed == '0'`, `fenced == '0'`, `window_start_ms <= now < window_end_ms` (plus valid `coordinator_boot` and `members_digest` if separated); set `consumed='1'`, `state='ACTIVE'`, write coordinator binding, bump `write_seq`, return `OK_TRANSITION`.
  - `begin_revoke`: require `state IN {'STAGED','ACTIVE','REVOKING'}`; set `state='REVOKING'`, bump `write_seq`, return `OK_TRANSITION`.
  - `finish_fence`: caller MUST supply completed local/coordinator drain evidence; require `state == 'REVOKING'`; set `state='RETIRED'`, `authority.fenced='1'`, clear `singleton:live_generation`, clear `owner_boot`, bump `write_seq`, return `OK_TRANSITION`.
  - `stage_successor` (offline maintenance after all role locks closed): require `fence_complete == true`, `generations_count < 256`, unchanged `rolling` and service/origin fields, unique `generation_id`/`policy_digest`/`issuer_key_id`/`context_hash`/`nonce_hash`; insert epoch if new, insert `STAGED` generation + authority, update `meta.current_generation` and `singleton:live_generation`, preserve existing `epochs`/`allocations`/`grants`, bump `write_seq`, and update local `issuer-redis-anchor.json` (`fsync`), return `OK_TRANSITION`.
- **Linearization point:** Single atomic Lua transition on `generation:{gen}` and `authority:{gen}` (plus `fsync` of local anchor for `stage_successor`).

### 3.3 Unknown acknowledgment and safe retries

- **Unknown registration ACK (admission <-> issuer):** Client/admission retries the **exact**
  `RegisterGrant` (`registration_id`, `operation_id`, `voucher_commitment`,
  `admission_principal`, `descriptor`). Returns identical `GrantAck` within original
  `expires_ms`, or `EXPIRED` / `CONFLICT`, with zero duplicate allocation.
- **Unknown issuance ACK / transport drop:** Look at `holder-v2.json` & `sdk.ts`:
  transport disconnection (`TRANSPORT_UNCERTAIN`), `503 ISSUANCE_BUSY`, or `202 ISSUANCE_PENDING`
  carry `retry: "same-issuance"`, permitting the SDK to resend the exact `IssueRequest`
  (`grant_id`, `descriptor`, `voucher_b64url`, `blinded_requests_b64url`) within `ack.expires_ms`
  without consuming new allowance. If the server explicitly returns `503 DEPENDENCY_UNCERTAIN`
  (`retry: "none"`), the operation is marked terminal on that attempt and NO new allowance is
  inferred or silently started.
- **Ambiguous write in issuer <-> Redis:** Timeout/EOF during `register`, `reserve`, or
  `complete` latches `failed = true` and `DEPENDENCY_UNCERTAIN`. If the store actually
  survived on Redis and a separate restarted issuer safely reattaches (Section 5), an
  exact client retry reconciles whether `grant` or `COMPLETED` `response_json` committed.

---

## 4. Retention and cleanup policy (Section C)

### 4.1 Independent clocks (never collapse into one Redis TTL)

- **Quota epoch (`60s` default):** Governed by `floor((now - anchor) / quota_period_ms)`
  for rolling mode or `[window_start_ms, window_end_ms)` for fixed mode. Only admission
  registration debits it.
- **Voucher deadline (`30s` default, capped at `window_end_ms`):** Frozen into `grant.expires_ms`
  and `ack_json` at registration. Checked at registration retry, reservation, and completion.
  **Voucher expiry never restores quota.**
- **Token validity (`120s` default from gateway preparation, capped at `window_end_ms`):**
  Enforced by gateways + replay Redis (`PXAT` on spend keys through generation end + 30s).
  **Token expiry alone is NOT the issuer response-cache lifetime**: once tokens are finalized,
  gateways handle redemption independently, while the issuer response cache exists strictly for
  unfinalized/retrying issuance requests bound by `ack.expires_ms`.
- **Generation horizon (`1h` / `3600000 ms` default):** Global upper bound on all clocks for
  that generation.

### 4.2 State category retention and bounds table

| State category | Minimum lifetime | Cleanup eligibility condition | In-flight protection | Compact history / tombstone left | Behavior at configured bound |
| --- | --- | --- | --- | --- | --- |
| `meta` & lineage (`deployment_id`, `store_lineage`, `redis_run_id`) | Entire store lifetime | Offline decommission only | Never removed online | Singleton metadata | Singleton (O(1)) |
| `epochs`, `idx:epoch_bounds` | Until `now >= epoch.end_ms + guard_ms` AND zero live grants remain; **initial Step 2: full store lifetime** | Optional post-expiry epoch compaction after all referencing grants/ops are retired & compacted | Rejected if any `grant` in epoch has `now < expires_ms` or active worker holds `Permit` | Epoch summary may remain or be retained up to 256 generations | Initially retained; `stage_successor` & runtime accept within `MAX_GENERATIONS=256` |
| `generations`, `authority`, `idx:policy_digest`, `idx:issuer_key`, `idx:holder_secret` | Full store lineage (`MAX_GENERATIONS = 256`) | Offline store replacement only | Required while active OR as key-non-reuse proof across rotations | Full generation/authority record (`issuer_key_id`, `context_hash`, `nonce_hash` uniqueness) | Refuses `stage_successor` at `256` generations (`LedgerError::Capacity`) |
| `alloc:{epoch_id}:{principal}` & `alloc_grants` | At least until `now >= epoch.end_ms` + all grants in `(epoch, principal)` leave retry/in-flight window; **never** when 30s voucher expires! | Future online compaction only after `now >= epoch.end_ms + guard_ms` AND `reserved_tokens == 0` AND all referencing grants compacted/pruned; **initial Step 2: full store lifetime** | `reserved_tokens > 0` or `now < max(grant.expires_ms)` blocks cleanup | If pruned post-epoch, store epoch ceiling prevents re-opening expired epochs | Initially retained; bounded by `MAX_GRANTS=10000` |
| `grant:{grant_id}` + `idx:reg` / `idx:op` / `idx:vcomm` | Until `now >= max(grant.expires_ms, epoch.end_ms)`; commitments (`registration_id`, `operation_id`, `voucher_commitment`) MUST survive voucher expiry | **Initial Step 2 adapter: NO online deletion** (matches SQLite retention). Future compaction: payload fields cleared only after `now >= epoch.end_ms + guard_ms`, keeping commitment tombstones for active generation | Never pruned while `grant.state == 'RESERVED'` or worker `Permit` active or `now < grant.expires_ms` | Commitment indexes (`idx:reg`, `idx:op`, `idx:vcomm`) + `count` tombstone prevent rebinding/duplicate allocation | Hard cap `grants_count >= 10000` returns `LedgerError::Capacity` (`503 BUSY` / `ISSUANCE_BUSY`) |
| `op:{grant_id}` (`requests_json`, `response_json` payloads) | Exact `grant.expires_ms` (plus in-flight signing/completion completion); **never** evicted early | Future payload-only compaction eligible once `now >= grant.expires_ms` AND `op.state == 'COMPLETED'` AND zero workers active (`Permit` drained); clears large `requests_json` / `response_json` strings only. **Initial Step 2 adapter: retained until store decommission** | Blocked if `now < grant.expires_ms` OR `op.state == 'RESERVED'` with active worker | Retains `operation_digest`, `response_digest`, `completed_at_ms`, `payload_compacted='1'` tombstone so late retries still fail deterministically (`EXPIRED`/`CONFLICT`) without freeing commitment | Count bounded by `MAX_GRANTS=10000`; Redis `noeviction` + `maxmemory` OOM latches fault cleanly instead of silent eviction |

### 4.3 Explicit cleanup vs. Redis eviction & TTL prohibition

- **Mandatory `maxmemory-policy noeviction`:** Redis LRU/LFU/volatile eviction (`allkeys-lru`, `volatile-ttl`, etc.) MUST BE FORBIDDEN and verified at `create`, `open`, and coordinator continuity checks (`CONFIG GET maxmemory-policy == noeviction`). Silent eviction of an `alloc` or `grant` key would allow double-issuance within the same quota epoch.
- **No Redis `EX`/`PX` TTL on issuer state or owner locks:**
  1. Voucher deadline checks compare `now < grant.expires_ms` explicitly inside Lua; letting Redis TTL delete the `grant` key at `30s` would erase `voucher_commitment`/`registration_id` uniqueness and break `allocations` reconciliation while the `60s` quota period is still active!
  2. Expiring an owner lock TTL alone never revokes an issuer's in-memory RSA signing key or drains an in-flight `spawn_blocking` worker. Owner authorization and fencing remain governed by Coordinator short-lived leases + `Authority::drain` + atomic generation `REVOKING -> RETIRED` transitions.
- **Conservative initial Step 2 bound:** The initial Redis adapter explicitly retains grants, allocations, and payloads up to `MAX_GRANTS = 10000` (with container `maxmemory` sized above `10000` worst-case entries or a pre-calculated headroom check) and returns `LedgerError::Capacity` when full, rather than adding premature online TTL expiry.

---

## 5. Redis outage, restart, continuity loss, and recovery (Section D)

Initial candidate **Profile R**: **separate memory-only issuer Redis + one active issuer**,
no replica promotion, and **issuance unavailability accepted** after issuer-store history loss.
Disk persistence (`Profile D`) is **not** a prerequisite for evaluating Profile R.

### 5.1 Failure and restart matrix (Profile R)

| Failure scenario | Continuity evidence & detection | Effect on issuance & already-issued tokens | Authorized recovery boundary |
| --- | --- | --- | --- |
| **1. Issuer process dies;** Issuer Redis, Coordinator, Gateways A/B, and Replay Redis stay continuous | Coordinator keeps `issuer_redis_run_id`, `deployment_id`, `store_lineage`, `generation_id`, `policy_digest`, `last_write_seq`. Issuer restarts with new `boot` ID, reads `/state/issuer-redis-anchor.json` under `issuer.lock`, checks `INFO server run_id` and `strict_open` (`ACTIVE`, `faulted=0`). Coordinator runs read-only `coordinator_issuer_store_check` Lua and issues challenge/grant lease without re-activating. | Issuance pauses briefly until reattached; no re-allocation. Exact client retry (`register` -> `GrantAck`, `issue` -> re-signs `RESERVED` deterministically or returns cached `COMPLETED`). **Gateways A/B + Replay Redis continue redeeming already-issued tokens uninterrupted.** | Automatic authorized reattachment by **original continuously running** coordinator only (`separated.rs` `spawn_issuer_worker`). |
| **2. Issuer <-> Redis disconnect, timeout, `OOM`, or `WRONGTYPE`** | Issuer read/write/script fails or times out (`250ms` socket timeout). | Issuer immediately sets in-memory `failed=true`, persists `terminal_faulted=true` to `/state/issuer-redis-anchor.json` (`fsync`), attempts best-effort `HSET meta faulted 1`, closes its local `Authority` (`503 DEPENDENCY_UNCERTAIN`). **Never clears fault or resumes merely because Unix socket reconnects.** Gateways A/B token redemption continues. | Explicit offline operator inspection/retirement or coordinator generation fence (`REVOKING -> RETIRED`). |
| **3. Issuer Redis restarts, becomes empty, or is replaced** | New `redis-server` generates a fresh 40-hex `run_id`; empty store lacks `meta`. Both Coordinator (`coordinator_issuer_store_check`) and Issuer (`strict_open` + every Lua mutation checking `INFO server run_id == pinned_run_id` and `store_lineage`) detect mismatch immediately. Old running issuer process cannot accept replacement Redis because its Lua scripts assert pinned `run_id`. | Coordinator sets `issuer_available=false` terminally for this generation and stops reattachment. Issuance returns `503 DEPENDENCY_UNCERTAIN` / `410 GENERATION_RETIRED`. **Gateways A/B keep redeeming already-issued tokens** until window expiry or explicit fence. | Terminal issuance closure for this generation (`REVOKING -> RETIRED`). Empty store NEVER self-initializes or refills same-epoch quotas. |
| **4. State rollback (stale RDB/snapshot or older history)** | Coordinator remembers `last_observed_write_seq`; any restart changes `run_id`. Read-only `coordinator_issuer_store_check` refuses `write_seq < last_observed_write_seq` or `run_id` mismatch. **Explicit limitation:** an atomic host/VM RAM snapshot restoring identical Redis `run_id`, Coordinator RAM, and Issuer `/state` simultaneously cannot be caught reliably by software counters alone (do not claim infallible VM-rollback detection). | Same as #3 when detected (`run_id` or `write_seq` mismatch -> terminal issuance closure). | Terminal closure + offline epoch-safe recovery (#5). |
| **5. Both Issuer AND memory-only Redis restart (dual crash / total volatile loss)** | New Redis lacks `meta` and has new `run_id`; local `/state/issuer-redis-anchor.json` retains original `deployment_id`, `store_lineage`, `redis_run_id`, `window_end_ms`, `policy_digest`. Strict `open` refuses empty/mismatched Redis and latches `terminal_reason = "history-lost"` on disk. No service process can re-run `create` automatically. | Whole issuance path stays terminally closed (`Uninitialized` -> refuses boot / closed readiness). Gateways A/B (if alive with Replay Redis + Coordinator) continue until stopped/fenced; if whole host restarted, coordinator also starts clean and requires explicit operator fence/recovery. | **Epoch-safe offline recovery boundary:** Confirm all old containers (`coordinator`, `issuer`, `a`, `b`, `origin`) stopped (`flock` checks), mark old anchor retired. Staging a successor in Profile R **MUST NOT** reset `quota_anchor_ms` or pretend `service_id` is a brand-new uncharged service. Because Profile R keeps per-epoch allocations only in lost Redis RAM, staging a successor for the same `service_id` safely requires **`now >= protocol::quota_bounds(old, old.window_end_ms - 1).1`** (at least `old.window_end_ms`, extending through the end of the last reachable epoch inside `[old.window_start_ms, old.window_end_ms)`) with fresh `deployment_id`, `store_lineage`, Redis `run_id`, signing/context/nonce keys, and explicit operator provisioning. |
| **6. Authorized key rotation (`stage_successor`) under continuous store** | Offline maintenance (`retire-separated-after-stop` + `stage-separated-successor-after-stop`) executes under all role `flock` locks against continuous Redis (`run_id` unchanged). | Retires old `generation` (`RETIRED`, `fenced=1`), preserves all existing `epochs`, `allocations`, and `grants`/`ops` intact, verifies `next.rolling == old.rolling` and non-reused keys (`issuer_key_id`, `context_hash`, `nonce_hash`), stages new `generation` with `STAGED`. | Normal explicit operator `activate` on successor; previously allocated quota stays charged! |

### 5.2 Keeping gateway token redemption independent of issuer-store outages

- **Current verification against `admin/src/separated.rs`:**
  - `Cluster::tick()` (`separated.rs:865-876`) calls `self.renew_members("renew")` -> renews `a`, `b`, and **Replay Redis** (`separated-guard.lua`) ONLY. It makes **zero** RPCs to issuer or Issuer Redis.
  - Gateways A/B (`gateway/src/replay.rs`, `separated-claim.lua`) use **only** local `context.key`, `nonce.key`, `policy.json`, and **Replay Redis** (`/redis/redis.sock`). They never mount or query `/issuer-redis/redis.sock`.
  - `spawn_issuer_worker` (`separated.rs:994-1064`) runs on its own background thread and updates `issuer_available` (`AtomicBool`) **without** calling `Cluster::close()` on issuer outage.
- **Required implementation rule in Step 2–3:**
  - `Role::handle` on the issuer control socket (`challenge`/`grant` heartbeats) MUST NEVER touch the issuer storage mutex or make synchronous calls to `/issuer-redis/redis.sock`.
  - `spawn_issuer_worker`'s connection to `/issuer-redis/redis.sock` MUST use bounded `250ms` read/write/connect timeouts in its own mutex/thread, completely separate from Replay Redis connections, so an unresponsive Issuer Redis only flips `issuer_available=false` without stalling `Cluster::tick()`'s `250ms` gateway renewal loop.

### 5.3 Future production HA / persistence option (Profile D — unimplemented)

Optional **Profile D** (disk-backed `AOF` / `appendfsync always` or primary/replica failover) is explicitly **unimplemented** and **not** part of Step 2 initial evaluation:

- Running two Redis containers on one laptop host is **not** fault-independent HA.
- Standard Redis replication is asynchronous: failover after primary loss can drop acknowledged writes (for example, a committed `register` quota debit or `COMPLETED` response not yet replicated), and split-brain primaries can diverge (`run_id` changes on promotion).
- Adopting Profile D later would require a validated synchronous commit/WAIT policy or consensus store, strict primary epoch/term fencing in Lua, and reconciliation between acknowledged writes and Coordinator/Gateway state before promotion.

---

## 6. Multi-issuer and signing concurrency boundaries (Section E)

### 6.1 Parity rule for initial storage comparison

In Steps 2–5 initial storage benchmarking:
- Keep **1 active issuer process**, **`worker = Semaphore(1)`**, and **`Mutex<Issuer>`** spanning `issue()`/`sign()` identical across SQLite (Profile S) and Redis (Profile R).
- **Never** add multi-worker signing concurrency only to Redis and misattribute the combined cryptographic speedup to Redis storage.

### 6.2 Separate gate 1: multiple active issuers (later architecture extension)

Shared Redis state creates the data plane where multiple issuer processes *could* read/write common `allocations`, `grants`, and `ops`, **but shared storage alone does not make multi-issuer safe**. Future multi-issuer authorization requires ALL of:

1. **Coordinator multi-slot membership:** Enroll fixed/enumerated issuer slots `(issuer-1..issuer-k)` with distinct `boot` IDs, per-issuer challenge/grant leases, and an extended private contract (`TF-LIFECYCLE-2G-1` successor) rather than today's hard-coded single `issuer` role check (`["issuer", "a", "b"]`).
2. **Per-operation ownership & fencing inside Lua:** Extend `op:{grant_id}` with `(owner_boot, owner_fence_seq, claim_epoch)`. `reserve_and_lookup` atomically claims/transfers `RESERVED` ownership ONLY if no active live lease holds it (or on dead-owner takeover authorized by Coordinator), and `commit_whole_response` atomically rejects stale `owner_boot`/`owner_fence_seq` inside Lua so a paused slow issuer finishing RSA **cannot** overwrite a successor's `COMPLETED` entry or release stale results after lease loss.
3. **Key management:** Guarded access to the shared RSA key (or explicit per-signer `issuer_key_id` enrollment in `Policy`/`validate_issue` + gateway verification).
4. **Private HTTP routing & admission fan-out:** Ingress/app socket load balancing or health-aware routing across active issuer sockets.
5. **Coordinated global drain & retirement:** `fence` MUST wait for drain acknowledgments (or confirmed kernel process termination) from **all `k`** issuer slots before setting `RETIRED`/`fenced=1`.

### 6.3 Separate gate 2: bounded signing-pool parallelism (concurrent RSA inside 1 issuer)

Separately from multi-issuer, a single issuer process currently serializes RSA behind `Mutex<Issuer>` (`server.rs:216`). Unlocking single-issuer signing throughput in a **later, explicitly labelled phase** requires:
- Holding `Signer` (thread-safe `&Signer` with immutable key) **outside** any `Mutex<IssuerStore>`, acquiring a bounded signing semaphore (`K <= host logical cores`, e.g., 2 or 4), doing `reserve_and_lookup` -> drop storage lock -> parallel `Signer::sign` -> `commit_whole_response`.
- Comparing `(S with 1 worker)` vs `(R with 1 worker)` first, and evaluating `(S with K workers if pooled SQLite/WAL allows)` vs `(R with K workers)` in an explicitly separate concurrency lane so signing parallelism is never confused with storage cost.

---

## 7. Finite verification matrix and benchmark handoff (Section F)

### 7.1 Finite correctness test matrix (Step 4)

Every case runs in isolated synthetic Docker containers / local harnesses with no production fault endpoints or public ports:

| Matrix ID | Scenario & injection checkpoint | Code boundary exercised | Independent observation required for PASS |
| --- | --- | --- | --- |
| `RED-01` | Grant registration ACK lost before admission sees HTTP `200` | `IssuerStore::register` (`register_and_allocate`), `app` retry | Exactly **1** quota debit in `alloc`, identical `GrantAck` JSON on exact retry, `grants_count` incremented by `1`. |
| `RED-02` | Exact issuance recovery across `before-reservation`, `reservation-committed`, `sign-started`, `sign-completed`, `batch-signed`, `before-response-commit` (3x repeat), `response-committed`, `before-success-headers`, `mid-delivery` | `reserve_and_lookup`, `Signer::sign`, `commit_whole_response`, `Authority` | Batch sizes `1` and `5`. Committed bytes returned identically on retry; `sign-started` count `0` after `response-committed`; origin arrivals == redeemed tokens. |
| `RED-03` | Changed `operation_id`, blinded item order/bytes, `voucher`, `grant_id`, or `generation_id` on existing grant | `reserve_and_lookup`, `register_and_allocate` | `409 ISSUANCE_CONFLICT`, `0` additional RSA signings, unchanged `allocated` and `grants_count`. |
| `RED-04` | Same-principal alias accounts (`accounts.json` distinct login codes -> same `admission_principal`) | `app` admission -> `register_and_allocate` | Alias cannot exceed shared `quota` (`5` tokens per period) and returns `403 ADMISSION_DENIED`. |
| `RED-05` | Three independent clocks (`60s` quota, `30s` voucher, `120s` token, `1h` horizon) across boundary waits | `grant.expires_ms`, `quota_epoch`, gateway `TokenContext` | Expired voucher returns `410 EXPIRED` with **0** quota refund; valid retry after `60s` rollover charges original epoch; old valid `120s` token redeems while new epoch acquires. |
| `RED-06` | `SIGKILL` / stop `issuer` only while `issuer-redis`, `coordinator`, `a`, `b`, `replay-redis`, `origin` stay healthy | `open_separated`, `spawn_issuer_worker`, `coordinator_issuer_store_check` | Gateways stay `200 ready` during issuer outage; old tokens redeem to `origin`; restarted issuer reattaches without re-activating/refilling and completes pending batch. |
| `RED-07` | Disconnect / timeout / pause `issuer-redis` while `a`/`b`/`replay-redis`/`coordinator` healthy | `IssuerStore` fault latch + `/state/issuer-redis-anchor.json` | Issuer closes `Authority` (`503 DEPENDENCY_UNCERTAIN`), stays latched after socket returns; A/B token redemption on Replay Redis stays `200 OK`. |
| `RED-08` | Restart `issuer-redis` (empty) OR inject lower `write_seq` (rollback) / wrong `run_id` | `coordinator_issuer_store_check`, Lua `run_id`/`store_lineage` guard | Coordinator marks `issuer_available=false`; old & restarted issuer refuse all commands (`Uninitialized`/`Storage`); no silent recreate or quota refill. |
| `RED-09` | Stop/restart **both** `issuer` and `issuer-redis` | `strict_open` + `/state/issuer-redis-anchor.json` + offline recovery CLI | Startup fails closed (`history-lost`); offline successor refused while `now < old.window_end_ms`; `quota_anchor_ms` & `service_id` spoofing rejected; succeeds only past epoch boundary with fresh lineage & keys. |
| `RED-10` | Hit `MAX_GRANTS` bound AND inject `maxmemory` OOM / corrupted Redis key `TYPE` in isolated test container | `register_and_allocate`, `commit_whole_response`, fault latch | `MAX_GRANTS` -> `503 BUSY`/`ISSUANCE_BUSY` cleanly; OOM / `WRONGTYPE` -> `503 DEPENDENCY_UNCERTAIN` + durable `terminal_faulted=true`, **0** evicted keys, **0** partial response release. |
| `RED-11` | `fence` / `begin_revoke` during in-flight signing + paused stale issuer resume | `Authority::drain`, `finish_fence`, Lua `state` guard | `fence` waits for active worker completion; paused worker waking after `REVOKING`/`RETIRED` cannot commit or return HTTP `200`. |
| `RED-12` | Stop `a`, `b`, `coordinator`, or `replay-redis` | `Cluster::tick`, `separated-guard.lua`, origin barrier | Entire generation closes (`503`/`410`); origin barrier confirms `acceptance_closed=true` and reconciles exact count. |

### 7.2 Matched release-build workload manifest (Step 5 handoff)

- **Build equivalence:** Both Profile S and Profile R run matched Cargo `--release`
  binaries built offline from the same verified source commit (with identical optional
  instrumentation build when attribution is enabled).
- **Container & resource accounting:** Report exact Docker CPU quotas, `512 MiB` / `128` PIDs
  limits, and cgroup CPU + peak RSS for **`issuer` AND added `issuer-redis`** (plus driver CPU/RSS).
  Never omit the 15th container's memory/CPU footprint from Redis comparisons.
- **Workload parameters:**
  - Batch sizes: **`1`** and **`5`** tokens per issuance.
  - Initial concurrencies: **`1`** and **`5`** concurrent actors/drivers (optional **`8`**
    only if host maintains healthy 250ms/1500ms supervision without widening leases).
  - Five alternating paired batches (`S` then `R`, `R` then `S`), capped at `<= 60s` per batch
    and `<= 45m` campaign total.
  - **Valid quotas:** Preserve the normal demo `quota=5` in the 5-client acceptance demo.
    Higher-volume release benchmarks provision **explicitly labelled synthetic principals
    and grants** under a declared test policy; **never** mix them into 5-client acceptance
    claims, and **never** count `ADMISSION_DENIED` / `BUSY` fast refusals as throughput wins.
- **Required telemetry & provenance:**
  - Offered requests, accepted operations, refused by exact code, timeout/`UNCERTAIN` counts.
  - Distinct **new logical issuances/sec** and **cached exact retries/sec** alongside **tokens/sec**.
  - Separate `p50`/`p95`/`max` (exact sample counts, never averaged percentiles!) for
    registration, reservation, signing, completion, lookup, queue wait, and full SDK acquisition.
  - Source commit, clean/dirty status, Rust/TS bundle hashes, and Docker image IDs.

### 7.3 Pre-scoring target freeze process

No performance target or SLA is claimed today. Before Step 5 compares Profile S vs. Profile R:

1. **Separate criteria:** Evaluate **shared-state architectural correctness** (verified `RED-01..RED-12`
   plus declared Profile R loss policy) independently from **raw speed**. Speed never excuses a
   broken invariant.
2. **Collect matched Profile S release baseline first:** Run the release-build workload manifest
   (batch `1`/`5`, concurrency `1`/`5`) on Profile S (`--release`, single worker).
3. **Freeze the decision threshold before scoring Profile R:** Record a concrete minimum useful
   delta (e.g., absolute ms reduction in `registration+reservation+completion` and end-to-end
   p50/p95, or net CPU/memory efficiency headroom) in an immutable Step 5 pre-registration config
   **before** executing/scoring Profile R batches. Never retroactively adjust targets after seeing
   results, and report every failed or inconclusive batch verbatim.
