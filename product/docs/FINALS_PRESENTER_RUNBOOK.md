> Historical compact-deployment reference. For the separate five-client finals topology use [FINALS_TOPOLOGY_RUNBOOK.md](FINALS_TOPOLOGY_RUNBOOK.md) and [TOPOLOGY_PRIVACY.md](TOPOLOGY_PRIVACY.md). Original receipts below retain their original source/scope.

# TokenForge Finals Presenter Runbook (F06)

This runbook defines the exact practical presentation sequence, offline setup,
pre-timer checks, safe live demonstration clicks, complementary recorded
evidence switching, and fallback procedures for the PS-024 finals presentation.

- **Time budget**: Target **~5 minutes** inside an assumed **6-minute total
  slot** (leaving ~1 minute for judge questions or recovery). **Confirm the
  official organizer slot duration before delivery.**
- **Why one live fixture + labelled recordings**: The ordinary deployment
  (`tokenforge-product`), F02 theft harness (`judge-demo.mjs`), and F03
  shared-egress fixture (`shared-egress.mjs`) each bind `127.0.0.1:8443` and run
  60-second clock observations on startup. Running only the native Chromium app
  live (pre-started before the timer) avoids stage port conflicts, 60-second
  restarts, or fragile DevTools request copying, while showing F02 and F03 from
  verified static receipts and our labelled MP4 recording.

## 1. Prerequisites & What Lives Where

Verify all prerequisites **before** traveling to the venue:

1. **Three-image offline runtime bundle (`product/.runtime/releases/<bundle>/`)**:
   - Contains `images.tar` (`tokenforge-product:finals`,
     `tokenforge-product-tls:finals`, `tokenforge-product-redis:finals`),
     `manifest.json`, `deploy.mjs`, `check-benchmark-clock.mjs`, Compose/Nginx
     configs, `product/docs/*.md`, and integrity `release-files.json`.
   - Runtime startup from this bundle needs **only** Docker Desktop Linux
     engine (`--context desktop-linux` on Windows), Node `>=24 <25`, and Chrome
     or Edge installed on the host laptop.
   - Preserve the earlier `tokenforge-9c8a6f35307d-729691` fallback bundle
     untouched alongside the replacement bundle.
2. **Prepared-laptop judge/evidence tools (full repository only)**:
   - F02 (`judge-demo.mjs`), F03 (`shared-egress.mjs`), F04
     (`check-integration-sinks.mjs`), and F05 (`measure-deployed-browser.mjs`)
     additionally require the cached `node:24.22.1-bookworm-slim` Docker image
     and installed `product/web/node_modules` (`@cloudflare/privacypass-ts`,
     `esbuild`, `playwright-core`). They are **not** inside the 3-image runtime
     bundle; use the preinstalled laptop checkout or static recorded evidence.
3. **Offline presentation & recorded evidence kit (`product/presentation/finals/`)**:
   - Editable deck `TokenForge-Finals-2026.pptx` & exported vector PDF
     `TokenForge-Finals-2026.pdf`
   - Architecture diagram `architecture-trust-boundary.png`
   - Spoken script `speech.md`
   - Offline playable fallback clip `TokenForge-Finals-Fallback.mp4`
   - Pre-generated static verified receipt pages (`product/evidence/judge-*/index.html`,
     `product/evidence/egress-*/index.html`, `product/evidence/deployed-browser-*/index.html`)

## 2. Pre-Timer Checklist (Complete Off-Screen Before Stage Timer)

Choose one startup location and use it for the rest of the session. The port
and time checks below apply to both paths.

1. **Check lock, port `8443`, and real quota window**:
   ```powershell
   Test-Path product\.runtime\judge-controller.lock   # Must be False
   netstat -ano | Select-String ':8443 '             # Must be empty
   node -e "console.log({epoch_remaining_min: ((900000 - Date.now() % 900000) / 60000).toFixed(2)})"
   ```
   Ensure **at least 8 minutes** remain in the fixed 15-minute UTC epoch before
   starting the live slot (wait for the boundary if less; never change OS clocks
   or delete volumes to reset quota).

