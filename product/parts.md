# Finals implementation parts

All finals work uses `krish/finals-holder-rust`. Commits are authored by
`krishsonpal <krishsonpal21@gmail.com>`. The legacy implementation and `main`
are preserved. This is an implementation record, not a production-readiness
claim. Parts 1â€“4 below summarize already completed commits retrospectively.

| Part | Deliverable | Commit/status |
| --- | --- | --- |
| 1 | Isolated Rust workspace, toolchain and startup-refusing service scaffolds | `f89ee4c` |
| 2 | Real Rust/TS/browser cryptographic feasibility and dependency selection | `89218f5` |
| 3 | Frozen holder-v2 schemas, generated Rust/TS models, validation and golden fixtures | `521c036` |
| 4 | Durable admission/quota ledger, stable ACK, exact reservation and single-writer storage | `4139410` |
| 5 | Rust issuer, signing coordinator and permissioned local HTTP service | `8db03c7` |
| 6 | Rust verification gateway | `0c79ae2` |
| 7 | Browser SDK and working example journey | `06b9099` |
| 8 | Issuer fault/recovery campaign | Completed in this commit; verification below |
| 9 | Activation, rotation, revocation and fencing | Pending |
| 10 | Security hardening and adversarial coverage | Pending |
| 11 | Aggregate metrics and operational evidence | Pending |
| 12 | Matched benchmarks | Pending |
| 13 | Deployment and offline release packaging | Pending |
| 14 | Final demo/presentation and rehearsal | Pending |

## Part 1 â€” isolated workspace â€” `f89ee4c`

Implemented:

- Created the separate `product/` tree and five-crate Rust workspace: protocol,
  issuer, gateway, admin and example application. The initial workspace had no
  external Rust dependencies or implemented cryptographic behavior.
- Added help/version entry points; other invocations refused startup with code
  78 and no listeners or implicit state creation.
- Added the digest-pinned Rust 1.89.0 Docker toolchain, locked workspace,
  formatter/linter configuration, offline check script and product README.
- Ignored generated build outputs and preserved legacy paths and `main`.

Verification and boundary:

- Formatting, deny-warning Clippy, compilation of all five initial crates,
  four binaries' help/version/startup refusal, Node script syntax and staged
  whitespace checks passed.
- Verified ignored generated outputs; committed 17 product files.
- Downloaded the pinned Rust base and formatter/linter components for Docker;
  host Rust/C++ installation was not required.
- This was build scaffolding only. No baseline regression campaign was run
  because legacy paths were unchanged; no issuer/gateway functionality was claimed.

## Part 2 â€” cryptographic feasibility â€” `89218f5`

Implemented:

- Added the isolated ephemeral-key `tokenforge-interop` test executable and
  pinned the released blind-RSA implementation and complete Cargo resolution.
- Proved the RFC Type 2 adapter using RSA-2048/SHA-384/PSS and exact public-key
  encoding, request framing and request/response/token sizes.
- Added the independently locked Cloudflare TypeScript client and browser test
  bundle, WebCrypto P-256/P1363 verification and real browser execution.
- Replaced an audit-failing P-256 candidate with 0.14.0 and crypto-bigint 0.7.12;
  no advisory suppression was added. Kept Rust 1.89.0 after proving compatibility.
- Corrected standalone byte-array boundaries for reference decoders/WebCrypto.

Verification and boundary:

- **31 interoperability/browser checks passed**: TS blinding, Rust signing,
  TS finalization, independent public verification, RFC public fixture,
  deterministic repeated blind response and malformed/modified-input negatives.
- Installed Chrome 158.0.8127.108 exercised real finalization, nonextractable
  private keys, distinct keys and valid high/low-S raw 64-byte signatures.
- Typecheck, formatting, deny-warning Clippy, build and scaffold checks passed.
- Recorded cargo-audit result: 83 dependencies, zero vulnerabilities/warnings;
  npm audit including development tooling also reported zero vulnerabilities.
  These are historical snapshot results, not a fresh audit claim.
- Downloaded crate/auditor/npm dependencies; reused the installed browser.
- No deployed signer, holder transcript, quota ledger, replay authority,
  persistent wallet, deployed TLS or latency improvement was established.
  See [the feasibility record](docs/CRYPTO_FEASIBILITY.md) for versions,
  advisory snapshot, reproduction commands and limitations.

## Part 3 â€” frozen contracts â€” `521c036`

Implemented:

- Defined TF-HOLDER-2.0.0 message/route/domain/bounds/error authority, structural
  schemas and generated Rust/TS models, with strict canonical encoders/decoders.
- Added matching semantic validators for policy/epoch/key identity, grant
  descriptors, ACKs, ordered batch commitments, operation binding and responses.
- Defined holder context, canonical RFC challenge, nonce MAC input, signed
  request/resource proof and token-derived spend identity.
- Separated proof context from signature; defined admin request/reply correlation
  and expected-generation/policy checks without implementing lifecycle authority.
- Added independent synthetic fixtures, deliberately invalid signature fields,
  malformed wire cases and reproducible schema/model/fixture generators.
- Specified session-credential isolation and retained unchanged regional contracts.

Verification and boundary:

- **Six Rust contract test groups, 128 TypeScript contract checks and 36 real
  browser/interoperability checks passed.** The increase from Part 2's 31 came
  from additional contract checks through the browser/interoperability harness.
- Generator reproduction checks, typecheck, formatting, deny-warning Clippy,
  build and dependency audit passed.
- Proved matching canonical digests/bytes across languages and stable spend
  identity across new nonce or equivalent signature representations.
- Contract validation did not authenticate principals, verify synthetic fixture
  signatures, enforce durable quotas, make atomic claims or fence workers.
  Services still refused startup at this stage. Exact rules are in
  [the contract document](contracts/README.md).

## Part 4 â€” durable ledger â€” `4139410`

Implemented:

- Added the issuer storage library and strict SQLite schema for epochs,
  generations, allocations, registered grants, reserved operations and metadata.
- Added single-writer locking, explicit create/open, private Linux path/file
  checks, schema/integrity/policy checks and WAL/FULL connection settings.
- Pinned rusqlite 0.43.0 and libsqlite3-sys 0.40.0, bundling SQLite 3.54.1 and
  enforcing a runtime minimum of 3.51.3.
- Implemented atomic quota allocation at registration, stable stored ACK,
  immutable voucher/batch/operation prebinding and exact reservation retries
  without a second debit or restart/generation-based quota refill.
- Added observed-clock regression protection, persisted fault/retirement state
  and explicit capacity bounds. No raw voucher or private key was stored.
- Added separate-container persistence checks using a dedicated synthetic volume.

Verification and boundary:

- **11 ledger tests and six protocol groups passed** at the part's completion;
  formatting, deny-warning Clippy, build and startup refusal also passed.
- Checked quota limits, concurrent identical registration, stolen-voucher batch
  substitution, policy changes, expiry/regression, permissions/schema refusal,
  cross-process writer exclusion, corrupt ACKs and unsafe sidecars.
- Two separate containers confirmed the same ACK, existing reservation and
  unchanged allocation after reopening; cached audit covered 103 dependencies
  with zero vulnerabilities/warnings.
- A later Part 5 run exposed a test-only fork/inherited-lock race; Part 5 records
  its diagnosis and isolation fix. Product ownership checks were not weakened.
- Signing, HTTP and completed-result handling were not implemented until Part 5.
  No pruning, successor activation, gateway/Redis continuity or power-loss proof
  was claimed. See [ledger boundaries](docs/ISSUER_LEDGER.md).

## Part 5 â€” implementation

- Added real RSA-2048 Type 2 signing with the dependency and exact profile
  selected in Part 2. Approved policy/key identity is verified at import.
- Added explicit key generation, explicit ledger initialization and a
  startup command that only opens existing ledger/key state.
- Added public-component and private-admission Unix HTTP sockets. Admission
  remains inaccessible through the issuance socket.
- Connected private grant registration to the ledger, followed by exact-batch
  reservation, signing and durable whole-batch completion before success output.
- Added stored-result retrieval on identical authenticated issuance retries,
  including after an issuer process restart, without quota refill.
- Recheck expiry and durable issuer retirement after crypto. Failures never
  return a successful prefix or allocate replacement capacity.
- Added bounded connections, worker capacity, body/header limits and deadlines;
  rejected ambiguous framing, noncanonical bodies and application identity
  headers. Added safe errors and no-store response headers without body logging.
- Added tests using the actual issuer process, synthetic private volumes and
  an independent pinned TypeScript client for finalization/verification.
- Recorded reasons and tradeoffs in [decision.md](decision.md) and the
  operator/component boundary in [ISSUER_SERVICE.md](docs/ISSUER_SERVICE.md).

## Part 5 â€” verification, 7 December 2026

- Formatting, deny-warning Clippy, workspace build, test-harness build and bare
  startup refusal checks passed.
- 11 ledger tests, six issuer-service tests and six protocol groups passed.
  The ignored process helper remains intentional and is invoked explicitly.
- 24 independent TypeScript/local HTTP checks passed, including three real
  token finalizations/signature verifications and actual issuer-process restart.
- Both separate-container persistent-volume phases passed with unchanged ACK,
  reservation and allocation.
- Cached cargo-audit: 123 dependencies, zero vulnerabilities and no warnings.
- A diagnostic reproduced transient `AlreadyOpen` errors when parallel tests
  spawned a child inheriting unrelated lock descriptors. Thirty runs excluding
  that spawn passed. Test process creation is now isolated; runtime ownership
  checks remain unchanged and fail closed. The complete ledger suite then passed
  30 bounded repeated runs, including the process-ownership check.
- Downloaded released Hyper 1.13.0, hyper-util 0.1.21, http-body-util 0.1.5,
  Tokio 1.54.1 and locked transitive dependencies. Retained zeroize 1.9.2.
  No host Rust toolchain or new browser download was required.

No gateway, browser SDK,
TLS listener, production activation or full crash/power-loss guarantee is claimed
by this part. The service intentionally reports whole-product readiness as
unavailable until lifecycle integration is implemented.

## Part 6 â€” implementation

- Added the Rust gateway library and permissioned local HTTP service, with
  prepare, authenticated nonce and holder-redemption routes.
- Reused real RSA/P-256 verification and frozen holder context/proof encodings;
  checked all proofs before any spend and rechecked time after crypto.
- Added real Redis atomic guard/time/incarnation/deadline validation and
  token-derived SET NX claims. Nonce changes and equivalent signatures preserve
  spend identity. Spends persist to window end plus the guard horizon.
- Added one-use process attachment to a separately staged component guard,
  memory-only/noeviction configuration checks and terminal closure on uncertainty.
  No automatic initialization, reconnect, retry or same-generation gateway resume.
- Wrapped the single Redis startup connection attempt with a caller deadline
  after source review identified a gap in the dependency's Unix connect timeout.
  A late connection cannot attach or create authority.
- Added fixed private-origin GET forwarding after confirmed claim, bounded
  text responses and outcome-uncertain handling without token refunds.
- Added bounded workers/connections, strict HTTP/JSON/key validation, private
  secret/socket checks and safe response headers without sensitive logging.
- Added a real-process integration harness and command using an immutable,
  isolated Redis container, the actual issuer/gateway, an independently counted
  origin and the pinned TS client/WebCrypto proofs. Test deployments now receive
  fresh synthetic service/generation identities; restarts within one deployment
  retain them.
- Added gateway configuration tests and expanded workspace gates. Decisions and
  boundaries are in [decision.md](decision.md) and
  [GATEWAY_SERVICE.md](docs/GATEWAY_SERVICE.md).

## Part 6 â€” verification, 7 December 2026

- Formatting, deny-warning Clippy, workspace and test-harness builds, script
  syntax and bare-startup refusal checks passed.
- Three gateway configuration tests, 11 ledger tests, six issuer-service tests
  and six protocol groups passed. The ledger subprocess helper remains
  intentionally ignored in the default run and is invoked by its owning tests.
- **54 actual gateway integration assertions passed**, using the real Rust
  issuer/gateway, pinned TS client/WebCrypto, real Redis and independent origin.
- The 20-attempt copied-proof race produced one success, three replay refusals
  and 16 bounded busy responses, with exactly one origin arrival for that token.
- Token-only theft, modified RSA signature, invalid P-256 proof, forged nonce,
  off-curve key and identity/framing probes left the owner usable and made zero
  origin attempts. New nonces/equivalent signatures could not reopen spent tokens.
- Origin failure retained consumption. Redis guard loss closed the gateway;
  restoring the guard could not reopen it. A second gateway could not attach.
- The final real Redis pause/timeout run observed one eventual spend and zero
  origin arrivals, followed by terminal refusal after connectivity recovered.
  This is observed timeout behavior, not controlled post-commit ACK-loss injection.
- A stalled Redis startup test confirmed the caller deadline; late connection
  establishment cannot attach a guard.
- The 24-check issuer interoperability/restart suite also passed after the
  shared test fixture gained unique synthetic deployment identities.
- Cached cargo-audit: 157 dependencies, zero vulnerabilities/warnings.
  Downloaded Redis 1.8.4 and its locked dependencies; reused the cached immutable
  Redis image and existing browser tooling. Isolated test containers/volume were
  cleaned up; no public ports or legacy services were involved.

Full product
activation/fencing, exact committed-claim ACK-loss injection, deployed TLS/CORS,
actual SDK/browser journey and the complete hostile-load/time/crash campaigns
remain later work. The local component intentionally reports readiness as 503.

## Part 7 â€” implementation

- Added browser-safe `createClient`, acquisition, tab-local wallet, state reporting,
  exact retained issuance retries, per-token WebCrypto keys and holder redemption.
- Added bounded credential-free issuer/gateway fetches, policy pinning, full-batch
  finalization, in-flight exclusion/disposal and conservative redemption uncertainty.
- Built a compact example frontend with sign-in, allowance/retry, protected read,
  window/balance/status, sign-out and the explicit tab-loss warning.
- Implemented Rust application sessions, private hashed access-code inventory,
  alias-to-principal mapping, CSRF checks and server-derived admission registration.
- Added strict host routing/CORS to existing issuer/gateway sockets, prebuilt
  assets/CSP and a separately permissioned real protected origin/evidence endpoint.
- Added app auth tests and a real browser transport harness joining actual Rust
  app/issuer/gateway with real Redis. No host certificate trust changes, public
  reset or Node runtime were introduced.
- Added [SDK/app documentation](docs/BROWSER_APPLICATION.md) and recorded the
  choices/tradeoffs in [decision.md](decision.md).

## Part 7 â€” verification, 7 December 2026

- Formatting, deny-warning Clippy, workspace/example-harness builds, startup
  refusal, TypeScript typecheck and browser bundle generation passed.
- Two application auth tests, three gateway configuration tests, 11 ledger tests,
  six issuer-service tests and six protocol groups passed. The intentional ledger
  subprocess helper remains exercised by the owning tests.
- **28 actual Chrome browser assertions passed** against the Rust application,
  issuer, gateway and real Redis through the labelled transport bridge.
- Lost registration ACK and signed-batch responses were injected after real
  backend success. Retried descriptor and issue-envelope hashes remained equal;
  the same five distinct nonextractable holder keys completed the wallet.
- The browser received the actual protected resource; lost resource delivery
  reduced the wallet without an automatic redemption retry. Independent origin
  evidence recorded three requests from that principal, including the lost response.
- Reload and a separate browser profile/alias code could not refill quota.
  A different preassigned principal received its own allowance/resource, bringing
  the independent origin count to four. Logout cleared the native session cookie.
- Verified Secure/HttpOnly/Strict host-only cookies, credential-free holder
  requests, CSRF refusal, browser-supplied principal rejection, private-origin
  public-route denial and exact credential-free edge preflight policy.
- Fixed observed browser/gateway nonce clock skew using a bounded client time
  estimate; six boundary checks passed. Strict server expiry/claim checks and
  frozen proof bytes were unchanged. Diagnostic response delays are not in the
  final test and cannot conceal the original failure.
- Re-ran the **54-check gateway security suite**, which passed after shared
  harness changes. The actual browser reported zero uncaught JavaScript errors.
- Inspected the rendered frontend. Rust cached audit covered 157 dependencies
  with zero vulnerabilities/warnings; npm audit reported zero vulnerabilities,
  including development dependencies. No new dependency/image/browser downloads
  or host certificate trust changes were required for this part.

Deployed trusted TLS/CORS,
full activation/fencing, persistence across page reload, complete crash/hostile
load and performance acceptance remain later work.

## Part 8 â€” implementation

- Added explicit feature-gated test checkpoints around reservation, private-call
  boundaries, whole-result signing/commit and HTTP success release. Default
  issuer builds have no hook installer or runtime failure-control interface.
- Added a separate fault-worker build and private supervisor that actually
  SIGKILLs issuer processes, waits for exit and restarts the same ledger/key while
  the original gateway/Redis remain live.
- Added one-/three-item crash matrix, repeated result-commit boundary, changed
  retry refusal, stable ACK/cache checks and independent TS finalization plus
  real gateway/resource delivery after recovery.
- Added issuer-side expiry/retirement injection, real SQLite page-limit full,
  pre-commit error and post-commit acknowledgement uncertainty conditions.
- Kept result/allocation history and added conservative fault latching for the
  post-commit acknowledgement error branch; no memory fallback or refund.
- Added atomic aggregate report output with source-state metadata and no raw
  credentials/signatures, plus [recovery documentation](docs/ISSUER_RECOVERY.md).
- Recorded exact boundaries/tradeoffs in [decision.md](decision.md).

## Part 8 â€” verification, 7 December 2026

- The explicit feature build passed formatting, deny-warning Clippy and both
  fault-example builds in its separate target directory.
- **22 real issuer SIGKILL/truncated-delivery cases and five terminal cases
  passed, with 671 assertions.** One-/three-item batches covered every declared
  checkpoint; the before-result-commit boundary repeated three times per size.
- All recovered responses finalized and verified with the retained TS clients;
  **44 actual tokens reached the independent origin**, agreeing with allocation
  and operation evidence. Original gateway child and Redis incarnation remained
  unchanged within every recovery case.
- Changed operation IDs could not take over grants. ACKs stayed identical, each
  grant retained one logical operation/allocation, and committed-result retries
  made zero additional private calls. Observed pre-crash result/signature
  comparisons matched after recomputation where available.
- Expiry and issuer retirement after signing released no successful response.
  Pre-commit error rolled back; post-commit acknowledgement error preserved the
  completed batch but latched closed. Both retained allocation.
- The 64-item page-limit case observed actual SQLite `SQLITE_FULL`, no successful
  result and a persistent fault. Storage-fault retries did not sign/refill, and
  restart refused the faulted ledger rather than clearing it.
- Normal **feature-disabled** workspace formatting, Clippy, builds, startup
  refusal and Rust tests passed: two app auth, three gateway configuration,
  11 ledger, six issuer-service and six protocol groups. The intentional ledger
  process helper remains exercised by its owning tests.
- Normal 24-check issuer and 54-check gateway integrations also passed, followed
  by a final recovery campaign/report against the finalized source.
- Cached Rust audit: 157 dependencies, zero vulnerabilities/warnings. Existing
  toolchain, dependencies and Redis image were reused; only a separate fault
  target was compiled. No host disk filling or clock modification was performed.
- Aggregate report: ignored `product/evidence/issuer-recovery.json`, with actual
  execution time, source hash and dirty-development-tree metadata. It contains
  no request/token/voucher/private-key or response-fingerprint material.

These tests do not establish
physical power-loss/fsync behavior, complete gateway fencing/revocation or safe
same-generation gateway/Redis restart. Those limits remain explicit.

## Part 9 â€” implementation

- Added a managed local supervisor, private same-UID control socket and CLI for
  explicit staging, activation, status, fencing, offline retirement and successor
  staging. Existing component modes retain their own separate authority scope.
- Added durable generation states, consumed activation, completed-fence/key
  history and schema-version-2 startup refusal for older experimental ledgers.
- Added a shared monotonic lease/worker authority. Actual workers and claim
  receipts retain both the fence permit and a duplicate exclusive OS lock.
- Added managed Redis namespace/guard, incarnation and 1.5-second lease checks at
  final atomic claim; no startup reset, guard overwrite or reconnect acceptance.
- Connected managed issuer/gateway readiness to activation and the local lease;
  preserved standalone 503 readiness and refused managed-issuer component bypass.
- Implemented no-overlap successor validation, fresh keys/identity, a finite
  generation-history bound and same-real-window allocation preservation.
- Added a private real-CLI/HTTP/Redis campaign, independent TS crypto client,
  counted origin, real process pause/kill, and a test-only RESP reply-drop proxy
  for an actually committed claim whose ACK the gateway never receives.
- Added [operator/lifecycle documentation](docs/LIFECYCLE.md), updated product
  status and recorded the decisions/tradeoffs in [decision.md](decision.md).
- Unified workspace target builds to avoid repeated dependency-feature changes
  and redundant linking during checks; explicit fault examples stay excluded.

## Part 9 â€” verification, 7 December 2026

- Final default-feature workspace formatting, deny-warning Clippy, all-target
  builds, Rust tests and help/version/bare-startup-refusal checks passed.
  The 32 passing Rust tests include two lifecycle/ownership tests, two runtime
  fence/lease tests and the existing component groups. The intentional ledger
  process helper remains separately exercised by its owning tests.
- **103 assertions across nine real lifecycle cases passed.** The campaign used
  the actual admin CLI/control socket and issuer/gateway HTTP, independent TS
  token finalization/proof construction, real Redis and an independently counted
  origin. Pre-activation requests refused without poisoning later activation.
  The final campaign also invoked the actual offline `stage-initial`,
  `stage-successor` and `recover-retire` CLI commands; verification then reopened
  the ledger independently. The rebuilt harness passed Clippy/all-target build.
- Real same-window fresh-key rotation rejected an old proof, accepted a fresh
  token and retained the principal's earlier two allocations: only three more
  could be allocated; a sixth request for allowance was refused.
- A fence waited for an actual origin-bound worker to settle. Its pre-fence
  origin arrival was retained as evidence; post-ACK attempts added no arrival.
  Timeout/closure was never converted into a successful worker-fence marker.
- The RESP proxy observed one real successful Redis claim reply, then dropped
  that reply to the gateway. Independent Redis evidence retained one spend,
  origin arrivals stayed zero and retry could not resume acceptance.
- Real supervisor SIGKILL, a 1.8-second SIGSTOP/CONT lease-expiry pause, Redis
  flush/stale-guard restoration and Redis process restart all refused old
  acceptance and required durable retirement. No test changed the host clock,
  filled the host disk or touched legacy demo containers/state.
- Existing real issuer integration passed 24 checks. Existing gateway integration
  passed 54 checks, including the 20-attempt copied-proof race. An initial paired
  run had a harness exit 101 whose original diagnostic exposed only its byte
  count. After adding a sanitized panic-location diagnostic, isolated and paired
  reruns passed; that initial cause was **not established**, so these passes are
  not described as proof a flaky harness issue was fixed.
- The new campaign initially used raw client wall time and hit the already known
  small browser/server clock-skew boundary. Its proof builder now reuses the
  existing SDK's bounded `nonceValidationTime`; server time/expiry checks were
  not relaxed. The finalized campaign passed afterward.
- Cached Rust audit covered 157 dependencies: zero vulnerabilities/warnings.
  Existing images/dependencies were reused; no downloads or certificate trust
  changes were needed.
- Selected accidental-credential scan passed across 306 text files; whitespace
  checks were clean. No legacy `src/`, `config/` or `infra/` changes were made.
- Aggregate evidence is ignored `product/evidence/lifecycle.json`. It records
  actual execution time, parent commit, dirty-development-tree flag and source
  hash, with no raw credentials or Redis dumps. This is development evidence,
  not a claimed clean release attestation or formal audit.

The managed local profile is complete for this part. Docker/TLS packaging,
whole-deployment/browser readiness, broader hostile-load hardening, metrics,
matched release benchmarks and final rehearsal remain subsequent parts. The
single-process managed recovery tradeoff is explicit in the lifecycle guide;
this work does not promise HA or separate managed issuer-process continuation.

## Part 10 â€” implementation

- Investigated the earlier gateway-harness failure with a finite 12-round paired
  campaign and targeted Linux-socket reproduction. Added complete-frame test
  response handling, continued truncation/ambiguity refusal, first-failure/phase
  diagnostics, drained-stderr panic locations and bounded gateway cleanup.
- Corrected the gateway test's raw-client-clock assumption using the existing
  SDK helper; authoritative server time/expiry semantics remain unchanged.
- Demonstrated slow-body worker starvation before changing issuer/gateway
  ordering, then moved crypto permit acquisition after bounded body reading.
- Reproduced and corrected TypeScript's acceptance of BOM-prefixed canonical
  messages. Recorded the existing-profile conformance fix in the changelog.
- Reproduced identical duplicate Content-Length normalization hiding the
  duplicate from handler checks. Added a small shared raw-header rejection guard
  for issuer, gateway and app/origin HTTP, preserving bytes and outer deadlines.
- Added a pinned, unmodified public Wycheproof corpus/license/provenance, Rust
  corpus checks, a bounded private parser tool and Node WebCrypto verification.
- Added focused Rust/TS parser differential checks, two deterministic 10,000-case
  mutation seeds and separate ten-minute Rust/TS mutation-fuzz targets with
  process budgets, source identities and cleanup on failure.
- Added real malformed-HTTP, malformed holder-key, invalid-proof, slow-body,
  hostile-mix and native admin-peer-UID probes with independent origin/spend and
  process resource observations. Shared private test helpers do not add runtime
  admin/fault endpoints or change legacy services.
