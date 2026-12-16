# PS-024 Official Requirements and Evidence Map

This document maps every requirement and expected outcome in `PS-024.pdf`
(pages 1–2) to the current `product/` implementation, exact verification
commands, retained receipts, source/image identities, and honest coverage limits.

## Evidence Classification Legend

1. **Current source inspection**: verified in current repository code/config.
2. **Component / integration test**: Rust/TS unit, contract, recovery,
   lifecycle, observer, or hardening harness (`product/scripts/check-*.mjs`).
3. **Native-browser / TLS acceptance (frozen bundle `9c8a6f3`)**: real Chrome
   `158.0.8127.108` against packaged Nginx TLS 1.3 + Rust services + Redis.
4. **F02 Node actor demonstration against packaged services**: isolated Node
   WebCrypto `owner`/`thief` processes over TLS 1.3 (`judge-demo.mjs`).
5. **F03 real SDK in isolated Node containers through controlled shared egress**:
   compiled `sdk.ts` in isolated Docker clients through fixed `CONNECT` proxy +
   TCP witness (`shared-egress.mjs`).
6. **Historical regional / legacy proof**: preserved under `src/` and `docs/`
   for IP/ARC baseline; not relabelled as Rust product v2 evidence.
7. **Unsupported, untested, or not applicable**: explicitly disclosed gap.

> **Note on ignored local evidence:** `product/evidence/` is `.gitignore`d, so
> specific local receipt folders (`judge-*`, `egress-*`, `benchmark-*`, etc.)
> may not exist in a fresh clone until regenerated using the commands below.
> Checksums verify file integrity, not third-party attestation.

## 1. Key Requirements Mapping (`PS-024.pdf`)

