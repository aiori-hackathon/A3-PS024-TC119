# TokenForge Issuer Redis — Step 4 Correctness & Recovery Results (`RED-01`..`RED-16`)

**Status (`14 December 2026`, `TF-ISSUER-REDIS-STORE-1.1.0`):** Bounded finite Step 4 verification campaign **PASS (`16/16` matrix IDs)** on clean frozen commit `271e9d34d56f9ea07fb1c8f76130fbbc2f238f38` (`dirty: false`, `unchanged_at_finish: true`, `normal_binaries_unchanged: true`, elapsed `243534ms`).
**SQLite WAL/FULL (`14` containers) remains the default deployment** across normal demos and offline bundles; `runtime_migration_implemented` stays `false`. Step 5 matched `--release` benchmarks are now recorded separately in [ISSUER_REDIS_BENCHMARK_RESULTS.md](ISSUER_REDIS_BENCHMARK_RESULTS.md) (`PASS` on `39ff4cd`, `target_met: false`); Step 6 remains unstarted.

- **Test & campaign plan:** [ISSUER_REDIS_CORRECTNESS_PLAN.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/ISSUER_REDIS_CORRECTNESS_PLAN.md)
- **Public tracked receipt:** [step4-issuer-redis-correctness-receipt.json](step4-issuer-redis-correctness-receipt.json) · [step4-issuer-redis-correctness-receipt.sha256](step4-issuer-redis-correctness-receipt.sha256) (`f876ed4ebd6f06c031b1182e79dede47b17c71dc5be972dc8b0c6bcf374c1a66`)
- **Reused frozen Step 3 baseline:** [step3-issuer-redis-acceptance-receipt.json](step3-issuer-redis-acceptance-receipt.json) (`01408424d2460ef3cf0bb163596ad56177649065`, SHA-256 `ad604eb62a26a79712e89350fa2f72f20cf19e16d4929b0e202a14df3f3cfb1b`)
- **Follow-up verifier hardening (`14 December 2026`):** `verify-issuer-redis-step4.mjs` and `check-issuer-redis-verifier-step4.mjs` (`39` offline checks) were strengthened **after** `271e9d3` to enforce complete 47-subcase manifest/tuple/layer/duplicate/contradiction checks and on-disk Step 3 receipt SHA-256/commit/scenario verification. No Step 4 campaign rerun was executed or needed: the unchanged `271e9d3` receipt and checksum pass the hardened gate as-is. Keep the later verifier-hardening commit distinct from the frozen `271e9d3` measured campaign commit.
- **Contract & earlier steps:** [issuer-redis-store-1.json](../contracts/issuer-redis-store-1.json) · [ISSUER_REDIS_DESIGN.md](ISSUER_REDIS_DESIGN.md) · [ISSUER_REDIS_IMPLEMENTATION.md](ISSUER_REDIS_IMPLEMENTATION.md) · [ISSUER_REDIS_DEPLOYMENT.md](ISSUER_REDIS_DEPLOYMENT.md)

---

## 1. Provenance, Build Isolation & Environment

All Step 4 binaries were built offline (`--locked --offline`) from clean commit `271e9d34d56f9ea07fb1c8f76130fbbc2f238f38` by `node product/scripts/build-issuer-redis-step4.mjs`:

| Artifact / Field | Value |
| --- | --- |
| Clean frozen commit | `271e9d34d56f9ea07fb1c8f76130fbbc2f238f38` (`dirty: false`) |
| `rust_contracts_fixtures_sha256` | `ddb633bdbbd78de5543b1fe05adc45a2d8f1f241b2492b4aeb6a12c5314a2f98` |
| `runtime_scripts_web_control_sha256` | `682d086de4f387b24f818e0195562d99ad4c81afe8b6cd939f282c95c8cde7cf` |
| `product_source_sha256` | `231bcc5c43fdc94ddf156466ce8b867e24d69a26547d1ad74cda41a6899c93a2` |
| Runtime target dir (standard features) | `product/rust/target/step4-redis/debug` |
| Recovery harness dir (`fault-injection`) | `product/rust/target/step4-recovery/debug` (`step4-fault-worker`, `step4-redis-harness`, `tokenforge-gateway`) |
| Normal `product/rust/target/debug/` binaries | Unmodified (`normal_binaries_unchanged: true`) |
| Unmodified raw campaign evidence copy | `product/evidence/issuer-redis-step4-1a2734c3cae/report.json` |
| Owned Docker cleanup at exit | `all_removed: true` (`0` containers / `0` volumes / `0` networks across all `9` owned prefixes) |