- Added [hardening scope and operating evidence](docs/SECURITY_HARDENING.md) and
  recorded the decisions/reasons in [decision.md](decision.md).

## Part 10 â€” verification, 8 December 2026

- Final workspace formatting, deny-warning Clippy, all-target builds, **39 Rust
  tests**, help/version and bare-startup refusal passed. The intentional ledger
  process helper remains exercised separately by its owning tests.
- The deterministic Linux regression reproduced the old read-to-EOF reset error
  with a complete BUSY response. The new collector passed that case and continued
  to reject truncated, ambiguous, oversized and unsupported-framing responses.
  The historical Part 9 panic's exact line remains unknowable from its discarded
  stderr; this is a proven crash-path fix, not a retrospective trace claim.
- The initial **12 paired issuer/gateway runs** passed after correcting the
  separate raw-client-clock test defect. After the final fixes, **three paired
  rounds** passed again: 24-check issuer and 54-check gateway campaigns each,
  including the copied-proof race and Redis uncertainty closure.
- **196 focused parser cases + 20,000 seeded mutations = 20,196 Rust/TS
  agreements.** BOM-prefixed TypeScript decode changed from accepted to refused;
  the canonical contract and Rust behavior remain unchanged.
- All **262 pinned Wycheproof cases** passed in Rust and Node WebCrypto (173
  valid, 89 invalid). The unmodified 242,550-byte corpus, Apache-2.0 license,
  source commit and SHA-256 are retained. Nested Git attributes preserve the
  upstream bytes across platform line-ending settings. No new runtime dependency
  download, image or browser installation was required.
- Both mutation-fuzz targets completed their full **600,000 ms** intervals:
  **11,076,109 Rust mutations** and **14,814,430 TypeScript mutations**, with no
  observed panic/hang. The Rust process had one CPU/512 MiB limits; Node had a
  192 MiB old-heap limit and observed peak RSS 273,384 KiB. Heap limit is not a
  total process RSS bound. Structurally accepted mutations are not authorizations.
- The final native campaign passed **87 checks**, including **64 malformed HTTP
  cases**, malformed P-256 keys/proofs and a connected UID-65534 client denied by
  actual admin peer credentials without lifecycle change. Synthetic tmpfs test
  permissions were restored. No host account/permission changes were made.
- The slow-body control changed from **503 with four incomplete peers before
  the fix to 200 afterward**. Real admission/signing also succeeded with an
  incomplete issuer body. The owner reached the origin with eight slow peers.
- In the final 20-request crypto burst, all 17 invalid attempts were rejected;
  the three mixed honest requests delivered **0/3** in that run. The separate
  slow-peer owner control delivered one resource, agreeing with one Redis spend
  and one origin arrival. This PASS concerns bounded refusal/safety, not a claim
  of honest availability under CPU saturation. An earlier burst delivered 3/3;
  no preferred outcome was selected for the final report.
- Process descriptors drained **19 -> 27 -> 19** and observed RSS was
  **10,364 -> 11,628 -> 11,632 KiB** in the final small controlled workload.
  These snapshots do not establish a production capacity or memory-leak bound.
- The actual installed Chrome **158.0.8127.108** journey passed **28 checks**
  with four independently observed origin arrivals. The browser routing bridge
  still does not prove deployed CA/SNI/DNS/native CORS or Firefox/WebKit support.
- Final lifecycle campaign passed **103 assertions/nine cases**, preserving
  fresh-key/quota continuity, real fence behavior and committed-claim ACK-loss
  refusal after the HTTP changes.
- Web typecheck/build, 128 contract checks and six SDK clock checks passed.
  Cached Rust audit covered 158 workspace/dependency entries with zero
  vulnerabilities/warnings. Selected credential scan passed 313 text files and
  whitespace checks passed. Legacy `src/`, `config/` and `infra/` are unchanged.
- Ignored development evidence: `product/evidence/parser.json`,
  `parser-fuzz.json`, `hardening.json` and refreshed `lifecycle.json`, with actual
  execution time, source hash, parent commit and dirty-tree metadata. The final
  campaigns agree on source hash
  `987c839f497aa7a36f025962c4ab488b8c6eb7da508fa5456c161fd18d1efa29`.

Aggregate metrics, matched release benchmarks,
Docker/TLS/offline packaging and final rehearsal remain Parts 11â€“14. Full native
TLS/CORS and capacity acceptance are deliberately not claimed by local tests.

## Part 11 â€” implementation

- Added typed, fixed-cardinality aggregate telemetry with two five-minute
  in-memory windows, nonblocking best-effort updates, quality flags, pool gauges
  and separate success/failure timing histograms.
- Instrumented issuance/cache, admission/refusals, holder verification, atomic
  claims, transport/capacity refusals and fixed-origin outcomes. Worker gauges
  retain ownership until actual work completes, including canceled HTTP work.
- Added read-only authority observations, separate durable-activation/readiness
  times and confirmed lifecycle/fence/fault observations. Metrics never become
  an input to authorization, quota or continuity decisions.
- Added the planned final origin-body permit recheck, retaining the spend and
  refusing a body that arrives after closure; added a real short-delay fence
  case to distinguish validated origin response from prepared resource success.
- Added a same-UID private `metrics.sock`, independent housekeeping and
  `tokenforge-admin metrics` / `dashboard` commands with protected atomic exports.
- Added a self-contained operator HTML view with private capture data, fixed
  schema, hashed CSP, no network requests, missing-data treatment and stale
  readiness warnings. Viewer loss does not affect the required supervisor lease.
- Added retention/contention/schema/export unit checks and a real operator
  integration campaign covering native access boundaries, credentials absent
  from exports, unchanged quota, viewer isolation and actual Chrome rendering.
- Added [operator commands and semantic limits](docs/OPERATOR_OBSERVABILITY.md)
  and recorded decisions/reasons in [decision.md](decision.md).

### Verification and limits

- Workspace formatting, Clippy with warnings denied, all-target build and
  startup checks passed. Rust tests: 46 passed; the separate opt-in fault test
  remains ignored in the default workspace suite.
- The real observer campaign passed 41 checks, including same-UID access,
  refusal of mutation-shaped requests, exact counter reconciliation with Redis
  and the independent origin, credential-free exports, unchanged quota and
  continued owner redemption after the observer socket was removed.
- Actual CLI JSON/HTML exports and Chrome 158 rendering passed, with no network
  requests or CSP errors. Missing telemetry displays Unknown; stale captures
  lose the ready indication. The exported dashboard was visually inspected.
- A short delayed-origin/fence case observed one confirmed claim and one
  validated origin response, but zero prepared resource successes and one
  uncertain outcome. The spent token was not refunded or retried.
- Affected regressions passed: lifecycle 103 assertions across nine cases,
  issuer 24 checks, gateway 54 checks and actual-browser journey 28 checks.
  These browser checks still use the local routing bridge, not deployed TLS.
- Initial artifact collection hit Docker's archive limitation for tmpfs files
  after successful CLI exports. The test now reads the two fixed aggregate
  files with in-container `cat`; the complete campaign passed afterward.
- Ignored evidence: `product/evidence/observer-check.json`,
  `operator-metrics.json`, `operator-dashboard.html` and
  `operator-dashboard.png`. Reports identify the parent commit and dirty
  development source; they are not clean release benchmark evidence.

The dashboard is a manually regenerated private snapshot. Metrics are
best-effort, bounded aggregate observations, not billing, client-delivery proof
or measured language speedup. Matched benchmarks, Docker/TLS/offline packaging
and final rehearsal remain Parts 12â€“14.

## Part 12 â€” implementation

- Added an offline release build command, source/binary build identity checks,
  a frozen benchmark plan and a Linux-only direct-socket protocol driver.
- Added five alternating load batches with bounded preparation/measurement,
  full acquisition and exact-retry timing, scheduled/actual access latency,
  complete outcomes and independent origin/Redis reconciliation.
- Added paired same-input TS/Rust primitive measurements and a two-minute
  hostile HTTP workload with a 30-second drain. No runtime profile, quota,
  dependency or public endpoint was added.
- Added exact sample statistics, pooled histograms, five-pair ratio summaries,
  p99 suppression, numeric evidence bundles and file/source/build manifests.
- Added focused statistic/scheduler checks and
  [benchmark commands and interpretation](docs/BENCHMARKS.md).

### Measurement gate and investigation

- Initial driver failures were corrected: private admission requires the
  `issuer-admission.local` Host name, and early timer wakeups must not dispatch
  before the planned send time. A focused scheduler regression covers the latter.
- The earlier strict metrics command could panic when its observer was
  unavailable. Benchmark collection now uses a safe observation command and
  retains missing telemetry/process-exit state. The test supervisor also keeps
  draining child stderr after readiness instead of closing its diagnostic pipe.
- A focused Astra read-only review helped distinguish request-side closure from
  heartbeat expiry. No delegated edits or concurrent Docker workload were used.
- Fixed, credential-free fault categories identified `clock-rollback` while
  the local lease was still positive. Independent Redis evidence showed
  `last_now=1796742857532` followed by Redis time approximately
  `1796742857439`: a real backwards wall-clock step of about 93 ms.
- A separate clock-only minute on this Docker VM (`tsc` clocksource), without
  credentials or service load, observed backwards steps of 104 and 100 ms while
  monotonic sample intervals remained about five milliseconds. Another minute
  observed 92 and 63 ms steps. This is an environment prerequisite failure,
  not evidence for weakening the rollback refusal or increasing the lease.
- Added automatic one-minute clock preflight. A detected rollback stops scored
  traffic, emits INCONCLUSIVE / NOT_RUN evidence and exits 2. No host clock or
  shared Docker/WSL setting was changed. A passing preflight alone does not
  prove future stability.
- Isolated primitive timings remain useful because their measurement clocks
  are monotonic. Five alternating matched pairs completed with identical
  blind-response digests. Exploratory and final runs show that the verification
  winner varies, while the selected Rust blind signer is faster in this scope.
  These are implementation-specific primitive results, not full-service or
  general language speedups. Final values are below; aborted development
  attempts are not pooled with them.
- Added manifest/statistics verification and `--require-pass`; an inconclusive
  report is never promoted to PASS. Full results stay in ignored evidence,
  with actual parent commit, dirty development source and artifact hashes.

### Final verification

- Formatting, Clippy with warnings denied, all-target build, startup checks and
  46 Rust tests passed; the one separate opt-in fault test remains ignored in
  the default suite. All five benchmark utility checks passed.
- Final matched primitive evidence:
  `product/evidence/benchmark-93b09682e056/report.md` and `report.json`.
  Five pairs contain 5,000 verification and 250 signing samples per
  implementation, plus separately excluded warmup. Blind-response digests
  agree. Median paired TS/Rust p50 ratios: verification **0.994** (range
  **0.830â€“1.230**), signing **127.063** (range **116.619â€“139.827**). Verification
  is approximately at parity in this run; this is no general Rust speedup claim.
- Its minute-long prerequisite check observed backwards steps of **110 ms**
  and **94 ms**. Overall result is INCONCLUSIVE, with zero scored gateway
  batches and no completed hostile-load acceptance. The command exits 2.
- The report verifier accepted the manifest and independently recomputed its
  statistics. `--require-pass` refused this inconclusive report with exit 2;
  changing the report Markdown caused hash verification to fail with exit 1.
- Evidence records parent `96999c3`, dirty development source, source hash
  `39f4c8643c661dd60e0a7493f9857b33e2b0af960d33792d664bee67f3e037b3`,
  Rust-source/binary/lock hashes and actual Docker/host metadata. No report is
  presented as clean release evidence or signed execution proof.
- No dependencies, images or toolchains were downloaded. Legacy `src/`,
  `config/` and `infra/` remain unchanged. Shared host/VM clock settings and
  other application containers were not modified.
- The default preflight gate was exercised independently: it observed backwards
  steps, wrote a verified INCONCLUSIVE report and started no scored requests.

**Part 12 performance acceptance remains incomplete.** B03 scored load and B04
hostile-load results need a stable VM clock before a fresh frozen campaign.
B01 legacy endpoint/TLS parity, B02 paired issuer transport, native browser/TLS
latency and B05 fresh legacy context are explicitly NOT_RUN; the primitive test
does not replace them. Packaging/rehearsal and those release measurements remain
open; no final performance claim is authorized by this part.

## Part 13 â€” implementation

- Added a trusted Rust operator for one-time provisioning, fixed-path service
  execution, targeted controls, exclusive offline retirement/rotation and
  staged stale-socket cleanup. No public admin or reset endpoint was added.
- Added pinned Debian/Nginx bases, an explicit production image context,
  precompiled assets and non-root Compose deployment. Only TLS binds
  `127.0.0.1:8443`; private roles use permissioned Unix sockets.
- Added persistent role-specific volumes, a generated local CA/leaf,
  finite private inventory and real fifteen-minute quota epochs. Initial
  generation remains STAGED until explicit clock-gated activation.
- Added image-identity checks, startup/configuration/trusted-handshake checks,
  offline image export/import and package inventories. Secrets and current
  authoritative volumes are not part of the archive.
- Added isolated checks for real Node TLS, CA/SNI/Host refusal, CORS, framing,
  private routes, cookies, non-root/read-only mounts and runtime contents.
- Added [the deployment runbook](docs/DEPLOYMENT.md) covering CA trust,
  start/stop/recovery/rotation, offline use and residual limits.

### Verification and remaining gates

- Formatting, Clippy with warnings denied, all-target compilation, 46 Rust tests
  and startup checks passed. One opt-in fault test remains ignored by the
  default suite. The new operator's help/version/bare-startup behavior is now
  included; bare startup refuses with exit 78 and cannot provision implicitly.
- The final real deployment campaign passed **37 checks**. These used explicit
  CA verification over native TLS 1.3, not a browser routing bridge or disabled
  certificate validation. CA/SNI/Host refusal, actual CORS, ambiguous framing,
  private-route denial, cookie attributes and role mounts were exercised.
  Checks require actual certificate-chain/unrecognized-name alert reasons and
  exact 400/403 refusals, so inactive upstream 503s cannot stand in for policy.
- Repeated provisioning refused existing private state. Offline rotation
  refused running containers; after stop, it produced a fresh signing key and
  generation, retained the inventory and kept/advanced only the real epoch.
  The successor was actually started, remained STAGED, published its new
  approved key and served the trusted TLS page without automatic activation.
- Actual image archive export/import and exact-role image ID verification
  passed on this host. No private volumes were exported or restored. This is
  an archive round-trip, not an independently rehearsed fresh-machine install.
  A deliberately mismatched archive checksum was refused before image loading.
- Native runtime containers are non-root/read-only; only TLS publishes the
  loopback port. The runtime image inspection found no Node, Cargo, workspace
  or test harness tree. Installed package inventories accompany image IDs.
- Initial packaging failures exposed an invalid Nginx directive, unused module
  temporary paths outside tmpfs, and Docker Desktop's internal-bridge host-port
  behavior. Configuration validation, all temporary paths and the TLS bridge
  were corrected before the final passing campaign. Startup now requires a
  verified TLS handshake, rather than trusting container creation.
- First builds downloaded the pinned runtime/TLS bases and certificate tools.
  No new external Cargo dependency was introduced: the lockfile adds only the
  local operator package. Legacy `src/`, `config/` and `infra/` are unchanged.
- Ignored execution evidence is `product/evidence/deployment-check.json`;
  immutable image/binary/package records are in
  `product/.runtime/release-build.json`. They retain their actual development
  parent commit and dirty-tree status, not a clean release claim.

**Release acceptance remains INCONCLUSIVE.** Today's initial clock preflight
still observed backwards steps of 36 and 56 ms; the final activation gate also
refused the unstable clock and left the deployment STAGED. No clock setting,
lease or rollback acceptance rule was weakened. No OS/browser certificate store
was changed. Native browser journey, sustained readiness, clean offline
rehearsal and Part 12's outstanding benchmark gates still need completion;
Part 14 has not started.

## Part 12 follow-up - current-protocol comparisons (9 December 2026)

### Work implemented

- Extended the bounded clock prerequisite to support a five-minute observation,
  with Docker startup/teardown outside the sampling interval. The first extended
  attempt timed out and produced no result. After the user's Docker Desktop
  update to 4.102.0, a fresh five-minute observation passed with zero backward
  wall-clock steps. Strict product rollback protection and lease bounds remain.
- Added a benchmark-only TS holder-v2 issuer/gateway reference with a signer
  worker, authenticated context/nonce/token/proof checks, private admission
  binding, whole-batch exact-response caching and unchanged real Redis claim
  Lua. Its volatile issuance state is explicitly weaker than Rust durability.
- Added a separate common verified TLS 1.3 frontend and a five-pair benchmark
  driver for identical current-protocol requests, full access, fresh issuance
  and exact retries. Independent origin and separate Redis spend counters must
  reconcile. No legacy IP/ARC runtime or production authorization rule changed.
- Added paired JSON/Markdown evidence, source/lock/binary identities, raw numeric
  samples, per-process CPU/RSS scope and a verifier that recomputes statistics
  and independent counter deltas. Pilots cannot satisfy its release PASS gate.
- Documented the approved B01-v2-reference / B02-v2-memory-vs-durable amendment.
  The original historical regional compatibility comparisons were not executed
  and are not relabelled as completed migration measurements.

### Checks completed before scoring

- Five benchmark statistics/scheduler tests passed.
- The optimized binaries were rebuilt offline against the current Rust source.
- The unscored real TLS pilot passed all twelve comparison prerequisites and
  its valid paired workload. These include invalid crypto with exact refusal,
  owner survival, concurrent copied-proof replay and real Redis claim-ACK loss.
- Development failures exposed certificate-volume ownership, a RESP3/RESP2
  mismatch in the private reference connection and incorrectly formed negative
  test fixtures. They were corrected before the successful pilot. Astra's
  focused read-only review caught two fixtures that rejected at the wrong
  validation layer; the corrected tests require cryptographic ACCESS_DENIED.

### Scored paired result

The earlier five-minute observation aged out during development. A fresh
five-minute prerequisite passed with zero backwards steps. All five scored
pairs and twelve safety prerequisites completed; the evidence verifier passed.
Rust delivered 250/250 offered accesses and TS delivered 233/250. The remaining
TS outcomes were six capacity misses and eleven BUSY refusals. The strict
completion state remains **INCONCLUSIVE**, with no load adjustment or selected
rerun to hide them. The public [results](docs/BENCHMARK_RESULTS.md) include
pooled quantiles, scope and raw-evidence location. This is not a historical
migration or unqualified latency-speedup claim.

### Rust B03/B04 execution and remaining acceptance

All ten 1000-token batches and the two-minute hostile workload plus thirty-second
drain completed. Raw-evidence integrity and statistic reconciliation passed.
Rust delivered 9866/10000 load requests: 133 could not start at the configured
concurrency and one received BUSY. All final batch snapshots were available
and ready; independent spends and origin arrivals reconcile. Strict load
completion remains **INCONCLUSIVE**, not a fabricated full PASS.

The bounded hostile-workload safety check passed: 240/240 honest deliveries,
480 invalid proofs denied, 960 valid prepare responses and 480 bounded
incomplete-body fixture attempts. Origin arrivals/spends were exactly 240 and
the instrumented pools drained. This is healthy-Redis direct HTTP evidence,
not Internet DDoS or deployed browser/TLS capacity.

Public results and evidence locations are in [BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md).
Five scheduler/statistics tests, twelve paired security prerequisites, both
evidence verifiers, selected credential scanning and whitespace checks passed.
After scoring, diagnostic exception values were redacted and the paired
identity inventory gained the explicit web dependency lock; timed behavior
was unchanged and original measurement identities remain intact.

The benchmark execution backlog is now measured within the documented amended
scope. Full-load acceptance is not green and final release acceptance is not
claimed. Persistent-disk/dependency capacity, native browser journey, offline
rehearsal and Part 14 remain separate. No main merge or legacy IP/ARC changes.

## Part 12 performance fix - immutable policy validation

### Diagnosis and implementation

- Old load records showed 133 driver-side capacity misses and one gateway BUSY.
  At concurrency one, the Node client used about three times the managed
  issuer/gateway process CPU. Trace review found repeated full static policy
  validation and RSA import/export while building the same holder proof.
- Added weak, object-identity memoization of static policy validation, issuer
  modulus and policy digest. Only frozen flat plain data objects are eligible.
  Mutable policies, nested values and frozen getter objects are revalidated.
  Concurrent callers share pending work; rejected results are evicted.
- The actual SDK already freezes its cloned policy. Private load-driver and
  TS-reference policies now use that same supported immutable path.
- Window checks, nonce expiry, token/holder/request bindings, signature checks,
  Redis claims, quota, leases, request deadlines and concurrency stay active
  and unchanged. No automatic retries, allowance refill or token refunds.
- Added a finite unscored capacity diagnostic using unchanged 20/s and 80/s
  offered rates, maxima one/eight, the same two-CPU/1 GiB fixture and independent
  origin/spend reconciliation. It records cgroup CPU and driver event-loop data.

### Focused verification

- TypeScript typecheck, browser asset build and all 139 contract checks passed.
  Regression checks cover concurrent static validation, unchanged golden proof
  bytes, policy/nonce expiry, changed binding, mutable key changes, frozen
  accessors, rejected policies and independent generation digests.
- A host-only diagnostic of 110 proof-input calls reduced RSA issuer imports
  from 330 to one. Its 100 post-warmup observations had p50 2.65 to 0.54 ms
  and p95 4.76 to 1.20 ms. These are validator timings, not service benchmarks.
- Three unscored 250-token rounds per load delivered 1497/1500. All started
  requests succeeded, with no gateway BUSY. Concurrency-eight delivered 750/750;
  concurrency-one delivered 747/750. A roughly 150 ms scheduler pause caused
  two late skips and one subsequent occupied-slot skip. Cgroup CPU throttling
  was zero. This does not prove the operating-system cause of that pause.
- Successful unscored access p50/p95 was 11.52/19.28 ms at concurrency one and
  8.01/15.01 ms at concurrency eight. The smaller diagnostic is not pooled with
  old scored results and cannot replace the full campaign.

The fresh five-minute clock prerequisite passed with zero backward steps.
All five optimized matched pairs and twelve security prerequisites passed:
both lanes delivered 250/250. Its evidence verifier passed, including
`--require-pass`. This resolves the matched comparison's prior completion
failure at the unchanged rates and limits. Original evidence remains separate.
The full optimized Rust campaign also passed at unchanged settings: all ten
1000-token batches delivered 10000/10000 with no driver skips or BUSY, and all
final observer snapshots were available and ready. Actual spends and origin
arrivals reconcile. Pooled full-access p50/p95 was 12.64/17.03 ms at concurrency
one (previously 22.07/30.69), and 8.07/12.13 ms at concurrency eight (previously
11.26/95.99). The unchanged hostile check passed: 240/240 honest deliveries,
480 invalid proofs denied, exactly 240 origin arrivals/spends and pools drained.
Both new evidence verifiers passed with `--require-pass`.

Evidence is `product/evidence/paired-250b325c0bee/` and
`product/evidence/benchmark-40d6422d9c51/`; public tables and interpretation are
in [BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md). Both campaigns measured
source hash `c9a49e7b4c4265dc568986888e94735ed2ab5d169dc9c2307245993a01116590`.
Windows Balanced power plan was observed; AC status was not verified and no
power setting changed. Results do not guarantee zero future OS pauses.

This resolves both previously INCONCLUSIVE performance-completion results
within the amended local benchmark scope. Initial runs and the imperfect
unscored diagnostic remain visible. Delayed-dependency/persistent-disk capacity,
native browser/deployment readiness and Part 14 remain separate acceptance.

The browser assets and local deployment images were rebuilt successfully using
the cached offline Rust toolchain and image layers. The packaged client now
contains the optimization. Build metadata retains its real development parent
and dirty-tree status; existing offline archives must be regenerated for the
final rehearsal. No authoritative volumes were provisioned, reset or changed.

## Part 13 follow-up - packaged activation and native browser acceptance

### Work completed

- Reran the actual packaged deployment after Docker repair and the client
  optimization. All 37 TLS/container checks passed with real activation true
  and a passing clock gate. Rotation and image archive export/import were
  exercised on isolated synthetic volumes; ordinary deployment data was untouched.
- Added a native Chromium acceptance checker using real loopback DNS/HTTPS,
  TLS 1.3, Nginx, Rust app/issuer/gateway and Redis. No browser routing bridge,
  mock response, certificate bypass, server policy relaxation or Node runtime
  in the production image was introduced.
- Added guarded public-CA import/removal for a disposable profile's Chromium
  certificate database. The installed browser created schema v1, checked before
  any edit; only a fresh checker profile with zero certificate entries is
  accepted. Unknown schema fails rather than falling back to ignored TLS errors.
  Windows trust and normal browser profiles were not changed.
- Added credential-free native evidence, checksum/invariant verification and
  updated the deployment runbook with reproduction and remaining boundaries.

### Verification

- **31 native browser assertions passed** on Chrome 158.0.8127.108. The browser
  rejected the untrusted CA, accepted real HTTPS after profile-local trust and
  again rejected it after trust removal. The profile was then removed.
- Actual browser login and five-token acquisition succeeded; Secure/HttpOnly/
  SameSite=Strict host-only session cookies stayed on the app origin. Anonymous
  issuer/gateway traffic carried no session credentials. Forty-two real CORS
  preflights were observed without altering requests or responses.