| PS-024 Key Requirement | Implementation | Evidence class & exact check / receipt | Source / build identity | Observed result & explicit limits |
| --- | --- | --- | --- | --- |
| **1. Implement 1 supported RFC 9578 issuance protocol** | RFC 9578 Type `0x0002` (RSA-2048, SHA-384, PSS salt 48; 259B request, 256B response, 354B token) via `@cloudflare/privacypass-ts` 0.9.0 and `blind-rsa-signatures` 0.19.0 (`rsa` 0.10.0) behind `TF-HOLDER-2.0.0` contracts. | **Component / integration**: `npm.cmd --prefix product/web run test:contracts` (`check-contracts.mjs`), `check-interop.mjs`, `check-parser.mjs` (`product/evidence/parser.json`, `parser-fuzz.json`). | `parser.json` source hash `987c839f497aa7a36f025962c4ab488b8c6eb7da508fa5456c161fd18d1efa29`; current `test:contracts` run on `7af2173` / F04. | **PASS**: 139 TS contract checks, 20,196 Rust/TS parser differential cases, 262 Wycheproof P-256 vectors, 36 browser/interop checks. Application holder binding (`TF-HOLDER-2.0.0`) is an application profile using standard Type 2 bytes. |
| **2. Use 1 controlled origin with isolated issuer and origin keys** | `issuer-secrets` (`issuer-key.der`), `holder-secrets` (`context.key`, `nonce.key`), and `tls` (`server.key`) are separate `0600` volumes. Protected origin (`resource.sock` in `example-app`) is mounted only by `app` and `managed`, never `tls`. | **Current source inspection + Native-browser / TLS + Component**: `compose.yaml`, `example-app/src/server.rs`, `check-deployment.mjs` (`deployment-check.json`), `check-native-deployment.mjs` (`native-deployment-check.json`), F04 `check-integration-sinks.mjs`. | Frozen bundle `9c8a6f35307d6b4b37d2d89bb27a1e86645372a4` (`release-build.json`); F04 sink check on current HEAD. | **PASS**: `tls` cannot mount secrets/origin; direct `/v2/private/resource` and `/v2/private/evidence` on public TLS return `403`. In managed mode, `issuer` and `gateway` share one `tokenforge-admin` process (`LIFECYCLE.md`). |
| **3. Implement issuer, client and verification gateway components** | Rust `tokenforge-issuer` (SQLite WAL/FULL), Rust `tokenforge-gateway` (RSA/ECDSA verification, Redis Lua, fixed origin GET), Rust `tokenforge-admin` supervisor, Rust `tokenforge-example-app`, and TS `createClient` (`web/src/sdk.ts`). | **Native-browser / TLS (frozen bundle) + Component**: `check-workspace.mjs`, `check-issuer.mjs`, `check-gateway.mjs`, `check-lifecycle.mjs` (`lifecycle.json`), `check-issuer-recovery.mjs` (`issuer-recovery.json`), `verify-release.mjs --require-rehearsals` (`tokenforge-9c8a6f35307d-729691/verification/acceptance.json`). | Frozen bundle `9c8a6f3` (`manifest_sha256` `a7d5f0a0...`); `lifecycle.json` `bc3303c9...`; `issuer-recovery.json` `0a7de27a...`. | **PASS**: 49 Rust workspace tests, 22 SIGKILL recovery + 5 terminal issuer cases (44 origin deliveries), 103 lifecycle assertions (including post-commit Redis ACK-loss proxy), and two 6-min Chrome rehearsals (34 assertions, 7/7 spends/deliveries each). F01 `3e17fde` updated `web/example/main.ts` logout UI after `9c8a6f3` (53 UI + 38 bridge checks; not yet re-frozen). |
| **4. Enforce single redemption using a replay cache** | Gateway derives `spend_id` from policy + token authenticator input (invariant across new nonces and P1363 S-values) and runs atomic Redis `claim.lua` (`SET NX PXAT window_end_ms + 30000`) with incarnation, lease, and high-water checks before forwarding. | **Native-browser / TLS + F02 Node actor + Component**: `native-deployment-check.json`, `judge-99234b0f25d2/report.json`, `judge-4af827eddd91/report.json`, `check-gateway.mjs` (20-attempt race). | `9c8a6f3` native check (`d8ccea4e...`); F02 `judge-99234b0f25d2` (`ba13e705...` on `3e17fde` dirty); F04 sink check. | **PASS**: Replay returns `403 ALREADY_SPENT` with `0` extra spends/origin deliveries; 20-attempt concurrent valid proof race yielded `1` accepted (`200`), `14` replays (`403 ALREADY_SPENT`), `5` busy (`503 BUSY`), and `+1` spend/delivery. Memory-only Redis retires generation on restart (no HA/failover). |
| **5. Reject reused, invalid and wrong-context tokens** | Gateway validates framing, policy, epoch/nonce expiry, `nonce.key` HMAC, `context.key` HMAC (`frame('context', [policyDigest(p), holderKeyHash(spki)])`), RSA-2048 signature, and P-256 ECDSA proof **before** Redis `SET NX`. | **F02 Node actor + Component + Hardening**: `judge-99234b0f25d2/report.json`, `check-hardening.mjs` (`hardening.json`), `check-gateway.mjs`, `check-parser.mjs` (`parser.json`). | `hardening.json` (`987c839f...`); F02 `judge-99234b0f25d2`. | **PASS**: Token-theft (`wrong-key`) and `holder-substitution` both returned `403 ACCESS_DENIED` with `0/0` spends/deliveries, leaving owner token valid (`200`, `1/1`); hardening rejected 64 malformed HTTP requests and 480 invalid proofs alongside 240/240 honest deliveries. Does not prevent XSS signing or copied valid-request races. |
| **6. Test the system through a shared-proxy scenario** | Quota keyed by `(service_id, admission_principal, quota_epoch_id)`, never client IP. Two isolated Docker clients traverse one fixed `CONNECT` proxy + TCP witness to Nginx TLS 1.3 with direct-TCP negative probes. | **F03 real SDK in Node containers + Historical regional**: `shared-egress.mjs` (`egress-747e2afd4ba5/report.json` post-fix, `egress-3eed17585ab3/report.json` initial; `egress-d8ab31fd6292` retained FAILED); `check-egress.mjs`. | F03 `7af2173` (`egress-747e2afd4ba5` source hash `fb166461...` against `9c8a6f3` images). | **PASS (Node SDK fixture)**: `client-1` exhausted 5 tokens (`5/5`), re-admission and fresh `client-1-alias` returned `403 ADMISSION_DENIED` (`5/5`), independent `client-2` delivered (`6/6`), 53 witness/proxy connections, direct bypass blocked, pause/resume verified. **Gap**: **Native Chromium shared-proxy / CORS traversal is untested** (deferred as optional `O1` in `f07.md`). |
| **7. Measure token issuance and redemption latency** | Direct UDS Rust workload + hostile load (`benchmark-40d6422d9c51`), matched verified TLS Rust vs. TS reference (`paired-250b325c0bee`), F05 native-Chromium + packaged Nginx/persistent-SQLite timing slice ([DEPLOYED_TIMING_RESULTS.md](DEPLOYED_TIMING_RESULTS.md)), and aggregate operator stage histograms (`observer-check.json`). | **Component / integration benchmark + F05 native browser**: `verify-benchmark.mjs product/evidence/benchmark-40d6422d9c51 --require-pass`, `verify-paired-benchmark.mjs product/evidence/paired-250b325c0bee --require-pass`, `verify-deployed-browser.mjs product/evidence/deployed-browser-3ccf1062910a/report.json --require-pass`. | Pre-F01 `c9a49e7b...` for load/paired; F05 `3ccf1062910a` (`6962e4b` dirty controller `1ec9ab87...` against frozen `9c8a6f3` images). | **PASS (local laptop scope)**: Rust UDS 10,000/10,000 deliveries (c=1 p50/p95 `12.64 / 17.03 ms`, c=8 `8.07 / 12.13 ms`); paired TLS 250/250 each (Rust fresh 5-token issuance HTTP p50/p95 `20.91 / 38.81 ms`, retry `6.93 / 12.73 ms`, c=1 access `24.00 / 36.85 ms`, c=8 `16.73 / 24.39 ms`); F05 Chrome `158.0.8127.108` over Nginx TLS 1.3 + persistent WSL `ext4` SQLite (`5/5` fresh 5-token UI+protocol acquisitions: first `642.30 ms`, median `476.70 ms`, range `328.00–642.30 ms`; `25/25` nested UI+protocol accesses: median `53.20 ms`, range `38.00–74.00 ms`). Not pooled across paths; does not claim physical-SSD fsync or language speedup. |
| **8. Identify metadata retained by the issuer, client and gateway** | Component inventory across `example-app`, SQLite ledger, browser tab wallet, gateway/Redis/telemetry, Nginx/F03 fixture, and container logs/artifacts. | **Current source inspection + F04 finite canary sink audit + Component**: [PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md), `check-integration-sinks.mjs` (`product/evidence/integration-sinks-865bc2c57b03/report.json`, verified by `verify-integration-sinks.mjs`; earlier `ad38aefed2ef` preserved), `check-observer.mjs` (`observer-check.json`). | `integration-sinks-865bc2c57b03` (`e7d2845f...` on `b6cae7d` dirty, `sdk_bundle_hash` `57d9568d...`, against `9c8a6f3` images). | **PASS (finite 24-marker canary & source review)**: Confirmed zero canary hits across live/shutdown `docker compose logs`, Nginx `nginx.conf` (`access_log off`), `metrics.sock` (`5/1/5/2`), Redis `6` keys + guard/spent values/TTLs, post-stop quiescent SQLite (`0700`/`0600`, `1` grant/`5` allocated), and `report.json`. Does not inspect heap RAM or certify all inputs; `tls` and `app` processes transiently observe decrypted forwarded bodies; SQLite retains blinded batches with **no automatic pruning**. |
| **9. Treat ARC as an optional separate extension** | Legacy IP baseline and ARC prototype remain isolated under `src/` (`docs/implementation/REGIONAL_FINAL_EVIDENCE.md`); `product/` implements holder-bound Type 2 only. | **Current source inspection + Historical regional**: `src/` unchanged on `krish/finals-holder-rust`; `product/README.md`, `SUPPORTED_SCOPE.md`. | `src/` baseline (`b0cb64b`); `product/` separate. | **PASS (scope boundary)**: ARC is preserved separately in `src/` and excluded from `product/` runtime images. |
| **10. No new crypto, sliding-window anonymous quotas, or IP-hiding claims** | Uses pinned RSA-2048 blind signatures + WebCrypto/p256 ECDSA + HMAC-SHA-256; fixed 15-min UTC quota epochs in SQLite; explicitly documents transport IP visibility. | **Current source inspection**: `PRIVACY_THREAT_MODEL.md`, `SUPPORTED_SCOPE.md`, `contracts/holder-v2.json`. | Current source (`product/`). | **PASS**: Zero custom cryptographic primitives; no anonymous sliding-window quota claim; IP visibility explicitly retained in threat model. |

