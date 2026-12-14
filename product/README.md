# TokenForge holder product

This workspace is the standalone Rust implementation path for holder-bound
Privacy Pass Type 2. The existing implementation, IP baseline and ARC remain in
`src/` and use their existing deployment.

## Start here: current finals demo

Use the [live-demo and startup guide](docs/FINALS_LIVE_DEMO.md). Defaults are
five individual vouchers per principal per 60-second quota period, a 45-second
voucher exchange deadline and up-to-10-minute token validity. Get vouchers,
select a token count, then access the protected resource. The quota rolls over
automatically. Expired vouchers never refill it.

Primary mode uses separate issuer Redis (15 containers); SQLite remains an
explicit 14-container alternative. Both gateways share a different replay Redis.
The one-window controller uses SSE. Current details:
[individual vouchers](docs/INDIVIDUAL_VOUCHERS.md),
[recovery and timeline](docs/DEMO_CONTROLS.md),
[deck](presentation/finals/TokenForge-Finals-2026.pdf),
[speech](presentation/finals/speech.md), and
[offline delivery](docs/FINAL_DELIVERY.md).

The sections below retain the history of earlier freezes. Their old clock,
SQLite-only kit and batch-token references do not override the current guide.

## Current status

The separate-service finals topology follows the
[reviewed design](docs/TOPOLOGY_DESIGN.md) and
[feature-preservation checklist](docs/TOPOLOGY_PRESERVATION.md).
[T02 component separation](docs/SEPARATED_SERVICES.md) provides distinct issuer,
gateway, admission app and resource containers with a real SDK check.
[T03 fixed two-gateway authority](docs/TWO_GATEWAY_RUNTIME.md) adds coordinated
separate gateways, shared single redemption, issuer continuation and safe
retirement/rotation with scoped component evidence.
[T04 five-client shared proxy](docs/FIVE_CLIENT_TOPOLOGY.md) connects five isolated
SDK containers through one proxy and TLS ingress to both separate gateways, with
matching origin/replay counts and per-principal allowance checks. The
[T05 single-window control](docs/FIVE_CLIENT_CONTROL.md) operates those five
wallets with explicit Start/Stop, request counts and independent observations.
[T06 automated delivery acceptance](docs/TOPOLOGY_RELEASE_ACCEPTANCE.md) records
the imported five-image offline kit, 46 copied-kit UI checks, 11 native boundary
checks, 77 metadata checks, updated PPT/PDF and labelled checkpoint walkthrough.
Start with [FINALS_TOPOLOGY_RUNBOOK.md](docs/FINALS_TOPOLOGY_RUNBOOK.md) and the
[metadata inventory](docs/TOPOLOGY_PRIVACY.md). Human rehearsals and physical
disconnection remain pending. T07's [initial pilot](docs/T07_SQLITE_PILOT_RESULTS.md)
and [detailed attribution](docs/T07_SQLITE_ATTRIBUTION_RESULTS.md) passed.
The [storage decision](docs/T07_ISSUER_STORAGE_DECISION.md) retains SQLite for the
single active issuer and Redis for gateway replay protection. No issuer Redis
adapter or SQLite-versus-Redis performance comparison was implemented at that
baseline (`816b3d2`).

Update (`14 December 2026`, Steps 3–6 complete for the current checkout): The
**current repository checkout presenter** now selects **separate issuer Redis
(`Profile R`, `15` Compose roles)** as its primary demonstration mode using
locked offline `--release` binaries (`product/rust/target/step5-storage/release`),
while retaining explicit **SQLite WAL/FULL (`Profile S`, `14` roles)** via
`--issuer-storage sqlite`. Immutable historical T06 fixed-window offline kits
remain **SQLite-only (`14` roles)**; compact single-screen references remain
separate historical docs (`runtime_migration_implemented: false`, HA and
multi-issuer unimplemented).

See [ISSUER_STORAGE_FINAL_DECISION.md](docs/ISSUER_STORAGE_FINAL_DECISION.md)
(architectural rationale & tradeoffs with Step 5 performance gate
`target_met: false` preserved),
[FINALS_CURRENT_DEMO.md](docs/FINALS_CURRENT_DEMO.md) (current checkout
6-minute demo flow & Q&A),
[ISSUER_REDIS_FINAL_ACCEPTANCE.md](docs/ISSUER_REDIS_FINAL_ACCEPTANCE.md)
([Step 6 acceptance receipt](docs/step6-issuer-redis-acceptance-receipt.json),
`PASS` at `b908846`), [Step 4 correctness](docs/ISSUER_REDIS_CORRECTNESS_RESULTS.md),
[Step 5 benchmarks](docs/ISSUER_REDIS_BENCHMARK_RESULTS.md), and contract
[issuer-redis-store-1.json](contracts/issuer-redis-store-1.json).

