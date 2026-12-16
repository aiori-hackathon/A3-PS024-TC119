> Historical compact-deployment reference. For the separate five-client finals topology use [FINALS_TOPOLOGY_RUNBOOK.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINALS_TOPOLOGY_RUNBOOK.md) and [TOPOLOGY_PRIVACY.md](TOPOLOGY_PRIVACY.md). Original receipts below retain their original source/scope.

# TokenForge Privacy Model, Metadata Inventory, and Threat Boundaries

This document describes the privacy guarantees, actual retained metadata, and
explicit threat boundaries of the `TF-HOLDER-2.0.0` standalone Rust/TypeScript
implementation under `product/`. Claims below are grounded in current source,
deployment configuration (`compose.yaml`, `nginx.conf`), build inventory
(`release-build.json`), and bounded verification runs. Historical regional/IP/ARC
analyses under `docs/security/` do not certify these Rust sinks.

## 1. Roles, Process Boundaries, and Data Flow

In the packaged deployment (`product/deploy/compose.yaml` and
`product/.runtime/release-build.json`), four containers run as non-root UID/GID
`10001` with read-only root filesystems and dropped Linux capabilities:

1. **TLS edge (`tls`, `tokenforge-product-tls:finals`, Nginx `1.30.8-1~trixie`
   from `nginx:stable@sha256:755983e0...`)**: The only container attached to a
   Docker bridge network (`127.0.0.1:8443`). Because it terminates TLS 1.3 (with
   `ssl_session_tickets off; ssl_session_cache off;`) before proxying plaintext
   HTTP to `/edge/app.sock`, the Nginx process **can transiently observe
   decrypted request/response headers and bodies** (including login codes,
   cookies, vouchers, blinded requests, tokens, and resource responses), in
   addition to TCP peer, SNI, and `Host` (`421` on SNI/`Host` mismatch).
   Disabling disk logs (`access_log off; error_log /dev/null emerg;`) prevents
   Nginx from writing request logs to disk; it does not prevent the running TLS
   process from observing plaintext traffic it handles. Under Docker Desktop
   bridge/NAT forwarding, the client peer IP seen inside the `tls` container is
   the bridge/NAT peer, not necessarily `127.0.0.1` (F03 separately isolates
   and verifies proxy -> witness -> Nginx peers in its controlled network).
2. **Application edge, admission adapter, and protected origin (`app`,
   `tokenforge-example-app`, `network_mode: none`)**:
   - **Logical admission handler (`POST /app/admit`)** receives only
     `GrantDescriptor` (`voucher_commitment`, `batch_digest`, IDs, policy
     bindings) plus the session cookie and CSRF header. That narrow handler does
     not require plaintext vouchers, finalized tokens, or holder keys.
   - **Full `tokenforge-example-app` process visibility**: the **same**
     process also acts as the HTTP edge proxy (`example-app/src/server.rs`,
     `dispatch` calling `body(request).await?` and forwarding plaintext bytes via
     `rpc(...)` to `issuer.sock` and `gateway.sock`). Consequently, the `app`
     process **can transiently observe plaintext issuance and redemption
     envelopes**, including `voucher_b64url`, blinded requests/responses,
     `token_b64url`, `holder_key_spki_b64url`, nonces, and 64-byte P1363
     signatures. It never receives the client's holder P-256 **private key**.
   - **Private origin listener (`/origin/resource.sock`, `0600` in separate
     `0700` dir)**: accepts only `GET /v2/private/resource` and
     `GET /v2/private/evidence` with `Host: protected-origin.local` and no
     `Cookie`. Never mounted by `tls`.
3. **Managed issuer + gateway + admin (`managed`, `tokenforge-admin serve`,
   `network_mode: none`)**: Hosts **one issuer worker** and **four gateway
   workers** inside **one supervised Rust process**, sharing one exclusive OS
   ledger lock (`product/rust/admin/`). Separate permissioned Unix sockets serve
   public issuance (`/issuer-public/issuer.sock`), private admission
   (`/issuer-private/admission.sock`), gateway verification
   (`/gateway/gateway.sock`), private lifecycle control (`/admin/admin.sock`),
   and read-only aggregate telemetry (`/admin/metrics.sock`).
