# T07 — issuer storage decision and shared-Redis evaluation

Status: closed at `816b3d2` with the [T07.5 retention decision](T07_ISSUER_STORAGE_DECISION.md);
reopened `13 December 2026` for shared-state design and contract freeze in
[ISSUER_REDIS_DESIGN.md](ISSUER_REDIS_DESIGN.md) and
[issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json)
(**unimplemented**; SQLite WAL/FULL remains the current working default).
T07.1 and T07.2 are accepted and preserved unchanged; implementation steps remain
gated. See
[pilot results](T07_SQLITE_PILOT_RESULTS.md) and
[attribution results](T07_SQLITE_ATTRIBUTION_RESULTS.md).
Reviewed baseline: `3eb3494` on `krish/finals-holder-rust`.
Owner: Krish Sonpal, the sole current developer.
Review: Astra 6 performed a read-only architecture/code review; no runtime tests
or implementation were performed as part of that review.

## Decision to take now

Keep the working SQLite deployment as the default. First measure whether its
storage cost materially affects acquisition. If it does, evaluate a separate,
memory-only issuer Redis with ONE active issuer and a declared store-loss policy.
Treat multiple active issuers as a later, separate architecture gate.

Krish's central point is correct: disk persistence is not required merely to
survive an issuer-process crash if a separate Redis process retains the state.
Accepting downtime after issuer-store loss is a valid design choice. It is a
weaker storage-loss recovery contract than the current durable ledger, so compare
those guarantees explicitly instead of calling the two configurations equivalent.

Do not replace SQLite merely because Redis is a separate service or presumed
faster. Do not require full disk durability before investigating the explicitly
weaker continuous-store Redis design. The purpose of T07 is to choose based on
useful measured performance, correctness and declared operational behavior.

## What exists today

| Concern | Current implementation |
| --- | --- |
| Regional issuer | Sealed in-memory voucher-digest inventory; not Redis-backed |
| Regional Redis | Gateway replay protection, explicitly volatile |
| Current issuer | Single active Rust issuer; SQLite WAL / synchronous FULL |
| Issuer accounting | Principal/service/quota-epoch allocation, immutable grant/ack, ordered batch reservation, exact completed response |
| Issuer lifecycle | Consumed activation, generation/retirement/key history, coordinator/member binding, fault/clock checks and exclusive ownership |
| Current redemption | Two Rust gateways share one separate volatile replay Redis |
| Current topology | Fourteen containers, one shared proxy, five clients and actual Compose grouping |
| Current clocks | Quota 60s; voucher 30s; token validity 120s; generation horizon one hour |
| Current recovery | Authorized issuer-only reattachment while original coordinator, both gateways and replay Redis remain continuous |

The current ledger therefore cannot be replaced by two voucher-status flags.
Its lifecycle and accounting invariants must move together.

Relevant source:

- [Regional voucher inventory](../../src/services/lab/src/issuer/vouchers.ts),
  [inventory implementation](../../src/services/lab/src/inventory.ts), and
  [regional Redis configuration](../../infra/redis/redis.conf).
- [Issuer ledger](../rust/issuer/src/ledger.rs),
  [schema](../rust/issuer/src/schema.sql),
  [SQLite storage/ownership](../rust/issuer/src/storage.rs),
  [signing/retry](../rust/issuer/src/signer.rs),
  [lifecycle](../rust/issuer/src/lifecycle.rs), and
  [separated authority binding](../rust/issuer/src/separated.rs).
- [Coordinator and issuer reattachment](../rust/admin/src/separated.rs),
  [topology contract](TOPOLOGY_DESIGN.md),
  [rolling windows](ROLLING_WINDOWS.md), and
  [presentation controls](PRESENTATION_CONTROLS.md).

## The storage contracts to compare

| Profile | Issuer process dies, store healthy | Store restart/loss | Durability claim |
| --- | --- | --- | --- |
| S: existing SQLite WAL/FULL | Original committed state/result can be reopened after authorized reattachment | Require authoritative intact ledger; missing/corrupt state never initializes itself | Current configured disk-backed policy; no claim that process-kill tests prove physical power-loss durability |
| R: separate memory-only issuer Redis | Same logical issuance can recover while that store and authority remain continuously valid | Issuance closes terminally on lost/ambiguous state; no empty restart or quota refill | Process-only recovery under continuous-store availability |
| D: persistent issuer Redis, optional later | As above with its checked persistence policy | Requires an explicit restart/rollback reconciliation design | Depends on actual acknowledged persistence, not the word AOF alone |

Profile R is a serious candidate under the user's accepted downtime tradeoff.
Profile D is optional, not a prerequisite for R. Redis documents multiple
persistence policies with different costs/loss windows; neither periodic AOF nor
snapshots should be described as equivalent to a verified synchronous commit.
[Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)

