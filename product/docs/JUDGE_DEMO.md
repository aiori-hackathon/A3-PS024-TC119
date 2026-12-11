# TokenForge F02: authorized local judge demonstration

This local controller runs an isolated synthetic demonstration against the
packaged Rust services over verified TLS 1.3, showing holder-bound token
protection and single redemption with independent Redis and protected-origin
reconciliation.

It is separate host tooling under `product/scripts/`. Runtime container images
and the shipped browser SDK contain no demonstration harness or debug globals.

## What it demonstrates and claim boundaries

1. `issuance`: an admitted synthetic `owner` process generates five fresh,
   nonextractable P-256 holder keys, obtains five blind-signed Type 2 tokens,
   and records `0` spends and `0` origin deliveries.
2. `token-theft`: a separate `thief` child process receives only copied token
   bytes and public context (never the owner's private key, access code, session
   cookie, or voucher) and submits a proof signed with an attacker key against
   the owner's bound public key -> `403 ACCESS_DENIED`, `0` spends, `0` origin
   deliveries.
3. `holder-substitution`: the `thief` submits the copied token with a freshly
   generated public/private key pair -> `403 ACCESS_DENIED`, `0` spends, `0`
   origin deliveries.
4. `owner-redemption`: the `owner` redeems the original token -> `200`, protected
   resource delivered, Redis spends `+1`, protected-origin deliveries `+1`.
5. `request-replay`: the controller replays the accepted `RedeemRequest` in
   memory immediately within nonce validity -> `403 ALREADY_SPENT`, `0` new
   spends, `0` new origin deliveries.
6. Optional `--race` (`copied-proof-race`): sends 20 concurrent copies of one
   valid request on a second owner token -> exactly `1` accepted (`200`),
   remaining attempts split between `403 ALREADY_SPENT` and `503 BUSY`,
   Redis spends `+1`, origin deliveries `+1`.

Limits of this claim:

- Exercises isolated Node/WebCrypto actors over real TLS 1.3; it is not
  native-browser SDK acceptance (see [FINAL_DEMO.md](FINAL_DEMO.md) and
  [DEPLOYMENT.md](DEPLOYMENT.md) for Chromium checks).
- Demonstrates token-only copying resistance and single redemption. It does not
  prevent malicious same-origin signing, compromised browsers, stolen
  application sessions, or guarantee the rightful owner wins a race over an
  already-signed valid request.
- Uses packaged images from the `9c8a6f3` release build (`release-build.json`);
  controller source identity is recorded separately and F02 does not replace the
  frozen bundle.
- Receipt SHA-256 checksums verify file integrity, not independent execution
  attestation.

## Prerequisites

- Docker Desktop Linux engine running (`--context desktop-linux` on Windows).
- Cached release images matching `product/.runtime/release-build.json`:
  `tokenforge-product:finals`, `tokenforge-product-tls:finals`, and
  `tokenforge-product-redis:finals`.
- Cached observer image `node:24.22.1-bookworm-slim` (never pulled at runtime).
- Node 24 (`>=24 <25`) and installed locked web dependencies:
  `npm.cmd --prefix product/web ci --ignore-scripts`.
- Loopback port `127.0.0.1:8443` free (the controller refuses if occupied).
- No active lock at `product/.runtime/judge-controller.lock`.
- At least 5 minutes (`300000` ms) remaining in the current fixed 15-minute
  UTC quota epoch (activation runs a 60-second clock observation first).
- Interactive mode (`--interactive`) requires an interactive terminal (TTY).

## Commands

Run from the repository root:

```powershell
# Focused receipt invariant, redaction, and policy-comparison regression checks
node product/scripts/check-judge-report.mjs
npm.cmd --prefix product/web run test:judge-report

# Automated 5-step demonstration (creates and cleans up an isolated fixture)
node product/scripts/judge-demo.mjs

# Automated 6-step demonstration including the 20-request concurrency race
node product/scripts/judge-demo.mjs --race

# Interactive presenter mode (add --race optionally; requires a terminal TTY)
node product/scripts/judge-demo.mjs --interactive

# Verify a completed PASS receipt's schema, invariants, and SHA-256 checksum
node product/scripts/judge-report.mjs product/evidence/judge-RUN_ID/report.json
```

In `--interactive` mode, the CLI pauses before issuance, before the thief
attempts, and before `owner-redemption` + `request-replay` (which run together
with no pause between them so replay cannot fail by nonce expiry). At the final
prompt, the four fixture containers remain running until you press Enter to
fence and remove the fixture.

## Displayed evidence and redaction

Each run writes only allowlisted, credential-free evidence under
`product/evidence/judge-<12-hex>/`:

- `report.json`: schema `tf-judge-demo-1` with run/controller/image/generation
  identities, phase outcomes, before/after independent Redis spend and private
  origin counters, authority hash (container identities + Redis `run_id`), and
  cleanup confirmation.
- `report.sha256`: SHA-256 checksum of `report.json`.
- `index.html`: read-only local evidence page with strict CSP
  (`default-src 'none'`, hashed inline style, no scripts or external fetches).
  Refreshes every 2 seconds while `RUNNING`, displays `Unavailable` for missing
  observer snapshots, and stops refreshing once finished (`Recorded` / `Completed`
  / `Stopped receipt`).

No raw token bytes, private keys, JWK exports, session cookies, access codes,
voucher values, nonces, or signed proof bodies are written to `report.json`,
`index.html`, stdout, or stderr.

## Isolation, stop, and cleanup

- Always creates a new `tokenforge-check-<12-hex>` Compose project and
  synthetic accounts, ignoring any inherited `TOKENFORGE_DEPLOY_PROJECT`.
- Normal completion, Enter at the final interactive gate, or `Ctrl+C` attempts
  acknowledged fencing (`deploy.mjs stop`), tears down containers (`compose down`),
  verifies `com.docker.compose.project` labels before removing only this run's
  14 named Docker volumes, saves the final receipt, and removes
  `product/.runtime/judge-controller.lock`.
- Uncertain cleanup, missing independent observations, or container/Redis
  restarts prevent `PASS` and record `INCONCLUSIVE` or `FAILED`.

## Troubleshooting

- `port-8443-occupied`: stop any running demo or process bound to
  `127.0.0.1:8443` before retrying. The controller never stops another demo.
- `insufficient-quota-window`: less than 5 minutes remain in the current real
  15-minute UTC epoch. Wait for the next epoch; the controller never alters clocks
  or refills quotas.
- `controller-lock-held`: another controller may be running, or a prior process
  exited abnormally. Inspect the PID and run ID in
  `product/.runtime/judge-controller.lock` and check process/container liveness
  before manually removing a stale lock or leftover `tokenforge-check-*`
  volumes.
- `missing-prereq-image` or image identity mismatch: ensure
  `node:24.22.1-bookworm-slim` and the three `tokenforge-product*` release images
  matching `product/.runtime/release-build.json` are present locally.
- Clock preflight refusal during activation: the 60-second VM clock observation
  detected a backwards wall-clock step and refused activation safely.
- Exit code `78` with `--interactive`: stdin is not a TTY; run in a real
  terminal or omit `--interactive`.