4. **Replay store (`redis`, `tokenforge-product-redis:finals`,
   `redis@sha256:7f7d30b7...`, `network_mode: none`)**: Memory-only Redis on
   `/redis/redis.sock` (`0600`, `--save ""`, `--appendonly no`,
   `--maxmemory 33554432`, `--maxmemory-policy noeviction`).

### Five-Stage Protocol and Authority Flow

| Stage | Flow & mechanism | Guarantee basis |
| --- | --- | --- |
| **1. Admission** | Browser authenticates with a 64-hex access code (`POST /app/login`), receives host-only `__Host-tokenforge-session` (`Secure; HttpOnly; SameSite=Strict`) + CSRF token (`GET /app/session`). `POST /app/admit` verifies Origin, cookie, and CSRF, looks up the server-side `principal` from session state, and forwards `RegisterGrant` (never browser-supplied principal) over `admission.sock` to SQLite `allocations` + `grants`. | **Application admission + deployment boundary**: server-derived principal; browser cannot choose principal or access `admission.sock`. |
| **2. Blind issuance** | SDK generates 5 fresh nonextractable P-256 pairs, fetches bound challenges (`POST /v2/holder/prepare`), blinds via `@cloudflare/privacypass-ts` (`BlindRSAMode.PSS`, RSA-2048/SHA-384), commits `SHA256(voucher)` and `batch_digest` in `GrantDescriptor`, and after admission ACK submits `IssueRequest` (`POST /v2/holder/issue`). Issuer reserves grant, blind-signs deterministic RSA responses, stores whole `issuance_operations` (`COMPLETED`) before responding, and returns identical cached bytes on exact retry. | **Cryptography + SQLite durability**: blind RSA signatures prevent issuer from learning finalized token nonces; SQLite `WAL` + `synchronous=FULL` prevents double allocation across exact retries. |
| **3. Holder proof** | For `readResource()`, SDK fetches a stateless HMAC-authenticated 32-byte `Nonce` (`POST /v2/holder/nonce`, 30s TTL capped at `window_end_ms`), constructs canonical `ProofContext` (`frame('proof', [policy_digest, sha256(token), holder_key_hash, 'POST', gateway_origin, '/v2/holder/redeem', 'GET', resource_id, sha256(empty), nonce])`), and signs with the token's nonextractable P-256 key (64-byte P1363 ECDSA/SHA-256). Gateway checks framing, policy/window, `nonce.key` HMAC, `context.key` HMAC (`frame('context', [policyDigest(p), holderKeyHash(spki)])`), RSA-2048 token signature, P-256 proof signature, and rechecks time **before** spending. | **Cryptography + gateway verification order**: invalid proofs never mutate Redis spends; holder binding ties token bytes to the P-256 public key in the challenge context. |
| **4. Atomic spend & forwarding** | Gateway derives `spend_id = sha256(frame('spend', [policy_digest, b64(token[0..98])]))` (independent of nonce and ECDSA S-value), executes atomic `claim.lua` (`SET NX PXAT window_end_ms + 30000` after verifying Redis `run_id`, guard phase `ACTIVE`, owner, generation, lease, and high-water time), then performs one fixed `GET /v2/private/resource` over `origin/resource.sock`. SDK shifts the wallet entry out **before** sending `/v2/holder/redeem`. | **Replay state + fail-closed policy**: single redemption per token; lost claim ACK returns `503 DEPENDENCY_UNCERTAIN` (`sdk.ts` reports `refused`), while origin failure (`502 RESOURCE_OUTCOME_UNCERTAIN`) or network loss after dispatch sets `resource-outcome-uncertain` — both without retry or refund. |
| **5. Lifecycle & rotation** | Generation moves `STAGED -> ACTIVE -> REVOKING -> RETIRED`. `serve` renews a 1.5s local/Redis lease every 250ms; uncertainty closes workers permanently. `fence`/`retire` drains active workers before setting `fenced=1`. `stage-successor` and `recover-retire` require fresh RSA, `context.key`, and `nonce.key` and fresh `generation_id`, while preserving `allocations` in the current 15-minute `quota_epoch_id`. | **Deployment/operator authority + durable ledger**: restarts, crashes, and key rotations cannot refill the current real-window quota. |

## 2. Metadata Retention Matrix

This matrix separates four distinct questions for every component:
(1) **transient observation** (what the running process handles in RAM),
(2) **intentional persistence** (what is written to volumes/databases),
(3) **accidental logging** (what source review and finite canary checks verified
against stdout/stderr/Nginx logs), and
(4) **sanitized exports** (what leaves via `metrics.sock` or `product/evidence/`).