A store being in another container does not provide host-failure independence.
The initial comparison stays on this laptop/single Linux Docker host. Remote
multi-host operation, secure network transport and high availability require
separate design and evidence.

## State transitions and response ordering

```text
Register grant and atomically charge the principal's original quota epoch
    -> persist immutable grant, batch binding and original voucher deadline
Reserve the exact logical issuance
    -> record the exact ordered blinded batch before signing
Compute blind signatures outside storage transactions/scripts
    -> recheck time, generation and current authorization
Commit the complete immutable response
    -> only then release a successful HTTP response
```

A successful send does not prove client receipt. There is no reliable SENT state
that can replace storing COMPLETED before response release. After an interrupted
response, an exact authorized retry retrieves the original committed bytes.

An interrupted reservation may require signing again, using the same approved
key and identical ordered blinded requests. Current deterministic blind signing
supports the same mathematical responses. The promise is one logical issuance
and one quota charge, not exactly one physical execution of RSA.

Preserve these invariants for every backend:

1. Registration identity, private principal, voucher commitment, policy/key,
   generation, batch order/count/digest and acknowledgment bind immutably.
2. Exact registration/issuance retries do not charge another allowance.
3. Changed operations conflict; cached complete responses cannot be overwritten.
4. Expired vouchers do not refund quota; old exact retries keep their original
   deadline and original quota epoch across rollover.
5. Token validity remains independent of quota and voucher lifetime.
6. Generation/authority retirement, consumed activation and fault history cannot
   disappear because an owner lock or cache entry expires.
7. Store timeouts, partial/ambiguous writes, full storage and unknown formats
   produce refusal/uncertainty; they do not create success or a new ledger.
8. Retention is derived from quota/retry/retirement obligations. Expiring a voucher
   key must not delete principal accounting. No eviction of authorization state.
9. No online dual-write, silent fallback to another store, or live ledger reseed.
   The selected backend and its lineage are immutable for an active generation.

## What Redis loss must mean

A disconnected store is unavailable; an empty or rolled-back store after restart
is a history problem. Even with a fresh signing key, forgetting prior allocation
can issue a second allowance in the same quota epoch.

For initial profile R:

- Pin an explicitly provisioned store identity/incarnation and initialized schema.
- On store discontinuity or uncertain history, stop new admission and issuance.
- Never turn OPEN into CREATE, recreate a missing guard, reset quota counters or
  move the quota anchor as part of retry/restart.
- Remain unavailable until authoritative recovery or an independently reviewed
  epoch-expiry recovery policy exists. Waiting for a new period is not, by itself,
  a complete authorization/recovery implementation.
- Retain original gateway/replay continuity rules. Issuer-store outage need not
  stop already-issued token redemption if the independent replay Redis and both
  gateways/coordinator remain healthy. Global retirement remains an explicit
  coordinated operation.

