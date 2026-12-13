# Finals topology preservation and acceptance checklist

Date: 12 December 2026. T01 baseline: `b6af98d` on `krish/finals-holder-rust`, plus two pre-existing uncommitted five-client fixture scripts. This is a design inventory, not new runtime evidence. See [the topology design](TOPOLOGY_DESIGN.md) for decisions.

The full historical record is [parts.md](../parts.md). The table below maps all 14 implementation parts and seven readiness entries to representative implementation/evidence entry points. A row is not runtime-accepted for the replacement until its affected checks pass against the new source/images. Unchanged primitive evidence remains historical evidence; it does not certify changed routing or lifecycle.

| Record | Implementation / invariant retained | Existing verification entry point | Required adaptation / acceptance |
| --- | --- | --- | --- |
| 01 workspace | [Rust workspace](../rust/Cargo.toml), isolated product and pinned builds | [workspace check](../scripts/check-workspace.mjs) | Role entry points/build inputs must remain explicit; legacy code unchanged |
| 02 crypto feasibility | [protocol crate](../rust/protocol/src/lib.rs), real approved RSA/P-256 and reference compatibility | [interop check](../scripts/check-interop.mjs) | Reuse unchanged crypto; no new signature/token suite |
| 03 contracts | [holder contract](../contracts/README.md), canonical bytes and fixtures | [contract check](../scripts/check-contracts.mjs) | Add separate private two-gateway lifecycle version/fixtures; public profile unchanged |
| 04 ledger | [ledger](../rust/issuer/src/ledger.rs), [storage](../rust/issuer/src/storage.rs), durable principal/window budget and prebound operations | [persistence check](../scripts/check-ledger-persistence.mjs) | Sole issuer ownership; no coordinator SQL connection, no restart/refill |
| 05 issuer | [issuer server](../rust/issuer/src/server.rs), reserve/sign/complete ordering and exact response | [issuer check](../scripts/check-issuer.mjs) | Separate issuer routes/mounts and restricted authority reattachment |
| 06 gateway | [gateway crate](../rust/gateway/src/lib.rs), proof-before-spend, token identity, fixed origin | [gateway check](../scripts/check-gateway.mjs) | Shared A/B namespace, cross-member prepare/nonce/redemption, one claim/dispatch |
| 07 SDK/app | [SDK](../web/src/sdk.ts), sessions/admission, independent wallets, CSRF and uncertainty | [browser journey](../scripts/check-browser-journey.mjs), [SDK clock](../scripts/check-sdk-clock.mjs) | Extract private origin from app; reuse SDK in actors; keep native-browser acceptance separately |
| 08 issuer recovery | [recovery boundaries](ISSUER_RECOVERY.md), durable result and retained envelope | [issuer recovery check](../scripts/check-issuer-recovery.mjs) | Prove separate issuer restart while original two gateways/coordinator/Redis remain continuous |
| 09 lifecycle | [admin](../rust/admin/src/lib.rs), [runtime authority](../rust/protocol/src/runtime.rs), [claim guard](../rust/gateway/src/claim.lua) | [lifecycle check](../scripts/check-lifecycle.mjs) | Replace shared-lock/single-owner assumptions; fixed two-member enrollment, bounded leases and truthful fencing |
| 10 hardening | Strict framing, canonical parsers, key checks, bounded work and corrected harness framing | [hardening](../scripts/check-hardening.mjs), [parser](../scripts/check-parser.mjs) | Reuse focused checks; cover newly introduced private control framing and role boundaries |
| 11 telemetry | [observer](../rust/admin/src/observer.rs), bounded aggregate metrics, counted outcomes | [observer check](../scripts/check-observer.mjs) | Distinguish A/B and unknown evidence without token/proof/identity labels |
| 12 benchmark | [benchmark results](BENCHMARK_RESULTS.md), scoped comparable populations and honest failures | [benchmark verifier](../scripts/verify-benchmark.mjs), [paired verifier](../scripts/verify-paired-benchmark.mjs) | Preserve old receipts; do not reuse timing as measured new-topology performance; T07 adds scoped marginal cost |
| 13 deployment | [Compose](../deploy/compose.yaml), non-root/TLS/private routes | [deployment check](../scripts/check-deployment.mjs), [native check](../scripts/check-native-deployment.mjs) | New role-specific mounts/routes and images; separate resource; clean startup/shutdown |
| 14 release | [release acceptance](RELEASE_ACCEPTANCE.md), offline image/source manifest | [release verifier](../scripts/verify-release.mjs) | Preserve accepted compact bundles; package and verify a separately identified replacement |
| F01 logout | [logout check](../scripts/check-logout-ui.mjs), acknowledgement before confirmed sign-out | Same focused UI check | Actor-mode labels must not contradict native-browser behavior; no quota reset |
| F02 holder demo | [judge demo](JUDGE_DEMO.md), copied token alone refused, owner remains usable, reuse denied | [judge report check](../scripts/check-judge-report.mjs) | Existing approved local scenarios must use actual new service authority and independent origin counts |
| F03 shared egress | [shared-egress guide](SHARED_EGRESS.md), actual common proxy and no bypass | [egress check](../scripts/check-egress.mjs) | Five separate actors/networks; actual common egress observation, both gateway paths, no cohost substitution |
| F04 privacy/integration | [threat model](PRIVACY_THREAT_MODEL.md), [integration](INTEGRATION.md), [PS mapping](REQUIREMENTS_EVIDENCE.md) | [sink verifier](../scripts/verify-integration-sinks.mjs) | Review every new pipe/socket/log/mount; label TLS termination and trusted controller; no secrets in UI/receipts |
| F05 deployed timing | [timing results](DEPLOYED_TIMING_RESULTS.md), failed offers retained, null unknowns and source provenance | [timing verifier](../scripts/verify-deployed-browser.mjs) | New actor/controller timings distinct from native-browser timings; writer FULL provenance is not fresh-reader PRAGMA |
| F06 delivery | [presenter runbook](FINALS_PRESENTER_RUNBOOK.md), slides/video/offline | Human rehearsal and source-bound package acceptance | Replace architecture/slides/runbook/video only after real topology works; physical disconnected check remains human |
| F07 optional work already completed | Native shared-proxy mode and read-only capacity observations | [native check](../scripts/check-native-deployment.mjs) and prepared-checkout preflight | Preserve read-only observations; adapt counts to current generation; do not claim previously untested rotation capacity |