| Component | Transient observation vs. stored fields | Who sees it & where it resides | Persistence & retention / cleanup | Permissions & access scope | What it may link | Source / evidence |
| --- | --- | --- | --- | --- | --- | --- |
| **Application / admission (`app`)** | **Persistent**: `/inventory/accounts.json` (`code_hash`, `principal`). **Volatile RAM**: `App.sessions` (`cookie -> {principal, csrf, expires}`), `App.admissions` and `App.resources` `AtomicU64` counters. **Transient HTTP edge RAM**: `app` forwards `/v2/holder/*` bodies (`voucher_b64url`, blinded requests/responses, `token_b64url`, `holder_key_spki_b64url`, nonces, signatures) via `rpc(...)`; never sees holder P-256 **private keys**. | `tokenforge-example-app` (`app` container). Inventory in Docker volume `inventory`; sessions, counters, and forwarded bodies in `app` RAM. | Inventory persists on volume until operator removes volume. Sessions expire at `min(now + 900000, window_end_ms)`, pruned on login, deleted on `/app/logout`, and lost on `app` restart. Forwarded holder bodies are not persisted or logged. | `inventory` dir `0700`, file `0600`, UID `10001`, canonical JSON <=32 rows; `tls` never mounts `inventory` or `origin`. Evidence route `/v2/private/evidence` only on `resource.sock`. | `accounts.json` + `App.sessions` link code hash to `principal` and session cookie. Because the same `app` process proxies `/v2/holder/*`, a compromised/observing `app` process can correlate session timing with forwarded issuance/redemption envelopes. | `example-app/src/{lib,server}.rs`, `tests/auth.rs`, `compose.yaml` |
| **Issuer / SQLite (`ledger` & `issuer-secrets`)** | **Persistent DB**: `epochs`, `generations`, `authority`, `metadata` (`deployment_id`, `last_now_ms`, `faulted`), `allocations`, `grants` (`registration_id`, `operation_id`, `grant_id`, `voucher_commitment`, `principal`, `generation_id`, `descriptor_json`, `ack_json`, `count`, `state`), `issuance_operations` (`requests_json` blinded requests, `response_json` blinded responses). RSA-2048 private key in `issuer-secrets`. **Never persisted**: plaintext `voucher_b64url` or unblinded finalized tokens. | `tokenforge-issuer` / `tokenforge-admin` (`managed` container) and operator containers mounting `ledger` / `issuer-secrets`. | **Persistent** on Docker volume `ledger` (SQLite 3.54.1, `WAL`, `synchronous=FULL`). **No automatic pruning or TTL deletion**; policy expiry stops new work, **not** retention of historical rows. Bounded only by `MAX_GRANTS = 10000`, `65536` DB pages (256 MiB excluding WAL/SHM), `256` generations. | `ledger/state` dir `0700`, `ledger.sqlite3*` & lock `0600`, UID `10001`. Single-writer OS `flock`. `app` only accesses `/v2/private/register-grant` (`admission.sock`), never reads SQLite directly. | Persistently links `principal`, `grant_id`, `registration_id`, `operation_id`, `voucher_commitment`, `batch_digest`, and blinded requests/responses. Blinding hides the unblinded token from the issuer, **not** admission metadata or issuance timing. | `issuer/src/schema.sql`, `issuer/src/ledger.rs`, `issuer/src/server.rs`, `ISSUER_LEDGER.md`, F04 quiescent ledger check (`865bc2c57b03`) |
| **Client (browser / SDK)** | **In-memory tab state**: `wallet` (`CryptoKeyPair` nonextractable P-256, `holder` SPKI, `challenge`, `PrivacyClient`, `blinded`, finalized 354B `token`), `pending` (`descriptor`, `voucher`, `ack`, `request`, `response`), `main.ts` `policy` and `csrf`. | Only the browser tab's JavaScript heap (`sdk.ts`, `main.ts`). | **Volatile RAM only**. Zero use of `localStorage`, `sessionStorage`, or `IndexedDB`. Entries shifted before `/v2/holder/redeem`; `dispose()` clears references on confirmed logout; tab reload/close drops everything. | Same-origin browser isolation + restrictive CSP (`default-src 'none'; script-src 'self'`). Nonextractable WebCrypto private key blocks `exportKey('jwk'/'pkcs8')`. | In-tab memory holds both session context and tokens until tab disposal/logout. Malicious same-origin JS (XSS) can invoke `crypto.subtle.sign` or read token strings in RAM. | `web/src/sdk.ts`, `web/example/main.ts`, `check-browser-journey.mjs`, `check-logout-ui.mjs` |
| **Gateway / Redis / Telemetry** | **Gateway RAM**: `context.key` & `nonce.key` (`Zeroizing<Vec<u8>>`), transient HTTP request/proof bytes (rejection of forbidden headers occurs after intake, so the receiving process still sees submitted bytes in RAM before rejecting). **Redis RAM**: `guard` hash (`phase`, `run_id`, `generation`, `policy`, `start`, `end`, `last_now`, `owner`, `lease_end`) and `:spent:<gen>:<spend_id> = "1"`. **Telemetry**: two 5-minute aggregate counter/histogram buckets. | `tokenforge-gateway` / `tokenforge-admin` (`managed`), `redis` container, and same-UID operator via `metrics.sock`. | `holder-secrets` persistent (`0600`). Nonces are stateless (`<=30s`). Redis is **memory-only** (`save ""`, `appendonly no`, 32 MiB `noeviction`); spent keys expire via `PXAT window_end_ms + 30000` and vanish on Redis stop/flush. Telemetry expires in RAM (`~5–10 min`, `30s` housekeeping); CLI `metrics`/`dashboard` exports persist until operator deletes them. | `holder-secrets` `0700`/`0600`. `redis.sock` `0600`, `network_mode: none`. `metrics.sock` `0600` in `0700` `admin` dir with peer-UID check; exports require empty `0700` dir marked `.tokenforge-observer` and write `0600`. | Gateway sees `holder_key_spki` at `prepare`, `nonce`, and `redeem`, and `spend_id` at `redeem` (valid requests exclude `principal`, `cookie`, and `voucher`). Redis holds only opaque `spend_id` keys and `"1"` values. Telemetry (`tf-operator-1`) has zero per-client IDs; aggregate workload timing remains visible to operator. | `gateway/src/{lib,replay,server}.rs`, `claim.lua`, `protocol/src/telemetry.rs`, `admin/src/{observer,dashboard}.rs`, `observer-check.json`, `integration-sinks-865bc2c57b03` |
| **TLS / proxy / F03 network fixture** | **Nginx (`tls`)**: terminates TLS 1.3 and **transiently sees decrypted HTTP headers and bodies** (vouchers, tokens, cookies, resources) plus container bridge/NAT peer IP, SNI, and `Host` before writing to `/edge/app.sock`. **F03 `egress-network.mjs`**: `proxy` and `witness` hold transient `Set` of Docker peer IPs (`peers`) in RAM during test run only. | `tls` container (`nginx:stable`) sees Docker bridge/NAT peer IP; F03 `proxy`/`witness` containers see internal Docker peer IPs during synthetic run only. | Nginx config sets `access_log off; error_log /dev/null emerg;`, `ssl_session_tickets off; ssl_session_cache off;`. No persistent Nginx access/error log files. F03 `peers` `Set` exists only in ephemeral container RAM and is discarded on teardown. | `tls` mounts only `tls:ro` (`server.crt`, `server.key`), `edge`, and `8m` tmpfs; never mounts issuer/holder private keys, ledger, inventory, or origin. F03 `egress-report.mjs` explicitly refuses `peers` or IP strings. | Nginx (`tls`) terminates TLS and can observe decrypted HTTP headers/bodies (`app` vs `issuer` vs `gateway`), transport peer, SNI, and timing. F03 `proxy` and `witness` relay the encrypted TLS stream without terminating/decrypting it: they observe transport peers, sizes, and timing (not inner HTTP `Host`/path/body), and `proxy` also sees the requested `CONNECT` tunnel authority (`witness` sees `proxy` peer; Nginx sees `witness` peer). | `deploy/nginx.conf`, `deploy/Dockerfile.tls`, `deploy/compose.yaml`, `scripts/egress-network.mjs`, `scripts/egress-report.mjs`, `integration-sinks-865bc2c57b03` |
| **Operator / containers / test artifacts** | `operator` volume: `access-codes.json` (plaintext synthetic codes), `ca.crt`, `ca.key`. Host `.runtime/`: `<project>/ca.crt`, `release-build.json`, temporary `judge-controller.lock`. Container stdout/stderr: startup markers (`*-started`), `tf-fault:<label>`, CLI summaries. `compose.yaml` specifies no custom `logging:` driver; behavior depends on the host Docker daemon log driver (verified on Docker Desktop via `docker compose logs`). `product/evidence/`: sanitized JSON/HTML/SHA-256 receipts. | Host operator with Docker socket/filesystem access (`product/` host workspace). | `operator` volume persists until removed; `tokenforge-check-*` tests remove volumes at end. `.runtime/` and `evidence/` are `.gitignore`d and persist locally until manually deleted. Container logs persist only until container removal (`compose down` / `--rm`). | `operator` volume is mounted only by ephemeral `tokenforge-operator` CLI invocations, never by `tls`, `app`, or `managed`. Evidence writers enforce strict `exact()` allowlists and reject credential fields. | `access-codes.json` links synthetic `client-*` labels to login codes. Source print audit and finite 24-marker synthetic canary scans observed zero canary hits across checked live/shutdown logs, Nginx config, `metrics.sock`, Redis keys/values, quiescent SQLite `issuance_operations`, and `report.json`. | `operator/src/main.rs`, `scripts/deploy.mjs`, `scripts/{judge,egress}-report.mjs`, `check-integration-sinks.mjs`, `integration-sinks-865bc2c57b03` |