From the prepared checkout, with Docker Linux running:

```powershell
# Prepare / verify release binaries once (zero runtime compilation on launch):
node product/scripts/build-issuer-redis-step5.mjs

# Primary 15-role Issuer Redis presenter (current checkout default):
node product/scripts/serve-five-clients.mjs

# Explicit 14-role SQLite WAL/FULL alternative (same-source release binaries):
node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
```

The trusted offline kit instead contains copied scripts, prebuilt binaries and
client code; it needs no compiler or npm install at runtime. Its local pointer is
`product/evidence/five-release-latest.json`. The image archive is kept outside
Git under `.runtime/releases/`; carry the complete kit to the venue.

## Historical component and compact-deployment records

Start with [supported scope and evidence boundaries](docs/SUPPORTED_SCOPE.md).
Component-stage records below describe their original modes and checks; managed
deployment and the accepted frozen bundle have separate evidence. Finals F01 corrects logout confirmation in source; it does not replace the accepted bundle
or relabel its browser receipts as tests of this change. Finals F02 adds the
local host-side [judge demonstration controller](docs/JUDGE_DEMO.md) to exercise
token-only theft resistance, owner redemption, immediate replay refusal, and
optional concurrency against the packaged services without modifying runtime
images or the browser SDK. Finals F03 adds the bounded
[shared-egress fixture and read-only preflight](docs/SHARED_EGRESS.md)
exercising the compiled TS SDK through one controlled CONNECT proxy and TCP
witness against the packaged services without modifying runtime images or the
accepted `9c8a6f3` release bundle. Finals F04 adds the verified
[privacy and threat model](docs/PRIVACY_THREAT_MODEL.md),
[PS-024 requirements-to-evidence map](docs/REQUIREMENTS_EVIDENCE.md), and
[single-host integration guide](docs/INTEGRATION.md) with finite canary sink
verification (`check-integration-sinks.mjs` and `verify-integration-sinks.mjs`).
Finals F05 adds a bounded native-Chromium HTTPS + Nginx + persistent named-volume
SQLite timing slice ([plan](docs/DEPLOYED_TIMING_PLAN.md) and
[results](docs/DEPLOYED_TIMING_RESULTS.md)) against the unchanged `9c8a6f3` images.
Finals F06 completes the presenter package under `product/presentation/finals/`
([presenter runbook](docs/FINALS_PRESENTER_RUNBOOK.md), editable PPTX/PDF deck,
architecture diagram, 5-minute speech, and offline fallback recording) and refreshes
the replacement offline runtime freeze while preserving `9c8a6f3` intact.

The issuer now implements durable admission/quota allocation, exact-batch Type 2
signing and complete-response persistence, with a permissioned local HTTP mode.
See [issuer commands, boundaries and checks](docs/ISSUER_SERVICE.md). It has no
TCP/TLS listener. Standalone component readiness remains unavailable.
The gateway now performs real holder verification, atomic Redis claims and
fixed-origin forwarding in its own permissioned local HTTP mode. See
[gateway commands, authority and checks](docs/GATEWAY_SERVICE.md). It requires
an independently staged component guard and also reports readiness unavailable.
The Rust example application now serves the browser SDK/frontend, authenticates
preassigned principals, privately registers grants and serves the protected
origin on a separate socket. See [the browser/app guide](docs/BROWSER_APPLICATION.md).
The admin now supplies a managed local runtime with explicit activation,
1.5-second leases, real worker fencing, durable retirement and fresh-key rotation
without quota refill. See [lifecycle commands and limits](docs/LIFECYCLE.md).
Managed issuer/gateway readiness follows activation and authority; standalone
component mode remains separate. The managed runtime hosts both logical roles
in one process; a supervisor crash retires their generation. Native browser
acceptance passed 31 native Chrome assertions after 37 packaged TLS/container
checks and real activation. The optimized local performance campaigns passed
10000/10000 load deliveries and 250/250 accesses per comparison lane. The final
offline freeze/rehearsal is recorded separately below. The Docker/TLS package and
offline commands are described in [DEPLOYMENT.md](docs/DEPLOYMENT.md).
Bare issuer/gateway/application startup refuses work:
provisioning and local service startup require explicit commands.
The separate `interop` feasibility tool uses pinned cryptographic dependencies;
it is not a deployed issuer or gateway.

