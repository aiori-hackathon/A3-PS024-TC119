> Historical compact-deployment reference. For the separate five-client finals topology use [FINALS_TOPOLOGY_RUNBOOK.md](FINALS_TOPOLOGY_RUNBOOK.md) and [TOPOLOGY_PRIVACY.md](TOPOLOGY_PRIVACY.md). Original receipts below retain their original source/scope.

# TokenForge finals: offline startup and six-minute demo

> **Current F06 Presenter Path:** For the updated ~5-minute live presentation
> sequence (single pre-activated native browser deployment + labelled F02/F03
> recorded receipts + fallback MP4), see [FINALS_PRESENTER_RUNBOOK.md](FINALS_PRESENTER_RUNBOOK.md)
> and `product/presentation/finals/` (`TokenForge-Finals-2026.pptx` / `.pdf`,
> `speech.md`, `TokenForge-Finals-Fallback.mp4`). The sequence below preserves
> the original 6-minute `9c8a6f3` bundle rehearsal runbook (including the
> optional manual DevTools replay snippet for standalone bundle testing).

Run commands from the repository root, or the root of the exported bundle.
For the separate F02 automated/interactive local judge harness exercising
token-only theft resistance against the packaged services, see
[JUDGE_DEMO.md](JUDGE_DEMO.md) in the full repository. For the F03
shared-egress proxy fixture and read-only preflight, see
[SHARED_EGRESS.md](SHARED_EGRESS.md). For privacy boundaries, PS-024 requirement
coverage, and integration guidance, see
[PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md),
[REQUIREMENTS_EVIDENCE.md](REQUIREMENTS_EVIDENCE.md), and
[INTEGRATION.md](INTEGRATION.md).
Docker Desktop's Linux engine, Node 24 and a browser must already be installed.
Application startup needs no npm install, Rust compiler, registry pull or
Cloudflare API. The browser SDK is precompiled into the runtime image.

## Prepare before the presentation timer

On a new machine, copy the whole trusted bundle and load its three images:

```powershell
node product/scripts/deploy.mjs import .
```

If using the repository and a separate bundle, replace `.` with that bundle's
directory. Image import restores factory images, not private authority or users.
The archive checks its image/config hashes. A checksum does not authenticate
an unknown sender; use the bundle your team created.

Provision the default deployment **once**, then start and explicitly activate:

```powershell
node product/scripts/deploy.mjs init
node product/scripts/deploy.mjs start
node product/scripts/deploy.mjs activate
node product/scripts/deploy.mjs status
node product/scripts/deploy.mjs codes
```

`init` refuses existing state. Skip it on later starts; do not delete volumes
to refill an allowance. Keep access-code output private and prepare the two
codes before screen sharing. `start` leaves the generation STAGED; activation
performs a sixty-second VM clock observation using the bundled Rust runtime.
No Node Docker image is needed by deployment activation.

Open `https://app.localhost:8443`. Trust this deployment's public development CA
in a dedicated browser demo profile using its certificate manager, as described
in [DEPLOYMENT.md](DEPLOYMENT.md). The CA file is
`product/.runtime/tokenforge-product/ca.crt`. Print its DER fingerprint with:

```powershell
node -e "const fs=require('fs'),{X509Certificate}=require('crypto');console.log(new X509Certificate(fs.readFileSync('product/.runtime/tokenforge-product/ca.crt')).fingerprint256)"
```

Compare that fingerprint when importing. Do not click through a certificate
warning or disable certificate verification. The test checker's disposable
profile trust does not configure your ordinary presentation browser for you.

The UI displays a real fixed fifteen-minute quota window. Have at least eight
minutes remaining before beginning the six-minute presentation. Starting or
rotating does not create a new allowance inside the same epoch. Services have
no inactivity shutdown timer, but expiry or authority uncertainty still refuses
work as designed.

## Six-minute presenter sequence

| Time | Show | Say in simple words |
| --- | --- | --- |
| 0:00-1:00 | Sign in as client 1, Get allowance, show five tokens, read one resource | "The app decides who receives an allowance. The issuer signs anonymous tokens. The gateway requires both a valid token and proof from that token's holder key." |
| 1:00-2:00 | Replay the just-used request immediately, or show the verified native replay evidence | "This request was already accepted once. Reusing it returns ALREADY_SPENT, with no second origin delivery. Copying token bytes also does not supply the holder's private key." |
| 2:00-3:00 | Read the remaining four resources; try another allowance; reload and retry | "Five admitted uses exhaust this principal's allowance. Reloading the wallet does not refill the server-side allocation." |
| 3:00-4:00 | Use a separate browser profile/private context to sign in as client 2; acquire and read | "Another admitted person still has their own allowance. We separate admission from the shared network address." |
| 4:00-5:00 | Show the aggregate observations and recorded benchmark tables | "Rust keeps the issuer's exact signed response durably. Redis makes the live spend atomic. These local measurements show full nonce, holder-proof and resource access, with their test conditions stated." |
| 5:00-6:00 | Read again after the idle interval, then explicitly stop/fence | "Idle time does not turn off the service. A controlled stop fences authority; uncertainty never restores a spent token. We ship the browser client and Rust services together for offline startup." |