- Copied redemption received 403 ALREADY_SPENT and added no origin arrival or
  spend. Exhaustion, tab reload and alias login did not refill the principal.
  Another admitted principal obtained its independent allowance and resource.
- During sixty idle seconds the gateway remained ready with no additional
  origin deliveries or spends; subsequent native browser access still worked.
  Logout cleared session cookies and explicit manual stop acknowledged fencing.
- Seven independent protected-origin deliveries matched exactly seven real
  Redis spends. Frontend had no uncaught errors. The native report verifier
  passed its checksum, trust boundaries, recorded checks and counter invariants.
- Initial checker failures were test-observation issues: navigating certificate
  manager from an expected certificate-error page, then relying on high-level
  Playwright events for frame-less CORS preflights. A fresh internal page and
  read-only native Chrome network events corrected these before PASS.
- Actual execution evidence is `product/evidence/deployment-check.json` and
  `product/evidence/native-deployment-check.json` with SHA-256 sidecar
  `efe8c4860e88c5b4693cfa12a90cc82b6ff1235a86bef279b4605945642f2338`.
  Native run measured source hash
  `e71223f1106f3ae41d6240ca1d00f077e57a946749355334685f3022d9eca196`
  at development parent 313b6c9/dirty source. The later verifier and dynamic
  dirty-status collection do not relabel that original run as a final-commit run.

**Part 13's local activation/browser validation is now PASS.** This does not
establish other-browser support, extended uptime, production-disk behavior or
high availability. No default demo deployment was left provisioned/running and
no ordinary browser CA was installed. Part 14's final freeze, regenerated
offline bundle and live/offline rehearsal remain.

## Part 14 - release tooling and source freeze

### Implemented before the freeze

- Found and closed an offline dependency gap: deployment activation's clock
  probe previously depended on a Node Docker image not in the three-image
  archive. Added bounded read-only `check-clock 60|300` to the existing Rust
  operator and selected it explicitly for activation. Default developer Node
  benchmark probing remains available. Request/authority paths are unchanged.
- Added clean-commit/image-bound portable packaging, file/config/image hashes
  and a verifier. Runtime delivery includes three images, two Node built-in
  operator scripts and public guides; no compiler, npm dependency install,
  private state or fourth image is needed for startup.
- Added two-rehearsal receipt verification and a six-minute native browser
  schedule against copied bundle deployment scripts and imported images.
  External browser DNS is blocked without disconnecting the laptop. Each run
  gets a fresh isolated fixture, verifies native CA trust/removal and fences
  explicitly. Real epochs and allowance accounting remain unchanged.
- Added [FINAL_DEMO.md](docs/FINAL_DEMO.md) with startup/stop/recovery commands,
  presenter sequence, optional native replay, evidence locations and honest
  fallback boundaries. Updated the product entry point and deployment guide.

### Pre-freeze checks

- Formatting, Clippy with warnings denied, all-target compilation, 49 Rust
  tests and CLI startup checks passed. One pre-existing opt-in fault test
  remains ignored by the default workspace suite. The three added tests cover
  rollback detection, equal/forward samples and unsupported duration refusal.
- All 139 TypeScript contract checks, typecheck and selected credential scan
  passed. No new dependency or image/browser download was needed.
- The rebuilt runtime's real sixty-second clock probe passed with zero
  backwards steps and `implementation=bundled-rust-runtime`.

Source/tooling will now be committed before the final clean build and archive.
Two frozen-bundle rehearsals and their receipts are still pending; this entry
does not claim final release acceptance yet.

### Frozen delivery and final rehearsal result

The source/tooling freeze was committed and pushed as **9c8a6f3**, then built
with clean product source. Packaging verified three images and 36 hashed files
at `product/.runtime/releases/tokenforge-9c8a6f35307d-729691`. Private authority
and browser state are excluded. The issuer, managed admin/gateway and app
executables are byte-for-byte unchanged from the prior package; only the
operator gained its read-only clock command.

Both scheduled six-minute native rehearsals passed **34 assertions** each:
demo durations were 362205.8807 ms and 361843.5254 ms. Each imported the image
archive and ran copied bundle scripts, with actual TLS 1.3, Chromium, Rust
services and Redis. Seven independent deliveries matched seven spends per run.
Both captured copied-proof replay refusal, principal quota across reload/alias,
independent honest access, sixty idle seconds, continued delivery and manual
fenced stop. Browser external DNS was blocked; the laptop remained connected.
The second run waited for the real epoch rather than resetting quota/time.

The final verifier passed core file/config/image hashes and both receipt hashes,
clean frozen-source identity, clock implementation, trust removal and counters.
Receipts and `verification/acceptance.json` are in the bundle; their exact hashes
and scope are in [RELEASE_ACCEPTANCE.md](docs/RELEASE_ACCEPTANCE.md). Normal user
data/trust were untouched; temporary profiles, test containers/volumes and
public checker CA folders were removed. Services are stopped safely.

**Part 14 is complete for the documented local release.** The guide, bundle
and finite evidence satisfy the agreed stop condition. Earlier benchmark/fault
records keep their original identities; no unrelated load campaign or legacy
IP/ARC change was added. No fresh-OS/physically-disconnected-host, HA, extended
uptime or production performance guarantee is implied. The final receipt
documentation commit does not change the frozen executable/source artifact.
Main remains untouched; presentation preparation/startup is in FINAL_DEMO.md.

## Finals readiness F01 - completed 11 December 2026

### Changes

- Corrected the actual example frontend logout handler: successful HTTP
  acknowledgement is required before displaying confirmed sign-out. HTTP
  refusal, network failure and five-second timeout explicitly leave logout
  unconfirmed and preserve the tab wallet. No retry/refund is automatic.
- Confirmed logout discards wallet/resource display and shows `Signed out`.
  It no longer makes a new issuer/config request as part of logout. The next
  explicit sign-in creates an empty client; existing principal quota is retained.
- Added `check-logout-ui.mjs` / `npm.cmd --prefix product/web run test:logout`
  against the actual frontend with synthetic DOM/SDK/session transport.
- Extended the existing real Chrome/Rust bridge to verify HTTP 403/500 refusal,
  response loss after real session revocation, reload session truth and sign-in
  after acknowledged logout without quota refill.
- Added [SUPPORTED_SCOPE.md](docs/SUPPORTED_SCOPE.md). Corrected stale current
  status wording in the entry point, lifecycle, browser and hardening guides;
  historical checks retain their original scope and source identities.

### Verification and limits

- Focused logout UI suite: **53 assertions passed**. Includes successful logout,
  HTTP refusal/server failure, transport loss before/after simulated revocation,
  timeout, retained wallet and explicit next sign-in.
- TypeScript typecheck, SDK/frontend bundling, all **139 contract checks** and
  whitespace/diff checks passed.
- Real Chrome 158.0.8127.108 / Rust / Redis routing-bridge journey: **38 assertions
  passed**, with four independent resource deliveries. Logout failure checks
  added no protected delivery. Synthetic containers and volume were cleaned by
  the existing harness; ordinary demo state was not used.
- The first integration attempt could not connect because Docker's Linux engine
  was stopped. Docker Desktop was started, then the check passed. This was an
  environment prerequisite failure, not a failed logout assertion.
- These checks are not native-TLS acceptance of a new package. The frozen
  `9c8a6f3` bundle remains the accepted fallback; no release or historical
  benchmark was relabelled. No dependency download or Rust/backend change was
  needed. Legacy IP/ARC and main remain untouched.

F01 is complete after its commit. F02 (theft/owner/replay judge evidence view)
has not started; remaining readiness work is in the parent
`finals_readiness_plan.md`.

## Finals readiness F02 - completed 11 December 2026

### Changes

- Reviewed, fixed, and hardened the host-side F02 judge harness under
  `product/scripts/`: `judge-demo.mjs`, `judge-actor.mjs`, `judge-report.mjs`,
  and `check-judge-report.mjs`.
- Fixed two test-actor defects uncovered during inspection and first live runs:
  replaced `Uint8Array` object-identity policy comparison in `judge-actor.mjs`
  with exact canonical byte equality (`policiesEqual`), and fixed `makeProof`
  calling `key.privateKey` on an already-unwrapped `CryptoKey` (`signProof`).
- Hardened `judge-demo.mjs` and `judge-report.mjs`: repo-root `git` status
  resolution, truncated HTTP response handling, recording unexpected `200`
  replay responses accurately, partial-init Docker volume cleanup, allowlisted
  preflight refusal reasons (`controller-lock-held`, `port-8443-occupied`,
  `insufficient-quota-window`), `.json` CLI extension check, and distinct
  `Stopped receipt` HTML labelling for failed/incomplete receipts.
- Expanded `check-judge-report.mjs` with regressions for `policiesEqual`,
  `signProof`, missing `after` observer, missing `deployment`, zero issued
  tokens, wrong phase outcomes, race accounting mismatches, nested unexpected
  keys, output redaction, HTML state rendering, and `judge-report.mjs` CLI
  checksum/refusal checks.
- Added [JUDGE_DEMO.md](docs/JUDGE_DEMO.md) and discoverable references from
  `product/README.md`, [SUPPORTED_SCOPE.md](docs/SUPPORTED_SCOPE.md),
  [FINAL_DEMO.md](docs/FINAL_DEMO.md), and `product/web/package.json`
  (`test:judge-report`).

### Verification and limits

- Syntax checks (`node --check`) and focused regression/receipt suite
  (`node product/scripts/check-judge-report.mjs` and
  `npm.cmd --prefix product/web run test:judge-report`): **53 assertions
  passed**, including verifying `judge-report.mjs` refuses the retained failed
  receipt `product/evidence/judge-d5e72389b9e5/report.json`.
- Preserved earlier failed/refused receipts honestly:
  `judge-d5e72389b9e5` (initial policy-comparison failure),
  `judge-cf4fce8e7bb4` (`token-theft` failure from the `makeProof` `CryptoKey`
  bug), and `judge-e08e41e00e5f` (`insufficient-quota-window` refusal).
- Automated live `--race` sequence (`product/evidence/judge-99234b0f25d2/`):
  **PASS across all 6 steps** against the real packaged TLS/Nginx/Rust/Redis
  containers after 60-second VM clock observation: `issuance` (`5` tokens,
  `0/0`), `token-theft` (`403 ACCESS_DENIED`, `0/0`), `holder-substitution`
  (`403 ACCESS_DENIED`, `0/0`), `owner-redemption` (`200`, `+1/+1`),
  `request-replay` (`403 ALREADY_SPENT`, `1/1`), `copied-proof-race` (`20`
  attempts: `1` accepted, `14` replays, `5` busy; `2/2` total), confirmed
  fencing and cleanup, verified by `judge-report.mjs`.
- Interactive `--interactive` CLI flow via Windows ConPTY
  (`product/evidence/judge-4af827eddd91/`): verified non-TTY refusal (`exit
  78`), passed all 5 steps (`PASS`, `1/1`), ran `owner-redemption` and
  `request-replay` together without pause, held the 4 containers warm
  (`RUNNING`/`PENDING`) at the final prompt until Enter triggered fencing and
  removal (`fixture_stopped: true`), verified by `judge-report.mjs`.
- Confirmed `tokenforge-product:finals` runtime image still matches release
  freeze `9c8a6f35307d6b4b37d2d89bb27a1e86645372a4` with no Node, Cargo, or
  judge scripts; `judge-controller.lock` is absent and no `tokenforge-check-*`
  containers or volumes remain.
- These runs exercise isolated Node/WebCrypto actors over real TLS 1.3 rather
  than native Chromium UI; `9c8a6f3` remains the accepted offline bundle, and
  F03â€“F06 have not started.

## Finals readiness F03 - completed 11 December 2026

### Changes

- Reviewed and finalized the host-side F03 shared-egress fixture and read-only
  preflight under `product/scripts/`: `shared-egress.mjs`,
  `egress-network.mjs`, `egress-client.mjs`, `egress-report.mjs`,
  `preflight.mjs`, and `check-egress.mjs`.
- Fixed two concrete defects found during focused cancellation and RPC review:
  - Added pre-aborted `AbortSignal` rejection in `createProxyFetch` and
    `ProxyAgent.createConnection`, plus a `if (finished)` guard on `req.on('connect')`
    and timeout clearing on `secureConnect` in `egress-client.mjs`.
  - Extracted `attachJsonLineRpc` in `shared-egress.mjs`, prevented post-ready
    `{ready: true}` messages from stalling pending RPCs, killed timed-out
    sidecars on deadline, and added private `/inventory/accounts.json`
    verification that `client-1` and `client-1-alias` share a principal while
    `client-2` is distinct (without exporting any identifier).
- Expanded `check-egress.mjs` from 41 to **63 assertions**, adding prompt
  settlement regressions for malformed JSON, extra keys, wrong request IDs,
  `ok: false` child errors, mid-call child exit, and post-ready stray lines;
  local ephemeral `127.0.0.1` adapter cancellation tests before connection,
  during `CONNECT`, and during `TLS` setup; HTTP body/method/header/redirect/CA/SNI/no-fallback/no-anonymous-credential
  contracts; receipt redaction; and `egress-report.mjs` CLI checks.
- Added [SHARED_EGRESS.md](docs/SHARED_EGRESS.md) and links from
  `product/README.md`, [SUPPORTED_SCOPE.md](docs/SUPPORTED_SCOPE.md),
  [FINAL_DEMO.md](docs/FINAL_DEMO.md), and `product/web/package.json`
  (`test:egress`).

### Verification and limits

- Syntax checks (`node --check`) across all six F03 scripts,
  `node product/scripts/check-egress.mjs` / `npm.cmd --prefix product/web run test:egress`
  (**63 assertions passed**), `npm.cmd --prefix product/web run typecheck`, and
  `npm.cmd --prefix product/web run test:contracts` (**139 assertions passed**)
  all passed.
- Verified standalone `node product/scripts/preflight.mjs` against an
  unprovisioned environment fails closed (`exit 1`,
  `{"state":"UNAVAILABLE","reason":"read-only-preflight-unavailable","authority_changed":false}`)
  without creating `tokenforge-product` volumes.
- Retained earlier receipts honestly: `product/evidence/egress-d8ab31fd6292/`
  (`FAILED`, missing `--network-alias` before the alias fix, confirmed cleanup,
  refused by `egress-report.mjs` with `exit 1`) and
  `product/evidence/egress-3eed17585ab3/` (initial `PASS` across all six
  checkpoints, verified by `egress-report.mjs`).
- Post-fix bounded live sequence (`product/evidence/egress-747e2afd4ba5/`):
  **PASS across all 6 checkpoints** against the packaged TLS/Nginx/Rust/Redis
  services after 60-second VM clock activation (`topology` `0/0`,
  `route-controls` `0/0`, `shared-access` `0/0`, `client-a-exhaustion` `5/5`,
  `alias-refusal` `5/5`, `client-b-independent` `6/6`; `53` witness/proxy
  connections; confirmed fencing and cleanup), verified by
  `node product/scripts/egress-report.mjs product/evidence/egress-747e2afd4ba5/report.json`.
- Confirmed `judge-controller.lock` is absent, zero `tokenforge-check-*`
  containers, networks, or volumes remain, and `tokenforge-product:finals`
  images/SDK public API/cryptography/legacy `src/` remain unchanged (`9c8a6f3`
  accepted bundle preserved).
- This exercises the compiled TS SDK in isolated Node containers rather than
  native browser proxy/CORS settings, public VPNs, or unique-human identity.
  F04â€“F06 have not started.

## Finals readiness F04 - completed 11 December 2026

### Changes

- Added [PRIVACY_THREAT_MODEL.md](docs/PRIVACY_THREAT_MODEL.md) detailing
  the five-stage protocol/authority flow, component-by-component metadata
  retention matrix (from `schema.sql`, `ledger.rs`, `replay.rs`, `claim.lua`,
  `example-app`, `telemetry.rs`, `observer.rs`, `nginx.conf`, `compose.yaml`,
  `sdk.ts`, and `egress-network.mjs`), and nine explicit threat boundaries.
- Added [REQUIREMENTS_EVIDENCE.md](docs/REQUIREMENTS_EVIDENCE.md) mapping all
  ten `PS-024.pdf` Key Requirements, Expected Outcomes, and Deliverables to
  implementation, exact checks/receipts, source/image identities, explicit gaps
  (native-browser proxy `O1`, F05 browser timing slice, F06 deck/rehearsal),
  and regeneration commands.
- Added [INTEGRATION.md](docs/INTEGRATION.md) documenting the runnable
  `createClient` + `example/main.ts` + `tokenforge-example-app` vertical slice,
  policy pinning, session/CSRF, server-derived principal admission, exact
  issuance retry, uncertain delivery, safe logout, single-host operating
  commands, and replacement seams.
- Added `product/scripts/check-integration-sinks.mjs` and wired
  `test:integration-sinks` in `product/web/package.json` to exercise the real
  `createClient` SDK over TLS 1.3 and audit live container logs, Nginx config,
  Redis keys, `metrics.sock`, and read-only SQLite tables against synthetic
  canary markers.
- Added discoverable links in `product/README.md`,
  [SUPPORTED_SCOPE.md](docs/SUPPORTED_SCOPE.md), and
  [FINAL_DEMO.md](docs/FINAL_DEMO.md).

### Verification and limits

- Static audit of Rust `println!`/`eprintln!`/`writeln!`/`dbg!` across
  `product/rust/*/src` confirmed zero raw credentials, codes, cookies,
  principals, tokens, vouchers, or proofs logged to stdout/stderr.
- Live isolated integration & canary sink run
  (`product/evidence/integration-sinks-ad38aefed2ef/report.json`): **15/15
  checks passed** against packaged `9c8a6f3` services (`createClient` policy
  pinning, host-only cookie, browser-supplied `admission_principal` `400`
  refusal, bad CSRF `403`, simulated lost issuance response + exact retry
  recovery, 5 resource deliveries, alias non-refill, confirmed logout, direct
  origin `403`, CORS preflight, zero canary markers in `docker logs`, Nginx
  `access_log off`, 6 Redis keys, `metrics.sock` counts `5/1/5/2`, SQLite
  `0700`/`0600` & 1 grant/5 allocated with zero plaintext vouchers/codes/tokens,
  and confirmed fencing/volume cleanup).
- `node --check product/scripts/check-integration-sinks.mjs`,
  `npm.cmd --prefix product/web run typecheck`, `test:contracts` (139 checks),
  `test:logout` (53 checks), `test:judge-report` (53 checks), `test:egress`
  (63 checks), `git diff --check`, markdown link checks, and selected
  credential checks all passed.
- Runtime images (`9c8a6f3`), SDK public API, cryptography, and legacy `src/`
  are unchanged; `judge-controller.lock` is absent and zero `tokenforge-check-*`
  containers or volumes remain. F05, F06, and optional F07 remain untouched.

## Finals readiness F04 follow-up - completed 11 December 2026

### Changes

- Corrected [PRIVACY_THREAT_MODEL.md](docs/PRIVACY_THREAT_MODEL.md) to
  distinguish narrow `/app/admit` handler inputs from full `app` edge-proxy
  and `tls` (Nginx `1.30.8-1~trixie`) process visibility over decrypted
  `/v2/holder/*` payloads, remove fixed `127.0.0.1` Nginx peer claims, clarify
  shared edge/operator correlation limits, separate transient RAM observation
  from persistence/logging/exports, tie log-driver behavior to the host Docker
  daemon, and use canonical `frame('context', ...)` / `frame('proof', ...)`
  descriptions rather than literal concatenation.
- Narrowed sink-audit claims across [PRIVACY_THREAT_MODEL.md](docs/PRIVACY_THREAT_MODEL.md)
  and [REQUIREMENTS_EVIDENCE.md](docs/REQUIREMENTS_EVIDENCE.md) to finite
  24-canary observations plus source/config inspection.
- Updated [INTEGRATION.md](docs/INTEGRATION.md) with exact `sdk.ts` /
  `contracts/holder-v2.json` retry rules (`202 ISSUANCE_PENDING` and
  `503 ISSUANCE_BUSY` vs. terminal `503 DEPENDENCY_UNCERTAIN` / `503 BUSY`),
  post-dispatch `DEPENDENCY_UNCERTAIN` vs. `RESOURCE_OUTCOME_UNCERTAIN`
  behavior, and an explicit note that the packaged `9c8a6f3` frontend predates
  F01 (`3e17fde`).
- Updated `product/scripts/check-integration-sinks.mjs` to inspect Redis guard
  hash fields and spent string values/TTLs, scan post-`stop` shutdown container
  logs, verify quiescent SQLite only after `stop` + `compose down`, record
  `controller.source_scope`, `sdk_bundle_hash`, `deployment`, `sink_audit`, and
  sanitized failure `phase`/`reason`.
- Added offline receipt verifier `product/scripts/verify-integration-sinks.mjs`
  and wired `verify:integration-sinks` in `product/web/package.json`.

### Verification and limits

- `node product/scripts/verify-integration-sinks.mjs --self-test`
  (`npm.cmd --prefix product/web run verify:integration-sinks`): **12
  assertions passed** (missing check, canary hit, missing metrics/sink audit,
  failed under `--require-pass`, unexpected extra fields, retained `FAILED`
  receipt, and SHA-256 tamper check).
- Targeted live rerun (`product/evidence/integration-sinks-865bc2c57b03/report.json`,
  preserving earlier `integration-sinks-ad38aefed2ef` untouched): **16/16
  checks passed** (`canary_markers_checked: 24`, `canary_hits: 0` across live
  and shutdown logs, Nginx `nginx.conf`, `metrics.sock` `5/1/5/2`, Redis `6`
  keys + guard/spent values/TTLs, and post-stop quiescent SQLite `0700`/`0600`
  with `1` grant/`5` allocated). Verified by
  `node product/scripts/verify-integration-sinks.mjs product/evidence/integration-sinks-865bc2c57b03/report.json`
  (`PASS`, `checks: 16`).
- Syntax checks, `93` markdown link checks, `typecheck`, `test:contracts`
  (139), `test:logout` (53), `test:judge-report` (53), `test:egress` (63),
  `git diff --check`, and credential pattern scan all passed.
- Runtime images (`9c8a6f3`), SDK public API, cryptography, and legacy `src/`
  remain unchanged; `judge-controller.lock` is absent and zero
  `tokenforge-check-*` containers or volumes remain. F05, F06, and optional F07
  have not started.

## Finals readiness F05 - completed 11 December 2026

### Changes

- Froze the measurement methodology before collecting live samples in
  [DEPLOYED_TIMING_PLAN.md](docs/DEPLOYED_TIMING_PLAN.md) (`5` principals Ã— `1`
  fresh 5-token acquisition + `5` delivered accesses = `30` actions over native
  Chromium HTTPS, Nginx TLS 1.3, Rust services, and Docker named-volume SQLite).
- Implemented `product/scripts/verify-deployed-browser.mjs` (schema, monotonic
  timing invariants, anti-wallet-decrement reconciliation, summary checking,
  strict-CSP static HTML, SHA-256 verification, and 21 `--self-test` checks) and
  `product/scripts/measure-deployed-browser.mjs` (browser `performance.now()` UI
  action timer, read-only CDP protocol/CORS tracking, independent `observe()`,
  quiescent SQLite PRAGMA/mount inspection, disposable `profileTrust`, and 4
  real Chromium `--self-test` collector checks).
- Wired `verify:deployed-browser` and `test:deployed-browser-collector` in
  `product/web/package.json`.
- Documented actual numbers and boundaries in
  [DEPLOYED_TIMING_RESULTS.md](docs/DEPLOYED_TIMING_RESULTS.md) and linked them
  from `product/README.md`, [BENCHMARK_RESULTS.md](docs/BENCHMARK_RESULTS.md),
  [REQUIREMENTS_EVIDENCE.md](docs/REQUIREMENTS_EVIDENCE.md), and
  [SUPPORTED_SCOPE.md](docs/SUPPORTED_SCOPE.md).

### Verification and limits

- Offline regression checks before measurement:
  - `npm.cmd --prefix product/web run verify:deployed-browser`: **21 checks
    passed** (missing/negative/zero/nonfinite durations, unavailable `null`
    rejection under `--require-pass`, duplicate/out-of-order sequences,
    wallet-decrement-only refusal, missing deployment/cleanup/authority,
    summary mismatch, secret-bearing extra fields, and SHA-256 tamper refusal).
  - `npm.cmd --prefix product/web run test:deployed-browser-collector`: **4
    Chromium collector checks passed** (wallet-decrement-only refusal, positive
    monotonic UI action timing, missing-CDP conversion to `failed`/`null`, and
    bounded timeout returning `null`).
- Single bounded live campaign (`product/evidence/deployed-browser-3ccf1062910a/report.json`,
  verified by `node product/scripts/verify-deployed-browser.mjs product/evidence/deployed-browser-3ccf1062910a/report.json --require-pass`):
  - **PASS**: waited `235 s` for a fresh real 15-minute UTC epoch (`898,987 ms`
    remaining at activation start), `60 s` clock check `PASS`, Chrome
    `158.0.8127.108`, `TLS 1.3` to `127.0.0.1`, untrusted CA refused before add
    and after removal, `215` HTTP responses (`connections_reused: 0`,
    `keepalive_timeout 0`), `80` CORS `OPTIONS` (`0` credentialed), `0`
    credentials on anonymous routes.
  - **Completion & independent counters**: `5 / 5` fresh 5-token acquisitions,
    `25 / 25` delivered accesses (`35` UTF-8 bytes), `0 -> 25` origin
    deliveries, `0 -> 25` Redis spends, `authority_stable: true`, quiescent
    SQLite (`local` volume, container `ext4`, `wal`, `synchronous = 2` FULL,
    `147,456` DB bytes).
  - **Browser UI + protocol timings (`performance.now()`)**: fresh 5-token
    acquisitions (`n = 5`): first `642.30 ms`, min `328.00 ms`, median
    `476.70 ms`, max `642.30 ms`; delivered accesses (`n = 25`, nested within 5
    principals): min `38.00 ms`, median `53.20 ms`, max `74.00 ms`.
  - **Cleanup**: manual fence acknowledged, containers/volumes removed,
    disposable browser profile deleted, `judge-controller.lock` absent.
