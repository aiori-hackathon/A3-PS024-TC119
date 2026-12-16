# TokenForge Issuer Redis — Step 5 Matched Release Benchmark Results

**Campaign verdict:** **`PASS`** (all integrity, parity, telemetry, and cleanup checks passed in `1064.94s` = `17.75 min`, inside the `45 min` cap on clean frozen commit `39ff4cde30a8d27850d6b5c0fc1549d9d6bbfdf3`).
**Pre-scoring performance adoption gate:** **`target_met: false`** (`5/6` criteria met — failing the full gate; closed-loop `issue_b5_c1` client-paced throughput rose `+12.70%` vs the frozen `>= 20%` gate, and the descriptive `14`-container S vs `15`-container R rolling slices showed no end-to-end Redis speedup).
**Working default unchanged:** SQLite WAL/FULL (`14` containers) remains the default deployment; Step 6 backend selection and final default decision have not started.

- **Benchmark plan & frozen thresholds:** [ISSUER_REDIS_BENCHMARK_PLAN.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/ISSUER_REDIS_BENCHMARK_PLAN.md)
- **Frozen manifest (locked pre-`R` in `39ff4cd`):** [issuer-redis-benchmark-1.json](../contracts/issuer-redis-benchmark-1.json)
- **Tracked sanitized receipt:** [step5-issuer-redis-benchmark-receipt.json](step5-issuer-redis-benchmark-receipt.json) · [SHA-256](step5-issuer-redis-benchmark-receipt.sha256) (`be000d0e5cdd4c799aa7b6fe2d931912588864d444f59a61255d7f7343920134`)
- **Unmodified raw campaign copy:** `product/evidence/issuer-redis-step5-1a273818d40/report.json`
- **Clean release S-only baseline (`2f0b32b`, `43d15057`):** `product/evidence/issuer-redis-step5-baseline-s-1a2737f5118/report.json`
- **Prior correctness boundary (`RED-01..RED-16`):** [ISSUER_REDIS_CORRECTNESS_RESULTS.md](ISSUER_REDIS_CORRECTNESS_RESULTS.md) · [step4-issuer-redis-correctness-receipt.json](step4-issuer-redis-correctness-receipt.json)

---

## 1. Guarantee & Scope Comparison (Side-by-Side)

Both profiles ran identical compiled `--release` binaries (`tokenforge-admin`, `tokenforge-issuer`, `tokenforge-gateway`, `tokenforge-example-app`, `tokenforge-operator`, `separated-fixture`) from `product/rust/target/step5-storage/release` (`--locked --offline`, **no `fault-injection`**, **no `storage-measurement`**), with equal single-worker constraints (`worker = Semaphore(1)` and `Mutex<Issuer>` spanning RSA signing), equal protocol validation, and equal `512 MiB` / `128`-PID issuer limits:

| Dimension | Profile S (SQLite) | Profile R (Issuer Redis) |
| --- | --- | --- |
| Long-running topology containers | `14` | `15` (adds dedicated `issuer-redis`) |
| Store technology | Embedded SQLite WAL (`synchronous=FULL (2)`) on retained `/state` volume | Separate `redis@sha256:7f7d30b...` over `0600` UDS, memory-only (`noeviction`, `32 MiB`) + `/state/issuer-redis-anchor.json` |
| Process-only issuer crash (`SIGKILL`) | Reopens intact ledger after authorized reattachment while original cluster stays continuous | Same continuous-store crash recovery boundary (`RED-06`) |
| Store restart / history loss | Refuses missing/corrupt ledger without self-reinitializing; requires intact disk ledger | Closes issuance terminally (`history-lost` / `retired-history-lost`); gateways/tokens remain valid until expiry (`RED-07..RED-09`) |
| Unclaimed scope | Laptop container runs do **not** certify physical power-loss durability, cross-host HA, multi-issuer scaling, or production capacity | Same laptop container limits apply; no multi-issuer or parallel signing pool enabled |