The automated rehearsal spaces these actual actions across six minutes and
checks the counters. A human presentation can spend the waiting time explaining
the architecture. Do not run a load benchmark during the live demonstration.

### Optional live replay using the browser's own request

Before the first resource read, open DevTools on the app page and install this
temporary observer. It keeps one request in this page only and prints no token:

```javascript
window.tfOriginalFetch = window.fetch.bind(window);
window.fetch = (url, options) => {
  if (new URL(url, location.href).pathname === '/v2/holder/redeem') {
    window.tfReplay = {url, body: new Uint8Array(options.body)};
    window.fetch = window.tfOriginalFetch;
  }
  return window.tfOriginalFetch(url, options);
};
```

Click Read protected resource, then run this immediately, within the nonce's
thirty-second lifetime. Otherwise expiry may reject before the replay check.

```javascript
const response = await fetch(window.tfReplay.url, {
  method: 'POST', headers: {'content-type': 'application/json'},
  body: window.tfReplay.body, credentials: 'omit', cache: 'no-store'
});
console.log(response.status, (await response.json()).code);
delete window.tfReplay;
delete window.tfOriginalFetch;
```

Expected: `403 ALREADY_SPENT`. Do not print/export the saved body. This is a
request replay demonstration; it does not simulate stealing the holder key or
prove protection against malicious same-origin JavaScript.

## Evidence to keep open

The portable bundle includes earlier credential-free evidence under `evidence/`:

- `rust-benchmark/report.md`: 10000/10000 load deliveries; successful p95
  17.03 ms at max concurrency one and 12.13 ms at max concurrency eight.
- `paired-benchmark/report.md`: 250/250 accesses in each implementation with
  verified TLS; TS reference has volatile issuance, Rust has SQLite WAL/FULL
  in the fixture. These compare implementations, not language alone.
- `native-deployment-check.json`: native Chrome HTTPS, replay/quota/cookie
  checks, sixty-second idle readiness and seven independent deliveries/spends.

These records retain their original source/build identities. They are not
relabelled as fresh-machine, production-disk or public-Internet measurements.
Initial failures and scoped limits remain in the repository's
[BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md). Exact issuer crash recovery and
terminal-state tests are documented in [ISSUER_RECOVERY.md](ISSUER_RECOVERY.md)
in the full repository; the live app has no public crash-injection endpoint.

Aggregate private metrics can be shown without token/request bodies:

```powershell
docker --context desktop-linux compose --project-name tokenforge-product --file product/deploy/compose.yaml exec -T managed /usr/local/bin/tokenforge-admin metrics --socket /admin/metrics.sock
```

## Stop, restart and recovery

```powershell
node product/scripts/deploy.mjs stop
node product/scripts/deploy.mjs rotate
node product/scripts/deploy.mjs start
node product/scripts/deploy.mjs activate
```

Stop attempts an acknowledged fence and waits for containers. Rotation is
offline, creates fresh keys/generation and preserves admission allocations in
the real epoch. Already allocated users may need to wait for the next actual
window; fresh keys do not mean fresh quota. Never restore an old ledger as
current history or run `docker compose down -v` on a real deployment.

If readiness/clock fails, show the refusal honestly, stop safely and use a
clearly labelled recorded fallback. A previous successful test is not a live
success. The project is single-host and fail-closed, not highly available.

## Automated frozen-bundle rehearsal (full repository tooling)

With the repository's locked test dependencies already installed:

```powershell
node product/scripts/verify-release.mjs BUNDLE_DIRECTORY
node product/scripts/check-native-deployment.mjs --rehearsal --bundle-root BUNDLE_DIRECTORY
node product/scripts/verify-native-deployment.mjs
```

Run twice, preserving each result separately. The checker imports the image
archive and runs the copied deployment scripts against fresh test volumes,
with a disposable CA profile and external browser DNS blocked. It does not
disconnect the laptop's network or claim a new-machine OS installation. If too
little real quota time remains, it waits for the next epoch. It does not reset
ordinary demo data, change the clock or leave trusted CA state behind.