- Preserved `9c8a6f3` runtime images (serving pre-F01 frontend bundle) and
  legacy `src/`. No Rust speedup, p95/p99, production SLO, or physical-SSD
  `fsync` durability claim is made.

## Finals readiness F05 follow-up - completed 11 December 2026

### Changes

- Updated `product/scripts/measure-deployed-browser.mjs` to wrap each offered
  acquisition/access click in `executeOfferedAction` (`try/finally`), retaining
  every offered action entry with `duration_ms: null` and `null` observation
  counters on CDP or `observe()` failures while preserving sanitized
  `SanitizedFailure` codes and halting without fabricating unattempted clicks.
- Stopped reading per-connection `PRAGMA synchronous` on the post-stop reader in
  `inspectLedgerStorage`; introduced schema `tf-f05-deployed-browser-2` for
  future runs separating persistent `sqlite_journal_mode` (`wal`) from
  `writer_synchronous_policy: "FULL (2)"` /
  `writer_synchronous_evidence: "frozen-source-storage-rs-enforced"`
  (`product/rust/issuer/src/storage.rs`) and distinguishing
  `epoch_remaining_at_setup_start_ms` from
  `epoch_remaining_at_measurement_start_ms`.
- Updated `product/scripts/verify-deployed-browser.mjs` to retain `v1`
  compatibility for preserved receipt `3ccf1062910a`, enforce `v2` writer
  evidence provenance (rejecting reader-pragma provenance), and HTML-escape
  free-text fields (`escapeHtml`) in `renderDeployedBrowserHtml`.
- Added explicit interpretation addenda to
  [DEPLOYED_TIMING_PLAN.md](docs/DEPLOYED_TIMING_PLAN.md) and
  [DEPLOYED_TIMING_RESULTS.md](docs/DEPLOYED_TIMING_RESULTS.md) (clarifying
  that `898,987 ms` in `3ccf1062910a` was captured at fixture setup start and
  `synchronous = FULL` comes from frozen `storage.rs` rather than the reader
  pragma) while preserving `3ccf1062910a` untouched.

### Verification and limits

- `npm.cmd --prefix product/web run verify:deployed-browser`: **25 checks
  passed** (adding legacy `v1` acceptance, empirical SQLite test with writer
  `PRAGMA synchronous=OFF` (`0`) vs. fresh reader reporting `2`, rejection of
  `post-stop-reader-pragma` provenance, and HTML escaping of `<script>`/`<img>`).
- `npm.cmd --prefix product/web run test:deployed-browser-collector`: **8 checks
  passed** (adding offered-action retention, `null` observation/duration
  accounting, no fabricated future actions, and sanitized non-PASS states for
  both CDP and `observe()` failures on acquisition and access).
- `node product/scripts/verify-deployed-browser.mjs product/evidence/deployed-browser-3ccf1062910a/report.json --require-pass`:
  **PASS** (`tf-f05-deployed-browser-1`, `5/5`, `25/25`, explicit
  `storage_provenance_note`).
- Syntax checks, `typecheck`, `test:contracts` (139), markdown link checks,
  `git diff --check`, and credential scan all passed; live campaign was not
  unnecessarily repeated since `3ccf1062910a` measured timings and counts remain
  valid.

## Finals readiness F06 - technical package completed 11 December 2026

### Changes

- Built the editable 10-slide finals deck (`TokenForge-Finals-2026.pptx`,
  `02b283ca...`), native vector PDF (`TokenForge-Finals-2026.pdf`, `ab1bf9a4...`),
  architecture & trust-boundary diagram (`architecture-trust-boundary.png`),
  5-minute spoken script ([speech.md](presentation/finals/speech.md)), and
  generators (`render-architecture.mjs`, `build-deck.mjs`) under
  `product/presentation/finals/`.
- Added [FINALS_PRESENTER_RUNBOOK.md](docs/FINALS_PRESENTER_RUNBOOK.md) defining
  the single live native-browser flow (`client-1` + `client-2`, pre-activated
  off-timer), labelled recorded F02/F03 evidence switching, offline kit boundaries,
  failure handling, and human rehearsal checklist; updated `product/README.md`,
  [FINAL_DEMO.md](docs/FINAL_DEMO.md), [SUPPORTED_SCOPE.md](docs/SUPPORTED_SCOPE.md),
  [REQUIREMENTS_EVIDENCE.md](docs/REQUIREMENTS_EVIDENCE.md), and
  [RELEASE_ACCEPTANCE.md](docs/RELEASE_ACCEPTANCE.md).
- Committed clean executable freeze `15eb67db17d35bfc86e788b56071d68c4b8ef52a`
  (`15eb67d`), rebuilt the 3 runtime images (`build-release.mjs`, shipping F01's
  fixed `main.ts` logout UI alongside identical compiled Rust binaries), packaged
  the replacement 3-image offline archive
  `product/.runtime/releases/tokenforge-15eb67db17d3-ea226a` (`manifest_sha256`
  `0162622f41663ad9091835b7a5896a6d36f58999906488e9cc40deebabb69d27`), and
  preserved `tokenforge-9c8a6f35307d-729691` untouched.
- Created `record-fallback.mjs` and captured
  `product/presentation/finals/TokenForge-Finals-Fallback.mp4` (`73.57 s`,
  `887,886` bytes, SHA-256 `460c91596b03e4b446e946713090d4862dc20d28ec353bb43b8b44f475f7fa34`)
  from real Chromium TLS 1.3 screenshots of `15eb67d` (`client-1` acquire/exhaust/reload/confirmed-logout +
  `client-2` delivery, `6/6` spends) plus verified F02/F03 static HTML receipts.

### Verification and limits

- `@oai/artifact-tool` + PowerPoint PDF export + `pdftoppm` visual inspection of
  all 10 PDF pages (`page-01`..`page-10`): **PASS** (`finding_count: 0`,
  `Arial` 0.5pt grid pass, zero clipping/overlap after fixing Slide 3 card spacing
  and Slide 10 title length).
- Replacement images (`15eb67d`):
  - `node product/scripts/check-deployment.mjs`: **37 checks PASS** (`activated: true`).
  - `node product/scripts/check-native-deployment.mjs` + `verify-native-deployment.mjs`:
    **31 native Chromium `158.0.8127.108` checks PASS** (`7/7` spends/deliveries,
    `42` preflights, 60s idle readiness, confirmed logout, trust removed).
  - `node product/scripts/verify-release.mjs product/.runtime/releases/tokenforge-15eb67db17d3-ea226a`:
    **PASS** (`46` files, `3` images); `verify-release.mjs product/.runtime/releases/tokenforge-9c8a6f35307d-729691 --require-rehearsals`:
    **PASS** (`36` files, `3` images, both 6-min historical rehearsals).
  - `ffmpeg -v error` decode + extracted frame inspection (`f02s`, `f15s`, `f35s`,
    `f55s`) of `TokenForge-Finals-Fallback.mp4`: **PASS** (zero secrets exposed).
- `typecheck`, `test:contracts` (139), `test:logout` (53), `git diff --check`,
  markdown link checks, and credential regex scan all passed.
- **Status**: **Technical F06 package complete; human presentation acceptance pending**
  (confirming organizer slot length, Krish's 2 timed human rehearsals, and one
  physical network-disconnected laptop verification). Optional F07 remains deferred.
## F07 optional checks, 12 December 2026

Added `--shared-proxy` to the native browser check and read-only capacity counts
to the prepared checkout preflight. The live Chromium run passed 32 checks.
Two contexts used the same local proxy, client A reached five uses, its alias
could not refill, and client B brought the independent delivery and spend
counts to six. Grant usage went from zero to two and generation usage stayed
at one. The run did not cover capacity observations across rotation.

The existing 63 focused shared-egress checks also passed. Evidence is stored in
`product/evidence/browser-shared-proxy-9a1f7c4bbf59.json` and its SHA-256 file.
The prepared checkout is the entry point for these checks. The published
runtime bundle does not include them. F06 presenter rehearsals remain separate.

## Topology T01 - boundaries and preservation inventory, 12 December 2026

### Completed work

- Re-read the local `PS-024.pdf` and distinguished required shared-proxy/token
  behavior from our five-client/two-gateway demonstration commitments.
- Inspected the current Compose roles, managed admin ownership, issuer lifecycle,
  gateway guard and local runtime lease. Identified the single-owner and shared
  issuer-lock assumptions that must change before independent gateways work.
- Added [TOPOLOGY_DESIGN.md](docs/TOPOLOGY_DESIGN.md): concrete single-host socket,
  volume/network and role permissions; activation/lease/membership rules; issuer
  reattachment; fencing/uncertainty; local controller behavior and scope.
- Added [TOPOLOGY_PRESERVATION.md](docs/TOPOLOGY_PRESERVATION.md): all 14 original
  implementation parts plus F01-F07 mapped to source/check entry points,
  replacement acceptance identifiers and known implementation adaptations.
- Incorporated Astra review: gateway renewal survives issuer-only outage;
  reattachment binds new issuer boot to continuous original authority; claims
  require explicit coordinator and both member leases; local closure does not
  wait for Redis; fence evidence distinguishes termination from origin effects;
  private caller authorization and trusted Redis-service boundaries are explicit.
- Recorded decisions in [decision.md](decision.md). SQLite/recovery tradeoff is
  deferred to T07; no feature has been removed or runtime behavior changed here.

### Verification and limits

- Documentation relative-link check passed for the new design and inventory
  (54 relative links, zero missing targets).
- Final relative-link check across both documents plus decision/work records
  passed (114 links, zero missing targets); private-key-block scan was clear.
- Astra accepted the T01 design gate; its final clarifications about coordinator
  lease checklist coverage, host-controller supervision and ordinary admission
  after issuer reattachment were incorporated. This is not runtime acceptance.
- No Docker workload, compiler/dependency download or long benchmark was needed
  for this documentation part. No runtime PASS is inferred from static review.
- Existing modified `product/scripts/shared-egress.mjs` and `egress-report.mjs`
  remain separate, unaccepted partial work and are excluded from this commit.
- Accepted historical releases, legacy services and `main` remain unchanged.
- T01 closes the design/inventory gate only. T02 service extraction through T07
  final measured storage/recovery decision remain to be implemented and accepted.

## Topology T02 - separate service components, 12 December 2026

### Completed work

- Added `serve-app` (application/admission and public fixed routing only) and
  `serve-origin` (private resource only) to the Rust example application.
  Preserved the existing combined `serve-local` command and its behavior.
- Added a bounded private resource service with no app/issuer state loading,
  fixed resource/evidence routes, strict request checks, non-overwriting socket
  creation, aggregate received/served counters and no credential logging.
- Added a test-only fixture provisioner/observer and a real SDK actor using a
  bounded HTTP-over-Unix-socket adapter. Default runtime images do not package
  the fixture helper or its provisioning/control surface.
- Added `check-separated-services.mjs`, which creates separate issuer, gateway,
  admission app, resource, Redis and SDK-actor containers with checked private
  mounts, non-root users, read-only roots and no network or published ports.
- Verified retained-envelope issuance retry after actual issuer container
  shutdown/replacement with the same ledger/key while the original gateway and
  Redis containers continue. Checked real resource delivery, reuse refusal with
  unchanged origin counts, alias refill refusal and origin-unavailable handling.
- Added [SEPARATED_SERVICES.md](docs/SEPARATED_SERVICES.md) and a current README
  pointer distinguishing this transitional fixture from the future deployment.
  Updated [decision.md](decision.md) with the choices and boundaries.

### Verification and limits

- Cached offline Rust format, Clippy (`-D warnings`), workspace/all-target build
  and tests passed via `node product/scripts/check-workspace.mjs` (exit 0):
  **49 tests passed, zero failed, one existing ignored test**.
- New separate-container campaign: **31 assertions PASS**, cleanup confirmed;
  ignored development receipt `product/evidence/topology-t02.json` records the
  parent revision, selected-source fingerprint, scope and actual checks.
- Existing native Chromium SDK/Rust application journey: **38 checks PASS**,
  four origin arrivals. It uses a controlled browser routing bridge and does
  not prove deployed TLS/certificate/DNS behavior.
- Node syntax checks passed for the new fixture/actor. No dependencies/images
  were downloaded. Initial all-target compilation took about 6 minutes 31
  seconds; waited between meaningful checks rather than continuously polling.
- The first container campaign stopped at Redis's unexpected default anonymous
  `/data` mount before protocol actions. Added explicit tmpfs and owned-container
  volume cleanup; the corrected campaign passed. An initial fixture compile
  error from unsupported implicit error conversion was corrected before checks.
- This is component-mode extraction, not two-gateway lease/fence acceptance.
  Confirmed process exit is not claimed as the future global fencing protocol.
  No issuer result-persistence optimization or storage migration was attempted.
- Pre-existing edits in `shared-egress.mjs` and `egress-report.mjs` remain
  untouched and excluded from this commit. Historical bundles, legacy code,
  primary Compose and `main` remain unchanged. Next: **T03**.

## T03 paused checkpoint - 12 December 2026

T03 is IN PROGRESS, not accepted or committed. User requested stopping and
continuing later. T01 and T02 remain the completed pushed milestones.

Implemented source so far: separate fixed-member coordinator and issuer/gateway
role commands; format-3 ledger extension with atomic coordinator/member binding
and legacy-open refusal; shared two-gateway Redis claim guard; original-expiry
challenge grants; private role control; initial local integration harness.
A first healthy fixture passed 17 assertions against the earlier compiled
snapshot. That receipt does not validate the subsequent review fixes.

Astra found control-plane blockers: unbounded private connect/whole-RPC duration,
issuer locks in heartbeat/close, issuer recovery blocking gateway renewal, and
unobserved origin disposition in fence results. Fixes were written for bounded
RPC workers, cached role state/immediate close, an independent issuer renewal
worker with current authority checks, and a separate private origin observation/
fence socket with active-work tracking. These changes are not yet validated.

Latest offline check stopped at Rust type inference in admin/src/separated.rs:
`let activation = (|| { ... Ok(()) })();` needs an explicit Result<()> annotation.
No successful build or runtime acceptance exists for the latest snapshot.
Test-only delayed-origin and control-relay scripts were added but are not wired
into the campaign yet. Do not claim in-flight or lost-ACK evidence from them.

Remaining: finish/review the fixes and private contract, compile/lint/unit checks,
wire and run focused failure/drain/ACK/continuation tests, test legacy format
isolation and rotation/recovery boundaries, add current docs/source-bound evidence,
then record completion and commit/push. Preserve the pre-existing shared-egress.mjs
and egress-report.mjs edits separately. All T03 source remains local and unstaged.
See D:/aior3/T03_resume.md for the detailed resume checkpoint.

## Topology T03 - fixed two-gateway runtime completed, 12 December 2026

### Changes

- Added separate Rust issuer/A/B role commands and one private fixed-membership
  coordinator. Public holder profile and cryptographic operations are unchanged.
- Added [private lifecycle contract](contracts/lifecycle-2g.json), strict local
  correlation/context checks, original-expiry challenge grants and bounded host
  supervision. Private peer checks and role-specific socket mounts remain required.
- Added one generation-wide Redis replay namespace. Atomic claims verify original
  member boots, both leases, coordinator lease, policy and Redis incarnation.
  Cross-gateway prepare/nonce/redemption does not depend on sticky routing.
- Added an explicit format-3 ledger extension with atomic coordinator/member
  binding during consumed activation. Legacy opens refuse that format before
  write-oriented PRAGMAs; no old issuer-lock recovery shortcut can open it.
- Separated issuer renewal/restart from gateway heartbeat and signing/storage
  locks. Fresh issuer boot reattachment retains exact request/result accounting
  only with continuous original coordinator/A/B/Redis authority.
- Added absolute private RPC deadlines, checks after connect/before sends, an
  eight-worker cap and retained coordinator ownership in outstanding work.
- Added a separate private origin observation/barrier socket and active-work
  tracking. Unknown origin state cannot become a completed fence; delayed arrivals
  are refused after the barrier rather than described as reversed effects.
- Added per-role kernel ownership, retained by worker/receipt references, and
  stopped-role-only retirement/successor commands. Successor staging validates
  fresh material and preserves the real principal/window allocation.
- Added the nine-case local campaign, real test-only ACK-loss relays and delayed
  origin adapter; helpers are excluded from runtime images. Added source/binary
  fingerprints and diagnostic-subset INCONCLUSIVE handling to its development
  report. Added [runtime guide](docs/TWO_GATEWAY_RUNTIME.md), README pointer and
  T01 implementation refinements.

### Verification

- Cached offline Rust format, Clippy (`-D warnings`), workspace binary/example
  build and tests passed: **58 tests passed, zero failed, one existing ignored**.
  New tests cover late connection with zero sent bytes, total RPC timeout on a
  partial response, actual flock retention after caller timeout, issuer lock
  independence/immediate close, original-expiry grants and format-3 binding.
- `node product/scripts/check-two-gateways.mjs`: **PASS, 9 cases, 112 assertions**,
  including cleanup. Receipt: ignored `product/evidence/two-gateways.json` with
  adjacent SHA-256, parent revision `124fd33`, explicit development/dirty-source
  scope, source hash and four actual binary hashes. It is not a release attestation.
- Healthy case verified multi-lease issuer outage with A/B still ready, fresh
  issuer reattachment, byte-identical retained issuance request/response, invalid
  proof followed by valid owner access, cross-gateway nonce/redemption, exactly
  one concurrent A/B winner, unchanged origin counts on reuse, alias denial,
  observed origin barrier and actual drains. It then verified offline refusal
  while B retained ownership, safe retirement after all stops, same-window fresh
  successor with allocation still five, old-context refusal and no quota refill.
- Other cases: actual in-flight origin drain; unavailable origin observation
  remains null/incomplete; lost installation ACK closes both members; one real
  committed claim with a dropped ACK produced **one spend and zero origin
  arrivals**; gateway pause/resume, Redis restart, coordinator pause/resume and
  host supervision loss could not reopen acceptance.
- Compatibility: existing `check-gateway.mjs` **54 checks passed**; T02
  `check-separated-services.mjs` **31 assertions passed**, cleanup confirmed.
  New JavaScript syntax checks passed. No dependencies or images downloaded.
- Final documentation checks: 112 relative links, zero missing targets; campaign
  completeness/checksum reconciliation passed. The repository's narrow credential
  check passed for 384 text files; a separate Rust private-key-block scan was clear.

### Review fixes and boundaries

- Fixed the resumed activation closure's type-inference error and Clippy findings
  before acceptance. Astra review additionally prompted whole-RPC deadlines,
  issuer-lock independence, independent issuer renewal, real origin disposition,
  no late-connect sends and ownership retained through detached work. Those
  changes were built and tested; the earlier 17-assertion run is historical only.
- Waited between meaningful build/test checks rather than continuously polling.
  This is single-host component evidence over private Unix sockets, not TLS,
  browser, five-client shared-network or HA acceptance. Those deployment/UI and
  complete observability integrations remain later gates. No recovery feature
  was removed and no latency/storage-policy decision was made.
- `main`, accepted bundles and legacy IP/ARC code remain unchanged. Pre-existing
  `shared-egress.mjs` and `egress-report.mjs` edits remain excluded. Next: **T04**.

## Topology T04 - five-client shared-proxy path completed, 13 December 2026

### Changes

- Extracted reusable `SeparatedRuntime` from the T03 checker and retained its
  nine cases. Added owned-resource labels, typed inspection and explicit cleanup.
- Added a network fixture provision mode with five distinct synthetic principals
  plus an A alias and actual UTC-aligned fifteen-minute allowance window. It
  retains separate Rust issuer, gateways A/B, admission, origin and coordinator,
  issuer SQLite and the single shared replay Redis.
- Added `FiveClientRuntime`: five real SDK client containers, five isolated
  client networks, one CONNECT proxy, separate TLS ingress and private backend
  services. Actual hostname/CA verification uses an isolated local CA; no host
  trust change, public service port or network download is needed by this check.
- Added Nginx routing over both gateway sockets, no automatic retry, restricted
  credential-free gateway preflight and bounded route provenance from actual
  upstream sockets. The existing proxy's default witness path remains unchanged.
- Added client alias, empty-wallet, path and preflight observations without
  changing the browser SDK protocol or legacy IP/ARC implementations.
- Added the ten-phase network campaign, strict evidence schema/checksum/HTML
  and [transport guide](docs/FIVE_CLIENT_TOPOLOGY.md). Exported evidence contains
  aggregate peer matches and gateway counts rather than raw addresses/credentials.
- Archived the earlier unaccepted cohosted `shared-egress.mjs` and
  `egress-report.mjs` edits under the parent workspace's `t04_archived_work/`;
  those tracked files retain their published content. No earlier work was lost.

### Verification

- Offline fixture-helper formatting, Clippy with warnings denied and example
  build passed using cached Rust dependencies/images. Core service binaries did
  not change. No dependency or image downloads were performed.
- `node product/scripts/check-five-clients.mjs`: **PASS, 10 phases, 66 assertions**.
  Local ignored receipt: `product/evidence/five-clients-3bbac94eb5/report.json`.
  Its checksum and strict schema verified. Source parent is `2482b35`, explicitly
  marked dirty/development with source hash and four actual binary hashes; this
  is not a release freeze. Timestamp is UTC; the run was on 13 December locally.
- All five known direct ingress paths were closed, with working proxy routes
  as positive controls. Proxy pause blocked all five and resume restored them
  without backend restarts. Unexpected CONNECT destination, untrusted CA and
  wrong SNI were refused; approved gateway preflight succeeded.
- A acquired/redeemed five resources, then got actual issuer 403 on refill and
  again through its fresh alias SDK. B-E each acquired their own allowance and
  received a resource. Final origin arrivals/handling/spends were **9/9/9**.
  Accepted routes: **gateway A 7, gateway B 2**, with **9 cross-gateway reads**.
  Backend identities stayed unchanged. Completed fence and owned cleanup passed.
- Extracted-runtime regression: `node product/scripts/check-two-gateways.mjs`
  **PASS, 9 cases, 112 assertions**. Legacy `check-egress.mjs`: **63 checks passed**.
- Report validation accepted the actual receipt and refused six mutations:
  missing fence, missing phase, mismatched spend, unknown/null count, absent B
  delivery and an unexpected field. Syntax/diff/document checks are recorded
  at closeout; the repository credential check passed for 389 text files.

### Corrected findings and remaining boundaries

- Fixed an initial subclass method collision by naming network orchestration
  `startNetwork`, preserving the base role launcher. Added all required Nginx
  temporary directories under tmpfs after a read-only-filesystem startup failure.
- Two functional runs remained INCONCLUSIVE because generic Docker inspection
  confused same-named networks and removed containers during cleanup. Fixed
  resource-type inspection and distinct network names, then reran the complete
  campaign to the 66-assertion PASS above; failed attempts are not relabelled.
- This check uses real Node SDK containers, not native-browser acceptance. It
  tests one approved preflight, not the complete browser CORS suite. The fixture
  is disposable synthetic state, not a supported reset of a live service quota.
- The runtime can stay warm until its owner explicitly fences it; the automated
  checker intentionally closes and removes it. The single-window manual
  controller, refresh/actor-loss journey and full new deployment observability
  remain T05; packaged/offline/browser/media acceptance remains T06. Recovery
  cost comparison remains T07. Historical accepted bundles and main are unchanged.

T04 closeout checks: all seven changed/new JavaScript entry modules passed
`node --check`; `git diff --check` passed; 260 relative Markdown links under
`product/` resolved with zero missing targets. The evidence verifier also
confirmed the receipt checksum. No additional live campaign was needed after
these documentation-only updates.

## Topology T05 - single-window five-client control, 13 December 2026

### Changes

- Added a loopback-only host operator server and a dark-blue control panel under
  `product/control/`. Five client cards map to the existing five SDK containers;
  the browser never receives wallet bytes, application cookies or holder keys.
- Added asynchronous bounded actions with operation IDs and serialized mutation:
  one initial Start, selected-client acquisition, retained-issuance retry through
  the existing SDK, 1-51 access attempts, A alias, observation and terminal Stop.
- Added fixed-schema local authorization, private-fragment bootstrap, HttpOnly
  SameSite session cookie, exact Host/Origin checks, action CSRF, bounded request
  bodies/connections, static allowlisted assets and no arbitrary command/file/
  upstream/principal inputs. Docker credentials remain on the trusted host.
- Added live per-client wallet state, delivery/refusal/uncertainty history,
  independent origin/Redis observations, shared-egress match and separate process
  versus coordinator authority observations. Unavailable values are null and
  display an em dash; cached observations show age and become labelled stale.
- Kept actors and backend generation warm across clicks and panel refresh.
  Background observation is serialized approximately every fifteen seconds; it
  never restarts services. Actual allowance expiry disables access but does not
  destroy containers. Stop requires observed fencing and owned cleanup, and does
  not permit a hidden new-service quota reset through a second Start.
- Extended the existing actor with a read-only SDK status operation and bounded
  refusal/uncertainty reasons; no Rust protocol or crypto change was made.
  Uncertain access stops a batch without an automatic redemption retry/refund.