Fault injection (`--features fault-injection`) exists only in isolated Step 2 / Step 4 dev test builds and examples (`step4-fault-worker`, `step4-redis-harness`); it is excluded from standard runtime images and `product/rust/target/step4-redis/debug`.

---

## 2. Full Matrix Results (`RED-01`..`RED-16`)

| ID | Status | Layers Exercised | Observed Verification Summary |
| --- | --- | --- | --- |
| `RED-01` | `PASS` | `private-http-process` | Dropped HTTP response on `/v2/private/register-grant` after reading 1 byte (`complete: false`, client read no status/`GrantAck`); Redis committed `grants_count: 1`, `allocated: 2`; exact retry returned identical `GrantAck` JSON; changed `operation_id` returned `409 ISSUANCE_CONFLICT`. |
| `RED-02` | `PASS` | `process-sigkill-http`, `process-http-terminal` | Real OS `SIGKILL` (`kill()` + `wait()`) across all 9 checkpoints (`before-redis-reservation-dispatch`, `after-redis-reservation-reply-unobserved`, `sign-started`, `sign-completed`, `batch-signed`, `before-redis-response-dispatch` repeated 3x, `response-committed`, `before-success-headers`, `mid-delivery` truncated at 64 bytes) for both batch `1` and batch `5` (`22` kill cases): post-kill `retry_sign_starts = batch` before `response-committed` and `0` after `response-committed`; exact bytes verified; `origin_arrivals == batch`. Plus `410 EXPIRED` and `410 GENERATION_RETIRED` during signing, pre-dispatch `before-redis-response-dispatch` `503 DEPENDENCY_UNCERTAIN` recovering to `200` on retry, and post-commit `response-committed` `503 DEPENDENCY_UNCERTAIN` latching `faulted: true` permanently. |
| `RED-03` | `PASS` | `issuer-http-process` | Actual validator/Lua classifications: malformed issue JSON (`400`), malformed register JSON (`400`), self-descriptor mismatched voucher (`400`), unknown `grant_id` (`403`), wrong voucher with matching self-descriptor against registered grant (`403`), conflicting `operation_id` (`409`); exact original retry still returned identical `200` body with `allocated: 1`, `grants_count: 1`. |
| `RED-04` | `PASS` | `step3-reused-receipt` | Reused unchanged Step 3 clean acceptance receipt (`0140842`): shared principal alias refill refused (`a_alias_refused: true`), independent B delivered `1` token, A delivered `5`, holder check `PASS` (`spends: 7`). |
| `RED-05` | `PASS` | `component-injected-clock`, `real-wall-clock-http-process` | Component test verified `30s` voucher expiry with `0` quota refund and SQLite/Redis rollover retry parity; live HTTP process test waited `8838ms` across real wall-clock 60s Epoch 1 -> Epoch 2 boundary, redeemed Epoch-1 token via gateway (`origin_arrivals += 1`), and opened an Epoch-2 grant (`200 OK`) for the same principal. |
| `RED-06` | `PASS` | `docker-15-container-sigkill` | Abrupt `docker kill --signal SIGKILL` of `issuer` in 15-container `FiveClientRuntime`: coordinator stayed `ACTIVE` with `issuer_available: false`, C failed acquisition, E redeemed existing token (`outage_redeemed_e: true`), restarted `issuer-retry` reattached cleanly (`issuer_available: true`), C acquired `5` tokens, A refill remained refused. |
| `RED-07` | `PASS` | `live-redis-component`, `http-process-fault`, `docker-separated-redis-containers`, `step3-reused-receipt` | Component EOF/structural read latches & anchor-fail in-memory latch (`14/14` suite); live HTTP `response-committed` fault latched `faulted: true` + restart exit `78`; separated container `faulted = 1` kept `a`/`b` active (`ab_redeemed_during_fault: true`), blocked premature retire on origin lock (`exit 78`), then retired via `redis-records-retired`; lost-Redis `local-anchor-sealed-history-lost` reused from `0140842`. |
| `RED-08` | `PASS` | `step3-reused-receipt`, `docker-15-container-coordinator` | Empty replacement `issuer-redis` isolation reused from Step 3 (`0140842`, `issuer_available_after_swap: false`, `b_refused: true`); live `write_seq` regression (`16` -> injected `1` under same `run_id`) detected by coordinator (`issuer_available: false`, D refused, A valid token still redeemed). |
| `RED-09` | `PASS` | `docker-separated-offline-cli` | Dual loss (`issuer` + `issuer-redis` replaced empty): `serve-separated-role` refused exit `78`; pre-horizon `stage-separated-successor-after-stop` refused exit `78`; SQLite cross-backend open refused exit `78`; `retire-faulted-separated-after-stop` sealed local anchor with `terminal_faulted: true`, `terminal_reason: "retired-history-lost"`; subsequent `serve-separated-role` refused exit `78`. Healthy retired generation `prepare-successor` + tampered `quota` refused exit `78` with `generations_count: 1` and `current_generation` preserved. (Rust component suite also asserts tampered `service_id`, `quota`, and `window_end_ms` refusal.) |
| `RED-10` | `PASS` | `live-redis-constant-state`, `live-redis-component-oom`, `real-noeviction-redis-oom-http` | Component suite verified injected `MAX_GRANTS=10000` (`Err(Capacity)`) & `MAX_GENERATIONS=256` (`Err(Capacity)`) without faulting existing grants, plus real `2 MiB` `noeviction` Redis OOM (`evicted_keys: 0`, post-free open `Err(Faulted)`). Live HTTP harness verified `grants_count=10000` -> `503 BUSY` (`faulted: false`) and real `2 MiB` `noeviction` Redis OOM -> `503 DEPENDENCY_UNCERTAIN` with `evicted_keys: 0`, intact `REGISTERED` grant, `anchor_terminal_faulted: true`, and restart exit `78` after `oom-free`. |
| `RED-11` | `PASS` | `managed-authority-process`, `process-after-retired` | Managed `Issuer::open_separated_with_backend` held active signing permit (`active_work_before_drain: 1`): `Authority::drain` waited `108ms` (`drained: true`) and mapped closed authority (`server.rs:237`) to `503 DEPENDENCY_UNCERTAIN` without releasing `200`; separate paused worker at `before-redis-response-dispatch` resumed after external `RETIRED`/`fenced=1` state and returned `410 GENERATION_RETIRED` leaving `op.state = RESERVED`, `has_response = false`. |
| `RED-12` | `PASS` | `docker-separated-redis-containers` | Under `--issuer-storage redis`, `gateway-pause` (specifically pausing gateway `b`; does not separately test killing gateway `a`), `redis-restart` (`fence_complete: false`), `coordinator-pause`, and `host-supervision-loss` each transitioned `authority` to `CLOSED`, gateways to `[503, 503]`, refused client reads, and delivered `0` origin requests. |
| `RED-13` | `PASS` | `live-redis-component` | Verified `Allocation.reserved` SQLite-vs-Redis exact parity across `register` (`0`), `reserve` (`count`), `complete` (`count`, `pending_op_tokens = 0`), cached retry (`count`), and clean reopen (`count`). |
| `RED-14` | `PASS` | `live-redis-component`, `process-sigkill-after-phase3` | Component test proved `pending_mutation` blocks open; live HTTP `BeforeRedisPhase3Commit` injection + deterministic `SIGKILL` at `BeforeAnchorWrite` left `pending_mutation_exists: true` while `anchor_terminal_faulted_before_retire: false`, refused restart (`exit 78`), and retired cleanly via `offline_retire_faulted` (`RedisAndAnchorRetired`). |
| `RED-15` | `PASS` | `live-redis-component` | All `6` accounting/dangling-index invariants refused with `Err(Storage)` and latched `Err(Faulted)` cleanly: deleted `alloc` with non-empty `alloc_grants`, dangling `idx:reg`, dangling `idx:op`, dangling `idx:vcomm`, `REGISTERED` grant with `RESERVED` op, and `COMPLETED` op with empty `response_json`. |
| `RED-16` | `PASS` | `live-redis-fault-injection` | Simulated `BeforeAnchorWrite` failure across all `3` anchor-updating transitions (`create`, `enable_separated`, `stage_successor`) refused cleanly and blocked subsequent `open_with_backend` from auto-repairing local anchor state. |

