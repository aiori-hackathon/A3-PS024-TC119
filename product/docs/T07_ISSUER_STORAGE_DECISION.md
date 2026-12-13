# T07 storage decision: retain SQLite for the current deployment

Decision: **retain profile S, one active Rust issuer with SQLite WAL/FULL**.
Date: 13 December 2026. Decision baseline: `2e6a878` on
`krish/finals-holder-rust`. Owner: Krish Sonpal.

This follows the early-exit gate in the
[reviewed storage plan](T07_ISSUER_STORAGE_PLAN.md): a Redis implementation is
conditional on a useful measured opportunity or a concrete shared-state need.
It is not a mandatory feature to add after collecting the baseline.

## Evidence behind the choice

The [initial pilot](T07_SQLITE_PILOT_RESULTS.md) and
[detailed attribution](T07_SQLITE_ATTRIBUTION_RESULTS.md) both passed their
declared finite workloads. The latter reconciled 15 acquisitions, 15 identical
cached issuance responses, 45 issuer method records, 75 allocated tokens and
15 independent origin deliveries/spends across three real quota periods.

| Observation from the attribution run | Median | What it supports |
| --- | ---: | --- |
| Registration + fresh reservation + completion, summed within each acquisition | 15.938 ms | The observed wall-time budget of these three calls is small relative to this acquisition path. |
| Fresh reservation + completion, paired per issue | 10.039 ms | Fresh issuance transactions are not the largest measured issuance stage. |
| Existing five-token signing method | 118.359 ms | Signing/its validation work is a larger measured stage in this run. |
| Full SDK batch acquisition | 586.876 ms | Replacing issuer storage cannot be credited with eliminating client preparation, finalization or the complete transport path. |

Do not add or subtract the separate medians to estimate a speedup. The first row
was calculated by summing the three transaction durations for each acquisition
before sorting. Those durations include in-transaction application checks and
commit; they do not isolate disk synchronization or the incremental cost of
durability. A replacement store would still need equivalent accounting,
validation and atomic state transitions, plus its own communication costs.

This is a small sequential laptop pilot using an instrumented dev build. It is
enough to avoid an unsupported migration claim; it does not establish that
SQLite is faster than Redis, meets a production SLO or remains adequate at
saturation. There was no Redis candidate or matched SQLite-versus-Redis campaign.
Direct comparison of the incremental cost of durable recovery remains unmeasured.

## What remains deployed

| Component | Retained implementation |
| --- | --- |
| Issuer | One Rust issuer process, separate from gateways and origin |
| Issuer state | SQLite WAL/FULL on the existing private named-volume subpath |
| Gateways | Two separate Rust containers |
| Replay state | One Redis shared by those gateways |
| Clients and transport | Five separate SDK client containers, one common proxy and existing TLS ingress |
| Presentation controls | Existing supervised single-screen controller and actual Compose project |
| Total long-running containers | Fourteen; no issuer Redis is added |

SQLite is embedded in the issuer process, but its database files are on the
retained state volume. An issuer-process exit does not by itself delete that
volume. The existing recovery procedure still requires intact ledger state,
authorized reattachment and continuity of the original coordinator, both
gateways and replay store. The database alone is not proof that service authority
may resume. See [two-gateway runtime](TWO_GATEWAY_RUNTIME.md).

Normal issuer response ordering remains: register and charge the original quota,
reserve the exact batch, sign, commit the complete response, then release a
successful response. An exact, still-authorized retry can retrieve the committed
result without another allocation. Neither response delivery nor exactly one
physical execution of signing is guaranteed.

The issuer ledger and gateway replay store keep their different jobs. Issuer
SQLite is not replacing gateway Redis. Once credentials are issued, normal
resource redemption uses gateway verification and the replay store; an issuer
backend swap is not automatically a per-redemption latency improvement.

## Why not add an issuer Redis now?

A separate memory-only issuer Redis is a valid alternative for process-only
recovery while that store remains continuous. Accepting unavailability after its
loss is also a valid product choice. It is not equivalent to retaining an intact
disk-backed ledger. The current measurements do not demonstrate a useful
end-to-end performance gain sufficient to motivate implementing that alternative.

A correct candidate would have to preserve quota/grant/batch bindings, original
voucher deadlines, whole-response persistence, ownership and lifecycle rules,
fault history and explicit refusal after ambiguous store loss. It would add a
fifteenth container and another bounded dependency. We are declining this work
for the current scope, not claiming that those requirements are impossible.

Multiple active issuers remain a legitimate future reason for shared state.
The current deployment authorizes one active issuer. Adding a shared database
alone would not implement signer membership, stale-owner fencing, key access,
concurrent exact-response ownership, routing or coordinated retirement. The
[multiissuer gate](T07_ISSUER_STORAGE_PLAN.md#multiissuer-is-a-separate-gate)
remains required. Do not share the current SQLite file over a network volume or
start another issuer against it as an improvised scaling mechanism.

## Completion and explicitly unperformed work

| Plan part | Disposition |
| --- | --- |
| T07.1 contract, fixture and initial baseline | Complete, accepted finite receipt |
| T07.2 SQLite stage attribution and cached retry | Complete, accepted finite receipt |
| T07.3 conditional issuer Redis adapter | Not undertaken: adoption gate not met for the current scope |
| T07.4 candidate correctness/paired scoring | Not run: there is no candidate to score |
| T07.5 choose and document | Complete: retain S; no runtime migration/integration required |

PERF-01 now has a scoped storage measurement and explicit retention decision.
It has **not** acquired a matched marginal recovery-cost comparison. That
comparison is deferred with the unselected candidate; do not present it as PASS
or claim a measured Redis speedup. There is no frozen candidate performance
target because no candidate is being scored. Freeze an absolute useful target
before any future comparison, not after observing its winner.

Reopen the decision if a declared release-profile acquisition/throughput budget
is missed and matched measurements identify meaningful storage cost, or if a
concrete multiissuer/shared-state requirement is approved. Define its durability
and store-loss contract first, then use the original correctness/adoption gates.
A bounded release-profile measurement is a possible later performance task;
this decision does not replace binaries or promise its result.

## Validation and operational effect

This closeout changes documentation only. It relies on the accepted source-bound
receipts, feature/default issuer test results and checks already listed in the
attribution results; it does not relabel them as new deployment acceptance.
There is no changed runtime behavior requiring another full regression campaign.
Relative links and both receipt verifiers are checked for this closeout.

Startup and supervision remain as documented in
[presentation controls](PRESENTATION_CONTROLS.md):

```powershell
cd D:\aior3\A3-PS024-TC119
node product/scripts/serve-five-clients.mjs
```

Keep Docker running and the supervising terminal open. No new download or
storage migration is needed for this decision. Timed human rehearsals and a
physical network-disconnected laptop check remain the presenter's tasks.
Offline bundle and recorded video regeneration remain explicitly deferred until
Krish finalizes the current demo. Historical bundles and receipts stay unchanged.

## Candidate reopening update — 13 December 2026

Krish reopened the candidate evaluation to design a **separate shared issuer Redis
backend** (`Profile R`) for future multi-issuer and concurrent-load readiness while
preserving SQLite (`Profile S`) as the current working default.

- Step 1 (design & state contract freeze, **unimplemented**, revision `TF-ISSUER-REDIS-STORE-1.1.0`):
  [ISSUER_REDIS_DESIGN.md](ISSUER_REDIS_DESIGN.md) and
  [issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json).
- Historical `cb06af9` / `f9cb344` SQLite pilot and attribution receipts remain
  valid and unaltered. No Redis backend, container change, or release-build
  comparison has been implemented or scored yet.