## Acceptance identifiers for the replacement

These are planned checks, not current PASS claims or executable command names.

| ID | Property required before replacement acceptance | Part |
| --- | --- | --- |
| SVC-01 | Issuer, A/B gateways, admission and resource are actual separate processes/containers with the approved mounts | T02/T03 |
| AUTH-01 | Fixed coordinator/A/B identities; duplicate coordinator/member startup refused; no same-generation gateway replacement | T03 |
| AUTH-02 | Delayed/duplicate renewal cannot reset original expiry or reopen a closed member/global authority | T03 |
| AUTH-03 | All claim checks reconcile generation/policy/incarnation, coordinator boot identity/lease and both member leases atomically | T03 |
| SPEND-01 | Legitimate request through each gateway; shared-token duplicate handling gives at most one claim/dispatch; cross-gateway nonce works | T03 |
| PROOF-01 | Invalid proof produces no spend or origin arrival; existing valid owner's flow remains usable | T03/T06 |
| LIFE-01 | Required gateway/coordinator/Redis loss closes acceptance; paused old member cannot later reopen it | T03 |
| LIFE-02 | Fence completion waits for both gateway boots and in-flight work; timeout/unavailable observation is not completion | T03 |
| LIFE-03 | Rotation retires old contexts and retains same-window principal allocations | T03/T06 |
| ISSUE-01 | Issuer-only restart permits exact retained-envelope recovery only while original coordinator/A/B/Redis authority remains continuous | T03/T06 |
| ISSUE-02 | Changed request/identity/key or uncertain history refuses recovery; no new allowance from restart | T03/T06 |
| PATH-01 | Five distinct actors traverse one proxy; common egress independently observed; working positive control | T04 |
| PATH-02 | Direct backend/resource/Redis routes unavailable; proxy unavailable means no bypass | T04 |
| QUOTA-01 | A exhausts its allowance while B-E retain theirs; aliases/new keys/rotation do not refill a principal | T04/T05 |
| UI-01 | Single page controls real actors; refresh preserves actor state; actor loss has honest wallet/quota consequences | T05 |
| UI-02 | Policy changes cannot mutate live allowance; actual window expiry is distinct from server shutdown | T05 |
| UI-03 | Authorized bounded actions only, local controls, truthful timeout/stale/unknown states | T05 |
| PRIV-01 | New metadata/sink inventory agrees with mounts/code; no private credentials in exported UI/logs/evidence | T06 |
| PKG-01 | Clean-source offline release contains every required image/tool; old accepted bundle is retained | T06 |
| HUMAN-01 | Krish times full presentation, verifies physical offline laptop operation and reconciles slides to actual topology | T06 |
| PERF-01 | Scoped marginal recovery-cost comparison with identical accounting, reported failures and explicit decision | T07 |

## Baseline findings and handling