---

## 3. Scope Boundaries, Honest Distinctions & Limits

1. **Synthetic vs constant bounds (`RED-10`):** Triggering `MAX_GRANTS=10000` and `MAX_GENERATIONS=256` Lua guard checks used direct `HSET` counter injection on `meta` (after verifying live accounting consistency) instead of executing 10,000 RSA blind signatures. Live OOM used a real `2 MiB` `--maxmemory-policy noeviction` Redis container (`--oom-pad` + retained padding client connection); note that when Redis memory is exhausted, Redis itself rejects `HSET faulted 1` as `CMD_DENYOOM`, so `issuer-redis-anchor.json` (`terminal_faulted: true`) is what blocks restart even after freeing padding.
2. **Process fault harness isolation:** `step4-fault-worker` and `step4-redis-harness` compile with `--features fault-injection` solely into `product/rust/target/step4-recovery/debug/examples`. Production/demo containers use normal builds without `fault-injection`.
3. **Continuity polling window:** As declared in `issuer-redis-store-1.json`, `coordinator_issuer_store_check` polls at `~250ms` (`1500ms` lease); silent state loss/replacement occurring strictly between consecutive samples is bounded by that polling interval rather than cryptographic proof.
4. **`RED-12` gateway perturbation symmetry & `RED-09` CLI vs Rust horizon split:** In `RED-12`, `gateway-pause` pauses gateway `b` (`${prefix}-b`) and observes full cluster closure (`[503, 503]`, `CLOSED`, `0` origin arrivals); it is not separate symmetric execution of killing gateway `a` independently. In `RED-09`, the container CLI exercises dual loss, empty startup refusal, pre-horizon refusal, SQLite cross-backend refusal, `retired-history-lost` seal + post-seal refusal, and tampered `quota` refusal, whereas post-horizon `stage_successor` acceptance and tampered `service_id`/`window_end_ms` refusal run at the Rust component layer (`redis_store.rs`).
5. **Offline receipt verification limit:** `verify-issuer-redis-step4.mjs` enforces complete manifest presence (all `16` IDs, all `47` declared subcases), uniqueness, declared layer consistency, integer/boolean invariants, and on-disk cryptographic/commit/scenario consistency with the reused Step 3 acceptance receipt; it cannot independently attest runtime process behavior or reject a dishonest producer supplying consistent fabricated booleans.
6. **Standalone Redis only:** All Step 4 checks cover single-instance local Unix-socket volatile `issuer-redis` (`Profile R`); `Profile D` (persistent/replicated HA, `WAIT`, multi-issuer workers, signing-pool parallelism) remains unimplemented, and Step 5 `--release` matched S-vs-R benchmarks remain unstarted.

