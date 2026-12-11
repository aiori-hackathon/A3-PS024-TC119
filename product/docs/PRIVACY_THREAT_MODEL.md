# TokenForge Privacy Model, Metadata Inventory, and Threat Boundaries

This document describes the privacy guarantees, actual retained metadata, and
explicit threat boundaries of the `TF-HOLDER-2.0.0` standalone Rust/TypeScript
implementation under `product/`. Claims below are grounded in current source,
deployment configuration (`compose.yaml`, `nginx.conf`), and retained evidence.
Historical regional/IP/ARC analyses under `docs/security/` do not certify these
new Rust sinks.

## 1. Roles, Process Boundaries, and Data Flow

In the packaged deployment (`product/deploy/compose.yaml`), four containers run
as non-root UID/GID `10001` with read-only root filesystems and dropped Linux
capabilities:

1. **TLS edge (`tls`, `tokenforge-product-tls:finals`)**: Nginx 1.30.8
   (`nginx.conf`) is the only container attached to a Docker bridge network
   (`127.0.0.1:8443`). It terminates TLS 1.3 (no session tickets or session
   cache), enforces SNI-to-`Host` matching (`app.localhost:8443`,
   `issuer.localhost:8443`, `gateway.localhost:8443`, returning `421` on
   mismatch), clears forwarding headers (`X-Forwarded-For`, `X-Forwarded-Host`,
   `X-Forwarded-Proto`, `Forwarded`), and proxies to `/edge/app.sock`.
2. **Application edge, admission adapter, and protected origin (`app`,
   `tokenforge-example-app`, `network_mode: none`)**:
   - Public listener (`/edge/app.sock`, `0600` in `0700` dir): serves static
     compiled frontend assets (`index.html`, `app.js`, `style.css`), handles
     authenticated application routes (`/app/*`), and forwards only the fixed
     anonymous `/v2/holder/*` routes over Unix sockets to issuer/gateway while
     stripping/refusing cookies and enforcing CORS (`Access-Control-Allow-Origin`
     for `app.origin` only, no credentials).
   - Private origin listener (`/origin/resource.sock`, `0600` in separate
     `0700` dir): accepts only `GET /v2/private/resource` and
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
   `network_mode: none`)**: Memory-only Redis 7 on `/redis/redis.sock`
   (`0600`, `--save ""`, `--appendonly no`, `--maxmemory 33554432`,
   `--maxmemory-policy noeviction`).

### Five-Stage Protocol and Authority Flow

| Stage | Flow & mechanism | Guarantee basis |
| --- | --- | --- |
| **1. Admission** | Browser authenticates with a 64-hex access code (`POST /app/login`), receives host-only `__Host-tokenforge-session` (`Secure; HttpOnly; SameSite=Strict`) + CSRF token (`GET /app/session`). `POST /app/admit` verifies Origin, cookie, and CSRF, looks up the server-side `principal` from session state, and forwards `RegisterGrant` (never browser-supplied principal) over `admission.sock` to SQLite `allocations` + `grants`. | **Application admission + deployment boundary**: server-derived principal; browser cannot choose principal or access `admission.sock`. |
| **2. Blind issuance** | SDK generates 5 fresh nonextractable P-256 pairs, fetches bound challenges (`POST /v2/holder/prepare`), blinds via `@cloudflare/privacypass-ts` (`BlindRSAMode.PSS`, RSA-2048/SHA-384), commits `SHA256(voucher)` and `batch_digest` in `GrantDescriptor`, and after admission ACK submits `IssueRequest` (`POST /v2/holder/issue`). Issuer reserves grant, blind-signs deterministic RSA responses, stores whole `issuance_operations` (`COMPLETED`) before responding, and returns identical cached bytes on exact retry. | **Cryptography + SQLite durability**: blind RSA signatures prevent issuer from learning finalized token nonces; SQLite `WAL` + `synchronous=FULL` prevents double allocation across exact retries. |
| **3. Holder proof** | For `readResource()`, SDK fetches a stateless HMAC-authenticated 32-byte `Nonce` (`POST /v2/holder/nonce`, 30s TTL capped at `window_end_ms`), constructs canonical `ProofContext` (`proofInput`), and signs with the token's nonextractable P-256 key (64-byte P1363 ECDSA/SHA-256). Gateway checks framing, policy/window, nonce MAC, holder-context HMAC (`context.key`), RSA-2048 token signature, P-256 proof signature, and rechecks time **before** spending. | **Cryptography + gateway verification order**: invalid proofs never mutate Redis spends; holder binding ties token bytes to the P-256 public key in the challenge context. |
| **4. Atomic spend & forwarding** | Gateway derives `spend_id = SHA256(frame("spend", [policy_digest, token[0..98]]))` (independent of nonce and ECDSA S-value), executes atomic `claim.lua` (`SET NX PXAT window_end_ms + 30000` after verifying Redis `run_id`, guard phase `ACTIVE`, owner, generation, lease, and high-water time), then performs one fixed `GET /v2/private/resource` over `origin/resource.sock`. SDK discards the wallet entry **before** sending `/v2/holder/redeem`. | **Replay state + fail-closed policy**: single redemption per token; origin timeout or lost claim ACK consumes the token with `RESOURCE_OUTCOME_UNCERTAIN` and zero refunds. |
| **5. Lifecycle & rotation** | Generation moves `STAGED -> ACTIVE -> REVOKING -> RETIRED`. `serve` renews a 1.5s local/Redis lease every 250ms; uncertainty closes workers permanently. `fence`/`retire` drains active workers before setting `fenced=1`. `stage-successor` and `recover-retire` require fresh RSA, `context.key`, and `nonce.key` and fresh `generation_id`, while preserving `allocations` in the current 15-minute `quota_epoch_id`. | **Deployment/operator authority + durable ledger**: restarts, crashes, and key rotations cannot refill the current real-window quota. |

