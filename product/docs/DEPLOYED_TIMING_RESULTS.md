# Deployed native-browser timing results (F05, 11 December 2026)

**PASS within the bounded scope below.** This slice measures the actual native
Chromium `158.0.8127.108` HTTPS path through packaged Nginx TLS 1.3 and Rust
services (`app`, `managed` issuer/gateway, `redis`) with SQLite `WAL` /
`synchronous=FULL` on its persistent Docker named volume `ledger`, following the
pre-run frozen plan in [DEPLOYED_TIMING_PLAN.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYED_TIMING_PLAN.md).

## 1. Grouped timing summary (`browser performance.now()`, UI + protocol)

Both groups measure browser monotonic `performance.now()` from capture-phase
`click` dispatch on the UI button (`#acquire` or `#read`) to DOM `MutationObserver`
settlement when `working` completes (`#signout` re-enabled) with expected UI and
read-only CDP network confirmation. They are **UI interaction + end-to-end
protocol measurements**, not isolated server latencies.

| Action group | Completed / offered | First sample | Min (ms) | Median (ms) | Max (ms) | Scope & nesting |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Fresh 5-token acquisition (`#acquire`)** | `5 / 5` | `642.30 ms` (`P1`) | `328.00` | `476.70` | `642.30` | `5` independent principals (`1` acquisition each). Excludes prior `/app/config` policy fetch/import, `/app/login`, and `/app/session`. |
| **Delivered resource access (`#read`)** | `25 / 25` | — | `38.00` | `53.20` | `74.00` | `25` deliveries nested across `5` wallets (`5` tokens per principal, not `25` independent users). Excludes `observe()` reconciliation. |

- **No p95 / p99 or statistical significance claims**: `n = 5` and nested
  `n = 25` are small descriptive samples; no tail quantiles, confidence intervals,
  or speedup ratios are inferred from them.
- **First measured acquisition (`642.30 ms`)**: reported separately above;
  measured after the page/login had already loaded, so it reflects first
  live TLS/issuance execution in running containers rather than a cold OS/disk
  or process-start benchmark.
- **No cross-path pooling**: do not combine or compare these numbers directly
  against earlier Part 12 Unix-socket Rust loads or tmpfs Node-TLS matched
  references in [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md) as a language speedup
  claim; those exercised different transports, durability layers, and client
  drivers.

## 2. Independent counter, network, and storage conditions