## 3. Explicit Threat Boundaries

1. **Standard RFC 9578 Type 2 vs. `TF-HOLDER-2.0.0` application profile**:
   Token issuance and verification use standard RFC 9578 Type `0x0002`
   (RSA-2048/SHA-384/PSS-48, 259-byte request, 256-byte response, 354-byte
   token) via `@cloudflare/privacypass-ts` and `blind-rsa-signatures 0.19.0`.
   Holder binding (`TF-HOLDER-2.0.0`) is an application profile built over the
   standard 32-byte `TokenChallenge` `redemption_context` (`HMAC-SHA-256` with
   `context.key` over `contextInput(policy, spki)` = `frame('context', [policyDigest(policy), holderKeyHash(spki)])`),
   paired with an authenticated stateless nonce and 64-byte P1363 ECDSA P-256
   proof. No new cryptographic primitive or nonstandard RFC token byte format
   is invented.
2. **Token-only theft resistance vs. XSS, credential theft, and signed-request races**:
   - *Prevented*: An attacker who copies an unused 354-byte token and public
     context without the holder's P-256 private key fails `ACCESS_DENIED` (`403`)
     before Redis `SET NX` runs, leaving the owner's token spendable (proved in
     gateway tests and F02 `judge-99234b0f25d2`).
   - *Not prevented*: Same-origin XSS or compromised client memory can invoke
     `crypto.subtle.sign` with the nonextractable key or read the finalized token.
     Stolen access codes or `__Host-tokenforge-session` cookies allow an
     attacker to acquire under that principal before admission. An attacker who
     copies a **complete signed `RedeemRequest`** can race the owner within the
     30-second nonce lifetime; Redis guarantees at most one winner, not that the
     rightful owner wins the race.