2. **Start from the prepared repository checkout or the exported bundle.**

   **Prepared repository checkout.** Run these commands from the repository
   root. If the release images need to be loaded, import the chosen bundle
   before starting. Skip `init` if the deployment already exists.

   ```powershell
   # If needed, load the replacement release images:
   # node product/scripts/deploy.mjs import product/.runtime/releases/tokenforge-15eb67db17d3-ea226a

   # Provision ONCE per deployment; skip init if already provisioned:
   node product/scripts/deploy.mjs init
   node product/scripts/deploy.mjs start
   node product/scripts/deploy.mjs activate
   node product/scripts/deploy.mjs status
   node product/scripts/preflight.mjs
   ```
   Confirm `activate` (runs 60-second clock check) succeeds, `status` reports
   `ACTIVE`, and `preflight.mjs` reports `CHECKS_PASS_WITH_LIMITS`.

   **Standalone exported bundle.** Open PowerShell in the bundle folder that
   contains `images.tar` and `manifest.json`. Import once for this folder and
   Docker image store. Skip `init` if the deployment already exists.

   ```powershell
   node product/scripts/deploy.mjs import .
   node product/scripts/deploy.mjs init
   node product/scripts/deploy.mjs start
   node product/scripts/deploy.mjs activate
   node product/scripts/deploy.mjs status
   ```

   Confirm activation succeeds and status reports `ACTIVE`. The full preflight
   script is available in the prepared checkout only. For the standalone bundle,
   confirm the app loads over trusted HTTPS in step 4 and check its displayed
   time remaining. Keep the presentation files and recorded evidence open from
   their separate local folders.

   For either path, recheck that the app shows at least eight minutes remaining
   **after** activation and before the stage timer starts. If a previous
   rehearsal retired the generation, follow the stopped-deployment rotation
   steps in [FINAL_DEMO.md](FINAL_DEMO.md) and use a fresh quota window for the
   next full rehearsal.

3. **Keep access codes private (never project this terminal)**:
   ```powershell
   node product/scripts/deploy.mjs codes
   ```
   Copy `client-1` and `client-2` codes to a private off-screen text note, then
   clear the terminal screen (`cls`).

4. **Configure dedicated demo browser profiles (never alter Windows OS trust)**:
   Print the deployment CA SHA-256 fingerprint:
   ```powershell
   node -e "const fs=require('fs'),{X509Certificate}=require('crypto');console.log(new X509Certificate(fs.readFileSync('product/.runtime/tokenforge-product/ca.crt')).fingerprint256)"
   ```
   Open **two separate dedicated Chromium demo profiles** (`--user-data-dir`),
   import `product/.runtime/tokenforge-product/ca.crt` in
   `chrome://certificate-manager` (verifying the fingerprint), navigate both to
   `https://app.localhost:8443`, and **sign in off-screen** (`client-1` in Window
   1, `client-2` in Window 2) so no access code is typed on the projector.

5. **Queue backup evidence & fallback tabs**:
   - Open `TokenForge-Finals-2026.pdf` (full-screen presenter view).
   - Have static verified tabs open in a separate reader window:
     - `product/evidence/judge-99234b0f25d2/index.html` (F02 theft/replay/race)
     - `product/evidence/egress-747e2afd4ba5/index.html` (F03 shared egress)
   - Keep `product/presentation/finals/TokenForge-Finals-Fallback.mp4` queued in
     the local media player.

## 3. Stage Execution Sequence (~5 Minutes + 1 Minute Margin)

