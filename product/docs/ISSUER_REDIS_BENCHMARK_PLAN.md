# Step 5 — Matched Release Benchmark Plan (Profile S vs Profile R)

Status: **Plan and pre-scoring thresholds frozen (`frozen-pre-r`) from clean `--release` Profile S baseline (`2f0b32b`); ready for paired `S` vs `R` execution.**
Default runtime deployment remains **SQLite WAL/FULL (14 containers)**.

This plan evaluates the laptop engineering tradeoffs of:

- **Profile S (SQLite):** One active Rust issuer with embedded SQLite WAL and `synchronous=FULL (2)` on the private state volume, recovering from intact authoritative ledger files.
- **Profile R (Redis):** The exact same Rust issuer, protocol, 1-worker semaphore (`Semaphore::new(1)`), and `Mutex<Issuer>` spanning RSA signing, backed by a separate memory-only `noeviction` Redis container over a `0600` Unix domain socket with terminal issuance closure on uncertain or lost store history.

**Correctness vs performance separation:** Store-loss contracts differ fundamentally between S and R. Process-only crash recovery exists in both under their declared boundaries, while R explicitly trades intact disk ledger recovery after store loss for a memory-only store. Neither profile is called durable against host power loss from laptop container tests alone. Step 4 verified `RED-01..RED-16` finite correctness boundaries separately (`step4-issuer-redis-correctness-receipt.json`); Step 5 measures matched `--release` performance without altering runtime code or loosening correctness checks.

## 1. Frozen Equal Build & Service Conditions

- Build target: isolated `product/rust/target/step5-storage/release` built offline and locked (`--release --locked --offline -j 2`) using `tokenforge-product-toolchain:rust-1.89.0`.
- Disabled dev/test features: **no `fault-injection`** and **no `storage-measurement`** in scored binaries; both S and R execute the exact same release binaries.
- Preserved artifacts: `product/rust/target/debug/`, `product/rust/target/release/` (T07/B01-B05 historical artifacts), `product/docs/step3-issuer-redis-acceptance-receipt.json`, `product/docs/step4-issuer-redis-correctness-receipt.json`, legacy `src/`, presentation media, and offline kit remain untouched.
- Service equality: single active issuer container (`--memory=512m`, `--pids-limit=128`, `--read-only`, `--cap-drop=ALL`, private cgroup namespace), live separated `coordinator` enforcing 200 ms supervision heartbeats (`1500 ms` lease), and `issuer-redis` constrained identically to Step 3/4 (`--maxmemory 33554432`, `--maxmemory-policy noeviction`, `--save ''`, `--appendonly no`, `--unixsocketperm 600`).

## 2. Two Separate Measurement Lanes

### Lane A — Issuer Adapter Backend Comparison (Primary Paired Comparison)