**Hardware & environment observed:** Driver Node `v24.22.1` on Windows `10.0.26300` (`12` logical CPUs, Intel i5-1235U, `16,832,090,112` bytes host RAM); Docker `29.10.1` Linux x86_64/WSL2 (`6.18.58.1`, `12` CPUs, `8,156,626,944` bytes memory). Power/thermal telemetry was not collected (`power_and_thermal_state: "not-collected"`). Host thermal throttling and background laptop scheduling affect absolute speeds across runs. Normal `product/rust/target/debug/` binary hashes remained untouched (`normal_binaries_unchanged: true`), and source digests stayed clean throughout (`dirty: false`, `unchanged_at_finish: true`).

---

## 2. Lane A — Issuer HTTP/Adapter Comparison (`5` Alternating Pairs)

Scope: Direct HTTP/1.1 AF_UNIX calls (`Connection: close`) from a hardened containerized Node 24 driver (`--cpus=2 --memory=1g --pids-limit=128 --network=none --read-only`) to `tokenforge-admin serve-separated-role --role issuer` under live `200 ms` coordinator supervision (`ACTIVE`), excluding pre-workload client keygen, `@cloudflare/privacypass-ts` blinding, and `issue_*` pre-registration setup (`prep_ms = 36,316–45,883 ms` per half). Every request used a distinct synthetic 32-hex `admission_principal` (`370` grants per half vs `10,000` `MAX_GRANTS`). Warmup (`5` per stage, `25` ops/half) was run separately and excluded from scored stats.

**Throughput scope & capacity limits:** Published Lane A throughput values report **successful batches or tokens per complete client-paced workload wall time** (`wall_ms`, covering `httpPostUnix` through response receipt, sequential post-receipt `validateAck` / `validateIssueResponse` + response SHA-256 checks, driver event-loop scheduling, and finite post-offer drain). This is a valid client-paced workload metric, **not** isolated issuer service capacity or the reciprocal of per-request HTTP latency; even identical driver code does not have constant outside-HTTP runtime overhead across runs. Short fixed-count workloads (`70–120` requests), `worker = Semaphore(1)`, and closed-loop driver pacing cannot be extrapolated to sustained production capacity. Percentiles are exact nearest rank (`p99` suppressed below `10,000` samples) and are **never averaged** across pairs.

| Workload | Batch / Conc | Model | S p50 (ms, 5-pair spread) | R p50 (ms, 5-pair spread) | Paired `S/R` p50 Ratio (min..med..max) | S Throughput | R Throughput | Paired `R/S` Tp Ratio (min..med..max) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `register_c1` (no RSA) | `1` / `1` | closed (`<=120`, `3s`) | `5.198` (`4.447..5.469`) | `1.367` (`1.333..1.725`) | **`3.33x`** (`3.13..4.00`) | `127.77 req/s` | `290.21 req/s` | **`2.19x`** (`1.94..2.84`) |
| `register_c5` (no RSA) | `1` / `5` | `180 req/s` (`100` cap) | `5.326` (`5.097..7.242`) | `1.891` (`1.638..1.926`) | **`3.00x`** (`2.70..3.78`) | `145.04 req/s` | `179.71 req/s` | **`1.24x`** (`1.09..1.66`) |
| `issue_b1_c1` (`1` RSA) | `1` / `1` | closed (`<=120`, `4s`) | `11.954` (`11.484..15.620`) | `4.445` (`4.242..5.137`) | **`2.71x`** (`2.60..3.04`) | `49.39 b/s` | `104.03 b/s` | **`2.09x`** (`1.89..2.27`) |
| `issue_b1_c5` (`1` RSA) | `1` / `5` | `80 req/s` (`90` cap) | `12.832` (`11.040..17.337`) | `5.527` (`4.664..10.062`) | **`2.65x`** (`1.10..3.06`) | `57.68 b/s` | `78.44 b/s` | **`1.36x`** (`1.05..1.76`) |
| `issue_b5_c1` (`5` RSA) | `5` / `1` | closed (`<=80`, `4s`) | `18.763` (`17.772..23.402`) | `12.331` (`11.769..13.706`) | **`1.52x`** (`1.30..1.78`) | `39.05 b/s` (`195.3 tok/s`) | `44.01 b/s` (`220.1 tok/s`) | **`1.15x`** (`0.97..1.41`) |
| `issue_b5_c5` (`5` RSA) | `5` / `5` | `40 req/s` (`70` cap) | `20.899` (`19.815..24.136`) | `13.434` (`12.377..14.530`) | **`1.64x`** (`1.46..1.67`) | `32.42 b/s` (`162.1 tok/s`) | `38.81 b/s` (`194.1 tok/s`) | **`1.20x`** (`1.19..1.43`) |
| `cached_retry_b1_c1` | `1` / `1` | fixed `25` retries | `4.501` (`4.257..6.225`) | `1.393` (`1.215..1.810`) | **`3.52x`** (`2.35..4.80`) | `211.98 ret/s` | `639.11 ret/s` | **`3.46x`** (`1.98..4.67`) |
| `cached_retry_b5_c1` | `5` / `1` | fixed `25` retries | `4.775` (`3.934..7.544`) | `1.443` (`1.334..1.608`) | **`3.23x`** (`2.49..5.55`) | `163.23 ret/s` | `662.29 ret/s` | **`3.66x`** (`2.83..5.18`) |