---

## 4. Pre-PASS Diagnostic Runs (Retained Honestly)

All `14` earlier failed/inconclusive Step 4 campaign attempts remain untouched in `product/evidence/issuer-redis-step4-*` and were resolved before the passing `271e9d3` run:

| Directory | Commit | State | Root Cause & Resolution |
| --- | --- | --- | --- |
| `issuer-redis-step4-1a27317903c` | `05a8acd` | `INCONCLUSIVE` | 4 new assertions in `redis_store.rs` misaligned with open-time reconciliation / `latch_local_failed_only` / `stage_initial` precondition (`10/14` passed); fixed in `68ee251` (`14/14` + `1/1` passed in `check-issuer-redis.mjs`). |
| `issuer-redis-step4-1a2732296cf`, `1a2732828f8` | `68ee251`, `aa49fd3` | `FAIL` (`0 !== 1`) | Harness bypassed stdout/stdin checkpoint loop for `private && target == "none"`, leaving `/v2/private/register-grant` blocked at `inject_flag()` (`BeforeRedisPhase3Commit`) holding `worker` permit (`503 BUSY`); fixed with background checkpoint responder + direct `Err(Storage)` on `b'P'` in `0f6916b`. |
| `issuer-redis-step4-1a2732d2cd8` | `0f6916b` | `FAIL` (`200 !== 503`) | `before-redis-response-dispatch` precedes `LUA_COMPLETE` and rolls back cleanly (recovering `200` on retry, matching SQLite `BeforeResponseCommit`); separated `pre-dispatch` recovery from `response-committed` permanent latch in `bd5dc79`. |
| `issuer-redis-step4-1a2732f6a85` | `bd5dc79` | `FAIL` (`400 !== 403`) | Mutating `voucher_b64url` without updating self-`descriptor.voucher_commitment` triggers stateless `400` in `protocol::decode`; separated self-commitment `400` vs Lua `reserve` `403` in `ccc606f`. |
| `issuer-redis-step4-1a27330fa4b` | `ccc606f` | `FAIL` (`400 !== 200`) | Rolling `RED-05` `NonceRequest` omitted `PrepareResponse.token_context`; propagated `token_context` in `59b6260`. |
| `issuer-redis-step4-1a27332ee4d` | `59b6260` | `FAIL` (`false !== true`) | Redis rejects `HSET faulted 1` as `CMD_DENYOOM` while OOM, while disk anchor latches `terminal_faulted = true`; aligned `RED-10` assertion + small-key padding retention in `34e481c` and `01ebe89`. |
| `issuer-redis-step4-1a27336ce26` | `34e481c` | `FAIL` (`false !== true`) | Confirmed `redis_meta_faulted_during_oom: false` vs `anchor_terminal_faulted: true`; updated `check-issuer-redis-step4.mjs` + deterministic `drain-status.json` wait in `01ebe89`. |
| `issuer-redis-step4-1a2733a49bb`, `1a2733db7b2`, `1a27340b911` | `01ebe89`, `83906ed`, `25a46e0` | `INCONCLUSIVE` / `FAIL` | `Authority::LEASE` is `1500ms` (not `120s`), `open_separated_with_backend` is required for `issuer.authority`, and `server.rs:237` maps closed authority to `503 DEPENDENCY_UNCERTAIN`; resolved across `83906ed`..`26cad8e`. |
| `issuer-redis-step4-1a2734298a6` | `26cad8e` | `INCONCLUSIVE` (`exit 125`) | `C2b` replacement `startIssuerRedis()` collided on stopped `${prefix}-issuer-redis` container name and expected `history-lost` before `retire-faulted`; fixed in `fb1286d`. |
| `issuer-redis-step4-1a27345b585` | `fb1286d` | `INCONCLUSIVE` | `C2c` `rt9Param` passed `provision-network` `appOrigin` with `provision-separated`; removed override in `9387678`. |
| `issuer-redis-step4-1a27348c75e` | `9387678` | `FAIL` (`'10' !== '9'`) | `open_version` inside refused `stage-separated-successor-after-stop` incremented `write_seq` cleanly via `clock_advance_if_needed`; checked `generations_count` + `current_generation` preservation in `271e9d3` (next run `1a2734c3cae` passed `16/16`). |

---

## 5. Reproduction Commands

```powershell
# Offline verifier manifest & negative regression suite (39 checks on synthetic test fixtures)
node product/scripts/check-issuer-redis-verifier-step4.mjs

# Build isolated clean-commit Step 4 artifacts (preserves target/debug/)
node product/scripts/build-issuer-redis-step4.mjs

# Run full bounded Step 4 campaign (Phase A + Phase B + Phase C)
$env:TF_WRITE_PUBLIC_STEP4_RECEIPT='1'
node product/scripts/check-issuer-redis-step4.mjs

# Verify tracked public receipt offline
node product/scripts/verify-issuer-redis-step4.mjs product/docs/step4-issuer-redis-correctness-receipt.json --require-pass
```
