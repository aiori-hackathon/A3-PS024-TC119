# Finals implementation parts

All finals work uses `krish/finals-holder-rust`. Commits are authored by
`krishsonpal <krishsonpal21@gmail.com>`. The legacy implementation and `main`
are preserved. This is an implementation record, not a production-readiness
claim. Parts 1–4 below summarize already completed commits retrospectively.

| Part | Deliverable | Commit/status |
| --- | --- | --- |
| 1 | Isolated Rust workspace, toolchain and startup-refusing service scaffolds | `f89ee4c` |
| 2 | Real Rust/TS/browser cryptographic feasibility and dependency selection | `89218f5` |
| 3 | Frozen holder-v2 schemas, generated Rust/TS models, validation and golden fixtures | `521c036` |
| 4 | Durable admission/quota ledger, stable ACK, exact reservation and single-writer storage | `4139410` |
| 5 | Rust issuer, signing coordinator and permissioned local HTTP service | `8db03c7` |
| 6 | Rust verification gateway | Pending |
| 7 | Browser SDK and working example journey | Pending |
| 8 | Issuer fault/recovery campaign | Pending |
| 9 | Activation, rotation, revocation and fencing | Pending |
| 10 | Security hardening and adversarial coverage | Pending |
| 11 | Aggregate metrics and operational evidence | Pending |
| 12 | Matched benchmarks | Pending |
| 13 | Deployment and offline release packaging | Pending |
| 14 | Final demo/presentation and rehearsal | Pending |

## Part 1 — isolated workspace — `f89ee4c`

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

## Part 2 — cryptographic feasibility — `89218f5`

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

## Part 3 — frozen contracts — `521c036`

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

## Part 4 — durable ledger — `4139410`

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

## Part 5 — implementation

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

## Part 5 — verification, 7 December 2026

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