3. **Software holder keys vs. hardware device attestation**:
   Fresh per-token WebCrypto P-256 keys prevent cross-token key linkability and
   ordinary private-key export, but they are software keys in browser memory.
   They do not establish hardware TPM/enclave attestation, anti-sharing, or
   formal non-transferability (cf. Durak et al., CCS 2024 / ePrint 2024/711).
4. **Unlinkability assumptions, shared edge/operator visibility, and timing correlation**:
   Blind RSA signing prevents the issuer from cryptographically matching a
   blinded request to an unblinded token. However, practical unlinkability
   requires non-colluding admission/issuer/edge vs. gateway/origin operators,
   sufficiently large active cohorts within a 15-minute epoch, and low timing
   correlation. **This packaged single-host deployment does NOT provide privacy
   against its shared trusted edge/operator**:
   - `tls` (Nginx) terminates TLS for all three origins and can transiently see
     decrypted payloads and peer timing.
   - `app` (`tokenforge-example-app`) handles authenticated `/app/*` sessions
     and also forwards `/v2/holder/*` requests, so it can transiently observe
     forwarded issuance/redemption envelopes (though not private P-256 keys).
   - `managed` (`tokenforge-admin`) cohosts issuer and gateway in one process.
   While overlapping traffic across multiple users prevents every single
   transcript from automatically yielding a deterministic 1:1 principal mapping,
   the shared edge/operator and sparse-traffic timing correlation can link
   admissions to redemptions without separate organizational/network deployment.