- `admin/src/lib.rs` currently builds shared in-process `Authority::with_owner(ledger.ownership_lease())`; that ownership proof cannot fence independent gateway containers.
- `gateway/src/replay.rs` and `claim.lua` currently permit one guard owner. Do not merely run two managed commands against the same guard.
- `deploy/compose.yaml` currently combines issuer/gateway under `managed` and admission/resource under `app`; role names do not establish isolation.
- `runtime.rs` currently creates local deadlines on activation/renewal. A new interprocess renewal contract needs original-expiry enforcement; do not serialize Rust `Instant` or reset TTL on delayed delivery.
- The standalone issuer recovery fixture supports the retained behavior, but current managed opening rejects active-state resume. New issuer-only reattachment requires current coordinator and original member continuity, not merely an intact SQLite file.
- Gateway renewal must not depend on issuer health; issuer outage closes issuance, not necessarily already-active redemption.
- The pre-existing modified `shared-egress.mjs` and `egress-report.mjs` do not establish separate backend roles. Leave them unaccepted and unstaged in T01; review/adapt them in later parts.

## T04 acceptance update - 13 December 2026

[Five-client transport acceptance](FIVE_CLIENT_TOPOLOGY.md) now covers PATH-01
and the client-route portion of PATH-02 with real isolated containers and TLS.
Backend roles have no client-facing network routes or published ports. QUOTA-01
is observed for A exhaustion, A alias refusal and continued B-E access; T03
provides same-window rotation/no-refill evidence. Persistent manual control,
native-browser acceptance, the full new sink inventory and offline packaging
remain T05/T06. This does not replace the earlier accepted compact release.

The two earlier unaccepted cohosted script edits were archived outside Git;
`shared-egress.mjs` and `egress-report.mjs` retain their published behavior.

## T05 acceptance update - 13 December 2026

[Single-window control](FIVE_CLIENT_CONTROL.md) now implements UI-01 through
UI-03 for the supervised five-actor lab: explicit Start/Stop, selected-client
actions, warm actors across refresh, immutable policy, honest unknown/stale
observations and terminal Stop. Browser clicks exercise actual Node SDK actors;
native browser SDK networking remains a separately scoped acceptance surface.
Actor loss is reported rather than replaced with a new wallet. This panel
creates a disposable synthetic service once; it is not a live-service quota
reset or a substitute for T03's retained-ledger restart/rotation commands.
The full new sink inventory, approved holder demonstration integration, offline
release and media reconciliation remain T06. T07 remains the cost decision.

## T06 automated acceptance update - 13 December 2026

[Current delivery evidence](TOPOLOGY_RELEASE_ACCEPTANCE.md) covers the clean
runtime freeze, five prebuilt images, actual copied-kit journey, native TLS/auth/
CORS boundary checks, finite new sink inventory, recorded component results and
source-bound media. The new operator uses controller/ingress observations and
independent origin/Redis counts; these are not relabelled native gateway metrics.
The legacy cohosted observer format and its historical timing receipts retain
their own mode/scope. Current A/B routing counts are in the verified kit receipt.

The full component campaign passed 9 cases/112 checks. The final isolated-kit
run passed 46 UI checks plus 11 native and 77 inventory checks, with 10/10/10
origin arrivals/handling/spends and completed fence/cleanup. The test-worker
disconnect checks passed 12 assertions. Failed/inconclusive comparison attempts
are retained. The fallback is explicitly edited actual checkpoints, not
continuous real-time footage or a latency measurement.

PRIV-01 and PKG-01 have the scoped automated records linked above. HUMAN-01
remains pending until Krish completes timed human rehearsals and the physical
network-disconnected laptop check. PERF-01 is T07 and remains pending. No
durability or lease rule was relaxed to obtain these results.

## T07 storage decision update - 13 December 2026

[Storage closeout](T07_ISSUER_STORAGE_DECISION.md) retains the single-active
SQLite issuer and shared gateway replay Redis after the accepted finite pilot
and stage attribution. No runtime guarantee or topology changed. PERF-01 has
scoped measurements and an explicit decision; its matched marginal recovery-cost
comparison remains unperformed/deferred with the unselected Redis candidate.
Do not claim that comparison passed. HUMAN-01 and final media/offline refresh
remain separate; refresh still waits for Krish's finalization instruction.

## Deferred features and unchanged limits

No new cryptography, overlapping rotation, transparent Redis failover, gateway rolling replacement, persistent wallet, remote dashboard, sliding-window anonymous quota, unique-human enrollment or exactly-once resource delivery. ARC and IP reference implementations remain unchanged. Recovery is not removed for an assumed speed benefit. T07 may recommend a later behavior change only with explicit consequences and renewed affected acceptance.