| Elapsed | Screen / Action | Expected Visible State | Note |
| ---: | --- | --- | --- |
| `0:00–0:45` | Slides 1–2 | Title, credits, shared-IP problem | Stay on slides |
| `0:45–1:30` | Slides 3–4 | Blind Type 2 + P-256 flow + trust diagram | Highlight `tokenforge-admin` cohosting |
| `1:30–2:30` | Chromium Window 1 (`client-1`) | Click **Get allowance** (`balance = 5`) → click **Read protected resource** (`4`, brief text) → consume remaining 4 (`0`) → click **Get allowance** (`admission denied`) → reload page (wallet cleared, `balance = 0`) → click **Sign out** (confirmed sign-out) | Live packaged app over TLS 1.3 |
| `2:30–2:50` | Chromium Window 2 (`client-2`) | Click **Get allowance** (`5`) → click **Read protected resource** (brief text delivered, `4`) | Proves independent principal access |
| `2:50–3:45` | Static F02/F03 receipts or fallback MP4 | Show `judge-99234b0f25d2` (`403 ACCESS_DENIED` `0/0`, owner `+1/+1`, replay `403 ALREADY_SPENT` `+0/+0`, race `1/14/5`) & `egress-747e2afd4ba5` (`5/5` A exhausted, alias refused, `6/6` B, `53` witness conns) | **Explicitly state these are recorded F02/F03 receipts** |
| `3:45–4:35` | Slides 6–7 | F05 timings (`476.70 ms` acq / `53.20 ms` read medians) + limits | State non-claims honestly |
| `4:35–5:00` | Slide 8 + stop command | Run `node product/scripts/deploy.mjs stop` (if closing live) | Leaves 5:00–6:00 Q&A margin |

Optional aggregate metrics command if a judge asks to inspect counters (prints
zero per-client IDs/tokens):

```powershell
docker --context desktop-linux compose --project-name tokenforge-product --file product/deploy/compose.yaml exec -T managed /usr/local/bin/tokenforge-admin metrics --socket /admin/metrics.sock
```

## 4. Showing Supporting Evidence Without Exposing Secrets

If judges request deeper proof during Q&A, open **only** sanitized public docs:

- Requirements map: [REQUIREMENTS_EVIDENCE.md](REQUIREMENTS_EVIDENCE.md)
- Metadata & sink audit: [PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md)
- Single-host integration contract: [INTEGRATION.md](INTEGRATION.md)
- F05 browser timing report: [DEPLOYED_TIMING_RESULTS.md](DEPLOYED_TIMING_RESULTS.md)
- **Never** open `access-codes.json`, `/inventory/accounts.json`, `.runtime/`,
  or live DevTools request headers/bodies on screen.

## 5. Failure & Fallback Handling

- If preflight/readiness/epoch fails (`NOT_READY`, `UNAVAILABLE`, `CLOCK_ROLLBACK`,
  or TLS error): **do not suppress or fake green output**. State the refusal
  honestly, stop the live fixture safely:
  ```powershell
  node product/scripts/deploy.mjs stop
  ```
  and switch immediately to `product/presentation/finals/TokenForge-Finals-Fallback.mp4`
  (stating clearly that it is a **recorded execution fallback**, not live stage
  traffic).
- After presenting, remove the temporary CA from the dedicated demo Chromium
  profiles.

## 6. Pending Human Verification Checklist (Krish Must Perform)

Automated software validation cannot prove human pacing, spoken clarity, or
physical offline venue readiness. Before presentation day:

- [ ] Confirm exact official organizer time slot (current script targets 5:00
      within an assumed 6:00 slot).
- [ ] **Human Rehearsal 1**: Run full combined slides + spoken `speech.md` +
      Window 1/2 clicks + receipt switching; record actual elapsed time (`__m __s`)
      and any friction points.
- [ ] **Human Rehearsal 2**: Repeat full timed delivery (`__m __s`) targeting
      `<= 5:00` with clean ~1 min Q&A margin.
- [ ] **Physical Offline Laptop Check**: Disconnect Wi-Fi/Ethernet on the
      presentation laptop, follow the standalone bundle path in step 2, and
      confirm the browser demo and local media work without internet access.