- Added read-only display of the latest complete checksum-verified T04 receipt,
  explicitly separate from live counts. Added state/HTTP regressions and a real
  Chrome UI-to-container journey with source/binary fingerprints, checksum and
  screenshot under ignored evidence. Added [operator guide](docs/FIVE_CLIENT_CONTROL.md)
  with startup, clicks, result meanings and shutdown boundaries.

### Findings corrected during implementation

- The first Host-header regression used native fetch, which normalizes that
  header instead of exercising the intended input. Replaced that one probe with
  an actual Node HTTP request; the server's exact Host check is then observed.
- Corrected a display edge case where an already-stopped wallet could be shown
  as expired after its policy deadline. STOPPED now remains terminal/unknown-wallet
  rather than zero/expired. Added a regression for incomplete fencing: even if
  owned resources are removed, an unconfirmed fence cannot become STOPPED.
- The first Chrome/container run passed all 36 checks. A later full rerun stopped
  after 24 checks without enough diagnostic state to identify the cause. That
  attempt remains FAIL; it is not relabelled or treated as proof of a specific
  authority defect. Improved failure receipts to retain bounded phase/member/
  counter/client/event observations and a sanitized failure category. Added a
  six-minute pre-campaign allowance-window budget and reran in isolation.

### Scope and remaining work

This is native Chrome acceptance of the operator panel controlling real Node SDK
actors, not a claim that token networking uses native browser fetch. It retains
T03's existing authority/recovery behavior and T04's separate network topology.
A stopped disposable lab is a completed test service; starting a new command
creates a new synthetic service, not production quota recovery. Client loss
remains unavailable and never grants a replacement wallet. Abrupt host/process
termination closes authority but does not prove Docker cleanup. Full topology-
aware sink reconciliation, approved holder-demo integration, native SDK-browser
coverage and clean offline/media replacement remain T06; cost decision is T07.
Legacy IP/ARC code, main and historical accepted bundles remain unchanged.

T05 startup follow-up: the diagnostic receipt
`five-control-1797103801033/report.json` observed CLOSED authority, all six
backend processes running, five ready client wallets and zero origin/spend
counts. This confirms closure before any allowance; it does not prove which
specific host/member lease missed its deadline. Startup had activated the
coordinator before subsequent Docker network/TLS/client creation. Network mode
now stages all those actors first and only then starts/activates the coordinator.
The component check retains its original default ordering. No Rust lease horizon,
claim checks or fail-closed rule was relaxed. This is an orchestration correction,
not a claim that a single-host scheduler cannot later miss a lease.

Final T05 result-classification correction: a repeated SDK acquisition after a
terminal refusal returns `PENDING_OPERATION_REFUSED` without another admission
request. The actor now preserves that known reason and the controller keeps it
as `ALLOWANCE_REFUSED`, rather than incorrectly labelling it uncertain. Added a
state regression and an actual repeated-button check in the Chrome campaign.
No new allowance, automatic issuance request or protocol change was introduced.

The focused T03 `--case healthy` regression passed **34 checks**. Its receipt
is deliberately **INCONCLUSIVE for the full nine-case campaign**, with the one
selected case PASS; it is not evidence of a failed assertion. The earlier complete
receipt was preserved as ignored `two-gateways-before-t05.json`. The focused
snapshot and checksum are retained as `two-gateways-t05-healthy.json`/`.sha256`.
T04 after the activation-order correction passed **10 phases / 66 assertions**,
receipt `product/evidence/five-clients-d2c0db85d6/report.json`, schema and checksum
verified. Its source predates only the later acquisition-result classification
change, which is checked separately in the final UI journey.

### Final T05 acceptance

- State machine/local HTTP checks: **43 passed** (`check-five-control.mjs`).
  These include actor loss, unknown observations, concurrent action refusal,
  terminal Stop, expired-window refusal, incomplete-fence handling, retained
  terminal issuance refusal, bounded input and local authorization/Host/Origin/CSRF.
- Final Chrome-to-real-container campaign: **PASS, 38 checks**. Receipt and
  screenshot: ignored `product/evidence/five-control-1797104701331/`. Its SHA-256,
  expected wallets, routing totals, origin/spend counts and cleanup were reconciled.
  Receipt is a dirty development snapshot over parent `c07dcf4`, with source and
  four binary hashes; it is not a clean-source offline release attestation.
- Actual final wallets A-E: **0, 3, 4, 4, 4**. A delivered five and its sixth SDK
  attempt refused locally; further allocation and alias attempts were refused.
  B-E each delivered, B delivered once more on the same warm topology. Total
  independent origin arrivals/handling/spends: **10/10/10**, common egress true,
  both gateway sockets delivered. Refresh retained wallets and backend identity.
  Stop confirmed fence and owned cleanup; the Start control remained disabled.
- Startup-order regression: T04 **66 assertions / 10 phases PASS**. Focused T03
  healthy case **34 checks PASS**, explicitly a one-case diagnostic rather than
  complete nine-case acceptance. Legacy shared-egress unit/adapter regression:
  **63 checks passed**. No Rust source/binaries changed, so no Rust rebuild or
  dependency/image download was required.
- JavaScript syntax and staged diff checks passed. Documentation relative-link
  inventory: **267 checked, zero missing**. Narrow credential scan: **394 text
  files passed**. Final network/UI fixture resources were fenced and removed.
  There is no live demo left running after the acceptance campaign.
- T05 is complete within this documented supervised-lab scope. Earlier failed
  attempts remain failed evidence. The staging-order correction and honest
  process-versus-authority display do not promise that a heavily stalled host
  cannot later lose a safety lease. Next: **T06**, then the measured **T07** decision.

## Topology T06 source checkpoint - 13 December 2026

T06 is in progress, not accepted by this source checkpoint. Added pure-Node
packaged runtime configuration, extracted bounded actor RPC from the legacy
shared-egress driver, clean-source kit builder/import/verifiers, precompiled
client packaging and production-versus-lab-operator image separation. Added
finite mount/log inventory, separate native Chrome boundary checks, recorded
component evidence display and fallback capture. Updated architecture source,
deck source, speech, current privacy inventory and operational runbook; earlier
compact documents are explicitly historical.

Development evidence: 41 main checks + 11 native boundary checks + 77 metadata
inventory checks passed in `five-control-1797143612274`. Controller checks are
44 PASS, legacy RPC/proxy checks 63 PASS, integrity fixtures 11 PASS. Cached
Rust release workspace binaries/examples compiled successfully with no download.
These development checks are not clean offline-kit acceptance.

Corrected during development: Docker local logs reject max-file=1 with default
compression, so compression is explicitly disabled; failed-start cleanup no
longer runs twice; native probe port mappings require a dedicated test-only
proxy-ingress bridge because Docker internal networks do not publish them; a
Chrome certificate-error page could interrupt immediate certificate-manager
navigation, so initialization now uses a fresh page. No certificate checks or
short authority leases were weakened. Earlier failed attempts remain failed.

Next after this source checkpoint: complete nine-case lifecycle campaign;
build and verify five-image kit from clean source; import/run its actual copied
controller with native boundaries, metadata inventory and recording; generate
and visually verify PPT/PDF; bind media to the kit; record final technical
acceptance and remaining human gates. Do not call this checkpoint finals-ready.

## Topology T06 - implementation, media and automated delivery complete, 13 December 2026

### Frozen runtime and acceptance

- Clean runtime freeze `bea9702b485c9732f24a7379281afa5e13620fbc` produced five
  image IDs, a 215,350,784-byte archive and a 34-file runtime manifest. The
  archive was verified and imported locally. Its copied controller ran actual
  release binaries and precompiled client code without a compiler, Rust source
  tree or node_modules in the kit. No image/dependency download was needed.
- Full two-gateway component campaign: **9 cases / 112 assertions PASS** from
  the runtime freeze, with SHA-256 receipt. Existing crypto/parsers were unchanged;
  cached optimized workspace binaries and the separate lab helper compiled.
- Final copied-kit run `five-control-1797147001647`: **46 checks PASS**, plus
  **11 native Chrome boundary checks** and **77 finite metadata inventory checks**.
  Actual A-E wallets were 0/3/4/4/4; origin arrivals/handling/spends **10/10/10**;
  observed gateway routes **A 2 / B 8**. Same wallets/backend identity survived
  panel refresh and repeated actions, the idle interval stayed active, and Stop
  confirmed fencing/owned cleanup. Native profile trust was removed; certificate
  checks and shared-proxy transport were not bypassed.
- Controller/HTTP regressions **44 PASS**, legacy actor/RPC tests **63 PASS**,
  integrity fixtures **11 PASS**, and isolated-worker preparation/active parent
  disconnect checks **12 PASS**. The last explicitly verified no owned containers,
  networks or volume remained after the worker exited.

### Investigation and test architecture

- The first actual-kit runs fenced with no resource delivery. The initial fixed
  in-process matrix had two PASS/two FAIL. It coupled the browser driver and
  controller in one Node event loop; the recording-only attempt observed a
  >1.7s stall. The native attempt's first Rust closure cause was not exported,
  so no precise peer/deadline cause is claimed.
- Focused Astra 6 read-only review advised preparing native Chrome before
  activation, deferring browser/profile cleanup until after fencing, bounded
  timing diagnostics and matching the real controller/browser process boundary.
  No reviewer test output was counted as runtime evidence.
- Added test-only isolated controller worker and fixed private IPC. The copied
  kit code remains unchanged. Cancellation is checked around preparation and
  activation; parent disconnect disables supervision before bounded cleanup.
  Worker and browser-driver timing scopes are separate, not subtracted as one
  clock. No original-expiry or fail-closed rule was relaxed.
- The isolated fixed matrix had baseline, native and recording-only PASS; the
  combined mode passed all 46 functional checks but its continuous recording
  failed and stayed INCONCLUSIVE. A targeted continuous-capture follow-up also
  stayed INCONCLUSIVE. Switched to serialized, labelled actual checkpoints;
  the final affected-mode follow-up passed and generated the accepted walkthrough.
  All original failed/inconclusive reports remain unchanged. The kit includes
  sixteen original verification JSON files and their hashes in the public summary.

### Presenter delivery

- Replaced the ten-slide PPTX/PDF, architecture diagram and speech with the
  actual separate topology and observed current evidence. Kept historical
  performance in labelled backup material. Native document author metadata is
  Krish Sonpal; regional contributions and faculty guide remain credited.
- PPTX package/layout/font-grid/import checks: zero findings; imported slide
  count ten. PowerPoint opened the exact deck and exported a ten-page PDF.
  Rendered/reviewed all pages, then corrected wording/punctuation and reviewed
  the revised pages. The generic optional Office XML wrapper could not run
  because its Python environment lacks defusedxml; no dependency was downloaded.
- Fallback MP4: **57 seconds, 19 actual UI checkpoints, H.264**, decoded without
  error. The on-screen label says automated edited checkpoints, not live or
  continuous footage. It contains no private bootstrap URL or token/key bytes.
  Its holds/cuts are not operation timings and it is not a human rehearsal.
- Added the source/image-bound public evidence summary, current runbook,
  metadata inventory and acceptance record. Root/product READMEs now point to
  the separate finals product. Older compact deployment docs and recorder are
  labelled historical; the old recorder no longer overwrites the current video.
- Bound six presenter files to the runtime manifest with a separate presentation
  manifest. Original raw verification-file hashes are transitively recorded in
  the verified public JSON; the acceptance note provides a checksum command.

### Completion boundaries

T06's implementation and automated delivery are complete; the final verification
and Git closeout checks follow below. The runtime keeps the original safety
leases, SQLite WAL/FULL, private role mounts and legacy IP/ARC code. Live operator
observations are controller/ingress plus independent origin/Redis observations,
not an invented per-gateway native audit trail. Finite local checks are not an
HA, universal host stability or deployment-latency guarantee.

Krish must still confirm the slot, perform two timed human rehearsals and the
physical network-disconnected laptop check. Those remain PENDING. T07's marginal
issuer recovery-cost measurement and explicit storage decision have not started.

Final T06 closeout checks: runtime + six-file presentation delivery verifier
passed from the copied kit. Sixteen original verification receipts matched the
hashes in its verified public evidence JSON. Presentation-manifest SHA-256:
`09fd1877838c8747e5fa320af8c07491c00477a9e47eb8cba41e5b167525e80e`.
The final ten-slide deck passed package/layout/font-grid and first-party import
checks with zero findings; native PowerPoint PDF export and visual review passed.
The complete MP4 decoded without error. `git diff --check` and producer syntax
checks passed; 311 relative documentation links resolved with zero missing;
the narrow credential check passed for 414 text files. No demo fixture remains
running. Commits remain on `krish/finals-holder-rust`, with Krish attribution;
main is unchanged. Manual gates remain pending as recorded above.

## T08a — live state delivery

Added authenticated SSE snapshots, reconnect handling, stream limits and slow
consumer cleanup. Removed the browser's two-second state polling. Per-request
wallet/action updates now precede diagnostics; periodic independent observations
run without taking the action lock. Existing explicit observation remains.

Validation: `node product/scripts/check-five-control.mjs` passed 50 checks,
including initial/pushed/reconnected SSE state, authentication, and an intentionally
blocked diagnostic that does not block completed wallet updates/actions.
Real-browser acceptance and clock rollover remain pending in the next slice.
No frozen kit, Rust protocol, authority deadline or image was changed here.

## T08b — rolling clock implementation

Implemented optional versioned rolling policy/context models and strict optional
schema handling in Rust/TypeScript. Legacy canonical data remains unchanged.
Issuer allocation now selects durable schedule-derived epochs, preserves exact
old grants across a boundary, rejects stale/future new registrations, and enforces
voucher expiration without refunds. Explicit rotation preserves the schedule and
active-period allocation. `allocation_at` supports an idle boundary read.

Gateways prepare authenticated token validity contexts and bind them through
challenge, nonce and holder proof; nonce expiration is capped by token validity.
The SDK preserves old valid tokens, prunes expired entries, retains uncertain
issuance envelopes, and locks before asynchronous rollover checks. Rolling private
login sessions are bounded to the one-hour generation. Legacy IP/ARC is unchanged.

The current controller defaults to 60-second quota periods, 30-second vouchers,
120-second token validity and a one-hour generation. Its UI shows the three
clocks, automatically advances the period countdown, and expires displayed wallet
counts from public deadline metadata. SSE revisions prevent stale HTTP responses
from replacing newer state. Diagnostics coalesce a follow-up sample when another
action completes during an existing sample.

Checks completed before live acceptance: controller/HTTP/SSE 53, native Chrome
synthetic UI 7, legacy TypeScript contracts 139, rolling contracts 14, SDK rollover
concurrency 5, TypeScript typecheck and browser build passed. Rust workspace tests
passed, including 14 ledger and 7 protocol contract cases; the subsequently added
rolling authentication regression passed with all 3 auth checks. One pre-existing
private process helper remains intentionally ignored. Generated-schema consistency
and whitespace checks pass. Real separated-topology rollover acceptance is pending
below; synthetic checks do not substitute for it.

### T08b real acceptance closeout

`check-five-rolling.mjs` passed all 13 assertions at clean runtime source
`7321ec99239aac77795824a8064d836909017d2a`. The receipt is
`product/evidence/five-rolling-1797157414350/report.json`; its exact public copy
and SHA-256 are committed under `product/docs/rolling-window-acceptance.*`.
Independent arrivals / served / spends: 13 / 13 / 13, with zero active origin
work, common proxy exit, unchanged six backend process identities and confirmed
fence/cleanup. The real boundary permitted a new A allowance while an old B token
remained usable; B's combined old/new wallet was also exercised. No source changed
during the run. The final Chrome synthetic-UI check passed all 7 assertions.
The current checkout is updated; the immutable T06 kit/video remain unchanged and
are explicitly documented as the older fixed-window fallback.

Final quality check: workspace Clippy `--all-targets -- -D warnings` passed.
Its one nested-if style finding was corrected without changing the expiration
condition. The real receipt remains explicitly bound to source 7321ec9; no new
live result is claimed for a lint-only source edit. Local binaries are refreshed
before opening the updated demo. The old stopped controller was replaced only
after its completed fence/removal state was checked; its kit remains a fallback.

### Delivery timing decision — 13 December 2026

Krish explicitly deferred rebuilding the offline bundle and refreshing the
recorded video until the interface and behavior are finalized. Do not start
those delivery tasks during ongoing feedback changes. Continue using the current
checkout for live review; preserve the previous frozen kit/video as fallback.
Resume both delivery tasks together after Krish confirms finalization.

## T09 — presentation feature implementation

Added actual Compose creation for the fourteen-service demo while retaining
controller-owned bootstrap/activation/cleanup. Added a protected response panel,
a controlled E-wallet holder check with independent evidence, live fixed-vocabulary
SDK progress and native issuer/gateway/origin events, plus native Docker logs.
The UI displays the Compose project and preserves provenance and prior-response
labelling. Rust event output uses a bounded opt-in nonblocking channel.

Focused checks so far: controller 56, Compose/config/event contract 17, actor
progress 4, native Chrome synthetic UI 9, legacy contracts 139 and SDK concurrency
5 passed. Typecheck/browser build passed. Full offline Rust checks and real
Compose/holder acceptance are in progress; no live acceptance result is claimed
until its receipt is recorded below. Bundle and video remain deferred.

T09 source-freeze checks: full offline workspace command completed with exit 0:
format, Clippy with warnings denied, all-target builds, 64 Rust tests passed
(one existing private helper ignored), and CLI startup-refusal checks passed.
The first redirected PowerShell invocation produced an ambiguous wrapper exit;
its log is retained locally, and a direct cached invocation confirmed exit 0.
Real Compose/holder acceptance follows this source freeze.

Initial T09 real acceptance at clean source 01aedbc passed all 15 checks:
14 genuine Compose services, two controlled holder checks, actual resource text,
58 native fixed-schema events, 3 legitimate origin deliveries/spends, zero
observed log drops and confirmed fence/removal. Receipt preserved locally at
`product/evidence/five-presentation-1797164042147/report.json`.
A subsequent SDK expiry guard pins the owner positive control to the exact
credential that survived the probe. The affected real check is repeated after
this guard; the initial receipt is not rewritten or relabelled as newer code.

### T09 acceptance closeout

Final real acceptance at clean source 3753e87: all 15 checks PASS. Original receipt
`product/evidence/five-presentation-1797164268153/report.json` is preserved;
its exact public JSON/checksum are under `product/docs/presentation-controls-acceptance.*`.
Fourteen actual Compose services, actual origin content, repeated holder checks,
native service logs and independent counts were verified. Original issuer,
gateway, Redis, resource and coordinator process identities stayed unchanged
between checks. Fencing and owned-resource cleanup completed. The preceding
01aedbc receipt is retained separately. The explicit SDK entry-identity guard
was included; this finite run did not inject expiry during the observation gap.

All source changes remain on krish/finals-holder-rust with Krish attribution.
The stale lock from the exited previous review controller was removed only after
confirming its process was gone. No offline bundle/video regeneration occurred;
both still wait for Krish's finalization instruction. Startup and native log
commands are in PRESENTATION_CONTROLS.md.

## T07 planning closeout — implementation not started

Created docs/T07_ISSUER_STORAGE_PLAN.md after Astra 6's read-only source review
and final draft sanity check. It records the current in-memory regional issuer
versus durable finals ledger, three storage-loss contracts, five gated parts,
commit-before-response ordering, independent issuer/replay stores, local failure
checks, quota-valid bounded benchmarking and the later multiissuer boundary.
Astra found no material technical errors or overclaims in the final draft.

Only documentation changed. No storage measurements, adapter, process tests,
container operations, runtime/default changes or media rebuilds were performed.
Next implementation work is contract freeze and SQLite baseline measurement;
a Redis prototype remains conditional on evidence or a concrete shared-state
requirement. Relative document links are checked before this planning commit.

## T07.1 — contract, fixture and initial pilot tooling

Added the versioned evaluation contract and T07_SQLITE_PILOT.md, a test-only
measured client actor, finite three-period driver, readonly settled-count inspector,
and receipt verifier. Runtime/default services, SDK, compiled Rust binaries,
images, lifecycle deadlines and normal presentation actors are unchanged.

The workload is 5 principals x 3 actual quota periods x 5 tokens: 15 acquisitions,
75 allocated tokens and 15 independent positive-control deliveries/spends if the
run passes. The report binds source/binary/image/config identities, actual Docker
resources, raw bounded actor-local timings and aggregate settled counts. It names
all unmeasured storage/backend stages explicitly. Synthetic verifier regressions
passed 11 checks; syntax checks passed. Actual pilot acceptance is pending below.

### T07.1 acceptance and initial T07.2 observations

Accepted finite real pilot at clean source cb06af9: PASS, 15/15 offered acquisitions,
75 allocated tokens, 15 independent origin deliveries/spends across three real
quota epochs. Settled SQLite had 15 grants, 15 complete issuance operations,
15 allocation rows, matching allocated/grant counts 75, and no pending operation.
The runtime identities/common proxy stayed consistent; fence/removal confirmed.

Receipt: product/evidence/t07-issuer-storage-pilot-1797174248947/report.json.
Its exact public copy/checksum and results are under product/docs/t07-sqlite-pilot-*
and T07_SQLITE_PILOT_RESULTS.md. Receipt verification --require-pass passed.
The acquisition p50/p95 was 350.160/383.564 ms. Admission HTTP p50/p95 was
14.568/17.841 ms; five-token issuance HTTP 102.231/123.939 ms. These contain
networking/service work and are not SQL transaction or fsync measurements.

T07.1 contract/fixtures/budgets/provenance gate is complete. T07.2 began with this
pilot; precise storage, RSA/queue/backend/cached-retry attribution remains open.
No Redis candidate was implemented or selected and no runtime default changed.
No Rust rebuild, image download or media/bundle regeneration was needed.

## T07.2 - detailed SQLite attribution tooling

Added optional storage-measurement issuer spans for actual registration,
reservation/completion transaction calls, completed lookup, the existing signing
method, issuer core and queue wait. Default builds omit instrumentation. The
cached offline builder uses a separate target directory with build provenance;
only the fixture mounts the alternate issuer binary. Normal artifacts remain
unchanged. Docs: docs/T07_SQLITE_ATTRIBUTION.md.

Extended the bounded three-period pilot with one exact-envelope retry per
accepted issuance. Envelope/digest stay in private actor memory. The receipt
reconciles 45 issuer calls, equal cached responses, no cached signing stage and
the original 75-token/15-delivery settled counts. Original receipts remain valid.
Initial synthetic checks: 11 pilot and 15 attribution verifier checks passed.
Actual acceptance and issuer checks are recorded below once completed.

Redis implementation and media/offline bundle regeneration remain deferred.

T07.2 pre-measurement checks: cached offline build and rustfmt check passed;
issuer tests passed with feature enabled (26 passed, 1 ignored helper) and with
default features (25 passed, 1 ignored helper). The 11 original and 15 attribution
synthetic verifier checks passed. The accepted original receipt still verifies.
All four normal debug binary hashes were unchanged after both builds/test modes.

### T07.2 real attribution acceptance

PASS at clean source f9cb344f6246dc4a1dc33c91d84f93d158dcbcfe. One finite real
run produced 15 successful acquisitions, 15 byte-identical cached responses and
45 complete ordered timing records with zero drops. Cached calls had no signing
or completion stage. Settled ledger still had 75 allocated tokens and 15 completed
operations; 15 actual fresh-batch reads reconciled to origin deliveries/spends.
Identity/common-egress/authority checks, fence and cleanup all passed.

Median timings: registration transaction 4.689 ms; paired fresh reservation plus
completion 10.039 ms; signing-method batch 118.359 ms; issuer fresh core 140.342 ms;
cached-retry HTTP 30.960 ms; full SDK acquisition 586.876 ms. The three SQL calls
paired per acquisition had median 15.938 ms. These scopes include application
checks and must not be called isolated fsync or pure RSA instruction timings.
The previous uninstrumented pilot is not a controlled comparator for this run.

Exact public receipt/checksum: docs/t07-sqlite-attribution-receipt.json and
.sha256; interpretation in docs/T07_SQLITE_ATTRIBUTION_RESULTS.md. Receipt
--require-pass verified. Default debug binaries remained intact; no bundle/video
was regenerated. T07.2 is complete; T07.3 remains conditional on its adoption gate.

## T07.5 - close storage evaluation with SQLite retained

Reviewed the accepted pilot/attribution receipts against the conditional adoption
gate. Published docs/T07_ISSUER_STORAGE_DECISION.md with measured scopes, actual
14-container architecture, process-versus-store recovery boundaries, reasons to
retain SQLite, future shared-state gates and explicit unperformed work. Updated
product README, storage plan/results links and preservation status.

T07.1/T07.2 are complete; T07.3 Redis implementation was not undertaken and T07.4
candidate scoring was not run. T07.5 closes with profile S retained. PERF-01 has
a measured storage slice and decision, but no matched marginal recovery-cost
comparison; this is explicitly deferred, not called a passing comparison.

Documentation only: normal runtime/binaries, startup, Redis replay behavior,
legacy IP/ARC, history receipts and media are unchanged. No downloads, Docker
runs or full regression repetition are needed. Relative links, both public
receipt verifiers/checksums and diff checks are the closeout checks.

## T07 reopened - Issuer Redis Step 1 design and contract freeze

Completed documentation and contract freeze only (baseline 816b3d2 on
krish/finals-holder-rust); no runtime Redis adapter, Lua script, container,
benchmark, UI, or offline media/bundle artifact was modified or started.

