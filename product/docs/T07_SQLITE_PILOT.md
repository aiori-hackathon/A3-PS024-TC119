# T07.1 frozen contract and initial SQLite-backed acquisition pilot

Status: T07.1 complete; the initial real pilot passed. See
[results](T07_SQLITE_PILOT_RESULTS.md). Detailed storage attribution and Redis
evaluation/migration have not started.

Contract: [issuer-storage-evaluation-1.json](../contracts/issuer-storage-evaluation-1.json),
version `TF-ISSUER-STORE-EVALUATION-1.0.0`. This is an evaluation/state contract,
not a changed runtime protocol or an implemented Redis backend. The governing
[storage plan](T07_ISSUER_STORAGE_PLAN.md) remains authoritative for adoption.

## Frozen boundaries

The baseline is the current single-active Rust issuer using SQLite WAL/FULL.
No default service, public/private route, cryptographic suite, signing key policy,
quota schedule, lifecycle lease, replay Redis, presentation feature, image or
normal runtime binary is modified by this pilot tooling.

| Operation | Required contract |
| --- | --- |
| Explicit create | Offline provisioning of fresh state only; cannot be an open fallback |
| Strict open | Check known schema, policy/keys, ownership and history; absent/corrupt/unknown state refuses |
| Register and allocate | Exact immutable binding and one principal/service/epoch charge; original ack/deadline on retry |
| Reserve | Bind the exact ordered batch before RSA; ambiguous state is not a fresh operation |
| Lookup complete | Return the original complete response only for its exact still-authorized request |
| Complete | Commit the whole validated response before successful response release; never replace an old completion |
| Activate/bind | Consumed activation and coordinator/member binding survive the appropriate supported recovery |
| Reattach | New authorized issuer boot only under continuous original coordinator/A/B/replay authority and correct store lineage |
| Revoke/drain/retire | Close acceptance, settle/terminate required work, and record retirement before successor staging |
| Successor | Preserve the original rolling schedule and active-period budget; fresh keys do not restore forgotten quotas |
| Fault/clock | Latch unsafe/ambiguous storage and clock faults; no automatic reseed, backend fallback or dual-write |

The future adapter must cover all of these operations; moving voucher flags alone
is insufficient. Existing Ledger methods directly expose SQL and OS file
ownership to other issuer/lifecycle code. The pilot intentionally does not refactor
that functioning implementation before a useful measured need is established.

S is the current intact-ledger SQLite recovery contract. R is a separate,
memory-only issuer Redis with process-only recovery under continuous store.
D would add separately validated persistent Redis semantics. R/D are unimplemented.
Issuer-store loss cannot restart empty accounting or refill the same quota epoch.
A separate issuer store and replay store retain separate failure domains.

## What this initial pilot measures

The pilot uses the actual fourteen-service Compose topology and current Rust
binaries, SDK, holder keys, blinding/finalization, shared proxy, verified TLS,
admission, issuer and gateway/resource path. Only the five private client actors
use a benchmark-only entrypoint; the normal controller/actors and bundle stay intact.

Measurements use Linux actor-local monotonic time:

- `client.acquire()` duration, including fresh holder preparation, blinding,
  admission, issuance and finalization.
- Each completed or failed HTTP exchange offered during that acquisition:
  five preparation exchanges, one admission and one issuance for a success.
- Actor user/system CPU and RSS after the operation.
- Aggregate issuer-container cgroup CPU/lifetime peak memory where available,
  including native demo telemetry, role supervision, probe overhead and idle time.

The warm SDK setup/config fetch, login, host actor-RPC delivery, browser rendering,
startup, observation commands and the subsequent control redemption are outside
the acquisition stopwatch. First-crypto-call effects in the first measured
acquisition are retained, not silently discarded. Client progress is captured as
local milestones rather than emitted to the operator UI; native Rust demo event
logging remains enabled. Future candidates must use the same measurement mode.

HTTP timings include the CONNECT/TLS/network path, parsing and service work.
They are NOT backend-only handler timings. Admission and issuance are nested
exchanges within the same measured SDK operation, so their observed contribution
can be described, but cannot be called SQLite/fsync time. No storage speedup,
capacity/throughput, backend choice or pure-language conclusion follows from this
initial pilot alone.