The local [security hardening guide](docs/SECURITY_HARDENING.md) explains the
strict parser/crypto corpus checks, bounded slow-body handling, native private
admin boundary probes and hostile-workload evidence. Real Node TLS/CORS boundary
checks pass through the packaged proxy, and native browser acceptance now uses
real verified HTTPS without response fulfillment. See the actual scoped
[benchmark results](docs/BENCHMARK_RESULTS.md), rather than treating local
measurements as production guarantees.

The managed runtime also offers [private aggregate observations and an operator
dashboard snapshot](docs/OPERATOR_OBSERVABILITY.md). It exposes recent counters,
success/failure timing buckets and local authority/capacity without per-client
histories. Viewing/exporting observations does not renew leases or reset quota.

| Path | Responsibility |
| --- | --- |
| `rust/protocol` | Frozen holder-v2 encodings, validation and shared fixtures |
| `rust/transport` | Bounded raw-header rejection before HTTP normalization |
| `rust/issuer` | Restricted issuance and durable admission/result recovery |
| `rust/gateway` | Holder/token verification, atomic replay claims and forwarding |
| `rust/admin` | Private activation, fencing, rotation and recovery |
| `rust/operator` | Trusted Docker provisioning and explicit offline/online lifecycle commands |
| `rust/example-app` | Application sessions, admission adapter, static frontend and protected GET |
| `rust/interop` | Local feasibility checks; ephemeral keys, stdin/stdout, no authorization service |

The separate [holder-v2 contract](contracts/README.md) now defines message
schemas, generated Rust/TS types, canonical encodings, semantic binding checks
and independent golden fixtures. Contract validation does not implement
authentication or replay authorization. The separate
[issuer ledger](docs/ISSUER_LEDGER.md) supplies durable accounting, stable
registration acknowledgements and reservation without double allocation.
Private admission is available only through its separate permissioned socket.

The browser SDK/frontend is TypeScript with native WebCrypto and the pinned
Privacy Pass library. Rust serves prebuilt assets; there is no Node runtime
service. Node remains build/test tooling. The earlier routing-bridge integration
did not establish deployed TLS or whole-product lifecycle readiness;
the separate native deployment checker covers the real local HTTPS journey.

For the finals presenter flow, use [FINALS_PRESENTER_RUNBOOK.md](docs/FINALS_PRESENTER_RUNBOOK.md)
and the slide/script/fallback assets in `product/presentation/finals/` (built around
[the offline startup guide](docs/FINAL_DEMO.md)).
The release bundle carries three prebuilt images, Node built-in operator
scripts, public runbooks and credential-free historical evidence. Activation's
clock observation runs in the bundled Rust operator, so startup requires no
additional Node Docker image, npm installation or compiler. Private users,
keys, ledgers and browser trust are created locally, never exported as factory
state. Final rehearsal receipts keep their exact frozen source/image identity.

Implementation progress is recorded in [parts.md](parts.md), with decisions and
their reasons in [decision.md](decision.md).

The final local bundle is frozen at **9c8a6f3** and passed two automated
six-minute native-browser rehearsals, 34 assertions per run. Exact artifact,
receipt hashes, startup pointers and scope are in
[RELEASE_ACCEPTANCE.md](docs/RELEASE_ACCEPTANCE.md). Test services are stopped;
use the demo guide to prepare the actual presentation deployment. The bundle
and earlier evidence retain their original source identities.

[Issuer recovery evidence](docs/ISSUER_RECOVERY.md) covers actual process-kill
checkpoints, exact retry and terminal storage/time refusal. Its private fault
examples require a separate explicit build; they are not runtime services.

## Build and check on Windows with Docker Desktop

Run these commands from the repository root with Linux containers enabled:

```powershell
docker --context desktop-linux build --tag tokenforge-product-toolchain:rust-1.89.0 --file product/deploy/Dockerfile.toolchain product/deploy
node product/scripts/prepare-interop.mjs
npm.cmd --prefix product/web ci --ignore-scripts
node product/scripts/build-web.mjs
node product/scripts/check-workspace.mjs
node product/scripts/check-issuer.mjs
node product/scripts/check-gateway.mjs
node product/scripts/check-browser-journey.mjs
node product/scripts/check-ledger-persistence.mjs
```

