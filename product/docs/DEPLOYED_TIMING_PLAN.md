# Deployed native-browser timing plan (F05, frozen before measurement)

Date: 11 December 2026. Owner: Krish Sonpal.

This methodology document is written and frozen **before** running the scored F05 measurement. Population, timing intervals, stop conditions, exclusions, and summary rules are not modified after observing latency numbers.

## 1. Objective and scope

Measure the actual native-Chromium HTTPS path against the packaged Nginx TLS 1.3 and Rust services (`tokenforge-product:finals`, `tokenforge-product-tls:finals`, `tokenforge-product-redis:finals` from accepted bundle `9c8a6f35307d6b4b37d2d89bb27a1e86645372a4`), with SQLite `WAL`/`synchronous=FULL` on its persistent named Docker volume `ledger`.

- **What this closes**: the F05 packaged native-browser and persistent named-volume timing slice noted as missing in [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md) and [REQUIREMENTS_EVIDENCE.md](REQUIREMENTS_EVIDENCE.md).
- **What this is NOT**: it is not a replacement for the Part 12 UDS load campaign or matched-reference comparison, not a Rust-versus-TypeScript language speedup claim, not a production SLO or capacity guarantee, and not a proof of physical SSD `fsync` latency or power-loss survival inside Docker Desktop's WSL virtual disk.
- **Packaged bundle note**: the tested containers serve the frozen `9c8a6f3` frontend bundle (`release-build.json`), which predates F01's logout-error UI fix (`3e17fde`). No runtime image, cryptography, quota rule, timeout, CORS setting, or Nginx keepalive/TLS configuration is altered for this measurement.

## 2. Population and sample plan

- **Fixture**: One fresh isolated deployment (`TOKENFORGE_DEPLOY_PROJECT=tokenforge-check-<12hex>`), protected by exclusive controller lock `product/.runtime/judge-controller.lock`, refusing startup if `127.0.0.1:8443` is already occupied.
- **Quota & accounts**: Uses the unmodified packaged policy (`quota = 5`, fixed 15-minute UTC epoch) and the five independently provisioned principals (`client-1` through `client-5` in `/operator/access-codes.json`). `client-1-alias` shares `client-1`'s principal and is excluded from this sample plan.
- **Browser context isolation**: One launched headless Chromium instance using a fresh disposable profile under `product/.runtime/<project>/browser-profile` with `ignoreHTTPSErrors: false` and `--no-proxy-server`. Profile trust (`Default/ServerCertificate` v1 via `profileTrust`) is added only after confirming untrusted CA rejection and removed after measurement before confirming refusal is restored. Each of the five principals runs sequentially in its own fresh `browser.newContext({ ignoreHTTPSErrors: false })` (clean cookie jar, DOM, and WebCrypto tab heap).
- **Sample counts**:
  - **5 fresh five-token acquisition actions** (`1` per principal, `client-1`..`client-5`).
  - **25 delivered-resource access actions** (`5` sequential accesses per principal across the same 5 principals, tokens `1..5`).
  - **Total offered actions**: `30` sequential browser actions (`sample_index` `0..29`).
- **Execution cadence**:
  - Any tooling smoke/verifier validation runs strictly offline against synthetic fixtures (`--self-test`).
  - Exactly **one scored live campaign** is run after offline checks pass. Incomplete or failed runs are preserved with exact failure phases/null durations and never discarded simply to improve latency percentiles.

## 3. Timing intervals (in-browser monotonic `performance.now()`)

All action durations are measured inside the Chromium page using browser monotonic `performance.now()` timestamps anchored to the real DOM `click` event and DOM `MutationObserver` settlement, **not** host wall-clock subtraction and **not** Node Playwright round-trip overhead. Both intervals are explicitly classified as **UI interaction + end-to-end protocol intervals**, including tiny DOM/render bookkeeping in `product/web/example/main.ts`.

### A. Full fresh five-token acquisition (`acquisition`, `n = 5`)

