# T07.2 — optional SQLite stage attribution

This extends the accepted [initial pilot](T07_SQLITE_PILOT_RESULTS.md). It keeps
the same five clients, shared proxy, two gateways, separate issuer/origin, quota,
voucher/token clocks, SQLite WAL/FULL policy and ordinary demo telemetry.
No Redis issuer adapter or runtime storage default is changed.

## Reproduce on the prepared laptop

Keep Docker Desktop running. Node 24, the cached Rust 1.89 toolchain image,
Cargo volume, normal demo binaries and existing images must already be present.

```powershell
node product/scripts/build-issuer-storage-attribution.mjs --test
# Commit the measurement source before the actual run.
node product/scripts/measure-issuer-storage-pilot.mjs --attribution
node product/scripts/verify-issuer-storage-pilot.mjs PATH_TO_REPORT --require-pass
```

The build uses `--locked --offline`, no network, and a separate
`product/rust/target/t07-storage` directory. It does not replace default debug
binaries, build an image or regenerate media/offline bundles. The build manifest
binds Rust/contract/fixture source, toolchain image and instrumented binary hashes;
the run checks these bindings before starting. Reports also retain the initial
pilot's complete source, normal binary, image, clock and hardware provenance.

Only the measurement fixture mounts the alternate admin binary for the issuer.
Both `storage-measurement` at compile time and `TF_STORAGE_MEASUREMENT=1` at
runtime are required. Normal builds compile out these timers. The runtime wire
protocol, public routes, authorization decisions and ledger ordering stay the same.

## Exactly what each timer covers

All issuer timings use Rust monotonic `Instant`, integer microseconds. Receipt
summaries convert to milliseconds. HTTP/SDK timers remain actor-local monotonic
milliseconds. No clock subtraction is performed between containers.

| Field | Scope and limits |
| --- | --- |
| `registration_transaction` | Actual `transaction(...)` call for registration: BEGIN, in-transaction policy/SQL checks, allocation/grant writes and commit. Pre-transaction registration validation/encoding is outside it. |
| `reservation_transaction` | Actual transaction call authorizing/reserving the exact batch, including checks and commit. Cached retries still pass through this transaction and may write clock metadata. |
| `completion_transaction` | Actual whole-response transaction call, including checks, update and commit. Pre-transaction response validation/encoding is outside it. |
| `completed_lookup` | Post-reservation SELECT plus decoding and validating the stored response; `empty` for fresh work and `hit` for cached work. |
| `rsa_signing` | Existing `Signer::sign` call for five tokens, including validation, blind-sign calls and response construction/encoding checks. This is not a pure RSA-instruction timer. |
| `elapsed_us` | Issuer register/issue method scope, including authority checks and nested work; excludes queue wait, HTTP decode/encode, socket transfer and work after the method returns. |
| `queue_us` | Blocking-pool scheduling plus issuer mutex wait, captured just after lock acquisition. Excludes body parsing, capacity refusal and earlier HTTP/authority checks. |
| Cached retry HTTP | Same exact issuance envelope, after the original success, over the existing proxy/TLS transport; includes response transfer and equality digest check. |

Transaction wall time includes synchronization performed by the call but does
**not** isolate `fsync`, SQL engine time or physical disk time. No physical
power-loss, saturation/capacity or full HTTP-handler latency claim is made.
The dev/unoptimized issuer profile matches this demo baseline; results are not
optimized-release or production-capacity numbers.

Each operation emits one bounded, fixed-vocabulary record to a nonblocking
128-entry channel. A separate writer emits JSON to private issuer stderr and
releases the stderr lock between records so native audit events can continue.
The fixture accepts at most 128 records of at most 4096 bytes each.
Records contain a local numeric sequence, phase, durations and fixed outcomes,
never protocol grant/operation IDs, principals or payloads. These sequences
are measurement provenance, not application telemetry. Missing, malformed,
dropped, duplicated or extra records prevent PASS.

Instrumentation adds timer, allocation and channel overhead. Initial thread setup
is outside the core timer and inside its HTTP request. These samples are an
attribution run, not a causal speed comparison against the older uninstrumented
run. Future candidates must use comparable instrumentation.

## Workload and evidence

The initial pilot's 15 offered batch acquisitions, 75 allocated tokens and 15
fresh-batch origin deliveries remain. Each acquisition is followed by **one**
explicit retry of its already-completed issuance envelope, before the control
read and inside the original voucher deadline. There are no retries to select
passing samples or automatic allowance resets inside a period.

The fixture retains the envelope and original response digest only in private
client memory and never returns either. Capture copies the SDK's encoded byte
array and clones its response. This overhead is included in measured SDK and
issuance-HTTP times in this opt-in mode. The retry hashes the response and checks
byte equality. It does not blind another batch or ask for another grant.

PASS requires 45 sequential issuer operations: 15 registrations, 15 fresh issues
with lookup miss/signing/response commit, and 15 cached issues with lookup hit and
no signing/response commit. Groups follow the serial actor workload without
secret protocol identifiers. It also requires equal response bytes on all retries
and the original settled allocation, completion and independent delivery counts.
A cached retry here measures the normal retry path, not crash/recovery behavior.

Paired SQL sums combine reservation/completion within the same fresh operation;
they never add or subtract unrelated percentiles. With 15 samples the nearest-rank
p95 is the maximum. This finite pilot is not a tail-latency study.

Schema `tf-issuer-storage-attribution-1` optionally extends evaluation contract
`TF-ISSUER-STORE-EVALUATION-1.0.0`; original `tf-issuer-storage-pilot-1` receipts
and their declared unmeasured stages remain valid and unchanged.

Assess the measured transaction opportunity before freezing an absolute candidate
target or entering the conditional Redis implementation. Offline bundle and
recorded video remain deferred until Krish finalizes the demo.