- **Topology per repetition half:** Real isolated separated fixture (`origin`, `redis`, optional `issuer-redis`, `issuer`, `a`, `b`, `coordinator`) plus a containerized Node 24 benchmark driver (`--cpus=2`, `--memory=1g`, `--pids-limit=128`, `--network=none`, `--read-only`) mounting `/admission` (`admission.sock`), `/issuer-public` (`issuer.sock`), and readonly `/config`.
- **Exact clock scope:** Timed intervals measure HTTP/1.1 forced-close request-response over local AF_UNIX sockets directly from the driver container to `tokenforge-admin serve-separated-role --role issuer`, including HTTP framing, protocol decode/validate, `Semaphore(1)` permit wait/refusal, `Mutex<Issuer>`, storage calls, RSA blind signing (for `/v2/holder/issue`), whole-response persistence, and HTTP response encode. Key generation, `@cloudflare/privacypass-ts` client blinding, and pre-registration setup for `issue_*` workloads are **outside timing** and recorded separately (`prep_ms`), as is response schema decode validation where noted (`excluded_from_request_timer`).
- **Principals & quota hygiene:** Each synthetic benchmark request uses a distinct freshly generated 32-hex synthetic `admission_principal` and unique `registration_id` / `operation_id` / `voucher`. Total grants per repetition half are strictly bounded (`<= 1,000`, well under the `10,000` `MAX_GRANTS` bound and `32 MiB` `issuer-redis` cap). Normal five-client demo quotas (`5`) and demo accounts are never modified or reset.
- **Pairwise alternation & warmup:** `5` paired repetitions in alternating backend order (`S-R`, `R-S`, `S-R`, `R-S`, `S-R`). Each half starts with a fresh volume/container instance and executes a fixed un-scored warmup (`5 register`, `5 issue b1`, `5 issue b5`, `5 cached_retry b1`, `5 cached_retry b5`, reported separately) before scored workloads.
- **Workloads (`issuer-redis-benchmark-1.json`):**
  1. `register_c1`: Closed-loop `POST /v2/private/register-grant`, `c=1`, `3000 ms` offer / max `120` requests (`5000 ms` drain). Isolates allocation + grant registration without RSA signing.
  2. `register_c5`: Fixed-rate open-loop scheduled `POST /v2/private/register-grant`, concurrency limit `5`, max `100` requests (`5000 ms` drain). Paced at fixed `target_rps` locked from the S baseline so contention and `503 BUSY` refusals are directly comparable.
  3. `issue_b1_c1`: Closed-loop `POST /v2/holder/issue`, `batch=1`, `c=1`, pre-registered grants, `4000 ms` offer / max `120` requests (`5000 ms` drain).
  4. `issue_b1_c5`: Fixed-rate scheduled `POST /v2/holder/issue`, `batch=1`, concurrency limit `5`, max `90` requests (`5000 ms` drain). Exercises single-worker `503 ISSUANCE_BUSY` behavior under equal limits.
  5. `issue_b5_c1`: Closed-loop `POST /v2/holder/issue`, `batch=5`, `c=1`, pre-registered grants, `4000 ms` offer / max `80` requests (`5000 ms` drain).
  6. `issue_b5_c5`: Fixed-rate scheduled `POST /v2/holder/issue`, `batch=5`, concurrency limit `5`, max `70` requests (`5000 ms` drain).
  7. `cached_retry_b1_c1`: Fixed `25` sequential exact retries of completed `b1` envelopes at `c=1`, verifying HTTP `200` and SHA-256 byte equality without creating new grants or new RSA signatures.
  8. `cached_retry_b5_c1`: Fixed `25` sequential exact retries of completed `b5` envelopes at `c=1`, verifying HTTP `200` and SHA-256 byte equality.
- **Denominators & statistics:** NEW issuances (`accepted_new_batches` / `accepted_new_tokens`), cached retries (`accepted_cached_retries`), `503 BUSY` / `ISSUANCE_BUSY`, other HTTP refusals (`400`/`403`/`409`/`410`/`5xx`), timeouts/`TRANSPORT_UNCERTAIN`, and `not_started` scheduler events are never pooled together. Throughput divides accepted successes by complete wall time including post-offer drain. Percentiles use exact nearest rank (`min`, `p50`, `p95`, `max`; `p99` suppressed whenever sample count `< 10,000`). Individual pair results are preserved and never averaged across percentiles.

### Lane B — Bounded End-to-End Release Slice (Descriptive, Separate From Lane A)

- **Scope:** One real 3-period rolling slice (`60s` quota epoch, `30s` voucher TTL, `120s` token TTL, `1h` generation horizon) per backend (`S` and `R`) reusing `FiveClientRuntime({ rolling: true })` with real TLS 1.3 ingress, shared CONNECT proxy, two gateways, replay Redis, coordinator, origin, and five isolated SDK client containers running the same Step 5 `--release` binaries.
- **Workloads per backend slice:** `15` actual 5-token SDK batch acquisitions (`75` allocated tokens), `15` exact cached issue retries (`1` per acquisition inside voucher TTL), and `15` real resource control reads reconciled strictly against independent origin arrivals (`15`), origin served (`15`), active origin requests (`0`), and replay-store spends (`15`).
- **Rule:** Lane B percentiles are **not** pooled with Lane A direct-socket samples or averaged across profiles.

## 3. Telemetry & Process Accounting Scopes