5. **Managed issuer/gateway cohosting vs. compromise isolation**:
   `tokenforge-admin serve` puts issuer and gateway workers in one process
   (`network_mode: none`) behind one OS ledger lock. A compromise of `managed`
   exposes RSA signing keys, `context.key`, `nonce.key`, and the ledger
   simultaneously; separate boxes on diagrams are logical roles, not
   independent compromise domains.
6. **IP-independent allowance policy vs. transport IP hiding**:
   Quotas are keyed by `(service_id, admission_principal, quota_epoch_id)`,
   never by IP address, so clients behind a shared proxy/NAT/VPN retain
   independent allowances (F03 `egress-747e2afd4ba5`). As PS-024 notes, Privacy
   Pass does **not** hide transport-layer IP addresses from the TLS edge,
   forward proxy, or local network.
7. **Preassigned principal admission vs. unique-human / anti-Sybil guarantees**:
   `/inventory/accounts.json` provisions preassigned principals with CSPRNG codes
   (including aliases mapped to the same principal). This proves server-derived
   principal enforcement and alias non-refill, **not** proof of unique personhood
   or defense against arbitrary account enrollment in a real deployment.
8. **Tab-local wallet loss, no refunds, and at-most-once authorization**:
   Reload, tab closure, or confirmed logout destroys the in-memory wallet and
   pending blinding state without refunding allocated quota. `readResource()`
   removes the wallet entry before sending `/v2/holder/redeem`, and Redis claims
   before origin dispatch; a lost claim ACK (`503 DEPENDENCY_UNCERTAIN`), origin
   timeout (`502 RESOURCE_OUTCOME_UNCERTAIN`), or dropped response after
   dispatch consumes/strands the token with zero automatic retry or refund.
9. **Finite capacity, no HA/snapshot rollback, and clock/storage assumptions**:
   Safety relies on single-host wall-clock monotonicity (`clock-rollback` /
   `clock-divergence` faults latch closed), storage honoring `WAL` +
   `synchronous=FULL` fsync, no root tampering or snapshot rollback (restoring an
   old SQLite file can lose anti-reissue history), and memory-only Redis
   staying intact within a generation (any gateway/Redis restart retires the
   generation). No automatic ledger pruning, multi-node failover, or HA exists;
   capacity refuses cleanly at `10,000` grants, `65,536` DB pages (256 MiB
   excluding WAL/SHM), or `256` generations.

## 4. Scope of the Sink Verification

`check-integration-sinks.mjs` (`integration-sinks-865bc2c57b03`) combines static
source/config inspection with a **finite synthetic-canary audit** across 24
test-generated canary values (`client-1`, `client-1-alias`, `client-2` codes,
`client-1` principal, session cookies, CSRF tokens, `voucher_b64url`,
`token_b64url`, `signature_b64url`, and `nonce.body.random_b64url`). It verified
zero canary hits in live and post-stop shutdown `docker compose logs`, Nginx
`nginx.conf` (`access_log off`), `metrics.sock` JSON output, Redis `KEYS *` plus
read-only guard hash fields and spent key types/values/TTLs, post-stop
quiescent SQLite ledger (`0700`/`0600` modes and `issuance_operations`), and
the saved `report.json`.

This bounded check does **not** prove universal absence of leaks under all
possible inputs, does not inspect live process heap memory, arbitrary non-literal
encodings, temporary files outside the checked ledger copy, or historical runs,
and does not imply that running processes cannot observe transient data they
handle.


### Controlled copy demonstration (15 December 2026)

The supervised holder check now transfers a controlled token/public-context copy from owner Client E to Client D through transient private actor RPC in the trusted controller, without exporting the holder private key. This is an explicit laboratory-only exception to ordinary wallet isolation. No copy is included in browser state, public HTTP control messages, event history, reports or client Docker logs. The operator can correlate these synthetic actors and is trusted; this test does not establish privacy against that operator or protect device/private-key compromise. See DEMO_CONTROLS.md for scope and uncertain-probe handling. Earlier sink receipts apply to their recorded source and do not retroactively measure this new path.