Explicitly unmeasured here: registration/reservation/completion transaction
breakdown, fsync duration, backend-only handler time, cached-retry timing and
saturated throughput. Those remain T07.2 attribution work. Any later instrumentation
must preserve default behavior and report its own overhead/provenance.

## Valid workload and budgets

- Five existing synthetic principals A-E, quota five each per real 60-second period.
- Three consecutive actual periods; one five-token acquisition per principal per
  period: 15 offered batches and, if successful, 75 allocated tokens.
- Wait for a first period with at least 40 seconds left. Subsequent periods begin
  at their real boundaries with a 250ms guard. Never reset clocks, stores or quotas.
- Create a fresh tab-local wallet before each measurement, discarding unused old
  tokens without refund. Identity/login remains the same. The control read then
  uses a token from this newly acquired batch, not an older FIFO wallet entry.
- One real resource delivery per accepted batch: expected total 15 origin arrivals,
  15 handled responses and 15 shared Redis spends. Reconcile independent counters
  after each round and inspect settled SQLite counts after fencing/issuer exit.
- Sequential requests in this pilot. No claim that quota-limited, low-volume pilot
  timings demonstrate saturation or multiple-issuer capacity.
- Receipt PASS requires elapsed time within eight minutes. Bounded commands/timeouts
  prevent indefinite operations; cleanup time and actual elapsed time are reported.
- Record offered calls before waiting for actor responses. A lost/failed response
  remains a null measurement and an incomplete report, not a fabricated zero or a
  dropped trial. Stop on failure; no retry-to-green campaign.

The pilot does not pick an adoption target to suit its own results. After this
pilot and storage-stage attribution, freeze the absolute latency/capacity goal and
smallest useful improvement before scoring any Redis candidate.

## Provenance, storage inspection and privacy

Record source/config/actor-bundle and actual Rust-binary hashes, immutable image
IDs, Docker engine/kernel/architecture/CPU/RAM and issuer resource limits. Hardware
information is selected without host/user names. Power/thermal state is marked
uncollected. The cgroup namespace must be private before issuer-container metrics
are labelled as such.

The post-stop inspector mounts issuer state readonly and copies only bounded
regular SQLite database/WAL/SHM files to a private helper tmpfs. It outputs counts
and the persistent journal mode, then the helper is destroyed. Private ledger data
is not copied to the report or host evidence folder.

`FULL (2)` writer provenance is bound to the frozen production storage source and
binary. A post-stop reader's `PRAGMA synchronous` is not used as proof of the
writer's setting. Process tests do not demonstrate physical power-loss durability.

The report omits keys, vouchers, cookies, token bytes, private principals and
raw bodies. The benchmark build suppresses only the imported standalone client's
self-start guard so the exported unmodified proxy transport can be used once;
SDK, transport validation and cryptography are not replaced. The transformed
benchmark bundle gets its own recorded hash. This fixture is not packaged as a
normal client or exposed through a runtime HTTP command.

## Tooling and remaining gate

```powershell
node product/scripts/check-issuer-storage-pilot.mjs
node product/scripts/measure-issuer-storage-pilot.mjs
node product/scripts/verify-issuer-storage-pilot.mjs PATH_TO_REPORT --require-pass
```

The first script is a synthetic receipt-verifier check, not a performance run.
The second builds only a cached JS fixture, starts local owned resources, waits
across real periods, captures measurements, fences/stops the issuer, reads bounded
settled counts and removes its resources. No Rust install/build or image download
is required for this initial pilot on the prepared laptop.

The verifier checks sample/counter/epoch/budget consistency and recomputes published
summaries. It cannot cryptographically authenticate the machine or an unknown
report sender; hashes/checksums require the original trusted receipt.

T07.1 is complete after the contract/tooling/source identities are frozen and
checked. An accepted pilot starts T07.2 but does not complete storage attribution
or authorize a Redis migration. Media/bundle production remains deferred until
Krish confirms finalization.