- Reported separately per container/process:
  - `issuer` cgroup `cpu.stat` deltas (`usage_usec`, `user_usec`, `system_usec`, throttling counters) and container `memory.peak` bytes (includes service startup/supervision/waiting, not pure request CPU or RSS).
  - `issuer-redis` (for R only) cgroup `cpu.stat` deltas, `memory.peak` bytes, and Redis `INFO memory` (`used_memory`, `used_memory_peak`, `used_memory_rss`, `maxmemory`, `noeviction`) + `DBSIZE`.
  - Node driver `process.cpuUsage()` deltas and `process.memoryUsage().rss`.
  - Docker container limits (`Memory`, `NanoCpus`/`CpuQuota`, `PidsLimit`, `CgroupnsMode`) and host/Docker daemon metadata. Power/thermal telemetry is reported as unavailable (`not-collected`) rather than fabricated.
- Safety & privacy: No private keys, tokens, vouchers, cookies, CSRF strings, or principal identifiers appear in any receipt or summary. All prefix-owned Docker containers, volumes, and networks are fenced and cleaned up on every exit path.

## 4. Two-Phase Pre-Scoring Threshold Freeze (Locked Before Scoring R)

Clean release Profile S baseline at `2f0b32b` (`issuer-redis-step5-baseline-s-1a2737f5118/report.json`, SHA-256 `43d15057b8397b31185bb31a8d0e24ea2ef8f88a303e206c3cfb9e8317e947cd`, `120` `register_c1`, `120` `issue_b1_c1`, `80` `issue_b5_c1`, `25+25` cached retries):

- `register_c1`: `p50 = 5.223 ms`, `p95 = 8.808 ms`, `126.60 req/s`
- `issue_b1_c1`: `p50 = 12.022 ms`, `p95 = 18.224 ms`, `51.45 batches/s`
- `issue_b5_c1`: `p50 = 23.751 ms`, `p95 = 58.208 ms`, `26.11 batches/s`
- `cached_retry_b1_c1` / `cached_retry_b5_c1`: `p50 = 4.800 ms` / `5.483 ms` (`192.09` / `162.35 retries/s`)

Scheduled `c=5` arrival rates locked from S `c=1` (~1.4x–1.55x S single-worker rate to create controlled overlap against equal `Semaphore(1)`): `register_c5 = 180 req/s`, `issue_b1_c5 = 80 req/s`, `issue_b5_c5 = 40 req/s`.

Pre-scoring performance adoption gate (**project engineering choice** to justify adding container #15 and switching from durable SQLite WAL/FULL to memory-only Redis with downtime on store loss; NOT an organizer/business SLO, and evaluated separately from shared-state capability):

- `register_c1` median `p50` improvement >= `2.0 ms` AND ratio `S/R >= 1.5x`
- `issue_b5_c1` median `p50` improvement >= `5.0 ms` AND `>= 20%`
- `issue_b5_c1` median throughput gain >= `20%`
- `issue_b5_c1` tail `p95` non-regression (`R/S <= 1.05x`)
- `issue_b5_c5` `503 ISSUANCE_BUSY` total across 5 pairs <= `S + 5`
- `Lane B` end-to-end 3-period rolling slice `PASS` on both backends without pooling metrics with Lane A.

A result where Profile R meets correctness parity yet fails these gain gates (`"no useful gain demonstrated"`) is an explicit valid decision input.

---

## 5. Addendum (`2026-12-14` Post-Measurement Follow-Up)

- **Throughput & `c=1` decomposition scope:** `new_batches_per_sec` / `new_tokens_per_sec` / `cached_retries_per_sec` measure **client-paced workload wall time** (HTTP duration + sequential validation + driver scheduling + drain), not isolated issuer capacity or reciprocal HTTP latency. At `c=1`, derived `outside_http_ms = wall_ms - sum(http_ms)` is meaningful sequentially, whereas subtraction is invalid for overlapping `c=5` intervals.
- **Verifier & driver hardening:** `verify-issuer-redis-step5.mjs` now checks scheduled arrival conservation (`stats.offered === expectedScheduledArrivals(spec)`), and `step5-lane-a-driver.mjs` enforces `pending-empty` / `incomplete drain` errors for future runs without altering historical `tf-issuer-redis-step5-1` schemas or frozen thresholds.