- Added docs/ISSUER_REDIS_DESIGN.md covering source-mapped state/operation
  parity, canonical Redis key layout, validate-before-mutate atomic pseudocode,
  OOM/ambiguous error handling, three-clock retention/bounds without TTL
  eviction, Profile R process-vs-store recovery and dual-restart closure rules,
  unimplemented HA/Profile D limits, separate multi-issuer and signing-pool
  gates, RED-01..RED-12 matrix, and matched release workload/target-freeze rules.
- Added unimplemented design/state contract contracts/issuer-redis-store-1.json
  (TF-ISSUER-REDIS-STORE-1.0.0), keeping issuer-storage-evaluation-1.json,
  TF-HOLDER-2.0.0, TF-LIFECYCLE-2G-1, 9c8a6f3, and cb06af9/f9cb344 receipts
  unchanged.
- Updated product README, T07_ISSUER_STORAGE_PLAN.md, and
  T07_ISSUER_STORAGE_DECISION.md with dated reopening links while retaining
  SQLite as the current default.

Verified JSON syntax, relative Markdown links across changed/linked product docs,
git diff whitespace/conflict checks, credential pattern checks, and passed
verify-issuer-storage-pilot.mjs --require-pass on both existing public SQLite
pilot/attribution receipts. Next step is Krish/coordinator review before Step 2
Rust store-trait and Profile R adapter implementation. Offline bundle and video
regeneration remain deferred.

### T07 Step 1 follow-up design corrections (unimplemented 1.1.0)

Addressed six pre-implementation review findings on ec23b3a; no runtime Rust,
Lua, container, benchmark, or media/bundle files changed.

- Updated product/contracts/issuer-redis-store-1.json (bumped unimplemented version
  to TF-ISSUER-REDIS-STORE-1.1.0 with revision_note) and
  product/docs/ISSUER_REDIS_DESIGN.md across Sections 2-7, plus dated revision
  note in docs/T07_ISSUER_STORAGE_DECISION.md.
- Added design-only future acceptance specifications RED-13 through RED-16 and
  refined RED-03, RED-06, RED-07, RED-08 covering Allocation.reserved parity,
  failed mid-script pending_mutation + issuer death, inconsistent retained indexes,
  split anchor update failures, and faulted-store offline retirement.
- Verified JSON parsing, relative Markdown links, git diff --check, and both
  preserved SQLite pilot/attribution receipt verifiers (--require-pass).

### T07 Step 2 â€” Opt-in Redis backend & isolated `redis-server` component suite

Implemented Profile R inside `tokenforge-issuer` behind `--storage-backend sqlite|redis`
(SQLite default preserved) and verified it against isolated `redis@sha256:7f7d30b...`
(`v=7.4.12`) Unix-socket containers using separate `CARGO_TARGET_DIR=product/rust/target/step2-redis`.

- Code & scripts added/updated:
  - `product/rust/issuer/Cargo.toml`: promoted locked `redis = "=1.8.4"` to runtime
    dependencies (`Cargo.lock` unchanged).
  - `product/rust/issuer/src/{lib.rs,ledger.rs,redis_store.rs,lifecycle.rs,separated.rs,signer.rs,main.rs,storage.rs,checkpoints.rs}`
    plus 10 Lua scripts in `product/rust/issuer/src/lua/`.
  - `product/rust/issuer/tests/ledger.rs` (updated `StorageStatus` assertions to
    `BackendDetails::Sqlite`), `product/rust/issuer/tests/redis_store.rs`, and
    `product/scripts/check-issuer-redis.mjs`.
  - Docs & contract status: `product/docs/ISSUER_REDIS_IMPLEMENTATION.md`, linked from
    `product/docs/ISSUER_REDIS_DESIGN.md`, and updated `status` in
    `product/contracts/issuer-redis-store-1.json` (`runtime_migration_implemented: false`).
- Verification scope: `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets --locked --offline -- -D warnings`,
  `cargo test --workspace --locked --offline`, isolated `node product/scripts/check-issuer-redis.mjs`
  (2 unit tests + 6 fault-injection/live-Redis tests + real container replacement restart
  phase), SQLite `verify-issuer-storage-pilot.mjs --require-pass` on both preserved
  pilot/attribution receipts, and SHA-256 verification of untouched `product/rust/target/debug/`
  binaries. Full 15-container runtime wiring (Step 3), `RED-01..RED-16` (Step 4),
  and release benchmarks (Step 5) have not started.
### T07 Step 2 follow-up â€” review fixes verified against SQLite parity & isolated Redis

Resolved all three code review findings plus secondary bounds on `0687dd1` before
Step 3 coordinator/Compose integration (`runtime_migration_implemented: false`,
14-container normal demo and normal debug binaries untouched).

- Files updated: `product/rust/issuer/src/{checkpoints.rs,redis_store.rs}`,
  `product/rust/issuer/src/lua/register.lua`, `product/rust/issuer/tests/redis_store.rs`,
  `product/docs/{ISSUER_REDIS_DESIGN.md,ISSUER_REDIS_IMPLEMENTATION.md}`, and
  `product/contracts/issuer-redis-store-1.json`.
- Regression & verification coverage (`target/step2-redis`):
  - Unit tests (`connect_unix_enforces_0600_and_slot_cap`, `badperm` `0660` socket
    rejection), `ledger` (14 SQLite tests), `separated` (3 tests), `service` (8 tests),
    `cargo fmt --check`, and `cargo clippy --workspace --all-targets -- -D warnings`.
  - Isolated real-Redis suite (`node product/scripts/check-issuer-redis.mjs`): `10/10`
    live-Redis fault-injection tests (adding SQLite/Redis crossed-rollover retry parity,
    structural & Unix-socket transport EOF read-path terminal latching, read-path anchor
    write failure memory latching, and 4-state checkpoint key verification) plus
    default-features empty container replacement restart (`1/1`), JSON/Markdown link/SQLite
    receipt checks (`--require-pass`), and normal debug binary SHA-256 verification.

### T07 Step 3 â€” Opt-in 15-container coordinator/Compose/controller integration

Integrated opt-in `--issuer-storage redis` across Rust binaries, Docker Compose runtime,
and the five-client presentation controller (`TF-ISSUER-REDIS-STORE-1.1.0`, `runtime_migration_implemented: false`),
leaving SQLite WAL/FULL (`14` containers) as default, `product/rust/target/debug/` untouched,
and Step 4 (`RED-01..RED-16`) / Step 5 (`--release` benchmarks) unstarted.

- **Code & doc changes:**
  - Preflight fix & coordinator helpers: `product/rust/issuer/src/{lib.rs,ledger.rs,redis_store.rs}`,
    `product/rust/issuer/src/lua/continuity_check.lua`, `product/rust/issuer/tests/redis_store.rs`
    (`map_fatal` regression + `pinned_redis_store_identity` + `CoordinatorIssuerStoreObserver`).
  - Coordinator & CLI wiring: `product/rust/admin/src/{main.rs,separated.rs}`,
    `product/rust/example-app/examples/separated-fixture.rs` (`--storage-backend`, `--redis-socket`,
    `retire-faulted-separated-after-stop`, isolated issuer continuity check, 5-role `flock` faulted retire).
  - Runtime, controller, UI & client retryability: `product/scripts/{separated-runtime.mjs,five-client-runtime.mjs,five-client-controller.mjs,serve-five-clients.mjs,egress-client.mjs,check-five-control.mjs,check-issuer-redis-integration.mjs}`,
    `product/control/{index.html,control.js}`.
  - Docs & contract: added [ISSUER_REDIS_DEPLOYMENT.md](docs/ISSUER_REDIS_DEPLOYMENT.md); updated
    [README.md](README.md), [ISSUER_REDIS_DESIGN.md](docs/ISSUER_REDIS_DESIGN.md),
    [ISSUER_REDIS_IMPLEMENTATION.md](docs/ISSUER_REDIS_IMPLEMENTATION.md), and
    [issuer-redis-store-1.json](contracts/issuer-redis-store-1.json).
- **Verified isolated build (`product/rust/target/step3-redis/debug`):** `cargo fmt --all -- --check`,
  `cargo clippy --workspace --all-targets --locked --offline -- -D warnings`, `cargo build --workspace --bins --example separated-fixture --locked --offline`,
  and `cargo test --workspace --locked --offline` passed with 0 failures (`admin`: 9 + 1 + 4; `example-app`: 3;
  `gateway`: 3; `issuer`: 2 lib + 14 `ledger` [1 ignored] + 2 `redis_store` [7 ignored] + 3 `separated` + 8 `service`;
  `operator`: 3; `protocol`: 7 + 7 + 1; `transport`: 2).
- **Integrated 14-vs-15 container verification (`node product/scripts/check-issuer-redis-integration.mjs`):**
  - First two diagnostic failures retained honestly locally in `product/evidence/`:
    - `issuer-redis-step3-1a270b4ab41` (`FAIL`, `27` assertions passed): stopped because `observeNetwork()` required running `issuer` (`cleanup.all_removed` later cleaned up; fixed via `coreServiceIdentity` + `allowIssuerOutage`).
    - `issuer-redis-step3-1a270b6d800` (`FAIL`, `31` assertions passed): stopped because `egress-client.mjs` threw `ADMISSION_UNAVAILABLE` with `retry='none'` (`503`), causing `sdk.ts` to mark `pending.terminal=true` across temporary issuer downtime; fixed by allowing `'same-issuance'` retry on HTTP `503`.
  - Final acceptance run `product/evidence/issuer-redis-step3-1a270bbecd0/report.json`: **`PASS` (`54/54` assertions, 3m17s)** covering 14-container SQLite default (`1` delivered, fenced/cleaned), 15-container Redis isolation/config/A-E flow/alias/holder checks (`7` pre-restart deliveries across gateways `a`:`6` & `b`:`2`), clean `issuer` stop (`issuer_available=false`, `A/B` active, token redemption during outage) + restart reattachment (`C` resumed `5` tokens), and `issuer-redis` stop/replacement (`issuer_available` latched `false`, `B` refused, A delivered remaining `3` tokens, `fence_complete=false`, healthy `offline_retire` refused, `retire-faulted-separated-after-stop` -> `local-anchor-sealed-history-lost`), with `cleanup.all_removed=true` and zero leftover Step 3 Docker containers/volumes/networks.
- **Additional verified checks:** `node product/scripts/check-five-control.mjs` (`64` checks including CLI flags & `allowIssuerOutage`), `node product/scripts/check-five-compose.mjs` (`17` checks), CLI error check `serve-five-clients.mjs --issuer-storage bad` (`exit 1`), `node product/scripts/check-issuer-redis.mjs` (`10/10` live Redis + `1/1` container replacement in `target/step2-redis`, `cleanup_pending:false`), `verify-issuer-storage-pilot.mjs --require-pass` (`PASS` on both preserved T07 SQLite receipts), contract JSON + Markdown link checks, `git diff --check`, and untouched SHA-256 verification across all 5 `product/rust/target/debug/` binaries.

### T07 Step 3 follow-up â€” Clock race fix & frozen clean-source Step 3 verification

Resolved both Step 3 review findings (`36e5af2` -> clean frozen code commit `0140842` ->
docs/receipt commit on `krish/finals-holder-rust`) while keeping `sqlite` default (`14`
containers), untouched `product/rust/target/debug/` binaries, legacy `src/`, `9c8a6f3` bundle,
and unstarted Step 4 (`RED-01..RED-16`) / Step 5 (`--release` benchmarks).

- **Files added/updated:** `product/rust/issuer/src/{lib.rs,ledger.rs,redis_store.rs}`,
  `product/rust/issuer/src/lua/continuity_check.lua`, `product/rust/issuer/tests/redis_store.rs`,
  `product/rust/admin/src/separated.rs`, `product/scripts/{verify-issuer-redis-step3.mjs,build-issuer-redis-step3.mjs,check-issuer-redis-verifier.mjs,check-issuer-redis-integration.mjs}`,
  `product/docs/{step3-issuer-redis-acceptance-receipt.json,step3-issuer-redis-acceptance-receipt.sha256,ISSUER_REDIS_DEPLOYMENT.md,ISSUER_REDIS_IMPLEMENTATION.md,ISSUER_REDIS_DESIGN.md}`,
  and `product/{README.md,decision.md,parts.md}`.
- **Deterministic Rust unit & live-Redis regressions:**
  - `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets --locked --offline -j 2 -- -D warnings`,
    and `cargo test --workspace --locked --offline -j 2` on `target/step3-redis` (`0` failures, including
    new mock-RESP unit test `eval_continuity_rejects_expired_deadline_and_out_of_order_clock`).
  - `node product/scripts/check-issuer-redis.mjs` against real `redis@sha256:7f7d30b...` Docker
    containers (`target/step2-redis`): **`11/11` live-Redis tests PASS** + `1/1` default-features empty
    restart test (`cleanup_pending: false`), including `Barrier`-synchronized concurrent issuer write
    ordering (`redis_continuity_concurrent_issuer_write_and_clock_boundaries`), genuine `UnsafeClock`
    regressions, mid-RPC generation expiry (`WindowClosed`), and `write_seq` rollback (`Storage`).
- **Build & frozen clean-source integration acceptance (`01408424d2460ef3cf0bb163596ad56177649065`, `dirty: false`):**
  - `node product/scripts/build-issuer-redis-step3.mjs`: built clean `0140842` into `target/step3-redis/debug`
    (`product_source_sha256: 5bca0f1815db64f225d1c09527c64af65068541f2505048c0af7bd4fa9365ab1`,
    `normal_binaries_unchanged: true`).
  - Retained failed pre-fix follow-up diagnostic run `product/evidence/issuer-redis-step3-1a270fc31c9/report.json`
    (`14` assertions before `redis-cli --raw CONFIG GET` trailing empty `save` trimming bug; owned prefixes `0/0/0` cleaned up).
  - Final clean-source run (`product/evidence/issuer-redis-step3-1a270fef7a9/report.json` and tracked copy
    [step3-issuer-redis-acceptance-receipt.json](docs/step3-issuer-redis-acceptance-receipt.json)):
    **`PASS` (`55/55` assertions, `245563ms`)** â€” verified `isolated_binary_mount_verified: true` on
    14-container SQLite (`step3-redis/debug` mounted), hardened 15-container Redis isolation/config/flows/holder checks
    (`route_a: 6, route_b: 2`), clean `issuer` stop/restart recovery (`epoch_remaining_before_outage_ms: 59479`,
    chunked `<=15s` boundary wait, `resumed_c_available: 5`), `issuer-redis` loss/replacement isolation
    (`fence_complete: false`, `healthy_offline_retire_exit_code: 78`, `local-anchor-sealed-history-lost`),
    `unchanged_at_finish: true`, `normal_binaries_unchanged: true`, and `0/0/0` leftovers across all `3` owned prefixes.
- **Additional verified checks:** `node product/scripts/verify-issuer-redis-step3.mjs product/docs/step3-issuer-redis-acceptance-receipt.json --require-pass` (`PASS`, `55` assertions),
  `node product/scripts/check-issuer-redis-verifier.mjs` (`18` offline checks), `node product/scripts/check-five-control.mjs` (`64` checks),
  `node product/scripts/check-five-compose.mjs` (`17` checks), both preserved T07 SQLite `verify-issuer-storage-pilot.mjs --require-pass`
  receipts (`PASS`, 15 samples each), untouched SHA-256 across all 5 `product/rust/target/debug/` binaries,
  contract JSON, Markdown links, `git diff --check`, and secret scan (`0` hits).
## 2026-12-14 â€” Issuer Redis Step 4 Verification & Evidence (`271e9d3` / `1a2734c3cae`)

- **Frozen Step 4 correctness plan & documentation:**
  Created [ISSUER_REDIS_CORRECTNESS_PLAN.md](docs/ISSUER_REDIS_CORRECTNESS_PLAN.md) and
  [ISSUER_REDIS_CORRECTNESS_RESULTS.md](docs/ISSUER_REDIS_CORRECTNESS_RESULTS.md); updated
  status in [README.md](README.md), [ISSUER_REDIS_DEPLOYMENT.md](docs/ISSUER_REDIS_DEPLOYMENT.md),
  [ISSUER_REDIS_IMPLEMENTATION.md](docs/ISSUER_REDIS_IMPLEMENTATION.md),
  [ISSUER_REDIS_DESIGN.md](docs/ISSUER_REDIS_DESIGN.md), and
  [issuer-redis-store-1.json](contracts/issuer-redis-store-1.json) (`default_mode: "sqlite"`,
  `runtime_migration_implemented: false`, Step 5 benchmarks unstarted).
- **Offline verifier & negative suite (`check-issuer-redis-verifier-step4.mjs`):**
  `node product/scripts/check-issuer-redis-verifier-step4.mjs` â€” **11/11 checks `PASS`**.
- **Clean-source Step 4 build (`271e9d34d56f9ea07fb1c8f76130fbbc2f238f38`, `dirty: false`):**
  `node product/scripts/build-issuer-redis-step4.mjs` â€” `tf-issuer-redis-step4-build-1`,
  `product_source_sha256: 231bcc5c43fdc94ddf156466ce8b867e24d69a26547d1ad74cda41a6899c93a2`,
  `normal_binaries_unchanged: true`.
- **Clean-source Step 4 campaign (`product/evidence/issuer-redis-step4-1a2734c3cae/report.json`, tracked copy [step4-issuer-redis-correctness-receipt.json](docs/step4-issuer-redis-correctness-receipt.json), SHA-256 `f876ed4ebd6f06c031b1182e79dede47b17c71dc5be972dc8b0c6bcf374c1a66`):**
  `PASS` across **`16/16` (`RED-01`..`RED-16`)** in `243534ms` (`all_removed: true`, `0/0/0`
  leftovers across all `9` owned prefixes; `unchanged_at_finish: true`, `normal_binaries_unchanged: true`):
  - **Phase A (`check-issuer-redis.mjs`):** `14/14` live-Redis feature tests + `1/1` default-features
    empty-restart test (`cleanup_pending: false`), covering `RED-05` injected clocks, `RED-07` EOF/structural
    latches, `RED-10` constants + real 2 MiB OOM, `RED-13` `Allocation.reserved` parity, `RED-14` `pending_mutation`,
    `RED-15` 6 accounting/dangling-index invariants, and `RED-16` split anchor failures across
    `create`, `enable_separated`, and `stage_successor`.
  - **Phase B (`step4-redis-harness`):** `RED-01` dropped `/v2/private/register-grant` + exact retry + `409`;
    `RED-02` OS `SIGKILL` across all 9 checkpoints (`batch=1` and `batch=5`, `before-redis-response-dispatch` 3x,
    `mid-delivery` 64-byte truncation -> `0` re-signings after `response-committed`, exact origin arrivals) plus
    `410 EXPIRED` / `410 GENERATION_RETIRED` / `before-redis-response-dispatch` `503` recovery / `response-committed` `503` latch;
    `RED-03` `400`/`403`/`409` classifications (`allocated=1`); `RED-05` `8838ms` real wall-clock rollover + Epoch-1 token redemption + Epoch-2 grant;
    `RED-10` `503 BUSY` at `grants_count=10000` + live 2 MiB `noeviction` OOM (`0` evicted, disk anchor latched, restart `exit 78` after `oom-free`);
    `RED-11` managed `Authority::drain` (`active_work_before_drain: 1`, `108ms`, `503 DEPENDENCY_UNCERTAIN`) + stale worker resume after `RETIRED` (`410 GENERATION_RETIRED`);
    `RED-14` `BeforeRedisPhase3Commit` + `BeforeAnchorWrite` `SIGKILL` -> `pending_mutation_exists: true`, restart `exit 78`, `RedisAndAnchorRetired`.
  - **Phase C (containers & Step 3 reuse):** Reused verified Step 3 `0140842` for `RED-04`, lost-Redis `RED-07`, and empty-swap `RED-08`;
    verified `RED-06` 15-container `docker kill --signal SIGKILL` + reattach, `RED-07` intact `redis-records-retired`,
    `RED-08` `write_seq` `16 -> 1` regression detection, `RED-09` dual loss + `retired-history-lost` seal + pre-horizon + quota tamper + SQLite `exit 78`,
    and `RED-12` all 4 continuity-loss cases under `--issuer-storage redis`.
- **Preserved pre-PASS diagnostic attempts:** All 14 earlier failed/inconclusive attempts (`05a8acd`..`9387678`, dirs
  `1a27317903c`..`1a27348c75e` under `product/evidence/`) are preserved intact and documented in
  [ISSUER_REDIS_CORRECTNESS_RESULTS.md](docs/ISSUER_REDIS_CORRECTNESS_RESULTS.md).
## 2026-12-14 â€” Issuer Redis Step 4 Verifier Completeness Follow-Up

- **Updated offline verifier & regression suite (`verify-issuer-redis-step4.mjs`, `check-issuer-redis-verifier-step4.mjs`):**
  - `node product/scripts/check-issuer-redis-verifier-step4.mjs` â€” **39/39 checks `PASS`** on a
    complete synthetic manifest test fixture (`syntheticStep4Report`, explicitly non-process test data),
    covering missing/duplicated `RED-02` `SIGKILL` tuples, `sigkill: false`, nonzero post-completion
    `retry_sign_starts`, mutated terminal subcases, duplicate/contradictory `RED-12` interruptions,
    tampered/missing critical properties across `RED-03`..`RED-16`, tampered Step 3 `sha256`/`commit`/
    `covers` against on-disk Step 3 receipt files, dirty source trees, fallback binaries, leaked owned
    resources, secret keys, mismatched `row.layers`, and `.sha256` file corruption.
  - `node product/scripts/verify-issuer-redis-step4.mjs product/docs/step4-issuer-redis-correctness-receipt.json --require-pass` â€” **`PASS`**
    (`schema: tf-issuer-redis-step4-1`, `red_ids: 16`, `commit: 271e9d34d56f9ea07fb1c8f76130fbbc2f238f38`, `dirty: false`; immutable receipt & SHA-256 `f876ed4ebd6f06c031b1182e79dede47b17c71dc5be972dc8b0c6bcf374c1a66` unchanged).
  - `node product/scripts/verify-issuer-redis-step4.mjs product/evidence/issuer-redis-step4-1a2734c3cae/report.json --require-pass` â€” **`PASS`**.
  - `node product/scripts/verify-issuer-redis-step3.mjs product/docs/step3-issuer-redis-acceptance-receipt.json --require-pass` â€” **`PASS`** (`55` assertions, `01408424d2460ef3cf0bb163596ad56177649065`, `dirty: false`).
- **Documentation & limits:** Updated [ISSUER_REDIS_CORRECTNESS_PLAN.md](docs/ISSUER_REDIS_CORRECTNESS_PLAN.md)
  and [ISSUER_REDIS_CORRECTNESS_RESULTS.md](docs/ISSUER_REDIS_CORRECTNESS_RESULTS.md) to reflect
  stronger manifest/Step-3 binding checks, `RED-12` gateway-`b`-only pause scope, `RED-09` CLI vs
  Rust component coverage, offline verifier limits, and untouched `271e9d3` campaign provenance.
## 2026-12-14 â€” Issuer Redis Step 5 Matched Release Benchmarks

- **Added benchmark manifest, isolated release build tool, driver, orchestrator & strict verifier:**
  [issuer-redis-benchmark-1.json](contracts/issuer-redis-benchmark-1.json),
  [ISSUER_REDIS_BENCHMARK_PLAN.md](docs/ISSUER_REDIS_BENCHMARK_PLAN.md),
  [ISSUER_REDIS_BENCHMARK_RESULTS.md](docs/ISSUER_REDIS_BENCHMARK_RESULTS.md),
  `product/scripts/build-issuer-redis-step5.mjs`, `product/scripts/step5-lane-a-driver.mjs`,
  `product/scripts/benchmark-issuer-redis-step5.mjs`, `product/scripts/verify-issuer-redis-step5.mjs`,
  `product/scripts/check-issuer-redis-verifier-step5.mjs`, and sanitized receipt
  [step5-issuer-redis-benchmark-receipt.json](docs/step5-issuer-redis-benchmark-receipt.json)
  ([SHA-256](docs/step5-issuer-redis-benchmark-receipt.sha256):
  `be000d0e5cdd4c799aa7b6fe2d931912588864d444f59a61255d7f7343920134`).
- **Pre-scoring freeze & Baseline S:** Clean release SQLite baseline (`2f0b32b`, receipt
  `product/evidence/issuer-redis-step5-baseline-s-1a2737f5118/report.json`, SHA-256
  `43d15057b8397b31185bb31a8d0e24ea2ef8f88a303e206c3cfb9e8317e947cd`) informed `c=5` rates
  (`180`/`80`/`40 req/s`) and concrete adoption gates committed cleanly in `39ff4cd` before scoring `R`.
  Three earlier non-PASS baseline diagnostic runs (`1a273709476`, `1a273799a1e`, `1a2737ce964`) are preserved
  in `product/evidence/`.