### Tail (`p95`), NEW Totals, `503 BUSY` Accounting, and Refusal Latencies (`5` Pairs Combined)

All workloads had **`0` protocol refusals (`400`/`403`/`409`/`410`/`503 DEPENDENCY_UNCERTAIN`), `0` timeouts/uncertain failures, `0` `not_started` drops, `0` retry byte mismatches, `0` un-reconciled `reserved_operations`**, and every late in-flight completion during the `5s` drain (`1–2` ops/rep on `c=5`) was retained inside `wall_ms` and raw records.

| Workload | S Accepted (NEW / Retries) | R Accepted (NEW / Retries) | S `503 BUSY` | R `503 BUSY` | S `p95` (med of 5) | R `p95` (med of 5) | Refusal `p50` (S / R) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `register_c1` | `600` reg (`0` tokens) | `600` reg (`0` tokens) | `0` | `0` | `8.021 ms` | `3.187 ms` | — |
| `register_c5` | `398` reg (`0` tokens) | `498` reg (`0` tokens) | `102` (`20.4%`) | `2` (`0.4%`) | `8.435 ms` | `2.954 ms` | `0.742..0.915` / `1.114..2.021 ms` |
| `issue_b1_c1` | `600` (`600` tokens) | `600` (`600` tokens) | `0` | `0` | `21.431 ms` | `6.903 ms` | — |
| `issue_b1_c5` | `319` (`319` tokens) | `433` (`433` tokens) | `131` (`29.1%`) | `17` (`3.8%`) | `19.957 ms` | `11.447 ms` | `0.958..1.304` / `2.058..2.714 ms` |
| `issue_b5_c1` | `400` (`2,000` tokens) | `400` (`2,000` tokens) | `0` | `0` | `30.314 ms` | `29.873 ms` | — |
| `issue_b5_c5` | `275` (`1,375` tokens) | `339` (`1,695` tokens) | `75` (`21.4%`) | `11` (`3.1%`) | `35.920 ms` | `24.696 ms` | `0.920..1.191` / `0.747..1.009 ms` |
| `cached_retry_b1_c1` | `0` NEW / `125` retries | `0` NEW / `125` retries | `0` | `0` | `6.456 ms` | `2.305 ms` | — |
| `cached_retry_b5_c1` | `0` NEW / `125` retries | `0` NEW / `125` retries | `0` | `0` | `7.869 ms` | `2.146 ms` | — |

### Per-Pair Breakdown of Primary Comparison (`issue_b5_c1` & `issue_b5_c5`)