## 2. Metadata Retention Matrix

Verified from `product/rust/issuer/src/schema.sql`, `ledger.rs`, `gateway/src/replay.rs`,
`claim.lua`, `example-app/src/{lib,server}.rs`, `protocol/src/telemetry.rs`,
`admin/src/{observer,dashboard}.rs`, `operator/src/main.rs`,
`web/src/{sdk,protocol}.ts`, `deploy/{compose.yaml,nginx.conf}`, and `scripts/`.

| Component | Stored / observed fields | Who sees it & where it resides | Persistence & retention / cleanup | Permissions & access scope | What it may link | Source / evidence |
| --- | --- | --- | --- | --- | --- | --- |
| **Application / admission** | `/inventory/accounts.json`: `code_hash` (SHA-256), `principal` (32-hex). In-memory `App.sessions`: `cookie -> {principal, csrf, expires}`. In-memory `App.admissions` and `App.resources` `AtomicU64` counters. Route timing and `Host` on `app.sock`. | `tokenforge-example-app` (`app` container). Inventory in Docker volume `inventory`; sessions and counters in `app` RAM only. | Inventory is persistent on volume until operator destroys volume; no runtime edit API. Sessions expire at `min(now + 900000, window_end_ms)`, pruned on login, removed on `/app/logout`, and lost on `app` restart. Counters reset on restart. | `inventory` dir `0700`, file `0600`, UID `10001`, canonical JSON <=32 rows; `tls` never mounts `inventory` or `origin`. Evidence route `/v2/private/evidence` only on `resource.sock`. | Links access code hash to `principal`, active session cookie, and admission timing (`GrantDescriptor` submission). Does **not** receive plaintext `voucher_b64url`, tokens, or P-256 keys. | `example-app/src/lib.rs`, `example-app/src/server.rs`, `tests/auth.rs`, `compose.yaml` |
| **Issuer / SQLite (`ledger` & `issuer-secrets`)** | `epochs`, `generations` (`policy_json`, state), `authority` (key hashes, `consumed`, `fenced`), `metadata` (`deployment_id`, `last_now_ms`, `faulted`), `allocations` (`service_id`, `epoch_id`, `principal`, `quota`, `allocated`), `grants` (`registration_id`, `operation_id`, `grant_id`, `voucher_commitment`, `principal`, `generation_id`, `descriptor_json`, `ack_json`, `count`, `state`), `issuance_operations` (`operation_id`, `grant_id`, `operation_digest`, `requests_json` blinded requests, `response_json` blinded responses). RSA-2048 key in `issuer-secrets`. | `tokenforge-issuer` / `tokenforge-admin` (`managed` container) and operator containers mounting `ledger` / `issuer-secrets`. | **Persistent** on Docker volume `ledger` (SQLite 3.54.1, `WAL`, `synchronous=FULL`). **No automatic pruning or TTL deletion**; policy expiry stops new work, **not** retention of historical rows. Bounded only by `MAX_GRANTS = 10000`, `65536` pages (256 MiB DB pages excluding WAL/SHM), `256` generations. Never stores plaintext `voucher_b64url` or unblinded tokens. | `ledger/state` dir `0700`, `ledger.sqlite3*` & lock `0600`, UID `10001`. Single-writer OS `flock`. `app` only accesses `/v2/private/register-grant` (`admission.sock`), never reads SQLite directly. | Links `principal`, `grant_id`, `registration_id`, `operation_id`, `voucher_commitment`, `batch_digest`, blinded requests/responses, and registration/issuance timing. Blinding hides the unblinded token from the issuer, **not** admission metadata or timing. | `issuer/src/schema.sql`, `issuer/src/ledger.rs`, `issuer/src/server.rs`, `ISSUER_LEDGER.md`, F04 sink audit |
| **Client (browser / SDK)** | `wallet`: array of `{key (nonextractable P-256 CryptoKeyPair), holder SPKI, challenge, PrivacyClient, blinded, token (354B)}`. `pending`: `{items, descriptor, voucher, admit, ack, request, response}`. `main.ts`: `policy`, `csrf`. | Only the browser tab's JavaScript heap (`sdk.ts`, `main.ts`). | **Volatile RAM only**. Zero use of `localStorage`, `sessionStorage`, or `IndexedDB`. Entries popped before `/v2/holder/redeem`; `dispose()` clears references on confirmed logout; tab reload/close drops everything. | Same-origin browser isolation + restrictive CSP (`default-src 'none'; script-src 'self'`). Nonextractable WebCrypto private key blocks `exportKey('jwk'/'pkcs8')`. | In-tab memory links session, voucher, blinded batch, and tokens until tab disposal/logout. Malicious same-origin JS (XSS) can invoke signing or read token strings in memory. | `web/src/sdk.ts`, `web/example/main.ts`, `check-browser-journey.mjs`, `check-logout-ui.mjs` |
| **Gateway / Redis / Telemetry** | Gateway RAM: `context.key` & `nonce.key` (`Zeroizing<Vec<u8>>`), transient proof/token during request handling (zero logs). Redis RAM: `tf:holder:product:<svc>:<gen>:guard` (`phase`, `run_id`, `generation`, `policy`, `start`, `end`, `last_now`, `owner`, `lease_end`) and `:spent:<gen>:<spend_id> = "1"`. `metrics.sock`: two 5-minute aggregate buckets of counters + 10-bin timing histograms. | `tokenforge-gateway` / `tokenforge-admin` (`managed`), `redis` container, and same-UID operator via `metrics.sock`. | `holder-secrets` persistent on volume (`0600`). Gateway keys & nonces are stateless/volatile (nonces live `<=30s` in client/proof only). Redis is **memory-only** (`save ""`, `appendonly no`, 32 MiB `noeviction`); spent keys carry `PXAT window_end_ms + 30000` and vanish on Redis stop/flush. Telemetry keeps ~5–10 min in RAM (`30s` housekeeping); explicit `metrics`/`dashboard` CLI exports persist on disk until operator deletes them. | `holder-secrets` `0700`/`0600`. `redis.sock` `0600`, `network_mode: none`. `metrics.sock` `0600` in `0700` `admin` dir with peer-UID check; exports require empty `0700` dir marked `.tokenforge-observer` and write `0600`. | Gateway sees `holder_key_spki` at `prepare`, `nonce`, and `redeem`, and `spend_id` at `redeem` (no `principal`, `cookie`, or `voucher`). Redis sees only opaque `spend_id` hashes and counts. Telemetry has fixed schema `tf-operator-1` with zero per-client IDs (aggregate workload timing remains visible to operator). | `gateway/src/{lib,replay,server}.rs`, `claim.lua`, `protocol/src/telemetry.rs`, `admin/src/{observer,dashboard}.rs`, `observer-check.json` |
| **TLS / proxy / F03 network fixture** | Nginx (`tls`): TLS 1.3 peer TCP socket, SNI, `Host`, HTTP framing in transient memory. `tls` volume holds `server.crt`/`server.key`. F03 `egress-network.mjs`: `proxy` and `witness` hold transient `Set` of container peer IPs (`peers`) in RAM during test run only. | `tls` container (`nginx:stable`) sees client TCP source IP (`127.0.0.1` locally); F03 `proxy`/`witness` containers see Docker bridge peer IPs during synthetic test only. | Nginx config sets `access_log off; error_log /dev/null emerg;`, `ssl_session_tickets off; ssl_session_cache off;`. No persistent Nginx access/error log files. F03 `peers` `Set` exists only in ephemeral container RAM and is discarded on teardown. | `tls` mounts only `tls:ro` (`server.crt`, `server.key`), `edge`, and `8m` tmpfs; never mounts keys, ledger, inventory, or origin. F03 `egress-report.mjs` explicitly refuses `peers` or IP strings. | Nginx/proxy sees transport source IP + SNI + request timing (`app` vs `issuer` vs `gateway`). Without external anonymity overlay, transport timing and common operator visibility can correlate issuance with redemption. | `deploy/nginx.conf`, `deploy/Dockerfile.tls`, `deploy/compose.yaml`, `scripts/egress-network.mjs`, `scripts/egress-report.mjs`, F04 sink audit |
| **Operator / containers / test artifacts** | `operator` volume: `access-codes.json` (plaintext synthetic codes), `ca.crt`, `ca.key`. Host `.runtime/`: `<project>/ca.crt`, `release-build.json`, temporary `judge-controller.lock`. Container stdout/stderr (Docker `json-file` default): startup markers (`*-started`), `tf-fault:<label>`, CLI summaries. `product/evidence/`: JSON/HTML/SHA-256 receipts (`tf-judge-demo-1`, `tf-shared-egress-1`, `tf-native-deployment-browser-1`, benchmarks). | Host operator with Docker socket/filesystem access (`product/` host workspace). | `operator` volume persists until removed; test runs (`tokenforge-check-*`) remove volumes at end. `.runtime/` and `evidence/` are `.gitignore`d and persist locally until manually deleted. Container logs persist only until container removal (`compose down` / `--rm`). | `operator` volume is mounted only by ephemeral `tokenforge-operator` CLI invocations, never by `tls`, `app`, or `managed`. Evidence writers enforce strict `exact()` allowlists and reject credential fields. | `access-codes.json` links synthetic `client-*` labels to login codes. Container logs and receipts contain zero tokens, keys, cookies, codes, vouchers, nonces, or principal IDs (verified by `check-integration-sinks.mjs` and `check-*.mjs`). | `operator/src/main.rs`, `scripts/deploy.mjs`, `scripts/{judge,egress}-report.mjs`, `product/.gitignore`, F04 sink audit |

