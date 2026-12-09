# Local holder-v2 measurements - 9 December 2026

These are finite laptop measurements of the current holder-bound protocol.
The matched comparison completed all five pairs and its evidence verifier
passed, but its strict workload-completion state is **INCONCLUSIVE** because
the TS reference did not deliver every offered access request. No historical
regional-to-finals or general programming-language speedup is established.

## Matched verified TLS comparison

| Measurement | TS reference | Rust product |
| --- | ---: | ---: |
| Fresh issuance: 50 five-token batches, p50 / p95 | 1371.07 / 1738.07 ms | 17.33 / 40.53 ms |
| Exact issuance retry: 50 requests, p50 / p95 | 10.34 / 31.48 ms | 5.61 / 14.09 ms |
| Full access, max concurrency 1: delivered / offered | 119 / 125 | 125 / 125 |
| Full access, max concurrency 1: successful p50 / p95 | 63.40 / 100.00 ms | 34.69 / 44.96 ms |
| Full access, max concurrency 8: delivered / offered | 114 / 125 | 125 / 125 |
| Full access, max concurrency 8: successful p50 / p95 | 59.38 / 187.82 ms | 20.79 / 128.00 ms |

Quantiles above are recomputed from pooled raw successful observations, not
averages of batch percentiles. Six TS requests could not start while its
concurrency-one slot was occupied; eleven TS requests received BUSY at the
higher offered load. None of these seventeen attempts is counted as a
successful latency sample. The different completion populations prevent an
unqualified latency-speedup claim, especially at concurrency eight: one
individual pair even favored TS on successful p50. All refusals remain in JSON.

The ten fresh issuance requests per pair use identical authorization and blinded
request bytes in both lanes; responses and cached exact retries must match.
Issuance and retry timing is HTTP only, outside key generation, blinding and
private admission. Access includes nonce HTTP, client holder proof and the full
15-byte resource response. These stage percentiles must not be added together.

Both lanes passed twelve prerequisite checks in the scored campaign, covering
invalid proof, incorrect nonce MAC, corrupted RSA signature, wrong policy,
owner survival, copied-proof races, subsequent replay and lost Redis claim ACK.
Successful origin arrivals and independent Redis spend counters reconcile.
This finite set is not a comprehensive security certification.

### Conditions and limitations

- Actual TLS 1.3 with verified fixture CA/SNI and fresh HTTP/1.1 connections,
  using a common separate Node frontend and private Unix-socket backends.
  This is not production Nginx or browser timing.
- TS is a newly constructed benchmark-only holder-v2 reference using the
  existing Cloudflare library. It uses volatile issuance state; Rust uses its
  real SQLite WAL/FULL issuer. This measures these implementations with those
  different guarantees, not language cost alone.
- SQLite is on synthetic tmpfs. Persistent-disk fsync latency and power-loss
  durability are not measured. Driver, services and frontend share a two-CPU,
  1 GiB container. Redis has a separate uncapped CPU budget. The origin is a
  serialized counted fixture, not a production application.
- Five alternating pairs, 25 access samples per load/lane/pair, offered rates
  10/s and 40/s; maxima one and eight concurrent requests. Small sample sizes
  do not support p99 or broad capacity claims. No scored rerun was selected
  to conceal these incomplete TS outcomes.
- A fresh five-minute post-update clock prerequisite saw no backward steps.
  Product rollback protection and lease/timeout bounds were unchanged. This
  observation does not guarantee future clock stability.

Local evidence is `product/evidence/paired-a1a199e34faa/`: `report.md`,
`report.json`, `paired-results.json`, progress and the integrity manifest.
Its source hash is
`efa5b47c1138902b5f84754512fcccc3219ca836f5e99e161d3770a6b5a225f2`.
It records parent commit `3200b99` with dirty development source, rather than
pretending to be a clean release run. Credential-free raw evidence stays
ignored until explicitly selected for release; hashes provide integrity,
not independent attestation.

```powershell
node product/scripts/verify-paired-benchmark.mjs product/evidence/paired-a1a199e34faa
```

Integrity verification succeeds; `--require-pass` deliberately exits 2 for
this incomplete offered workload. Prior pilots and failed development
fixtures are separate and excluded.

## Independent optimized Rust load campaign

All ten frozen 1000-token batches completed, followed by the hostile workload.
Overall workload-completion state is **INCONCLUSIVE**, not a security failure
or a transport exception. All ten final observer snapshots were available and
reported ready. Each batch's actual Redis spends and origin arrivals match
its successful responses.

| Offered load | Delivered / offered | Successful access p50 / p95 | Other outcomes |
| --- | ---: | ---: | --- |
| Max concurrency 1, 20/s | 4982 / 5000 | 22.07 / 30.69 ms | 18 not started: capacity |
| Max concurrency 8, 80/s | 4884 / 5000 | 11.26 / 95.99 ms | 115 not started: capacity; 1 BUSY |

This is direct HTTP/1.1 over Unix sockets, not TLS. Do not pool it with the
TLS comparison above. Values are exact nearest-rank quantiles over raw
successful observations. Preparation, cryptography microbenchmarks and pilot
samples are separate. No p99 is claimed below 10000 successes per population.
The fixed workload was not reduced or rerun to conceal missed requests.

### Two-minute hostile workload and thirty-second drain

| Observed property | Result |
| --- | --- |
| Honest protected requests delivered | 240 / 240 |
| Invalid holder proofs | 480 / 480 ACCESS_DENIED |
| Incomplete-body peer attempts | 480 closed by the fixture deadline |
| Valid prepare requests | 960 / 960 accepted; these do not deliver the resource |
| Independent protected origin arrivals | 240 |
| Independent Redis spends | 240 |
| Instrumented pools drained | true |

The finite healthy-Redis hostile-workload safety check passed and every offered
honest request completed. Incomplete-body attempts are closed by the client's
bounded fixture deadline; this does not independently prove the gateway's
slow-client timeout. This is not Internet DDoS resilience or delayed-Redis
capacity evidence. The issuer, gateway, controller and fixture topology share
the same resource limitations described in the runbook.

Local evidence: `product/evidence/benchmark-98bbb64a6182/`. Its complete report
SHA-256 is
`664756da7b5755466f41fb1351dd9e3991470830ef9f619ca8c8794d1ac75b4a`.
The JSON retains all ten batches, primitive pairs, hostile outcomes,
counter evidence, readiness snapshots, CPU/RSS and original source/binary
identities. Its integrity/statistics verifier passed:

```powershell
node product/scripts/verify-benchmark.mjs product/evidence/benchmark-98bbb64a6182
```

These are development measurements with their original artifact identities.
After scoring, failure reporting was restricted to fixed categories to avoid
including assertion values, and the paired identity inventory was extended
to include the web dependency lock explicitly. Timed service/request logic
was unchanged; the measurements are not relabelled as runs of the final commit.
Historical adapters, delayed-dependency capacity, production-disk benchmarks,
native browser timing and the final offline rehearsal remain separate work.