| Pair (Order) | `issue_b5_c1` S (`p50` / `tp`) | `issue_b5_c1` R (`p50` / `tp`) | `issue_b5_c5` S (`acc`/`70`, `busy`, `p50`) | `issue_b5_c5` R (`acc`/`70`, `busy`, `p50`) |
| --- | --- | --- | --- | --- |
| 1 (`S -> R`) | `18.149 ms` / `40.28 b/s` | `12.113 ms` / `53.94 b/s` | `57/70`, `13 BUSY`, `21.190 ms` | `67/70`, `3 BUSY`, `14.530 ms` |
| 2 (`R -> S`) | `17.772 ms` / `42.74 b/s` | `13.706 ms` / `41.48 b/s` | `56/70`, `14 BUSY`, `19.815 ms` | `67/70`, `3 BUSY`, `13.434 ms` |
| 3 (`S -> R`) | `18.981 ms` / `39.05 b/s` | `11.769 ms` / `43.36 b/s` | `57/70`, `13 BUSY`, `20.334 ms` | `68/70`, `2 BUSY`, `12.377 ms` |
| 4 (`R -> S`) | `18.763 ms` / `38.19 b/s` | `12.331 ms` / `44.01 b/s` | `57/70`, `13 BUSY`, `20.899 ms` | `69/70`, `1 BUSY`, `12.754 ms` |
| 5 (`S -> R`) | `23.402 ms` / `32.78 b/s` | `13.140 ms` / `46.07 b/s` | `48/70`, `22 BUSY`, `24.136 ms` | `68/70`, `2 BUSY`, `14.439 ms` |

### Sequential `c=1` Accounting (`issue_b5_c1`: HTTP Sum vs Workload Wall Time)

At `c=1`, requests execute sequentially, so the sum of measured `httpPostUnix` intervals (`http_sum_ms`), total workload wall time (`wall_ms`), and the derived interval outside HTTP samples (`outside_http_ms = wall_ms - http_sum_ms`) can be compared cleanly without concurrency overlap (the same subtraction is invalid for overlapping `c=5` requests):

| Pair (Order) | S `http_sum_ms` | S `wall_ms` | S derived `outside_http_ms` | S Client-Paced Tp | R `http_sum_ms` | R `wall_ms` | R derived `outside_http_ms` | R Client-Paced Tp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 (`S -> R`) | `1581.217` | `1986.270` | `405.053` | `40.28 b/s` | `1078.985` | `1483.053` | `404.068` | `53.94 b/s` |
| 2 (`R -> S`) | `1493.395` | `1871.784` | `378.388` | `42.74 b/s` | `1378.025` | `1928.637` | `550.612` | `41.48 b/s` |
| 3 (`S -> R`) | `1633.804` | `2048.494` | `414.691` | `39.05 b/s` | `1287.271` | `1844.986` | `557.715` | `43.36 b/s` |
| 4 (`R -> S`) | `1652.530` | `2095.017` | `442.487` | `38.19 b/s` | `1284.561` | `1817.619` | `533.058` | `44.01 b/s` |
| 5 (`S -> R`) | `1940.800` | `2440.686` | `499.886` | `32.78 b/s` | `1245.791` | `1736.381` | `490.590` | `46.07 b/s` |

`outside_http_ms` is a derived wall-time remainder (`wall_ms - http_sum_ms`), not an isolated measurement of JS validation CPU, disk I/O, or OS scheduler delay. In Pair 2, Redis had **lower** summed HTTP time (`1378.025 ms` vs SQLite `1493.395 ms`, `-115.370 ms`), yet longer total workload wall time (`1928.637 ms` vs `1871.784 ms`, giving `41.48` vs `42.74 b/s`) because its derived outside-HTTP interval was `+172.224 ms` larger (`550.612 ms` vs `378.388 ms`). The recorded totals do not identify which specific client or host mechanism caused that extra interval. Across all 5 pairs, `issue_b5_c1` median `p50` dropped by `-6.432 ms` (`34.28%`), whereas median client-paced wall throughput gained **`+12.70%`**, preserving `target_met: false` under the frozen `>= 20%` gate.

---

## 3. Lane B — Bounded End-to-End 3-Period Release Slice (Descriptive, Separate From Lane A)

Profile S (`14` long-running containers) and Profile R (`15` long-running containers, adding `issuer-redis`) each ran one complete `FiveClientRuntime` (`rolling: true`, `60s` quota epoch, `30s` voucher TTL, `120s` token TTL, `1h` horizon) across `3` real consecutive epochs with `5` SDK containers (`A..E`), common CONNECT proxy, TLS 1.3 ingress, both gateways, replay Redis, coordinator, and origin:

| Metric (`15` acquisitions / `75` tokens / `15` cached retries / `15` deliveries per backend) | Profile S (`sqlite`, `14` containers) | Profile R (`redis`, `15` containers) |
| --- | ---: | ---: |
| Runtime elapsed wall time (`3` epochs + fence/inspect) | `182.9 s` (`182,880.9 ms`) | `195.2 s` (`195,153.4 ms`) |
| `5`-token SDK acquisition (`min` / `p50` / `p95=max`, `15` samples) | `278.64` / **`352.23`** / `512.96 ms` | `266.54` / **`486.61`** / `955.54 ms` |
| Cached exact retry HTTP over proxy+TLS (`min` / `p50` / `p95=max`, `15` samples) | `11.65` / **`13.25`** / `19.19 ms` | `9.61` / **`19.09`** / `39.90 ms` |
| Independent reconciliation (`origin_arrivals`, `origin_served`, replay `spends`) | `15 / 15 / 15` (`active: 0`) | `15 / 15 / 15` (`active: 0`) |
| Settled store counts (`grants` / `allocated_tokens` / `completed` / `reserved`) | `15 / 75 / 15 / 0` (WAL + source FULL) | `15 / 75 / 15 / 0` |
| Authority / identities / common proxy / cleanup | `ACTIVE` / unchanged / common / removed | `ACTIVE` / unchanged / common / removed |

**Descriptive finding & unmeasured factors:** These two non-alternating 15-acquisition slices verified end-to-end correctness parity on both backends (`15/15` acquisitions and independent deliveries/spends) and did **not** show an end-to-end Redis speedup (`S p50 = 352.23 ms`, `p95=max = 512.96 ms` vs `R p50 = 486.61 ms`, `p95=max = 955.54 ms`). While the path exercises client P-256/RSA cryptography, multiple HTTPS exchanges over the CONNECT proxy, and host CPU/thermal scheduling (`power_and_thermal_state: "not-collected"`), this campaign did not decompose those stages or control laptop noise closely enough to attribute the `R` vs `S` difference to host jitter, client work, or storage. Treat these two slices as descriptive observations only — not proof of a statistically reliable regression or isolated storage slowdown. Gateway resource redemption (`/v2/holder/nonce` + `/v2/holder/redeem`) never consults issuer storage.

---

## 4. Resource Telemetry & Container Scopes

`cgroup` totals/peaks cover full container activity during the timed window (including supervision heartbeats and container waits, not pure request CPU or process RSS); Redis `used_memory` excludes container page-cache/runtime overhead tracked separately by `memory.peak`.

- **Lane A `issuer` cgroup (`512 MiB` / `128` PID limit, `0` throttling across all `10` halves):**
  - Profile S: `cpu_delta = 3.45–3.71 s` across ~10s of scored workloads, `lifetime_peak_memory = 20.92–22.32 MiB` (`20,918,272–22,319,104 B`).
  - Profile R: `cpu_delta = 3.27–3.57 s`, `lifetime_peak_memory = 11.49–12.00 MiB` (`11,489,280–12,001,280 B`).
- **Lane A added `issuer-redis` (`512 MiB` / `128` PID limit, `32 MiB noeviction`, `0` evicted keys, `0` throttling):**
  - `cpu_delta = 0.55–0.66 s`; cgroup `lifetime_peak_memory = 14.43–22.09 MiB`; Redis `INFO memory` `used_memory_peak = 5.63–5.69 MiB` (`5,632,448–5,685,720 B`) at `DBSIZE = 3,934–3,952` keys (`370` grants + allocs + indexes).
- **Lane A containerized driver (`--cpus=2 --memory=1g`):** `cpu = 2.71–3.13 s`, `rss_after = 115.9–120.7 MiB`.
- **Lane B cgroup over 3-epoch slices:** S `issuer`: `2.52 s` CPU / `15.59 MiB` peak; R `issuer`: `2.81 s` CPU / `12.50 MiB` peak PLUS `issuer-redis`: `1.79 s` CPU / `11.17 MiB` cgroup peak (`used_memory_peak = 2.05 MiB`, `DBSIZE = 125`, `evicted_keys = 0`).