- **Start (`t0`)**: Browser `performance.now()` inside a capture-phase `click` listener on `#acquire` triggered by Playwright `.click()`.
- **Included work**:
  1. Synchronous UI disable/render (`working = true`).
  2. `client.acquire({ admit })`:
     - Five iterations of fresh nonextractable P-256 key pair generation (`crypto.subtle.generateKey`), SPKI export, `POST https://gateway.localhost:8443/v2/holder/prepare`, and RSA-2048 blinding (`@cloudflare/privacypass-ts` `createTokenRequest`).
     - Voucher generation and `POST https://app.localhost:8443/app/admit` (private admission `/v2/private/register-grant` SQLite write).
     - `POST https://issuer.localhost:8443/v2/holder/issue` (five RSA-2048 blind signatures and durable SQLite WAL/FULL batch completion).
     - Five RSA unblinding + SPKI verification (`crypto.subtle.verify`) finalizations.
  3. UI DOM update (`#balance === "5"`, `#state === "usable"`, `#message === "Your allowance is ready."`, `#read` enabled) and `finally { working = false; render(); }` re-enabling `#signout`.
- **End (`t1`)**: Browser `performance.now()` in `MutationObserver` when `#signout` transitions back to `disabled === false` (after `working = true` disabled it) and either completion predicates hold or a refusal/terminal DOM state settles.
- **Outside interval**: Page navigation, `/app/config` policy fetch, `createClient` policy validation & issuer `RSA-PSS` `importKey`, `/app/login`, `/app/session`, and independent private `observe()` snapshots.

### B. Full delivered-resource access (`access`, `n = 25`)

- **Start (`t0`)**: Browser `performance.now()` inside a capture-phase `click` listener on `#read` triggered by Playwright `.click()`.
- **Included work**:
  1. Synchronous UI disable/render (`working = true`, disabling `#signout`).
  2. `client.readResource()`:
     - `POST https://gateway.localhost:8443/v2/holder/nonce`, nonce expiry/MAC validation, canonical proof framing (`proofInput`), and nonextractable P-256 `crypto.subtle.sign`.
     - In-memory `wallet.shift()`.
     - `POST https://gateway.localhost:8443/v2/holder/redeem` (gateway RSA/ECDSA verification, atomic Redis `claim.lua` spend, fixed origin `GET /v2/private/resource`), and UTF-8 body decode.
  3. UI DOM update (`#resource` updated with delivered text, `#message === "Protected resource received."`, `#balance === String(expectedAfter)`), and `finally { working = false; render(); }` re-enabling `#signout`.
- **End (`t1`)**: Browser `performance.now()` in `MutationObserver` when `#signout` transitions back to `disabled === false` after `working = true` AND completion/refusal predicates settle.
- **Anti-stale / anti-wallet-decrement guards**:
  - Completion NEVER triggers on `wallet.shift()` or balance decrease alone.
  - Because `#resource` displays identical brief text across repeated reads, completion requires all four simultaneous conditions:
    1. `#signout.disabled` observed transitioning `false -> true -> false` within the action.
    2. `#balance.textContent === String(expectedAfter)` and `#message.textContent === "Protected resource received."` and `#resource.textContent` matches `/TokenForge protected research brief/`.
    3. Read-only CDP `Network` observation (`Network.enable`, zero Fetch interception) records a fresh `POST /v2/holder/nonce` `200` and `POST /v2/holder/redeem` `200` within that specific action.
    4. Independent private observation (`observe()`, executed outside timing immediately after each action) verifies `origin.resources_served` incremented by `+1`, Redis `spends` incremented by `+1`, `gateway.ready === true`, and unchanged Redis `run_id` / generation.

### C. Connection, read-only network & storage metadata recorded

- Browser executable version, TLS 1.3 verification, `127.0.0.1:8443` server endpoint, and read-only CDP per-action protocol/connection-reuse counts (`keepalive_timeout 0` and disabled TLS session cache/tickets in `deploy/nginx.conf`), CORS `OPTIONS` credential-absence, and origin response byte counts — without altering CORS/headers or capturing request/response secrets.
- `ledger` named volume mount details (`docker volume inspect`, container `/proc/mounts` entry, `statfsSync` free bytes) and post-stop quiescent SQLite `PRAGMA journal_mode`, `PRAGMA synchronous`, and file sizes (`ledger.sqlite3`, `-wal`, `-shm`).
- Container resource caps from `compose.yaml` (`managed`/`app`: 2 CPUs / 512 MiB / 128 pids; `redis`: 1 CPU / 96 MiB / 32 pids; `tls`: 1 CPU / 64 MiB / 32 pids) plus host logical CPUs and physical memory.

