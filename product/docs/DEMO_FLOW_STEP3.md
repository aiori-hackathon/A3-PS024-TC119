# TokenForge Step 3: Holder Protection & Two-Gateway Same-Token Race

This document covers **Step 3 of 6** (`14 December 2026`, `krish/finals-holder-rust`) of the TokenForge demo-flow upgrade on top of [DEMO_FLOW_DESIGN.md](DEMO_FLOW_DESIGN.md), [DEMO_FLOW_ACQUISITION.md](DEMO_FLOW_ACQUISITION.md), and [demo-flow-1.json](../contracts/demo-flow-1.json).

> **Scope status:** Steps 1–3 (`Get voucher -> Get tokens -> Access resource`, repeatable Client E holder protection, and deterministic two-gateway same-token race across `:8444` / `:8445`) are implemented. Steps 4–6 (service-failure/recovery controls, timeline filters/autoscroll, `410 GENERATION_RETIRED` recovery testing, final media, and offline packaging) remain pending.

---

## 1. Isolated Build & Launch Commands

Step 3 uses the exact same isolated `--release` build target (`product/rust/target/demo-flow/release`, stamped by `product/.runtime/demo-flow-build.json`) and leaves `product/rust/target/step5-storage/release`, `product/rust/target/debug`, and frozen `9c8a6f3` kits untouched.

1. **Build / verify isolated `--release` binaries:**
   ```powershell
   node product/scripts/build-demo-flow.mjs
   ```
2. **Start primary 15-role presenter (`Profile R`, separate `issuer-redis`, default):**
   ```powershell
   node product/scripts/serve-five-clients.mjs
   ```
   - Explicit 14-role SQLite alternative (`Profile S`):
     ```powershell
     node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
     ```
3. **Run Step 3 offline regressions & live R/S acceptance:**
   ```powershell
   node --experimental-transform-types product/scripts/check-demo-flow-step3-unit.mjs
   node product/scripts/check-demo-flow-step3.mjs
   node product/scripts/verify-demo-flow-step3.mjs product/docs/step3-demo-flow-receipt.json --require-pass
   ```

---

## 2. Holder Protection (`Run holder protection`, Client E)

1. Uses Client E's next valid FIFO token (explicitly running `1. Get voucher` and `2. Get tokens` with real timeline events when E's wallet is empty, subject to normal quota/expiry rules with zero hidden refill).
2. Takes settled independent observations (`origin_arrivals`, `origin_served`, `spends`) before the negative probe, after the probe, and after the owner request.
3. **Negative probe (`checkHolderProof`):** Requests a fresh nonce and submits a real `RedeemRequest` with the real token and real bound P-256 public key, signed with a **fresh unrelated nonextractable P-256 private key**. Verifies `403 ACCESS_DENIED` and zero increase in `spends` or `origin_arrivals`.
4. **Positive owner (`readResource`):** Redeems the **exact token that survived the failed probe**, signed with its matching bound holder private key and a fresh nonce. Verifies `spends +1`, `origin_arrivals +1`, `origin_served +1`, and `"TokenForge protected research brief"`.
5. **Failure vs. uncertainty:** An unexpected acceptance or probe spend marks `FAIL` (`INVARIANT_VIOLATION` / `HOLDER_CHECK_FAILED`); missing observation or transport ambiguity marks `INCONCLUSIVE` without retrying redemption.
6. **Scope boundary:** Protects stolen post-issuance token bytes; device/private-key compromise and pre-binding bearer voucher theft are outside this demonstration.

---

## 3. Two-Gateway Same-Token Race (`Race same token (GW A & B)`)

1. **Deterministic slot routing (demo infrastructure only):**
   - `https://gateway.localhost:8443` remains unchanged and load-balanced.
   - Internal TLS 1.3 slots in [nginx-separated.conf](../deploy/nginx-separated.conf) route `tls:8444 -> unix:/gateway-a/gateway.sock` (`X-TokenForge-Gateway: a`) and `tls:8445 -> unix:/gateway-b/gateway.sock` (`X-TokenForge-Gateway: b`) with identical TLS 1.3, `$approved_authority` (`Host: gateway.localhost:8443`), `$approved_origin`, `$anonymous_credentials`, `proxy_next_upstream off`, and `Connection: close`.
   - [egress-network.mjs](../scripts/egress-network.mjs) permits `CONNECT gateway.localhost:8444` and `:8445` only in `--direct-tls` proxy mode (internal `egress` network only; no host ports; witness mode remains `:8443`-only).
2. **Concurrent execution (`raceSameToken` in [sdk.ts](../web/src/sdk.ts)):**
   - Reserves and removes **one** valid FIFO token from the selected client's wallet before dispatch (never restored, even on transport uncertainty, and never retried).
   - Fetches **two distinct valid nonces** (one from Gateway A `:8444`, one from Gateway B `:8445`) for the same token and bound holder key, signs two distinct valid P-256 proofs, and dispatches both `RedeemRequest`s concurrently over independent proxy/TLS connections.
3. **Truthful outcome classification:**
   - `PASS` requires both `gateway: "a"` and `gateway: "b"` observed, one `200 RESOURCE_DELIVERED` with the exact `"TokenForge protected research brief"` body, one `403 ALREADY_SPENT`, and independent deltas `spends +1`, `origin_arrivals +1`, `origin_served +1`. (Because the Rust gateway verifies the token and holder P-256 signature before replay arbitration, an `ALREADY_SPENT` response supports reaching replay arbitration.)
   - Duplicate acceptance or `> 1` spend, arrival, or `origin_served` marks `FAIL` (`RACE_DUPLICATE_CLAIM`).
   - Invalid `2xx` status or wrong `200` body is marked `INVALID_RESPONSE` (`uncertain: true`), never `RESOURCE_DELIVERED`, and never restores or retries the reserved token.
   - `spends +1` with uncertain upstream delivery marks `CLAIM_ONCE_ORIGIN_UNCERTAIN`.
   - Missing gateway header or observation marks `INCONCLUSIVE`.

---

## 4. Source Map & Limitations

- **Routing & transport:** [nginx-separated.conf](../deploy/nginx-separated.conf), [egress-network.mjs](../scripts/egress-network.mjs), [egress-client.mjs](../scripts/egress-client.mjs)
- **SDK, controller & UI:** [sdk.ts](../web/src/sdk.ts), [five-client-controller.mjs](../scripts/five-client-controller.mjs), [index.html](../control/index.html), [control.css](../control/control.css), [control.js](../control/control.js)
- **Acceptance & verifier:** [check-demo-flow-step3.mjs](../scripts/check-demo-flow-step3.mjs), [verify-demo-flow-step3.mjs](../scripts/verify-demo-flow-step3.mjs), [check-demo-flow-step3-unit.mjs](../scripts/check-demo-flow-step3-unit.mjs)
- **Limitations & receipt scope:** `human_visual_approval: false` (manual review pending); `410 GENERATION_RETIRED` recovery testing and Step 4–6 controls remain unstarted. Historical `step3-demo-flow-receipt.json` (`tf-demo-flow-step3-1`) remains immutable with narrower SQLite holder/served-delta checks; [step3-demo-flow-followup-receipt.json](step3-demo-flow-followup-receipt.json) (`tf-demo-flow-step3-2`) enforces identical R/S holder `probe`/`owner`/`arrivals`/`served`/`spends` parity and race body verification.