## 2. Expected Outcomes & Deliverables Status

| Expected Outcome / Deliverable (`PS-024.pdf`) | Status | Primary evidence / document | Notes & gaps |
| --- | --- | --- | --- |
| End-to-end Privacy Pass token demo | **PASS** (frozen bundle) | `tokenforge-9c8a6f35307d-729691/verification/acceptance.json`, `FINAL_DEMO.md`, `RELEASE_ACCEPTANCE.md` | F01 `3e17fde` updated `web/example/main.ts` logout UI after `9c8a6f3` freeze; replacement freeze is F06 work. |
| Issuer and verification gateway integration | **PASS** | `check-issuer.mjs`, `check-gateway.mjs`, `check-lifecycle.mjs` (`lifecycle.json`), `check-issuer-recovery.mjs` (`issuer-recovery.json`) | Managed runtime cohosts issuer and gateway in one supervised process. |
| Client implementation | **PASS** | `product/web/src/sdk.ts`, `product/web/example/main.ts`, `check-browser-journey.mjs`, `INTEGRATION.md`, `check-integration-sinks.mjs` | Tab-local memory only; Chrome `158.0.8127.108` tested natively; Firefox/WebKit untested. |
| Replay-cache mechanism | **PASS** | `product/rust/gateway/src/replay.rs`, `claim.lua`, `judge-99234b0f25d2/report.json` | Memory-only Redis; process/Redis uncertainty retires generation. |
| Invalid, reused and wrong-context token tests | **PASS** | `judge-99234b0f25d2/report.json`, `judge-4af827eddd91/report.json`, `hardening.json`, `parser.json` | Covers wrong-key, key-substitution, replay, 20-way race, malformed HTTP, Wycheproof, and mutation fuzzing. |
| Shared-proxy test scenario | **PASS** (Node SDK) / **Gap** (native browser) | `product/evidence/egress-747e2afd4ba5/report.json`, `SHARED_EGRESS.md` | Real `sdk.ts` in isolated Docker clients through `CONNECT` proxy + TCP witness; native Chromium proxy traversal deferred (`O1` in `f07.md`). |
| Threat model and unlinkability analysis | **PASS** | [PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md) | Covers all 6 component rows, 9 threat boundaries, collusion/timing/cohosting/capacity limits. |
| Issuance/redemption latency measurements | **PASS** (local UDS, Node TLS & F05 browser) | `BENCHMARK_RESULTS.md`, `benchmark-40d6422d9c51`, `paired-250b325c0bee`, `DEPLOYED_TIMING_RESULTS.md`, `deployed-browser-3ccf1062910a` | F05 Chromium `158.0.8127.108` + Nginx TLS 1.3 + Docker `ledger` volume slice completed (`5/5` acquisitions, median `476.70 ms`; `25/25` nested accesses, median `53.20 ms`); UDS/Node-TLS/browser populations stay separate. |
| Metadata-retention analysis | **PASS** (within documented scope) | [PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md), `integration-sinks-865bc2c57b03/report.json`, `observer-check.json` | Finite 24-canary check + static review confirmed zero hits across logs, Nginx, Redis keys/values, metrics, and quiescent SQLite; transient edge visibility and no-pruning limit disclosed. |
| Repository collaboration, submission PDF, pseudocode demo (`PS-024.pdf` Deliverables) | **Technical Package Ready / Human Rehearsal Pending** | `product/presentation/finals/TokenForge-Finals-2026.pdf` (`.pptx`, `speech.md`, `TokenForge-Finals-Fallback.mp4`), [FINALS_PRESENTER_RUNBOOK.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINALS_PRESENTER_RUNBOOK.md) | Editable deck, vector PDF, architecture diagram, 5-min speech, runbook, and fallback MP4 produced in F06 (human rehearsal & `aiori-hackathon` repo transfer are procedural/manual actions). |