## 4. Stop conditions, exclusions, and reporting invariants

- **Pre-run epoch gate**: Require `>= 360,000 ms` (6 minutes) remaining in the current 15-minute UTC epoch before starting the fixture; wait for the real epoch boundary if less remains. Never alter system clocks or refill quotas.
- **Hard stop conditions (`FAILED` or `INCONCLUSIVE`)**:
  - Activation 60-second clock check (`check-benchmark-clock.mjs --runtime`) reports rollback or failure.
  - Non-empty initial origin/spend counts (`!== 0`).
  - Any uncaught frontend `pageerror`, action timeout (`15,000 ms`), unexpected status/refusal, missing CDP response confirmation, missing/disagreeing independent `observe()` count (`25` spends / `25` deliveries expected), changed Redis `run_id`/generation, or cleanup/fencing failure.
  - Source files changed mid-run or `judge-controller.lock` conflict.
- **Failures and missing values**:
  - Every offered action stays in the ordered `actions` log (`0..29`).
  - Failed, refused, or timed-out actions record `status` (`completed` | `refused` | `failed` | `timeout`) and `duration_ms: null` if aborted/unavailable (never `0 ms` and never excluded from offered counts).
  - Incomplete runs (< 5 completed acquisitions or < 25 completed/verified accesses) or missing cleanup/observations cannot receive `PASS`.
- **Statistical summaries**:
  - `acquisition` (`n = 5`) and `access` (`n = 25`, nested within 5 principals — not 25 independent users) are summarized separately with `count`, `min_ms`, `median_ms`, `max_ms`, and raw ordered samples.
  - `acquisition` action `0` (first measured acquisition against the running deployment) is also explicitly reported separately (`first_acquisition_ms`).
  - **Omitted intentionally**: no `p95`, no `p99`, no confidence intervals or significance tests from `n = 5` / `n = 25`, and no cross-fixture latency pooling or speedup ratio.
- **Privacy & artifact safety**:
  - No access codes, principal IDs, session cookies, CSRF tokens, vouchers, blinded requests/responses, finalized tokens, nonces, P-256 keys, proofs, HAR files, traces, or screenshots exported.
  - Only aggregate metrics, sequential sample indices (`principal_index` `1..5`, `token_index` `1..5`), SHA-256 build/source hashes, sanitized observations, and checksummed `report.json` / `report.sha256` / strict-CSP static `index.html` under ignored `product/evidence/deployed-browser-<run>/`.

## 5. Follow-up addendum (11 December 2026, after `61d2ba1`)

The original frozen plan (`sha256` `8f70d496...`) governed scored run `3ccf1062910a` (`schema: tf-f05-deployed-browser-1`) and is preserved above. A focused review added schema `tf-f05-deployed-browser-2` for future runs without altering the scored latency protocol:

1. **Offered-action failure retention (`executeOfferedAction`)**: once a UI action is offered, its entry is appended via per-action `try/finally` even if subsequent CDP verification or `observe()` throws. Missing observations set `duration_ms: null` and `origin_deliveries_after: null` / `redis_spends_after: null`, mark the run `FAILED` or `INCONCLUSIVE` with sanitized `reason`, and halt without fabricating entries for unattempted future clicks.
2. **SQLite `PRAGMA journal_mode` vs. `PRAGMA synchronous` provenance**: post-stop read-only inspection queries only the database-header `PRAGMA journal_mode` (`wal`). `PRAGMA synchronous` is per-connection, so a fresh Node reader returning `2` (`FULL`) does not recover the prior Rust writer's setting (`OFF` writers coexist with `2` readers). Writer `synchronous = FULL` (`2`) provenance is recorded as `frozen-source-storage-rs-enforced` from `product/rust/issuer/src/storage.rs` in the measured `9c8a6f3` package (`schema v2` rejects a `post-stop-reader-pragma` claim).
3. **Epoch and HTML escaping hygiene**: future `v2` reports separate `epoch_remaining_at_setup_start_ms` (after the epoch gate, before `init`/`start`/`activate`) from `epoch_remaining_at_measurement_start_ms` (immediately before principal `1`), and `renderDeployedBrowserHtml` HTML-escapes all free-text metadata strings (`browser`, `storage` labels, `scope`, `reason`, `operation`, `status`).
