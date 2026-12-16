# Issuer Storage Final Selection (Current Checkout — Step 6)

Date: `14 December 2026`. Owner: Krish Sonpal. Branch: `krish/finals-holder-rust`.

**Decision:** Make **Profile R (separate memory-only `issuer-redis`, `15` Compose roles)** the **primary default mode of the current repository checkout presenter (`node product/scripts/serve-five-clients.mjs`)**, while retaining **Profile S (embedded SQLite WAL / `synchronous=FULL (2)`, `14` Compose roles)** as a first-class explicit alternative (`--issuer-storage sqlite`) using identical same-source release binaries.

Historical receipts (`T07` pilots/attribution, Step 3 `0140842`, Step 4 `271e9d3`, Step 5 `39ff4cd`), prior SQLite-retention documents ([T07_ISSUER_STORAGE_DECISION.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/T07_ISSUER_STORAGE_DECISION.md)), and immutable T06 offline release bundles (SQLite-only, `14` roles) are **preserved untouched** with their original source scopes. This document records a dated current-checkout engineering selection rather than retroactively modifying earlier records.

---

## 1. Architectural Direction vs. Performance Gate (`target_met: false`)

Krish selected the shared Redis issuer direction to align the checkout presenter with future multi-issuer shared state and accepts `Profile R`'s terminal issuance-closure tradeoff after issuer-store history loss. **This is a product and architecture decision under explicitly different recovery guarantees — not a claim that the full Step 5 performance gate passed.**

- **Step 5 pre-scoring performance gate remained `target_met: false` (`5/6` criteria met):**
  - On direct AF_UNIX issuer calls (Lane A, `5` pairs at `39ff4cd` with equal `worker = Semaphore(1)` and `Mutex<Issuer>`), Profile R lowered median latency on non-RSA `register_c1` (`5.198 -> 1.367 ms`, `3.33x`), `issue_b5_c1` (`18.763 -> 12.331 ms`, `-34.28%`), and `cached_retry_b5_c1` (`4.775 -> 1.443 ms`, `3.23x`), and cut `c=5` `503 BUSY` / `ISSUANCE_BUSY` refusals under fixed arrival rates (`102 -> 2` on `register_c5`, `131 -> 17` on `issue_b1_c5`, `75 -> 11` on `issue_b5_c5`).
  - However, `issue_b5_c1` **client-paced workload wall throughput** rose `+12.70%` (`39.05 -> 44.01` batches/s), missing the frozen `>= 20%` gate (`5/6` met does **not** pass the gate). As established in the [Step 5 follow-up corrections](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/ISSUER_REDIS_BENCHMARK_RESULTS.md), published Lane A throughput divides successes by total **client-paced workload wall time** (`wall_ms`, including post-receipt validation, scheduling, and drain — not isolated issuer service capacity). In Pair 2 (`issue_b5_c1`), R had `-115.370 ms` lower summed HTTP duration than S (`1378.025` vs `1493.395 ms`) alongside `+172.224 ms` more derived outside-HTTP wall time (`550.612` vs `378.388 ms`), without isolating a single client or host cause.
  - In the descriptive rolling slices (Lane B: one `14`-container Profile S slice vs one `15`-container Profile R slice, kept strictly un-pooled from Lane A), SDK batch acquisition was `352.23 ms` p50 on S (`512.96 ms` p95=max) vs `486.61 ms` p50 on R (`955.54 ms` p95=max). Those two small non-alternating slices showed **no end-to-end Redis speedup** and establish no causal attribution across client crypto, proxy HTTPS exchanges, or laptop scheduling/thermal variance (`power_and_thermal_state: "not-collected"`).
- **Resource & memory scope:** In Lane A, Profile R kept `issuer` peak cgroup memory lower (`11.49–12.00 MiB` vs S `20.92–22.32 MiB`) while adding `issuer-redis` (`14.43–22.09 MiB` cgroup peak; Redis `used_memory_peak` `5.63–5.69 MiB` inside `32 MiB noeviction`, `0` evictions, `3,934–3,952` keys). Single laptop measurements provide no production capacity or SLO guarantee.

---

## 2. Two Supported Modes & Non-Equivalent Recovery Contracts

| Aspect | Primary Checkout Mode `R` (`redis`, default) | Explicit Alternative `S` (`--issuer-storage sqlite`) |
| --- | --- | --- |
| Presenter CLI command | `node product/scripts/serve-five-clients.mjs` | `node product/scripts/serve-five-clients.mjs --issuer-storage sqlite` |
| Compose roles | `15` (adds isolated `issuer-redis`) | `14` |
| Store technology | Separate `redis@sha256:7f7d30b...` over `0600` unix socket (`noeviction`, `32 MiB`, AOF/RDB off) + `/state/issuer-redis-anchor.json` | Embedded SQLite WAL / `synchronous=FULL (2)` on private `/state` volume subpath |
| Process-only `issuer` crash (`SIGKILL`) | Reopens and reattaches while `issuer-redis`, coordinator, gateways, and replay Redis stay continuous (`pending_mutation` absent, `RED-06`) | Reopens intact ledger after authorized reattachment while original coordinator, gateways, and replay Redis remain continuous |
| Store history loss / empty restart | Closes issuance **terminally** (`history-lost` / `retired-history-lost`); no silent recreate or epoch refill (`RED-07..RED-09`) | Refuses missing or corrupt ledger without self-initializing |
| Packaged offline T06 kits | Refused clearly (`Packaged offline kit supports only the default sqlite issuer backend`) | Default and only mode in historical immutable T06 kits |

---

## 3. Hard Operational Boundaries & Unimplemented Scope

- **No silent fallback or mixed accounting:** Missing/stale build artifacts under `product/rust/target/step5-storage/release` refuse launch (`node product/scripts/build-issuer-redis-step5.mjs` required). Neither mode automatically falls back to the other backend or to stale `debug` binaries.
- **No live migration or mid-generation switching:** `runtime_migration_implemented: false`. Switching between `sqlite` and `redis` inside an existing live generation is forbidden (`cross_backend_open_forbidden: true`).
- **Two distinct Redis instances:** `issuer-redis` (issuance grants/allocations/responses) and `redis` (two gateways' spend/replay store) remain completely separate containers, mounts, and schemas.
- **One active issuer & unimplemented future gates:** Shared Redis lays groundwork for future multi-issuer work, but today's system authorizes **one active issuer** (`Semaphore(1)` worker, `Mutex<Issuer>`) on a single Linux Docker host. Neither **multi-issuer active-active routing/ownership**, **parallel signing pools (`Semaphore > 1`)**, **HA/multi-host failover**, nor **physical power-loss certification** is implemented or claimed.
- **Retention & acknowledged retry bounds:** `MAX_GRANTS = 10,000` and `MAX_GENERATIONS = 256` remain active. Exact committed retries succeed only inside original policy/voucher deadlines; ambiguous transport losses remain fail-closed.