- **Scored `S` vs `R` campaign (`39ff4cd`, `1064.94s`, `state: PASS`, `target_met: false`):**
  - **Lane A (5 alternating pairs, equal `--release`, `Semaphore(1)`):**
    `register_c1`: S `5.198 ms` / `127.77 req/s` vs R `1.367 ms` / `290.21 req/s` (`3.33x` p50);
    `register_c5` (`180 req/s`): S `102 BUSY` (`500` offered) vs R `2 BUSY`;
    `issue_b1_c1`: S `11.954 ms` / `49.39 b/s` vs R `4.445 ms` / `104.03 b/s` (`2.71x` p50);
    `issue_b1_c5` (`80 req/s`): S `131 BUSY` vs R `17 BUSY`;
    `issue_b5_c1`: S `18.763 ms` / `39.05 b/s` vs R `12.331 ms` / `44.01 b/s` (`1.52x` p50, `+12.70%` tp < `20%` gate);
    `issue_b5_c5` (`40 req/s`): S `75 BUSY` vs R `11 BUSY`;
    `cached_retry_b1_c1` / `b5_c1` (`125` each): R `1.393 ms` / `1.443 ms` (`3.52x` / `3.23x` vs S `4.501 ms` / `4.775 ms`).
  - **Lane B (separate 3-epoch 15-container E2E slice):** Both S and R delivered `15/15` acquisitions (`75` tokens),
    `15/15` cached retries, and `15/15` origin deliveries/spends (`SDK p50`: `352.23 ms` S vs `486.61 ms` R).
  - **Resources & cleanup:** `issuer` cgroup peak `20.92â€“22.32 MiB` (S) vs `11.49â€“12.00 MiB` (R) plus `issuer-redis`
    `14.43â€“22.09 MiB` cgroup peak (`used_memory_peak` `5.63â€“5.69 MiB`, `32 MiB noeviction`, `0` evictions); all `12`
    owned prefixes cleaned (`0` containers/volumes/networks).
- **Offline verification:** `check-issuer-redis-verifier-step5.mjs` (`22` checks PASS),
  `verify-issuer-redis-step5.mjs` (`PASS` on both Step 5 receipt and Baseline S receipt), preserved Step 3 & Step 4
  verifiers (`PASS`), `check-five-control.mjs`, `check-five-compose.mjs`, untouched `target/debug/` hashes, links/JSON/`git diff --check`/secret scan.
- **Unchanged default & limits:** Default remains 14-container SQLite (`runtime_migration_implemented: false`, Step 6
  not started). Single laptop measurements without host power telemetry are not production SLO/capacity or cross-host HA proof.
## 2026-12-14 â€” Issuer Redis Step 5 Interpretation & Verifier Follow-Up

- **Reporting & documentation corrections (no benchmark rerun; original `39ff4cd` receipt & checksum
  `be000d0e5cdd4c799aa7b6fe2d931912588864d444f59a61255d7f7343920134` untouched):**
  - Updated [ISSUER_REDIS_BENCHMARK_RESULTS.md](docs/ISSUER_REDIS_BENCHMARK_RESULTS.md) and added a dated
    addendum to [ISSUER_REDIS_BENCHMARK_PLAN.md](docs/ISSUER_REDIS_BENCHMARK_PLAN.md) clarifying
    client-paced workload wall time, adding the exact sequential `c=1` `issue_b5_c1` HTTP-sum vs
    `wall_ms` vs derived `outside_http_ms` table across all 5 pairs (replacing the unsupported Pair 2
    tail claim), distinguishing `14`-container S vs `15`-container R in Lane B without unsupported
    causal attribution, and framing Step 6 capability vs performance criteria cleanly (`target_met: false`
    preserved; `5/6` is not a full gate pass).
- **Hardened Step 5 verifier & driver (`verify-issuer-redis-step5.mjs`, `step5-lane-a-driver.mjs`,
  `check-issuer-redis-verifier-step5.mjs`):**
  - Enforced exact scheduled arrival conservation (`stats.offered === expectedScheduledArrivals(spec)`)
    across `scheduled` workloads while keeping `tf-issuer-redis-step5-1` compatibility intact.
  - Guarded `executeClosedLoopWorkload` & `executeScheduledWorkload` to throw `incomplete drain` if any
    pending operation remains unsettled past `drainMs` in future runs (explicit new drain fields deferred
    to a future schema rather than fabricated into `tf-issuer-redis-step5-1`).
  - Added `3` new tests in `check-issuer-redis-verifier-step5.mjs` (`25/25 PASS`): missing scheduled
    arrival row rejection, `scheduled` incomplete-drain rejection, and `closed_loop` incomplete-drain
    rejection.
- **Verification after follow-up edits:** `check-issuer-redis-verifier-step5.mjs` (`25/25 PASS`),
  `verify-issuer-redis-step5.mjs` (`PASS` on unchanged `39ff4cd` receipt and Baseline S receipt),
  `esbuild` bundle test on `step5-lane-a-driver.mjs`, Step 3 & Step 4 verifiers, Control/Compose checks,
  and `git diff --check` all passed with no Docker/Rust rerun required.
## 2026-12-14 â€” Issuer Redis Step 6 Final Checkout Integration & Acceptance

- **Unified release presenter & UI labels (`0f081e8`, `b908846`):**
  - Updated `product/scripts/serve-five-clients.mjs`, `product/control/index.html`, `product/control/control.js`,
    `product/contracts/issuer-redis-store-1.json`, and `product/scripts/check-five-control.mjs` so `!packaged`
    checkout launches default to `redis` (`15` roles) + `product/rust/target/step5-storage/release` (failing
    closed on missing/stale `issuer-redis-step5-build.json`, missing executables, invalid flags, or path
    traversal), explicit `--issuer-storage sqlite` (`14` roles) runs the same-source release build, and immutable
    `packaged` T06 kits remain strictly `sqlite`-only. Updated operator UI `#backend-mode` and `#topology-summary`
    labels accurately for both backends.
  - Added [verify-issuer-redis-step6.mjs](scripts/verify-issuer-redis-step6.mjs),
    [check-issuer-redis-verifier-step6.mjs](scripts/check-issuer-redis-verifier-step6.mjs), and
    [check-issuer-redis-step6.mjs](scripts/check-issuer-redis-step6.mjs).
- **Documentation & presenter guide:**
  Added [ISSUER_STORAGE_FINAL_DECISION.md](docs/ISSUER_STORAGE_FINAL_DECISION.md),
  [FINALS_CURRENT_DEMO.md](docs/FINALS_CURRENT_DEMO.md) (one-command build + one-command start, 6-minute live
  flow, judge Q&A, offline fault-fixture appendix), [ISSUER_REDIS_FINAL_ACCEPTANCE.md](docs/ISSUER_REDIS_FINAL_ACCEPTANCE.md),
  tracked receipt [step6-issuer-redis-acceptance-receipt.json](docs/step6-issuer-redis-acceptance-receipt.json)
  ([SHA-256](docs/step6-issuer-redis-acceptance-receipt.sha256):
  `5cd720d00397326e44dfa8f9b48914c2489a8e2bd551213071a1798592778113`), and synchronized links in `README.md`,
  `FINALS_TOPOLOGY_RUNBOOK.md`, `FIVE_CLIENT_CONTROL.md`, `ISSUER_REDIS_DESIGN.md`, and `ISSUER_REDIS_DEPLOYMENT.md`.
- **Clean frozen Step 6 acceptance (`b908846`, `128.4s`, `state: PASS`):**
  - Verified all `8` CLI selection/provenance checks (`default R`, `explicit R`, `explicit S`, invalid mode/flag,
    path traversal, empty-dir missing-build refusal, packaged sqlite-only).
  - Verified **Primary Release R (`15` Compose roles)** in live headless Chrome (`0` page errors): A `5`
    delivered + `6th` `NO_TOKEN` (`5/5/5`), A exhaustion + alias `ALLOWANCE_REFUSED`, B independent `1` delivery
    (`6/6/6`), E controlled holder protection `PASS` (`probe REFUSED_WITHOUT_SPEND` `6/6/6` -> `owner DELIVERED`
    `7/7/7`), `#stop` fenced & cleaned up (`#start` disabled).
  - Verified **Explicit Release S (`14` Compose roles)** in live headless Chrome on the same `--release` build:
    A `5` acquired & `1` delivered (`1/1/1`), `0` page errors, `#stop` fenced & cleaned up. Zero Docker leftovers;
    preserved one earlier pre-PASS inconclusive run (`product/evidence/issuer-redis-step6-1a273afeed7/report.json`).
- **Remaining manual/deferred work:** Krish's live 6-minute rehearsal (`human_rehearsal_completed: false`),
  physical network-disconnected laptop verification, `main` merge, offline bundle refresh, and slide/video media.

## 2026-12-14 -- Demo-Flow Upgrade Step 1: Design & Contract Freeze

- **Design & contract deliverables added (no runtime, SDK, frontend, container, benchmark, or media edits):**
  - Added [DEMO_FLOW_DESIGN.md](docs/DEMO_FLOW_DESIGN.md) covering the verified architecture/source map, voucher-first flow, exact state machines, accounting/retry/rollover/overlap tables, cross-gateway race routing, issuer-only restart, replay-Redis-loss coordinated recovery (`R` & `S` parity), shared timeline & redaction rules, theme-preserving dark-blue `#071321` wireframe/diff, isolated build-pinning strategy (`demo-flow/release`), finite `ACC-01..ACC-12` matrix, and Steps 2-6 plan.
  - Added [demo-flow-1.json](contracts/demo-flow-1.json) (`TF-DEMO-FLOW-1.0.0`, status `UNIMPLEMENTED_DESIGN_FREEZE`) specifying additive wire extensions, state transitions, controller actions, and visual/verification gates without modifying `holder-v2.json` or historical receipts.
- **Offline verification after Step 1 edits:** JSON schema/syntax parse, relative markdown link verification, `check-five-control.mjs`, `check-five-compose.mjs`, preserved Step 3-6 receipt verifiers, and `git diff --check` (all Step 2-6 runtime/UI behaviors explicitly recorded as unimplemented design scope).

## 2026-12-14 -- Demo-Flow Upgrade Step 1 Follow-Up: Design & Contract Corrections

- **Revised [DEMO_FLOW_DESIGN.md](docs/DEMO_FLOW_DESIGN.md) and [demo-flow-1.json](contracts/demo-flow-1.json) (`TF-DEMO-FLOW-1.1.0`, unimplemented):**
  - Added mixed-mode shared allocation & cross-mode uniqueness rules (`ACC-13`, `ACC-14`), explicit error/retry classification table preserving `retry: "none"` (`ACC-15`), explicit `pending_mutation`/fault/anchor issuer-restart verification (`ACC-10b`), immutable generation-specific `candidates/<id>/` + atomic `recovery-candidate.json` resumable staging (`ACC-11b`), honest pre-bind bearer voucher scope, and control-channel CSRF vs public/timeline redaction precision.
- **Offline verification after follow-up edits:** JSON syntax/contract alignment, relative markdown links, `check-contracts.mjs`, `check-five-control.mjs`, `check-five-compose.mjs`, preserved Step 3-6 receipt verifiers, and `git diff --check` (Steps 2-6 remain unimplemented).

## 2026-12-14 -- Demo-Flow Upgrade Step 2: Implementation, Live R/S Acceptance & UI Screenshots