## 3. Explicit Threat Boundaries

1. **Standard RFC 9578 Type 2 vs. `TF-HOLDER-2.0.0` application profile**:
   Token issuance and verification use standard RFC 9578 Type `0x0002`
   (RSA-2048/SHA-384/PSS-48, 259-byte request, 256-byte response, 354-byte
   token) via `@cloudflare/privacypass-ts` and `blind-rsa-signatures 0.19.0`.
   Holder binding (`TF-HOLDER-2.0.0`) is an application profile built over the
   standard 32-byte `TokenChallenge` `redemption_context` (`HMAC-SHA-256` with
   `context.key` over `policy_digest || holder_key_hash`), paired with an
   authenticated stateless nonce and 64-byte P1363 ECDSA P-256 proof. No new
   cryptographic primitive or nonstandard RFC token byte format is invented.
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
4. **Unlinkability assumptions, timing correlation, and small anonymity sets**:
   Blind RSA signing prevents the issuer from cryptographically matching a
   blinded request to an unblinded token. However, practical unlinkability
   requires: (a) non-colluding admission/issuer vs. gateway/origin operators,
   (b) sufficiently large active cohorts within a 15-minute epoch, and (c) low
   timing correlation between issuance and redemption. In this **single-host
   managed package**, `issuer` and `gateway` share one process and operator,
   and `app`/`tls` share the host, so operator-level collusion or tight timing
   correlation (including immediate single-user testing) can link sessions to
   redemptions.
5. **Managed issuer/gateway cohosting vs. compromise isolation**:
   `tokenforge-admin serve` puts issuer and gateway workers in one process
   (`network_mode: none`) behind one OS ledger lock. A compromise of the
   `managed` process compromises RSA signing keys, `context.key`, `nonce.key`,
   and the ledger simultaneously; separate boxes on diagrams are logical roles,
   not independent compromise domains.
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
   before origin dispatch; a lost claim ACK, origin timeout, or closed response
   retires/consumes the token with `RESOURCE_OUTCOME_UNCERTAIN` rather than
   retrying and risking duplicate resource delivery.
9. **Finite capacity, no HA/snapshot rollback, and clock/storage assumptions**:
   Safety relies on single-host wall-clock monotonicity (`clock-rollback` /
   `clock-divergence` faults latch closed), storage honoring `WAL` +
   `synchronous=FULL` fsync, no root tampering or snapshot rollback (restoring an
   old SQLite file can lose anti-reissue history), and memory-only Redis
   staying intact within a generation (any gateway/Redis restart retires the
   generation). No automatic ledger pruning, multi-node failover, or HA exists;
   capacity refuses cleanly at `10,000` grants, `65,536` DB pages (256 MiB
   excluding WAL/SHM), or `256` generations.
