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
| 5 | Rust issuer, signing coordinator and permissioned local HTTP service | Completed in this commit; verification below |
| 6 | Rust verification gateway | Pending |
| 7 | Browser SDK and working example journey | Pending |
| 8 | Issuer fault/recovery campaign | Pending |
| 9 | Activation, rotation, revocation and fencing | Pending |
| 10 | Security hardening and adversarial coverage | Pending |
| 11 | Aggregate metrics and operational evidence | Pending |
| 12 | Matched benchmarks | Pending |
| 13 | Deployment and offline release packaging | Pending |
| 14 | Final demo/presentation and rehearsal | Pending |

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