| Observed property | Measured value / verification |
| --- | --- |
| **Independent origin & Redis spends** | `0 -> 25` origin deliveries (`35` UTF-8 bytes: `"TokenForge protected research brief"`) and `0 -> 25` Redis spends (`1` delivery + `1` spend reconciled after every access; `0` added by acquisitions). |
| **Authority continuity** | `authority_stable: true` (same `generation` `c570a8a49b0e7cb755298950087787d4` and Redis `run_id` across all `30` actions); activation 60s clock preflight `PASS`; `898,987 ms` remaining in the real 15-min UTC epoch recorded at **fixture setup start** (after waiting `235 s` for the epoch boundary, before `init`, `start`, and the 60s activation clock check). |
| **Browser & TLS path** | Chromium `158.0.8127.108` (`ignoreHTTPSErrors: false`, `--no-proxy-server`); untrusted CA refused (`ERR_CERT_AUTHORITY_INVALID`) before disposable `Default/ServerCertificate` trust add and refused again after removal; Windows/normal browser trust untouched; `TLS 1.3` to `127.0.0.1:8443` in secure context. |
| **Nginx connection & CORS policy** | `http/1.1` with `keepalive_timeout 0`, `ssl_session_tickets off`, `ssl_session_cache off`: `215` HTTP responses observed by read-only CDP with `0` connections reused (`connections_reused: 0`), `80` CORS `OPTIONS` preflights (`0` credentialed), `0` credentials on anonymous issuer/gateway routes. |
| **SQLite & named-volume storage** | Named Docker volume `ledger` (`driver: local`, container mount `/ledger` `fstype: ext4`); post-stop quiescent database header confirmed persistent `PRAGMA journal_mode = wal`, `ledger.sqlite3 = 147,456` bytes (`wal = 0`, `shm = 0`), `988,818,325,504` bytes filesystem free. Writer `PRAGMA synchronous = FULL` (`2`) is established by inspected frozen source [storage.rs](../rust/issuer/src/storage.rs#L124-L147) built into `9c8a6f3`, not by a post-stop reader connection pragma. **Limitation**: Docker Desktop WSL virtual disk; `sync` calls do not measure physical SSD `fsync` latency or prove real power-loss survival. |
| **Host & container limits** | Windows host (`win32`) `12th Gen Intel(R) Core(TM) i5-1235U`, `12` logical CPUs, `16,832,090,112` bytes RAM; Compose caps: `app` & `managed` `2` CPUs / `512m` / `128` pids each; `redis` `1` CPU / `96m` / `32` pids; `tls` `1` CPU / `64m` / `32` pids. |
| **Cleanup & isolation** | Manual fence acknowledged, `compose down` completed, zero `tokenforge-check-*` containers/volumes retained, disposable browser profile deleted, `judge-controller.lock` absent. |

## 3. Raw ordered action samples (`run 3ccf1062910a`, `actions 0..29`)

All `30` offered actions succeeded (`0` failures, `0` refusals, `0` timeouts).

| Index | Principal | Action | Browser UI ms | Origin / Spends after |
| ---: | --- | --- | ---: | ---: |
| `0` | `P1` | `acquisition` (5 tokens, first) | `642.30` | `0 / 0` |
| `1` | `P1` | `access #1` | `44.10` | `1 / 1` |
| `2` | `P1` | `access #2` | `61.50` | `2 / 2` |
| `3` | `P1` | `access #3` | `46.70` | `3 / 3` |
| `4` | `P1` | `access #4` | `41.80` | `4 / 4` |
| `5` | `P1` | `access #5` | `39.60` | `5 / 5` |
| `6` | `P2` | `acquisition` (5 tokens) | `328.00` | `5 / 5` |
| `7` | `P2` | `access #1` | `65.20` | `6 / 6` |
| `8` | `P2` | `access #2` | `50.30` | `7 / 7` |
| `9` | `P2` | `access #3` | `38.00` | `8 / 8` |
| `10` | `P2` | `access #4` | `52.10` | `9 / 9` |
| `11` | `P2` | `access #5` | `48.10` | `10 / 10` |
| `12` | `P3` | `acquisition` (5 tokens) | `449.10` | `10 / 10` |
| `13` | `P3` | `access #1` | `63.10` | `11 / 11` |
| `14` | `P3` | `access #2` | `46.50` | `12 / 12` |
| `15` | `P3` | `access #3` | `53.20` | `13 / 13` |
| `16` | `P3` | `access #4` | `54.80` | `14 / 14` |
| `17` | `P3` | `access #5` | `53.80` | `15 / 15` |
| `18` | `P4` | `acquisition` (5 tokens) | `490.20` | `15 / 15` |
| `19` | `P4` | `access #1` | `54.90` | `16 / 16` |
| `20` | `P4` | `access #2` | `54.30` | `17 / 17` |
| `21` | `P4` | `access #3` | `57.30` | `18 / 18` |
| `22` | `P4` | `access #4` | `62.00` | `19 / 19` |
| `23` | `P4` | `access #5` | `51.20` | `20 / 20` |
| `24` | `P5` | `acquisition` (5 tokens) | `476.70` | `20 / 20` |
| `25` | `P5` | `access #1` | `74.00` | `21 / 21` |
| `26` | `P5` | `access #2` | `51.50` | `22 / 22` |
| `27` | `P5` | `access #3` | `53.90` | `23 / 23` |
| `28` | `P5` | `access #4` | `52.40` | `24 / 24` |
| `29` | `P5` | `access #5` | `65.20` | `25 / 25` |

## 4. Artifact identities and reproduction commands

- **Packaged runtime images measured**: `9c8a6f35307d6b4b37d2d89bb27a1e86645372a4`
  (`working_tree_dirty: false`; `tokenforge-product:finals`,
  `tokenforge-product-tls:finals`, `tokenforge-product-redis:finals`). Note that
  these frozen images still serve the pre-F01 frontend bundle
  (`served_app_js_sha256` `ae0b365c...`, `served_index_html_sha256` `23fd76c5...`).
- **Controller identity at run time**: Git parent `6962e4be197c355d6401feef77319109f1d67260`
  (dirty while adding F05 tooling/plan); controller source hash
  `1ec9ab872e1e39d0c1abed721b8e0d252a7d1861f801a1a5b842cdb6cf29d5f8`; frozen plan
  hash `8f70d4960bdc873857f9989f42ebe595e02151d66a0c17843f21167f937092de`.
- **Ignored local receipt (`run 3ccf1062910a`, preserved `v1`)**:
  `product/evidence/deployed-browser-3ccf1062910a/report.json` (`report.sha256`
  `658724e4c7034cf852ae92a00df1027764711906b95a6ed676a25387481fa56e`, static
  strict-CSP `index.html`).

### Follow-up interpretation addendum (11 December 2026)

The saved receipt `3ccf1062910a` (`schema: tf-f05-deployed-browser-1`) is
preserved unmodified with its original hashes and raw samples. Two fields in that
historical `v1` JSON require explicit interpretation:

1. `environment.storage.sqlite_synchronous: 2` in `v1` came from querying
   `PRAGMA synchronous` on the fresh post-stop read-only `node:sqlite`
   connection. Because `PRAGMA synchronous` is per-connection, a fresh reader
   returning `2` does not independently observe the earlier Rust writer's
   setting; writer `synchronous = FULL` (`2`) comes from inspected frozen source
   [storage.rs](../rust/issuer/src/storage.rs#L124-L147) compiled into the
   measured `9c8a6f3` image. Future runs use schema `tf-f05-deployed-browser-2`,
   which separates database-header `sqlite_journal_mode` from
   `writer_synchronous_evidence: "frozen-source-storage-rs-enforced"`.
2. `prerequisites.epoch_remaining_start_ms: 898987` in `v1` was captured right
   after the `235 s` epoch wait at **fixture setup start** (before `init`,
   `start`, and the 60s `activate` clock check), not after activation or
   immediately before action `0`. Future `v2` receipts record both
   `epoch_remaining_at_setup_start_ms` and
   `epoch_remaining_at_measurement_start_ms`.

```powershell
# Offline collector & verifier regressions (25 + 8 checks)
npm.cmd --prefix product/web run verify:deployed-browser
npm.cmd --prefix product/web run test:deployed-browser-collector

# Verify the local receipt without rerunning
node product/scripts/verify-deployed-browser.mjs product/evidence/deployed-browser-3ccf1062910a/report.json --require-pass

# Execute a fresh bounded live slice (requires Docker Linux + cached 9c8a6f3 images + Chrome + >=6 min epoch)
node product/scripts/measure-deployed-browser.mjs
```