---

## 5. Frozen Adoption Gate Result & Recommendation for Step 6

| Pre-Scoring Gate (`frozen-pre-r` in `39ff4cd`) | Threshold | Observed Result | Verdict |
| --- | --- | --- | --- |
| `register_c1_gain` | `>= 2.0 ms` AND `>= 1.5x` `p50` speedup | `5.198 -> 1.367 ms` (`-3.831 ms`, `3.33x`) | **PASS** |
| `issue_b5_c1_p50_gain` | `>= 5.0 ms` AND `>= 20%` `p50` improvement | `18.763 -> 12.331 ms` (`-6.432 ms`, `34.28%`) | **PASS** |
| `issue_b5_c1_throughput_gain` | `>= 20%` median wall throughput gain | `39.05 -> 44.01 b/s` (**`+12.70%`**) | **FAIL** |
| `issue_b5_c1_p95_non_regression` | `R p95 <= 1.05x S p95` | `29.873 vs 30.314 ms` (`0.99x`) | **PASS** |
| `issue_b5_c5_busy_non_regression` | `R BUSY <= S BUSY + 5` (5 pairs) | `11` vs `75` (`-64` refusals) | **PASS** |
| `lane_b_end_to_end_parity` | Both `3`-period slices `PASS` | `PASS` (both `15/15`, no E2E gain) | **PASS** |
| **Overall Pre-Scoring Adoption Target (`target_met`)** | All `6` gates | `5/6` met (`5/6` is not a gate pass; `issue_b5_c1_throughput_gain` missed) | **`false`** |

**Framing the Step 6 decision (`target_met: false` kept separate from capability selection):** The frozen performance gate did not pass (`target_met: false`), which weighs against switching strictly for end-to-end speed. Separately, Krish scoped Profile R as an architectural step toward shared issuer state under an explicit terminal `history-lost` contract (never equivalent disk durability to SQLite WAL/FULL, with multi-issuer and HA still unimplemented). Step 6 is therefore a choice between:

1. **Retaining Profile S (`sqlite` WAL/FULL, `14` containers) as default**, preserving disk-backed ledger recovery and simpler operations while keeping Profile R (`--issuer-storage redis`, `15` containers) available as a verified opt-in mode; **or**
2. **Selecting Profile R as default** strictly for the accepted shared-state direction and lower non-RSA/`c=5` `503 BUSY` contention — while explicitly stating that the full pre-scoring performance gate was **not** met (`target_met: false`), disk recovery after store loss is absent (`history-lost`), and multi-issuer/HA remain unimplemented.

---

## 6. Preserved Non-PASS / Pre-PASS Attempts & Verification Commands

Three earlier `--baseline-s` runs remain preserved unmodified in `product/evidence/`:
1. `product/evidence/issuer-redis-step5-baseline-s-1a273709476/report.json` (`c2fc51a`, `INCONCLUSIVE`, `TokenChallenge` constructor arg bug in `step5-lane-a-driver.mjs`, clean Docker removal).
2. `product/evidence/issuer-redis-step5-baseline-s-1a273799a1e/report.json` (`21bc571`, `INCONCLUSIVE`, `workers is not defined` after closed-loop drain edit in `step5-lane-a-driver.mjs`, clean Docker removal).
3. `product/evidence/issuer-redis-step5-baseline-s-1a2737ce964/report.json` (`21bc571`, `--allow-dirty` run, `FAIL` at strict `dirty === false` receipt gate after completing all workloads; fixed by updating stage labels and bounding caps in clean commit `2f0b32b`).

Reproduce verification offline without running Docker:

```powershell
node product/scripts/check-issuer-redis-verifier-step5.mjs
node product/scripts/verify-issuer-redis-step5.mjs product/docs/step5-issuer-redis-benchmark-receipt.json --require-pass
node product/scripts/verify-issuer-redis-step5.mjs product/evidence/issuer-redis-step5-baseline-s-1a2737f5118/report.json --require-pass
```