No automatic Redis replica promotion, state restoration or same-generation Redis
restart is part of this first candidate. Redis replication is asynchronous by
default; replication acknowledgments alone are not a proof of strong consistency
or safe promotion. [Redis replication](https://redis.io/docs/latest/operate/oss_and_stack/management/replication/)

## Deployment separation

```text
Private admission -> Rust issuer -> issuer state store
                                      SQLite OR separate issuer Redis

Clients -> shared proxy -> TLS -> Rust gateways A/B -> protected resource
                                      |
                                shared replay Redis
```

Use a separate issuer Redis process/container for the candidate. Separate key
prefixes or Redis logical databases in the replay process do not isolate process
failure, memory pressure or blocking scripts.

The SQLite baseline remains 14 containers. A one-issuer Redis candidate adds an
issuer-store container: 15. A second physical issuer would add another container:
16, assuming the existing ingress is reused. Those counts are plans, not claims
that either new deployment already exists. Include the added store's CPU/RAM in
comparisons.

## Five implementation parts and gates

### T07.1 — freeze contracts, fixtures and budgets

Deliverables:

- Versioned private storage/authority contract mapping every operation above.
- Explicit S/R/D failure guarantees and safe restart behavior.
- Source, binary/image/config identities, actual laptop resource limits and
  current demo acceptance pointers.
- Valid benchmark identities/grants, bounded batch/concurrency settings and
  outcome categories. Keep token bytes, keys, vouchers and principal identifiers
  out of public reports.

Do not begin with a broad production refactor. Identify where Ledger exposes SQL
or file ownership directly and define an adapter boundary that preserves the
existing SQLite implementation. Any eventual interface must cover registration,
reservation/result completion and generation authority, not only key-value GET/SET.

Gate: model is coherent; initialization/open/recovery paths are separate; no
current profile, behavior or fallback artifact changed.

### T07.2 — measure the existing SQLite path first

Instrument bounded aggregate timings for registration, reservation, RSA signing,
complete-response commit, cached lookup/retry and queueing. Preserve the existing
storage policy and cryptographic code.

Measure three layers separately:

- Ledger/storage operation cost in the actual SQLite configuration.
- Backend private admission/public issuance latency, including authority checks.
- Full current SDK acquisition: holder preparation, blinding, proxy/TLS,
  admission, issuance and finalization. Resource redemption is a separate path.

Transaction duration is not automatically fsync duration. Record sync/storage
observations only when actually measured, with their provenance. Do not subtract
unmatched measurements and label the difference a pure disk or language cost.

After one bounded pilot, freeze an absolute acquisition/throughput target and the
smallest useful improvement before scoring. Do not invent a universal percentage
or change the target after seeing the winner.

Gate: if the available storage benefit is small relative to user-visible work,
retain SQLite and proceed to T07.5 with the measurements. No Redis implementation
is required to close T07 honestly.

### T07.3 — conditional single-active issuer Redis adapter

Only if T07.2 identifies a useful opportunity or a concrete shared-state need:

- Implement profile R in an isolated fixture first; keep SQLite the default.
- Reuse the same Rust protocol validation, signer, worker bounds and lifecycle
  authorization. Avoid comparing an incomplete Redis toy with the full SQLite
  service.
- Keep one authorized issuer owner and the current same-host ownership discipline.
  Bind mutations to approved generation/key/policy/store lineage and current
  owner authorization; preserve close/drain and coordinator reattachment checks.
- Use short, bounded atomic conditional storage operations. RSA remains outside
  Redis; scripts must not become long-running signing tasks.
- Validate all inputs/state before mutation and design explicit partial-write,
  OOM and ambiguous-result behavior. Redis atomic execution is not general
  SQL-style rollback after runtime errors. A multi-command script or transaction
  must not be assumed to undo prior writes on a later error.
  [Redis scripting](https://redis.io/docs/latest/develop/programmability/eval-intro/),
  [Redis transaction errors](https://redis.io/docs/latest/develop/using-commands/transactions/)
- Use bounded storage and no-eviction settings, restrictive private access, and
  generation-aware retention. Stop safely on store faults; no fallback writes.
- Keep issuer-store operations and outages outside the coordinator's critical
  gateway-renewal path. A slow issuer store must not block gateway leases.

Gate: the store contract is implemented, all changed local correctness checks
pass, and the current SQLite demo still passes its affected checks. No UI backend
switch or default migration yet.

### T07.4 — finite correctness and paired comparison

Run the local fixture matrix below before scoring speed. Reuse existing issuer
recovery/lifecycle helpers where possible; no runtime-facing fault controls.
Then compare S and R on matched workload, hardware and protocol. Label their
storage-loss guarantees beside the numbers. D is an optional separate profile if
stronger durability is actually required; do not silently enable persistence and
call it equivalent without validating acknowledgments/recovery.

Gate: all mandatory correctness observations pass. Any quota/refill/stale-owner,
partial-result or authority regression blocks adoption regardless of speed.

### T07.5 — choose, integrate and document

Write an explicit decision: retain S, adopt R with its declared limitations, or
require stronger shared storage before migration. Publish all finite campaign
outcomes and uncertainty, not a selected best run.

Adopt a candidate only with useful repeatable improvement or a concrete supported
shared-state requirement, correct recovery semantics, acceptable resource cost,
and a complete operating/retirement procedure. Integration must rerun the affected
rolling, two-gateway, privacy, Compose, resource and holder-demo checks. Preserve
the known-working baseline until the replacement is accepted.

Update the active docs and start/log commands. Offline bundle and video production
still wait for Krish's explicit finalization instruction; do not regenerate them
merely because a storage experiment completes.

## Bounded local correctness matrix

| Case | Required evidence |
| --- | --- |
| Before/after grant registration; acknowledgment lost | One quota charge; original grant/ack or explicit refusal |
| Before reservation, after reservation, during signing | No replacement allowance; exact operation retained |
| Before/after whole-response commit; response lost | No partial batch; original complete bytes recovered only after authorized retry |
| Changed request/order/key/policy; duplicate requests | Conflict/refusal or identical saved result, with no extra quota |
| Alias concurrency | Same principal shares the period's single budget |
| Quota boundary and original voucher expiry | Independent clocks; original grant remains charged to its original epoch; no refund/refill |
| Owner credential validity | Valid old token can redeem across rollover; expired contexts cannot extend themselves |
| Issuer death and authorized restart | Continuity of original coordinator/A/B/replay store proven; no repeated activation |
| Paused owner resumes after expiry/replacement | No stale result commit or release based on expired authority |
| Issuer Redis timeout/restart/empty/rollback | Issuance closes; no implicit initialization or same-epoch refill |
| Store full/write/script error | No successful uncommitted result; ambiguous history fences issuance |
| Retirement during signing | No stale completion; fence only after required drain/termination evidence |
| Replay Redis/coordinator/gateway continuity lost | Existing terminal generation closure remains enforced |

Use batch sizes 1 and 5 at signing/commit checkpoints. Repeat the sign/commit
ambiguity boundary three times, not the entire campaign repeatedly. Observe quota,
logical operation/result, physical signing and client/origin outcomes separately.
Process termination tests are not physical power-loss tests.

## Laptop-sized benchmark protocol

- One pilot; then five paired alternating-order batches per selected load.
- Start at concurrency 1 and 5; add 8 only if the host sustains it without
  undermining supervision. Report throttling/queueing instead of widening leases.
- Cap a measured batch at 60 seconds and the scored campaign at 45 minutes.
  Stop early on correctness failure; record the incomplete outcome.
- Preserve quota 5 and all three clocks for the five-client demonstration. It
  provides only 25 newly allocated tokens per minute across those principals.
  Never obtain thousands of fast successes by silently resetting their budgets.
- Higher-volume backend fixtures must provision explicitly labelled synthetic
  benchmark principals/grants under a declared capacity policy. Keep them out of
  the five-client acceptance claim. Log offered work and valid logical issuances.
- Report successful operations/s and tokens/s separately, success/error latency
  distributions separately, p50/p95 with actual sample counts, queueing/timeouts,
  and issuer/store/driver CPU/RSS. Distinguish new issuance from cached retries.
- Report every paired batch and individual percentile summaries; do not average
  percentiles, count fast refusals as speedups or suppress failed runs.
- Use the same current holder protocol, key size, real signatures, batch sizes,
  container limits, paths and host. This is not a Rust-versus-TypeScript benchmark.
- Keep event logging mode equal across candidates and measure the normal demo
  mode separately if the backend pilot disables telemetry for diagnosis.
- Long commands may run unattended with bounded reports. Sleep between meaningful
  checks; do not repeatedly poll or rerun successful regressions without a reason.

Proposed output: `product/evidence/t07-issuer-storage-<run>/` with source/config
identities, declared store-loss contract, workload manifest, raw bounded timing
samples, outcome counts, machine/resource provenance, correctness observations,
and an immutable JSON/checksum report. A human-readable summary must clearly say
PASS, FAIL or INCONCLUSIVE and which profiles were actually implemented.

## Multiissuer is a separate gate

A shared store makes common state accessible; it does not authorize additional
signers. Multiple active issuers require:

- One approved logical issuer policy/key and guarded key distribution/access.
- Explicit coordinator membership per issuer boot, readiness, capacity and
  original-expiry authorization. The current one-issuer socket/role is insufficient.
- Operation ownership with fencing checked at reservation, completion and response
  release. A paused worker may finish RSA physically but cannot release results
  based on obsolete ownership. Redis lock expiry alone cannot revoke its key.
- Immutable exact responses and safe ambiguous-result reconciliation; a stale
  owner cannot overwrite a successor's committed result.
- Global retirement/drain for every admitted signer and preserved quota/clock
  schedule across reattachment and generation rotation.
- Private routing/load distribution and independently observed concurrent tests.

Prove the single-active adapter first. Consider two issuers only after signer
saturation, a throughput target or an availability requirement justifies the
added protocol/lifecycle complexity. Sharing a SQLite file over a network volume
is not the proposed multiissuer plan. A shared transactional SQL service is a
possible later alternative if durable multiwriter state becomes the real need;
adding another database now is outside this bounded decision.

## File map for the eventual implementation

| Area | Existing files / proposed work |
| --- | --- |
| State contract and SQLite mapping | issuer `ledger.rs`, `schema.sql`, `storage.rs`; new private store contract/adapter modules if gated |
| Signing/retry flow | issuer `signer.rs`, `server.rs`; identical validation and commit-before-response across backends |
| Authority and owner binding | issuer `lifecycle.rs`, `separated.rs`; admin `separated.rs`; reviewed private contract version changes when needed |
| Isolated store fixture | new bounded T07 scripts/modules under `product/scripts/` and issuer tests; no production fault endpoints |
| Recovery checks | `check-issuer-recovery.mjs`, `check-two-gateways.mjs`, `check-ledger-persistence.mjs` where applicable |
| Performance evidence | reuse bounded benchmark/report helpers after checking they measure the current storage comparison correctly |
| Topology/Compose integration | `separated-runtime.mjs`, `five-client-runtime.mjs`, `five-compose.mjs`; add issuer Redis only after acceptance |
| Final affected acceptance | rolling, presentation, privacy and relevant authority checks; document exactly what was run |

No runtime files, state, keys, containers, storage defaults, branches or media
are changed by this plan. Implementation begins with T07.1/T07.2, not migration.