The first build downloads the digest-pinned Rust base and its formatter/linter
components if they are not cached. `prepare-interop.mjs` fetches the locked Rust
dependencies into the named Docker volume `tokenforge-product-cargo`.
Later workspace checks run with no network and never pull images. The cache
volume is disposable build data, not runtime security state. Rust and Windows C++ build tools are not required on the
host. Generated outputs stay under the ignored `product/rust/target/` folder.
The workspace `Cargo.lock` is tracked.

The ledger persistence check uses a separate `tokenforge-ledger-checks` volume
containing only synthetic test data. The issuer check runs the actual binary
inside a network-disabled container and independently finalizes its signatures
using the pinned TypeScript client. Neither check exposes a public service.
The gateway check adds a dedicated memory-only Redis container and independent
origin counter; it publishes no ports and cleans up its synthetic volume.

The toolchain matches the existing ARC build baseline, Rust 1.89.0. The
[cryptographic feasibility gate](docs/CRYPTO_FEASIBILITY.md) records the selected
dependencies and interoperability results. This pin is not a claim of
latest-version status or deployment readiness.

## Cryptographic and browser feasibility

```powershell
npm.cmd --prefix product/web ci --ignore-scripts
npm.cmd --prefix product/web run typecheck
npm.cmd --prefix product/web run test:contracts
npm.cmd --prefix product/web run test:interop
```

Build the workspace first. The test runs the Rust feasibility executable in a
network-disabled, read-only container with an ephemeral key. The Node harness
uses the separately locked Cloudflare Type 2 client and serves a temporary
loopback browser bundle. It uses an installed Chrome/Edge executable on Windows;
set `TOKENFORGE_BROWSER_PATH` for another Chromium executable. No browser is
downloaded automatically. Node and Docker are test tooling only.

The browser check exercises blinding/finalization, Rust signing, token
verification and nonextractable P-256 keys with raw P1363 signatures. It does not
implement holder-v2 policy, public endpoints, quota, replay claims or TLS
deployment. Its loopback secure-context result is not a production HTTPS or
Firefox acceptance result. Pending library state stays in memory; reload
recovery is not claimed. Only aggregate checks and browser versions are printed,
never generated keys, requests, tokens or proofs.

Dependency auditing uses cargo-audit 0.23.0 installed in the development cache:

```powershell
docker --context desktop-linux run --rm --mount type=volume,source=tokenforge-product-cargo,target=/cargo --env CARGO_HOME=/cargo tokenforge-product-toolchain:rust-1.89.0 cargo install cargo-audit --version 0.23.0 --locked
node product/scripts/audit-rust.mjs
npm.cmd --prefix product/web audit
```

The first auditor installation compiles downloaded tooling. Later audits reuse
it. `audit-rust.mjs --offline` checks the last-fetched advisory database without
network; record that database's commit/date and refresh it before release. See
[the feasibility record](docs/CRYPTO_FEASIBILITY.md) for actual scope and results.

On native Linux with the pinned Rust toolchain installed, the corresponding checks are:

```text
cd product/rust
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked --offline -- -D warnings
cargo build --workspace --locked --offline
cargo test -p tokenforge-protocol -p tokenforge-issuer -p tokenforge-gateway --locked --offline
```

Keep runtime secrets, databases and evidence out of Git. Existing Type 2 token
bytes and legacy contracts stay unchanged; the holder product gets its own
versioned application contract. Native Chromium acceptance of the packaged TLS
deployment and the frozen rehearsals passed within their recorded scope, and the
F05 packaged native-browser / persistent-disk timing slice is recorded separately
in [DEPLOYED_TIMING_RESULTS.md](docs/DEPLOYED_TIMING_RESULTS.md).
Persistent wallet recovery remains outside the accepted release. See the
[current scope table](docs/SUPPORTED_SCOPE.md) and
[release acceptance](docs/RELEASE_ACCEPTANCE.md) for the exact distinction.

Local optimized protocol/primitive benchmarks use the private commands in
[BENCHMARKS.md](docs/BENCHMARKS.md). Their reports separate Unix-socket timings,
durable batch retries and crypto microbenchmarks; they do not claim deployed
TLS performance or a complete legacy-to-product language speedup.