## 3. Regenerating Ignored Local Evidence

If running from a fresh clone without ignored `product/evidence/` directories:

```powershell
# Contract, parser, and unit/receipt suites
npm.cmd --prefix product/web run typecheck
npm.cmd --prefix product/web run test:contracts
npm.cmd --prefix product/web run test:logout
npm.cmd --prefix product/web run test:judge-report
npm.cmd --prefix product/web run test:egress
npm.cmd --prefix product/web run verify:integration-sinks
npm.cmd --prefix product/web run verify:deployed-browser
npm.cmd --prefix product/web run test:deployed-browser-collector
node product/scripts/check-workspace.mjs

# Live packaged fixture proofs (require Docker Linux + cached images + >=5-7 min epoch)
node product/scripts/judge-demo.mjs --race
node product/scripts/shared-egress.mjs
node product/scripts/check-integration-sinks.mjs
node product/scripts/verify-integration-sinks.mjs product/evidence/integration-sinks-865bc2c57b03/report.json
node product/scripts/verify-integration-sinks.mjs --self-test
node product/scripts/measure-deployed-browser.mjs
node product/scripts/verify-deployed-browser.mjs product/evidence/deployed-browser-3ccf1062910a/report.json --require-pass
node product/scripts/check-native-deployment.mjs
```