- **Step 2 deliverables implemented & committed (`bdea73a1d864d80608b8ce1cc81f88834d95eb9d`):**
  - Protocol & codegen: [holder-v2.json](contracts/holder-v2.json), [holder-v2.schema.json](contracts/holder-v2.schema.json), [demo-flow-1.json](contracts/demo-flow-1.json) (`step_2: IMPLEMENTED`), [generate-contract-schema.py](scripts/generate-contract-schema.py), [validation.rs](rust/protocol/src/validation.rs), [demo_events.rs](rust/protocol/src/demo_events.rs), [models.rs](rust/protocol/src/models.rs), [protocol.ts](web/src/protocol.ts), [models.ts](web/src/models.ts), [demo-events.mjs](scripts/demo-events.mjs).
  - Rust issuer & example-app: [schema.sql](rust/issuer/src/schema.sql), [storage.rs](rust/issuer/src/storage.rs), [separated.rs](rust/issuer/src/separated.rs), [ledger.rs](rust/issuer/src/ledger.rs), [redis_store.rs](rust/issuer/src/redis_store.rs), [register_voucher.lua](rust/issuer/src/lua/register_voucher.lua), [bind_reserve.lua](rust/issuer/src/lua/bind_reserve.lua), [signer.rs](rust/issuer/src/signer.rs), [server.rs](rust/issuer/src/server.rs), [example-app/src/server.rs](rust/example-app/src/server.rs).
  - SDK, actor, controller, UI & docs: [sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [serve-five-clients.mjs](scripts/serve-five-clients.mjs), [index.html](control/index.html), [control.css](control/control.css), [control.js](control/control.js), [build-demo-flow.mjs](scripts/build-demo-flow.mjs), [check-demo-flow-step2.mjs](scripts/check-demo-flow-step2.mjs), [verify-demo-flow-step2.mjs](scripts/verify-demo-flow-step2.mjs), [check-demo-flow-step2-unit.mjs](scripts/check-demo-flow-step2-unit.mjs), [DEMO_FLOW_ACQUISITION.md](docs/DEMO_FLOW_ACQUISITION.md).
- **Verified checks & clean-source acceptance receipt (`step2-demo-flow-receipt.json`):**
  - Clean isolated release build (`node product/scripts/build-demo-flow.mjs` at `bdea73a1d864d80608b8ce1cc81f88834d95eb9d`, `executable_dirty: false`) and clean live acceptance (`node product/scripts/check-demo-flow-step2.mjs` -> `PASS`, receipt sha256 `3fecc61d24f73e9707af2de93c8c6b1bfe4f18144b64c952c92e0efd30bad3ca`):
    - **Phase A (mixed accounting & mutation/retry checks):** `legacy_then_voucher_refused`, `voucher_then_legacy_refused`, `concurrent_mixed_single_grant`, `cross_mode_id_conflict`, `wrong_mode_endpoints_refused`, `exact_retries_preserved`, `stale_schema_refused` (`format_version=3` exit `78`), `response_loss_idempotent_voucher`, `response_loss_idempotent_bind`, `dependency_uncertain_retry_none_preserved`, and `redis_bind_partial_mutation_refused`.
    - **Phase B (`live_r_15`, 15 Compose roles, Redis + Chrome `1440x900`):** `0` page errors, `0` horizontal overflow, SSE focus preserved on `#count`, `1. Get voucher` (`0` tokens / `0/0/0` arrivals/served/spends), `2. Get tokens` (`5` tokens / `0` extra charge), `Access(6)` (`5` delivered / `1` `NO_TOKEN`), repeat & alias refused (`ALLOWANCE_REFUSED`), `B` lazy auto-issue + redeem (`6/6/6`), `C` real `31s` expiry -> `410 EXPIRED` (`0` refund), real `60s` rollover (`B` old tokens `7/7/7`, `A` new Epoch-2 voucher, reload preserved), `E` holder protection `PASS` (`8/8/8`), `#stop` fenced & removed.
    - **Phase C (`live_s_14`, 14 Compose roles, SQLite + Chrome `1440x900`):** `0` page errors, voucher-only `0/0/0`, `Get tokens` + `Access(1)` (`1/1/1`), `C` real `31s` expiry -> `410 EXPIRED` (`0` refund, `1` spend), `#stop` fenced & removed; zero Docker leftovers.
  - Offline & preserved-artifact checks: `verify-demo-flow-step2.mjs --require-pass` (`PASS`), `check-contracts.mjs` (`139` passed), `check-five-control.mjs` (`69` passed), `check-five-compose.mjs` (`17` passed), `check-demo-flow-step2-unit.mjs` (`9` passed), `generate-contract-schema.py --check`, Cargo `fmt`/`clippy`/`test --workspace` (`0` failures; 10 Redis-daemon tests ignored in unit-only run), preserved Step 3-6 receipt verifiers (`PASS`), and `git diff --check`.
  - Visual screenshots captured & inspected (`1440x900` in `product/evidence/demo-flow-step2-ui/`): `before-baseline-1440x900.png` and `after-{voucher-available,wallet-issued,refusal-access,voucher-expired}-1440x900.png`.
- **Remaining limits & deferred work:** `human_visual_approval: false` (manual review by Krish pending); Steps 3-6 (cross-gateway concurrent same-token double-spend UI/routing, issuer restart & replay-loss recovery UI controls, timeline filters/autoscroll, final media/offline bundles, and `main` merge) are not started.

## 2026-12-14 -- Demo-Flow Upgrade Step 2 Follow-Up: SDK Fixes, Committed Response-Loss & Receipt `tf-demo-flow-step2-2`

- **Follow-up code & doc commits (`1abb9d1f24b069d980b37005390f289bf4783ab2`):**
  Updated [sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [verify-demo-flow-step2.mjs](scripts/verify-demo-flow-step2.mjs), [check-demo-flow-step2-unit.mjs](scripts/check-demo-flow-step2-unit.mjs), [check-demo-flow-step2.mjs](scripts/check-demo-flow-step2.mjs), [DEMO_FLOW_ACQUISITION.md](docs/DEMO_FLOW_ACQUISITION.md), and added [check-demo-flow-step2-sdk.mjs](scripts/check-demo-flow-step2-sdk.mjs).
- **Verified clean-source follow-up acceptance (`step2-demo-flow-followup-receipt.json`, sha256 `644e6b48b2b70658cfe7efada2c7e5e8a5f31d58700f2812bba1b45c55418b45`):**
  - **SDK regressions (`check-demo-flow-step2-sdk.mjs` -> `15` checks passed):** 3 legitimate count-1 admissions retained & usable FIFO; 7th voucher refused pre-admission (`VOUCHER_CAPACITY_REACHED`, zero charge); invalid `VoucherAck`, malformed `503` error body, and mismatched `BindIssueResponse` all produce terminal `INVALID_RESPONSE / none` (subsequent calls refused `PENDING_OPERATION_REFUSED` without replacement); interrupted transport retries exact `registration_id`/`operation_id`/`batch_digest` with `no_second_signing`; `503 DEPENDENCY_UNCERTAIN / none` stays terminal.
  - **Live committed-response-loss (`committed_response_loss_recovery` on both Redis and SQLite):** Real `createClient` against `/app/app.sock` and `/issuer-public/issuer.sock` suppressed HTTP `200` committed `VoucherAck` and `BindIssueResponse` before SDK receipt, then retried identical envelopes and verified identical `grant_id`/`expires_ms`, unchanged quota allocation (`403` on extra admission), `5` tokens in wallet (no duplicates), and identical signed `BindIssueResponse` SHA-256 (`no_second_signing: true`).
  - **Explicitly scoped marker check & live R/S parity:** `redis_pending_mutation_marker_refused` recorded with `marker_detection_only: true`; `live_r_15` (`15` roles, `8/8/8`) and `live_s_14` (`14` roles, `1/1/1`) both `PASS` with `0` page errors and zero Docker leftovers.
  - **Offline & preserved verification:** `verify-demo-flow-step2.mjs` (`tf-demo-flow-step2-2` + historical `tf-demo-flow-step2-1`), `check-demo-flow-step2-unit.mjs` (`15` passed including 5 negative `tf-demo-flow-step2-2` mutations), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), preserved Step 3-6 receipt verifiers (`PASS`), and `git diff --check`.
- **Remaining limits & Step 4 carry-forward:** `human_visual_approval: false`; `410 GENERATION_RETIRED` on old-generation vouchers fails closed at protocol `generation_id` equality and must be implemented/tested in Step 4; Steps 3-6 remain unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 2 Final Closeout: Typecheck & Claim Precision

- **Changes:** Typed `decodeResponse` in [sdk.ts](web/src/sdk.ts) via `Parameters<typeof c.decode>[0]`; added `tf-demo-flow-step2-3` (`no_over_issuance_extra_admit_refused: true`, `signing_count_measured: false`) to [verify-demo-flow-step2.mjs](scripts/verify-demo-flow-step2.mjs), [check-demo-flow-step2.mjs](scripts/check-demo-flow-step2.mjs), and [check-demo-flow-step2-unit.mjs](scripts/check-demo-flow-step2-unit.mjs); documented `tf-demo-flow-step2-2` live probe scope in [DEMO_FLOW_ACQUISITION.md](docs/DEMO_FLOW_ACQUISITION.md) while keeping `step2-demo-flow-receipt.json` and `step2-demo-flow-followup-receipt.json` immutable.
- **Verification after final edit:** `npm.cmd --prefix product/web run typecheck` (`0`), `check-demo-flow-step2-sdk.mjs` (`15` passed), `check-demo-flow-step2-unit.mjs` (`18` passed), `verify-demo-flow-step2.mjs` on both preserved receipts (`PASS`), `esbuild` bundle of `egress-client.mjs`, and `git diff --check` (`0`).

## 2026-12-14 -- Demo-Flow Upgrade Step 3: Holder Protection & Cross-Gateway Double-Spend Race

- **Step 3 implementation commits (`4255b81`, `f2dfea6`) & doc ([DEMO_FLOW_STEP3.md](docs/DEMO_FLOW_STEP3.md)):**
  Updated [demo-flow-1.json](contracts/demo-flow-1.json) (`step_3: IMPLEMENTED`, `step_4..step_6: UNIMPLEMENTED`), [nginx-separated.conf](deploy/nginx-separated.conf), [egress-network.mjs](scripts/egress-network.mjs), [egress-client.mjs](scripts/egress-client.mjs), [sdk.ts](web/src/sdk.ts), [five-client-controller.mjs](scripts/five-client-controller.mjs), [index.html](control/index.html), [control.css](control/control.css), [control.js](control/control.js), [check-five-control.mjs](scripts/check-five-control.mjs), and added [verify-demo-flow-step3.mjs](scripts/verify-demo-flow-step3.mjs), [check-demo-flow-step3-unit.mjs](scripts/check-demo-flow-step3-unit.mjs), and [check-demo-flow-step3.mjs](scripts/check-demo-flow-step3.mjs).
- **Verified clean-source Step 3 acceptance ([step3-demo-flow-receipt.json](docs/step3-demo-flow-receipt.json), sha256 `c0d0e8b324f3cdb566ef5913f66ddc30a1468d01e357a91e606876122840c46e`):**
  - Clean isolated build (`build-demo-flow.mjs` at `f2dfea638d73f526f7bb02c04bde8bf7705a3929`, `executable_dirty: false`).
  - **Live Primary `R` (`15` roles, Redis + Chrome `1440x900`):** `0` page errors, `0` horizontal overflow; 2 warm sequential Client E holder-protection attempts (`PASS`, `spends_delta_probe: 0`, `spends_delta_owner: 1`); 2 sequential Client A same-token races (race 1: GW `a` `200 RESOURCE_DELIVERED` vs GW `b` `403 ALREADY_SPENT`, `spends +1 / arrivals +1 / served +1`; race 2: GW `b` `200 RESOURCE_DELIVERED` vs GW `a` `403 ALREADY_SPENT`, `spends +1 / arrivals +1 / served +1`); `#stop` fenced & removed (`4/4/4`).
  - **Live Explicit `S` (`14` roles, SQLite + Chrome `1440x900`):** `0` page errors; holder protection `PASS`; same-token race `PASS` (`1 x 200` + `1 x 403 ALREADY_SPENT`, `2/2/2`); `#stop` fenced & removed; zero Docker leftovers.
  - **Offline & preserved checks:** `verify-demo-flow-step3.mjs` (`PASS`), `check-demo-flow-step3-unit.mjs` (`20` passed), `check-demo-flow-step2-sdk.mjs` (`15`), `check-demo-flow-step2-unit.mjs` (`18`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), `typecheck` (`0`), preserved Step 2 & Step 3-6 receipts (`PASS`), and `git diff --check` (`0`).
  - **Screenshots (`1440x900` in `product/evidence/demo-flow-step3-ui/`):** `before-step3-idle-1440x900.png` and `after-step3-race-{1,2}-1440x900.png` inspected; `human_visual_approval: false`. Steps 4-6 remain unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 3 Follow-Up: Verification & Replacement Receipt `tf-demo-flow-step3-2`

- **Follow-up code & doc commit (`593f2ea`):**
  Updated [sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [egress-network.mjs](scripts/egress-network.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [verify-demo-flow-step3.mjs](scripts/verify-demo-flow-step3.mjs), [check-demo-flow-step3-unit.mjs](scripts/check-demo-flow-step3-unit.mjs), [check-demo-flow-step3.mjs](scripts/check-demo-flow-step3.mjs), and [DEMO_FLOW_STEP3.md](docs/DEMO_FLOW_STEP3.md).
- **Verified clean-source follow-up acceptance ([step3-demo-flow-followup-receipt.json](docs/step3-demo-flow-followup-receipt.json), sha256 `8eb92538db25479769c4e57cc280a9349a903a6ddaa4b7252a6c651750bace68`):**
  - Clean isolated build (`build-demo-flow.mjs` at `593f2ea18112db76936c050533549e1cfe0b902b`, `executable_dirty: false`).
  - **Live Primary `R` (`15` roles, `4/4/4`):** `0` page errors, `0` horizontal overflow; 2 warm holder attempts (`0/0/0` probe, `1/1/1` owner); 2 sequential races (Race 1: GW `b` `200` vs GW `a` `403 ALREADY_SPENT`; Race 2: GW `a` `200` vs GW `b` `403 ALREADY_SPENT`, `1/1/1` each).
  - **Live Explicit `S` (`14` roles, `2/2/2`):** `0` page errors; holder `PASS` (`0/0/0` probe, `1/1/1` owner); race `PASS` (GW `a` `200` vs GW `b` `403 ALREADY_SPENT`, `1/1/1`), zero Docker leftovers.
  - **Offline & preserved checks:** `verify-demo-flow-step3.mjs` (`tf-demo-flow-step3-2` + historical `tf-demo-flow-step3-1`), `check-demo-flow-step3-unit.mjs` (`31` passed including real socket proxy tests & SQLite parity negative cases), `check-demo-flow-step2-sdk.mjs` (`15`), `check-demo-flow-step2-unit.mjs` (`18`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), `typecheck` (`0`), preserved Step 2 & Step 3-6 receipts (`PASS`), and `git diff --check` (`0`). `human_visual_approval: false`; Steps 4-6 unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 4: Crash Recovery & Generation Retirement

- **Step 4 implementation commits (`0990e33`, `2ff4b4a`) & doc ([DEMO_FLOW_STEP4.md](docs/DEMO_FLOW_STEP4.md)):**
  Updated [demo-flow-1.json](contracts/demo-flow-1.json) (`status: STEP_4_IMPLEMENTED`, `step_4: IMPLEMENTED`, `step_5: UNIMPLEMENTED`), [allocation.lua](rust/issuer/src/lua/allocation.lua), [ledger.rs](rust/issuer/src/ledger.rs), [redis_store.rs](rust/issuer/src/redis_store.rs), [separated-runtime.mjs](scripts/separated-runtime.mjs), [five-client-runtime.mjs](scripts/five-client-runtime.mjs), [sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), `product/control/{index.html,control.css,control.js}`, and added [verify-demo-flow-step4.mjs](scripts/verify-demo-flow-step4.mjs), [check-demo-flow-step4-unit.mjs](scripts/check-demo-flow-step4-unit.mjs), and [check-demo-flow-step4.mjs](scripts/check-demo-flow-step4.mjs).
- **Verified clean-source Step 4 acceptance ([step4-demo-flow-receipt.json](docs/step4-demo-flow-receipt.json), sha256 `c3f88862a10173479ff844c175c7c108375a0608178e5c767e3ce0cd91e582af`):**
  - Clean isolated build (`build-demo-flow.mjs` at `2ff4b4abfce11770e65bf53266923dbe7469bb39`, `executable_dirty: false`).
  - **Fixture checks (all `true`):** offline lock refusal while role alive; horizon exhaustion refusal; interrupted staging (`after-prepare`, `after-ledger-stage`) reusing exact `candidates/<id>/`; repeated G1 -> G2 -> G3 unique candidate paths; old-generation voucher `410 GENERATION_RETIRED` vs wrong-service / unknown-generation / malformed `400`; injected `pending_mutation` fault refusing issuer restart and issuer-Redis loss refusing recovery; controller Step 4 unit suite (`15` passed).
  - **Live Primary `R` (`15` roles, Redis + Chrome `1440x900`):** `0` page errors, `0` horizontal overflow; issuer kill/redeem/refused-acquire/restart (`REATTACHED`); replay-Redis replacement (`REPLAY_LOST`, `online_fence_complete: false`); coordinated offline-locked recovery (`ACTIVATED`, `service_id` and rolling schedule preserved); exhausted Client A refused (`ALLOWANCE_REFUSED`), unused Client D delivers `1`; retired tokens refused and Client C old voucher refused `410 GENERATION_RETIRED` (`0/0/0` deltas); clean `#stop` removal.
  - **Live Explicit `S` (`14` roles, SQLite + Chrome `1440x900`):** `0` page errors, `0` horizontal overflow; full parity across issuer outage/restart, replay-Redis loss, recovery, allocation preservation, and retired `410 GENERATION_RETIRED` (`0/0/0` deltas); zero Docker leftovers.
  - **Offline & preserved checks:** `cargo fmt --all`, `cargo clippy --workspace --all-targets --locked --offline -j 2 -- -D warnings`, `cargo test --workspace --locked --offline -j 2` (10 Redis-daemon integration tests ignored in offline unit-only run), `verify-demo-flow-step4.mjs --require-pass` (`PASS`), `verify-demo-flow-step3.mjs` (both Step 3 receipts `PASS`), `verify-demo-flow-step2.mjs` (both Step 2 receipts `PASS`), `verify-issuer-redis-step{3,4,5,6}.mjs` (`PASS`), `npm.cmd --prefix product/web run typecheck` (`0`), `check-demo-flow-step{2,3,4}-unit.mjs`, `check-demo-flow-step2-sdk.mjs`, `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), and `git diff --check` (`0`).
  - **Screenshots (`1440x900` in `product/evidence/demo-flow-step4-ui/`):** `before-step4-idle-1440x900.png`, `after-step4-recovered-1440x900.png`, and `after-step4-retired-1440x900.png` inspected; `human_visual_approval: false`. Steps 5-6 remain unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 4 Follow-Up: Verification & Replacement Receipt `tf-demo-flow-step4-2`

- **Follow-up code & test commits (`b22d85f`, `4017683`, `310d037`):**
  Updated [five-client-runtime.mjs](scripts/five-client-runtime.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [control.js](control/control.js), [verify-demo-flow-step4.mjs](scripts/verify-demo-flow-step4.mjs), [check-demo-flow-step4.mjs](scripts/check-demo-flow-step4.mjs), [check-demo-flow-step4-unit.mjs](scripts/check-demo-flow-step4-unit.mjs), and [check-demo-flow-step2-sdk.mjs](scripts/check-demo-flow-step2-sdk.mjs). Safely removed the untracked root `undefined` file (480,358-byte orphaned esbuild bundle from pre-`2ff4b4a` bug) and added a `this.bundle` path guard.
- **Verified clean-source follow-up acceptance ([step4-demo-flow-followup-receipt.json](docs/step4-demo-flow-followup-receipt.json), sha256 `726f24c254ade9e44a1ec74f57317a9fa10bac0c2c3c95a98aa3b01c72e02785`):**
  - Clean isolated build (`build-demo-flow.mjs` at `310d037d95457226178b472f06e30b80b5401899`, `executable_dirty: false`, `unchanged_at_finish: true`, `step5_release_unchanged: true`, `debug_binaries_unchanged: true`).
  - **Fixture checks (all `true`):** `offline_lock_refusal_while_role_alive`, `horizon_exhaustion_refuses_recovery`, `pending_issuance_resumes_across_issuer_restart_without_extra_quota` (`allocated === 5` before/after clean restart, `wallet === 5`), `interrupted_staging_reuses_exact_candidate` & `interrupted_startup_activation_and_adoption_reuse_exact_candidate` (`after-seed-select`, `after-prepare`, `after-ledger-stage`, `after-partial-start`, `after-activation-before-marker`, `after-partial-adopt`, all 5 actors synchronized on G2), `repeated_g1_g2_g3_unique_candidate_paths`, `canonical_400_semantic_vs_malformed_both_backends` (Redis + SQLite), `natural_quota_rollover_after_recovery_restores_allowance`, `issuer_fault_and_history_loss_refuse_restart_and_recovery`, `controller_step4_unit_checks` (`29` passed).
  - **Live Primary `R` (`15` roles, Redis + Chrome `1440x900`) & Live Explicit `S` (`14` roles, SQLite + Chrome `1440x900`):** `0` page errors, `0` horizontal overflow; `outage_redeem` (`1/1/1`, exact body), `outage_acquisition_refusal` (`503 DEPENDENCY_UNCERTAIN`), verified `before_identity`/`after_restart_identity`/`after_replay_loss_identity`/`after_recovery_identity` + preserved rolling schedule, `online_fence_complete: false` (`fence_reason: 'replay-guard-lost'`), `recovery_marker_phase: 'SYNCHRONIZED'`, `retired_a_check` (`PASS`, `spent_status: 'REFUSED'`, `unspent_nonce_status: 'REFUSED'`, `old_voucher_status: 'NOT_TESTED'`), `retired_c_check` (`PASS`, `old_voucher_status: 'REFUSED_410'`, `status: 410`, `code: 'GENERATION_RETIRED'`), zero Docker leftovers.
  - **Offline & preserved checks:** `verify-demo-flow-step4.mjs` (`tf-demo-flow-step4-2` + historical `tf-demo-flow-step4-1`), `verify-demo-flow-step3.mjs` (both receipts), `verify-demo-flow-step2.mjs` (both receipts), `verify-issuer-redis-step{3,4,5,6}.mjs`, `npm.cmd --prefix product/web run typecheck` (`0`), `check-demo-flow-step4-unit.mjs` (`29`), `check-demo-flow-step3-unit.mjs` (`31`), `check-demo-flow-step2-unit.mjs` (`18`), `check-demo-flow-step2-sdk.mjs` (`20`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), and `git diff --check` (`0`). `human_visual_approval: false`; Steps 5-6 remain unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 4 Final Follow-Up: Atomic Adoption Verification

- **Changes:** Updated [egress-client.mjs](scripts/egress-client.mjs) (`adoptSuccessorTransition`, `status` adoption readiness, `not configured` guard on incomplete adoption), [five-client-runtime.mjs](scripts/five-client-runtime.mjs) (per-client `adopt-successor` + `status` readiness verification before `SYNCHRONIZED`), and [check-demo-flow-step2-sdk.mjs](scripts/check-demo-flow-step2-sdk.mjs) (6 focused `adoptSuccessorTransition` tests covering failed login retry, failed `createClient` retry, single retired-material capture, repeated adoption wallet preservation, and same-generation conflicting policy refusal).
- **Verification after final edit:** `node --check` on modified scripts, `esbuild` bundle of `egress-client.mjs` (`473.8kb`), `npm.cmd --prefix product/web run typecheck` (`0`), `check-demo-flow-step2-sdk.mjs` (`26` passed), `check-demo-flow-step4-unit.mjs` (`29`), `check-demo-flow-step3-unit.mjs` (`31`), `check-demo-flow-step2-unit.mjs` (`18`), `verify-demo-flow-step4.mjs` (`tf-demo-flow-step4-2` + historical `tf-demo-flow-step4-1`, `PASS`), `verify-demo-flow-step3.mjs` (`PASS`), `verify-demo-flow-step2.mjs` (`PASS`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), and `git diff --check` (`0`). Historical live R/S receipts remain preserved unchanged; `human_visual_approval: false`; Step 5 unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 5: Shared Timeline & Live Observations

- **Step 5 commits (`712c1f9`, `3fc1ed0`, `312be5d`) & doc ([DEMO_FLOW_STEP5.md](docs/DEMO_FLOW_STEP5.md)):**
  Updated [demo-flow-1.json](contracts/demo-flow-1.json) (`status: STEP_5_IMPLEMENTED`, `step_5: IMPLEMENTED`, `step_6: UNIMPLEMENTED`), [demo-events.mjs](scripts/demo-events.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), `product/control/{index.html,control.css,control.js}`, and added [verify-demo-flow-step5.mjs](scripts/verify-demo-flow-step5.mjs), [check-demo-flow-step5-unit.mjs](scripts/check-demo-flow-step5-unit.mjs), and [check-demo-flow-step5.mjs](scripts/check-demo-flow-step5.mjs).
- **Verified clean-source Step 5 acceptance ([step5-demo-flow-receipt.json](docs/step5-demo-flow-receipt.json), sha256 `e1d533660fd075fface0d7c3ef32c363acb7f4cf983c14fd21e3197ee9426951`):**
  - Clean isolated build (`build-demo-flow.mjs` at `312be5d3ce493407d272eefb278e72a90feef23c`, `executable_dirty: false`, `unchanged_at_finish: true`, `step5_release_unchanged: true`, `debug_binaries_unchanged: true`).
  - **UI fixture checks (Chrome `1440x900`, all `true`):** `filters_all_source_category_service_unattributed`, `ring_buffer_200_and_drop_count_preserved_across_filters` (220+ events -> 200 retained + `Dropped: 13`), `autoscroll_edge_pause_resume_and_disable`, `sse_reconnect_no_duplicate_no_action_preserves_filters_and_input`, `dynamic_text_escaped_no_secret_exposure`, `0` page errors, `0` horizontal overflow.
  - **Live Primary `R` (`15` roles) & Live Explicit `S` (`14` roles) in Chrome `1440x900`:** `0` page errors, `0` horizontal overflow, `1..200` timeline rows, `native_service_events_unattributed: true`, `status_badges_observed` (`PENDING`, `CONFIRMED`, `REFUSED`, `INFO`), `filters_worked_live: true`, acquisition/access, holder/race, and recovery all `true`, `#stop` fenced & removed, zero Docker leftovers.
  - **Offline & preserved checks:** `verify-demo-flow-step5.mjs --require-pass` (`PASS`), `verify-demo-flow-step4.mjs` (both receipts), `verify-demo-flow-step3.mjs`, `verify-demo-flow-step2.mjs`, `verify-issuer-redis-step{3,4,5,6}.mjs`, `npm.cmd --prefix product/web run typecheck` (`0`), `check-demo-flow-step5-unit.mjs` (`24`), `check-demo-flow-step4-unit.mjs` (`29`), `check-demo-flow-step3-unit.mjs` (`31`), `check-demo-flow-step2-unit.mjs` (`18`), `check-demo-flow-step2-sdk.mjs` (`26`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), and `git diff --check` (`0`).
  - **Screenshots (`1440x900` in `product/evidence/demo-flow-step5-ui/`):** `before-step5-idle-1440x900.png`, `after-step5-acq-race-1440x900.png`, and `after-step5-recovery-filtered-1440x900.png` inspected; `human_visual_approval: false`. Step 6 remains unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 5 Follow-Up: Real SSE Reconnect & `FAILED` Badge Verification

- **Follow-up commit (`36b4953`) & doc ([DEMO_FLOW_STEP5.md](docs/DEMO_FLOW_STEP5.md)):**
  Updated [demo-events.mjs](scripts/demo-events.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [serve-five-clients.mjs](scripts/serve-five-clients.mjs), `product/control/{index.html,control.css,control.js}`, [verify-demo-flow-step5.mjs](scripts/verify-demo-flow-step5.mjs), [check-demo-flow-step5-unit.mjs](scripts/check-demo-flow-step5-unit.mjs), and added [check-demo-flow-step5-followup.mjs](scripts/check-demo-flow-step5-followup.mjs).
- **Verified clean-source follow-up acceptance ([step5-demo-flow-followup-receipt.json](docs/step5-demo-flow-followup-receipt.json), sha256 `2d9e6c46b0c9617d2c15cfb9c1d9e30b0dd483dddd497082e07939246f431afa`):**
  - Built at `36b4953453f107f611edb47a6607f84440db945c` (`executable_dirty: false`, `unchanged_at_finish: true`, `live_campaign_rerun: false`, referencing preserved live receipt `step5-demo-flow-receipt.json` sha256 `e1d533660fd075fface0d7c3ef32c363acb7f4cf983c14fd21e3197ee9426951`).
  - **UI & unit checks:** `check-demo-flow-step5-unit.mjs` (`35` passed including `-120s`/`+300s` wall-jump monotonic tests, `FAILED` vs `REFUSED`, and `tf-demo-flow-step5-2` negative verifier cases); real browser `1440x900` `EventSource` drop -> `Live updates reconnecting…` -> new subscription -> missed-event reconciliation (`HOLDER_CHECK_FAILED` + `RESOURCE_DELIVERED`, `0` duplicates, `0` `/api/action` POSTs, preserved `#count` focus/value, filters, and paused autoscroll, `FAILED` `.ev-failed` badge excluded from `Refusals` and shown under `Failures`, `0` page errors, `0` horizontal overflow).
  - **Offline & preserved checks:** `verify-demo-flow-step5.mjs` (`tf-demo-flow-step5-2` + historical `tf-demo-flow-step5-1`, `--require-pass`), `verify-demo-flow-step4.mjs`, `verify-demo-flow-step3.mjs`, `verify-demo-flow-step2.mjs`, `npm.cmd --prefix product/web run typecheck`, `check-demo-flow-step{2,3,4,5}-unit.mjs`, `check-demo-flow-step2-sdk.mjs` (`26`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), and `git diff --check` (`0`). `human_visual_approval: false`; Step 6 remains unstarted.

## 2026-12-14 -- Demo-Flow Upgrade Step 6: Final Integration Acceptance & Presenter Guide

- **Step 6 commits (`9265b1d`, `1b6d7f7`, `6d3852b`) & docs ([DEMO_FLOW_FINAL_DEMO.md](docs/DEMO_FLOW_FINAL_DEMO.md), [DEMO_FLOW_EVIDENCE_INDEX.md](docs/DEMO_FLOW_EVIDENCE_INDEX.md)):**
  Updated [demo-flow-1.json](contracts/demo-flow-1.json) (`status: STEP_6_IMPLEMENTED`, `step_6: IMPLEMENTED`), [serve-five-clients.mjs](scripts/serve-five-clients.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [control.js](control/control.js), and added [verify-demo-flow-step6.mjs](scripts/verify-demo-flow-step6.mjs), [check-demo-flow-step6-unit.mjs](scripts/check-demo-flow-step6-unit.mjs), and [check-demo-flow-step6.mjs](scripts/check-demo-flow-step6.mjs). Rebuilt `demo-flow-build.json` at `6d3852b3a1de00aeb7f4243652b0ec4d21ac9d82` (`executable_dirty: false`) after updating `demo-flow-1.json` so `serve-five-clients.mjs` launches cleanly.
- **Verified clean-source Step 6 combined acceptance ([step6-demo-flow-receipt.json](docs/step6-demo-flow-receipt.json), sha256 `3d85cd7d08731bd1266ae54880a80d27441b2d244acfa4ce861c342ec306eb9f`):**
  - Built and tested at `1b6d7f7d4126c18174bd56b8e664adbef40c94ff` (`executable_dirty: false`, `unchanged_at_finish: true`, `step5_release_unchanged: true`, `debug_binaries_unchanged: true`).
  - **Unit & CLI lifecycle checks:** `check-demo-flow-step6-unit.mjs` (`11` passed: default `redis`/`sqlite` CLI selection, stale binary refusal, lock-conflict diagnostic without deleting lock, negative receipt rejections); real CLI `serve-five-clients.mjs` startup -> Chrome `1440x900` `#start` -> `#stop` -> shutdown -> fresh restart without stale lock or port conflict.
  - **Live Primary `R` (`15` roles) & Explicit `S` (`14` roles) in Chrome `1440x900`:** `0` page errors, `0` horizontal overflow; full connected sequence (`get-voucher` `0` spends -> `get-tokens` `0` spends -> `access` `+1/+1/+1` -> exhausted `ALLOWANCE_REFUSED` & Client D independent tokens -> Client E `holder-check` `REFUSED_WITHOUT_SPEND` / `DELIVERED` -> Client B `same-token-race` `200`/`403 ALREADY_SPENT` `+1/+1/+1` -> `restart-issuer` `REATTACHED` -> `lose-replay-redis` `REPLAY_LOST` -> `recover-generation` `SYNCHRONIZED` -> Client C `test-retired` `410 GENERATION_RETIRED` `0/0/0` -> timeline filters -> `#stop` fenced & removed), zero Docker leftovers.
  - **Screenshots (`1440x900` in `product/evidence/demo-flow-step6-ui/`):** `step6-running-acq-1440x900.png`, `step6-holder-race-1440x900.png`, `step6-recovered-retired-1440x900.png`, `step6-timeline-filtered-1440x900.png` inspected; `human_visual_approval: false`.
  - **All offline verifiers & regressions (`task-5266`):** `verify-demo-flow-step6.mjs` (`PASS`), `verify-demo-flow-step5.mjs` (`tf-demo-flow-step5-2` + `tf-demo-flow-step5-1`, `PASS`), `verify-demo-flow-step4.mjs` (`PASS`), `verify-demo-flow-step3.mjs` (`PASS`), `verify-demo-flow-step2.mjs` (`PASS`), `verify-issuer-redis-step{3,4,5,6}.mjs` (`PASS`), `npm.cmd --prefix product/web run typecheck` (`0`), `esbuild` (`473.8kb`), `check-demo-flow-step{2,3,4,5,6}-unit.mjs`, `check-demo-flow-step2-sdk.mjs` (`26`), `check-contracts.mjs` (`139`), `check-five-control.mjs` (`69`), `check-five-compose.mjs` (`17`), `check-egress.mjs` (`63`), and `git diff --check` (`0`).
- **Remaining manual & deferred items:** Human visual approval (`human_visual_approval: false`), timed human rehearsal, final offline release bundle, fallback video, slide alignment, and `main` merge.


### Individual voucher wallet and 10-minute token policy

Implemented SDK unit-voucher admission/issuance pools, configurable token count input, independent voucher/token counts, clearer generation label, Issuer naming and optional voucher-only log detail. Updated rolling fixture TTL and recovery precondition. Added SDK partial-response-loss/count/insufficient-voucher regressions and a real R/S browser/container acceptance script. Initial checks: typecheck PASS, SDK 33, controller 69, Step 3 unit 31, Step 4 unit 29, Step 5 unit 35; live acceptance pending at implementation commit. Existing user runbooks preserved unstaged; no media/offline packaging or main merge.

Validation closeout: release fmt/clippy/build PASS; TypeScript PASS; SDK 33 checks, control 69, Step 3 unit 31, Step 4 unit 29, Step 5 unit 35 PASS. Current R/S unit wallet/browser acceptance PASS; current R/S issuer restart/recovery compatibility PASS with cleanup. New scoped reports/checksums: product/docs/unit-voucher-wallet-receipt.* and unit-voucher-recovery-receipt.*. Screenshots inspected at 1440x900: separated wallet/voucher counts, Issuer label and no horizontal overflow. Human visual approval pending. Failed initial recovery diagnostic preserved locally. User runbook edits remain unstaged.


### Separate-client holder check and presentation log update

Implemented private controlled token-copy helpers and D-negative/E-positive orchestration, race slot-specific progress, single-token binding wording, issuance-summary deduplication and removal of visible elapsed milliseconds. Added DEMO_CONTROLS.md explaining all recovery buttons and the displayed successor/retired-check state. SDK regression now verifies wrong-key refusal before spend, same-token owner success, and identical-token concurrent requests with distinct nonces and valid proofs. Initial checks: SDK 38, controller 69, Step 3 unit 31, Step 5 unit 35, typecheck and diff checks passed. Live R/S validation pending.

Closeout: clean build fmt/clippy/release PASS; SDK 38, controller 69, Step 3 unit 31, Step 4 unit 29, Step 5 unit 35, typecheck PASS. Real R/S acceptance PASS at b320549, with separate D-negative/E-positive checks, same-token race and owned-resource cleanup. Sanitized scoped evidence: product/docs/separate-client-holder-receipt.json plus SHA256; screenshots inspected locally at 1440x900, human approval pending. Previous receipts unchanged. User runbooks preserved unstaged.


### Demo policy duration and retired wallet presentation

Implemented a 24-hour rolling context, 45-second voucher deadline, removed horizon badge and added grey retired-token count sourced from the actual pre-recovery wallet metadata. Added Rust/TS duration-boundary tests and updated the focused R/S recovery UI test to verify zero usable tokens, one retired token and unchanged history after retired-credential testing. Existing user runbooks remain unstaged. Initial checks: TS contracts 143, SDK 38, controller 69 and typecheck PASS; Rust/live checks pending.

Validation closeout: clean release fmt/clippy/build PASS. Rust protocol tests 16/16 PASS (including rolling 24h boundary), TS contracts 143, SDK 38, controller 69, typecheck PASS. Real Redis and SQLite recovery UI acceptance PASS at ee2ba0c: 86400000ms context, 45000ms vouchers, hidden horizon element absent, active balance zero plus retired count one, old voucher HTTP410, retired token checks preserve the count, new generation issues normally, cleanup confirmed. Additional frontend-only deferred POST/SSE regression 5 checks PASS. Scoped receipt context-24h-retired-wallet-receipt.json and SHA256 recorded; original diagnostic reports preserved and historical receipts unchanged. User runbooks remain unstaged; main/media/bundles untouched.


### Final presentation / delivery / integration closeout

Updated ten-slide editable PPTX, native PowerPoint PDF, standalone architecture PNG and approximately four-minute speech. Added FINALS_LIVE_DEMO.md with both startup paths, click order, clocks, optional recovery and truthful evidence narration. Added versioned dual-demo offline builder, integrity verifier, importer, IP launcher and copied-kit acceptance runner. Preserve earlier release formats, receipts and deferred video. Reviewed the existing user BOM-only edit in FIVE_CLIENT_CONTROL.md; no substantive user content removed.

Initial checks: twelve negative/positive delivery-verifier checks, 69 controller checks, 17 Compose/event checks, TypeScript typecheck and 38 SDK checks passed (SDK uses --experimental-transform-types). Native deck package/layout/import validation passed; all ten rendered slides inspected. Copied-kit acceptance and final merge follow the source freeze; their actual results will be appended rather than assumed.


### Final delivery verified ? source 38026b49d5b8

Built/imported the corrected 149-file dual-demo kit; all frozen image IDs matched. Focused Chrome/controller acceptance passed for the IP baseline, full R15 holder/race/recovery story and S14 one-token delivery, with observed cleanup. Actual terminal CLI startup passed separately (default Redis, IDLE). Delivery verifier 13 checks passed, including required Redis configuration; current guide/speech links have zero missing targets. Earlier 69 controller, 38 SDK, 17 Compose and TypeScript checks remain valid; unchanged Rust features and historical benchmarks were not rerun unnecessarily.

Created clean distribution D:/aior3/deliverables/TokenForge-Finals-38026b49d5b8 (151 files including manifest/checksum), copied only from the manifest inventory, with no generated runtime/secret directories. Full clean-copy integrity verification passed. Added source/manifest-bound final-delivery-acceptance-receipt.json and SHA256 plus FINAL_DELIVERY_ACCEPTANCE.md; preserved historical receipts, failed diagnostics and video. Presentation/PDF/speech are already complete; all ten slides rendered/inspected. Main merge/push follows the final commit. Timed human rehearsal, physical disconnected-network check and any new video remain manual/deferred.
