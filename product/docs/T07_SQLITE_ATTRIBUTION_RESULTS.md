# T07.2 — SQLite attribution result

**PASS:** one bounded local run at clean source
`f9cb344f6246dc4a1dc33c91d84f93d158dcbcfe`, 13 December 2026 (India).

Exact [receipt](t07-sqlite-attribution-receipt.json) and
[SHA-256](t07-sqlite-attribution-receipt.sha256):
`ab16a3544d6b702ec1a6680b8876ba717e1b44a4e1c6a5c8b321e61d4aefc2f2`.
The original ignored copy is
`product/evidence/t07-issuer-storage-pilot-1797175994582/report.json`.
See [measurement scopes and reproduction](T07_SQLITE_ATTRIBUTION.md).

## What was confirmed

- Five fixed principals, three consecutive real 60-second quota periods,
  15 successful batch acquisitions of five tokens each.
- 15 explicit exact-envelope retries returned byte-identical completed responses.
- All 45 issuer timing records were present in order, with zero reported drops
  and no malformed/overflow records. Each cached retry had a lookup hit and no
  signing or response-completion transaction.
- Settled ledger: 75 allocated tokens, 15 grants, 15 completed operations,
  15 allocation rows, no pending operations, one generation. Retries created
  no additional allowance or issuance operation.
- 15 fresh-batch control reads reconciled to 15 independent origin arrivals,
  deliveries and replay-store spends; no active origin request remained.
- Service identities and the shared proxy were unchanged; authority remained
  ACTIVE during all rounds. Fence and owned-resource removal passed.
- SQLite WAL/FULL was retained. Writer FULL provenance comes from the bound
  storage source/build, not a post-stop reader connection's synchronous setting.
- All four normal demo binary hashes remained unchanged. No image, deployment
  bundle or recorded video was rebuilt.

## Timings from this run

Milliseconds, exact nearest-rank quantiles. A 15-sample p95 equals the maximum.
Reservation and lookup rows pool fresh and cached calls; queue pools all phases.

| Stage | Samples | Median | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Registration transaction | 15 | 4.689 | 8.499 | 8.499 |
| Reservation transaction, fresh + cached | 30 | 5.024 | 9.005 | 23.723 |
| Whole-response completion transaction | 15 | 4.525 | 10.013 | 10.013 |
| Completed lookup including decode/validation | 30 | 0.338 | 8.131 | 8.238 |
| Five-token signing method | 15 | 118.359 | 256.372 | 256.372 |
| Registration issuer core | 15 | 6.192 | 11.016 | 11.016 |
| Fresh issuance issuer core | 15 | 140.342 | 291.525 | 291.525 |
| Cached issuance issuer core | 15 | 14.125 | 43.476 | 43.476 |
| Blocking/mutex queue wait | 45 | 0.082 | 0.290 | 1.303 |
| Paired fresh reservation + completion transactions | 15 | 10.039 | 15.099 | 15.099 |
| Exact cached retry HTTP including equality check | 15 | 30.960 | 72.207 | 72.207 |
| SDK batch acquisition | 15 | 586.876 | 1258.108 | 1258.108 |
| Holder preparation HTTP | 75 | 17.169 | 42.279 | 57.839 |
| Admission HTTP | 15 | 25.048 | 47.542 | 47.542 |
| Fresh issuance HTTP | 15 | 160.071 | 318.018 | 318.018 |

Additional derived statistic from the same receipt: sum each acquisition's
registration, fresh reservation and completion transaction durations **before**
sorting those 15 sums. Median **15.938 ms**, p95/max **22.432 ms**, minimum
10.050 ms. This is a paired three-transaction wall-time sum, not a sum of separate
percentiles, a measured Redis improvement or isolated disk/fsync time.

## Interpretation and limits

In this sequential dev-build run the measured signing method costs substantially
more than the fresh issuance's two transactions. Queue wait is small for this
offered workload; this does not establish queue behavior at saturation.
The three transaction calls total about 16 ms at the median per acquisition.
Even treating their entire observed duration as removable is an optimistic
counterfactual: a replacement backend must still perform validation, atomic
state transitions, serialization and communication. A Redis swap cannot be
credited with removing signing or the client's preparation/finalization work.

This supports **retaining SQLite as the latency baseline** rather than assuming
it is the dominant bottleneck. A Redis candidate may still serve a concrete
shared-state requirement, with its separate store-loss contract. No Redis code
or candidate performance comparison has been implemented here. If a candidate
is pursued, freeze its useful absolute end-to-end target before scoring it;
the finite sequential pilot supplies no saturated-throughput target.

The earlier uninstrumented pilot had a 350.160 ms SDK median; this run had
586.876 ms. These are separate runs with different measurement overhead and
uncontrolled host/thermal conditions. They establish neither a regression caused
by these timers nor any SQLite/Redis or language speedup. This run includes the
fixture's response clone/digest capture and instrumentation. Do not pool the runs
or compare their percentiles as a controlled experiment.

The Rust issuer uses the dev/unoptimized profile. This is not a release-build,
production-capacity, browser-rendering or power-loss durability result. Pure
fsync and full HTTP-handler time remain unmeasured. The normal demo binary
retention checks do not imply that its historical binary hashes match newly
compiled instrumented artifacts.

Docker 29.10.1 on Linux x86_64/WSL exposed 12 CPUs and 8,156,631,040 bytes memory;
host CPU was an Intel i5-1235U. Issuer limits remained 512 MiB/PID 128/private
cgroup. Power and thermal state were not collected. Issuer cgroup CPU went from
490,955 to 5,175,465 microseconds, and lifetime peak memory from 16,502,784 to
19,218,432 bytes. Those include supervision, logging, probing and idle periods;
they are not per-sign CPU or process peak RSS.

The entire run took 145.833 seconds including startup, real-window waits and
cleanup. No passing samples were selected through reruns. The receipt verifier
checks internal consistency, hashes and declared evidence rules; it cannot
authenticate an unknown report sender or prove physical machine behavior.

## Verification and next gate

Issuer tests: 26 passed with the opt-in feature, 25 with default features;
one private process helper was intentionally ignored in each mode. Rustfmt and
cached offline build passed. Synthetic verifier regressions passed 11 original
pilot checks and 15 attribution checks. The original receipt and this real
receipt both passed `verify-issuer-storage-pilot.mjs --require-pass`.

T07.2 attribution is complete. T07.3 Redis implementation remains conditional;
its guarantee/cost decision is the next gate. Offline bundle and recorded video
remain deferred until Krish explicitly finalizes the demo.

Subsequent closeout: [the storage decision](T07_ISSUER_STORAGE_DECISION.md)
retains SQLite and does not undertake the conditional Redis candidate/comparison.
The measurements and receipt above remain unchanged.
