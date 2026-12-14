# Finals topology: startup and six-minute runbook

> **Current presenter:** use [FINALS_LIVE_DEMO.md](FINALS_LIVE_DEMO.md) and [FINAL_DELIVERY.md](FINAL_DELIVERY.md) for the individual-voucher flow, 45-second vouchers, 10-minute tokens and dual-demo Redis-primary offline kit. The T06 instructions and earlier rolling-clock values below describe historical freezes.

> **Scope note (`14 December 2026`, Step 6):** For the **current repository checkout** (separate 15-role `Profile R` primary Redis demo + explicit 14-role `--issuer-storage sqlite` option using `--release` artifacts), follow [FINALS_CURRENT_DEMO.md](FINALS_CURRENT_DEMO.md) and [ISSUER_STORAGE_FINAL_DECISION.md](ISSUER_STORAGE_FINAL_DECISION.md). The commands and 14-container SQLite kit instructions below remain accurate for the immutable historical T06 fixed-window offline bundle.

This is the T06 replacement journey: five SDK client containers, one shared
CONNECT proxy, TLS ingress, separate Rust issuer, gateways A/B, app/admission,
resource, shared replay Redis and private coordinator. Fourteen containers reuse
five prebuilt images. The browser controls actors; it is not five native browsers.
The earlier compact deployment and its timing/media remain historical references.

## Historical checkout versus frozen fallback

The updated checkout uses [independent rolling clocks](ROLLING_WINDOWS.md) and SSE:
quota 60 seconds, voucher 30 seconds, token validity 120 seconds. Its one-hour
generation and services continue across quota periods. After exhausting A, keep a
B token, wait for the next displayed quota period, obtain A's allowance again and
redeem B's earlier token. This demonstrates both automatic rollover and overlap.
The T06 kit/media below remain the original fixed-window fallback; they are not a
package or receipt for this new extension. Rebuild binaries before starting a
new checkout session after updating source.

## Prepare from the checkout

Docker Desktop must use the Linux engine; Node 24 and the cached build assets
must already be installed. From the repository root:

```powershell
node product/scripts/serve-five-clients.mjs
```

Open the private loopback URL printed by that terminal. Its fragment grants
operator control, then is removed. Keep the terminal open. Do not film/publish
the terminal URL or share it with other applications. Start the actual services
before the presentation timer. No inactivity timer destroys them.

## Prepare from the trusted offline kit

Use the directory identified by `product/evidence/five-release-latest.json` on
the prepared laptop. Copy the WHOLE directory to removable storage, including
`images.tar`, `five-release.json`, checksums, `product/` and `presentation/`.
Node 24, Docker Desktop/Linux and a browser must already be installed on the
laptop. Image import is not application-state recovery.

From inside that kit directory:

```powershell
node product/scripts/verify-five-release.mjs .
node product/scripts/import-five-release.mjs .
node product/scripts/verify-five-delivery.mjs .
node product/scripts/serve-five-clients.mjs
```

The runtime checks frozen image IDs and copied-file integrity. It uses prebuilt
Rust service binaries and a precompiled SDK actor: no Rust compiler, npm install,
image pull or cloud API is needed for startup. The lab provisioner is confined
to a separate trusted operator image; public service images do not contain the test-only
separated fixture executable. Integrity checks need a trusted original manifest. They do
not authenticate an unknown sender.

Read the private startup link directly from the terminal. Click **Start lab
services** once and wait for RUNNING. The program stages private roles, TLS,
proxy and five clients BEFORE coordinator activation. A running process is not
itself proof of authorization; the panel shows those observations separately.

The actual allowance is five tokens per admitted principal in its aligned
15-minute window. Prepare when at least eight minutes remain before a slot
covering roughly six minutes. If needed, wait for the next quarter-hour BEFORE
creating the new lab service. Never change the clock or reset live state to
extend an allowance. This command creates disposable synthetic service state;
restarting it is a new service, not recovery/refill of an existing principal.

## Suggested live sequence (adjust to the official slot)

| Time | Show / click | Say |
| --- | --- | --- |
| Before timer | Start once; wait for RUNNING, five cards, observed counts and enough window remaining | Warmed topology; no build on stage |
| 0:00-0:40 | Architecture slide; optionally Docker list | Five actual containers share one proxy; issuer, two gateways and resource are separate |
| 0:40-1:15 | Client A **Get allowance**; select A; set requests **6**; **Access resource** | Five delivered; sixth has no token and sends no redemption |
| 1:15-1:40 | A **Get allowance** again | Actual remote allocation refusal; this is not an IP block |
| 1:40-2:20 | Client B **Get allowance**; select B; set **1**; **Access resource** | B still succeeds from the same proxy exit |
| 2:20-3:00 | Optional C-E, each acquire then one access | Independent allowances; explain counters grow only on real origin delivery |
| 3:00-3:30 | Refresh panel; one more B request | Existing wallet and generation remain warm |
| 3:30-4:20 | **Show verified component evidence** | Recorded same-source holder validation, shared spend and exact issuer-response recovery; not live attack actions |
| 4:20-5:15 | Contribution/limits slide; explain issuer SQLite vs Redis roles | Admission knows principal; gateway does not. Two gateways are not HA; proof before spend; no automatic redemption refund |
| After questions | **Stop services**, wait for STOPPED; Ctrl+C | Observed fence and owned cleanup; terminal lab run |

The request input changes SDK attempts, not the quota. The sixth attempt from an
empty wallet is a LOCAL refusal; the separate Get allowance refusal proves the
issuer allocation boundary. Do not describe that empty-wallet event as a sixth
packet reaching the gateway.

After A five accesses plus one each from B-E, expected origin arrivals, handled
resources and Redis spends are all nine. One further B access makes all ten.
The values are independent observations, not values set by the animation. An em
dash means unavailable; an old timestamp is not a current guarantee.

## If a judge asks for proof or logs

- Recorded component evidence is shown only from a complete nine-case,
  checksum-verified local receipt. It includes invalid-proof/owner usability,
  cross-gateway nonce and one shared concurrent winner, reuse with no extra
  arrival, exact retained issuer response and confirmed gateway drain.
- Keep the public acceptance JSON/checksum and screenshot from the recorded
  run available. Their source/images and scope distinguish them from live state.
- To list the current run's services, use the `run` prefix shown by the local
  operator state, then Docker Desktop's containers view. Never show private
  volume contents, bootstrap inputs or controller URL on the projector.
- Aggregate service logs can be read with `docker logs --tail 20 CONTAINER_NAME`
  for the current issuer, gateway A/B or resource. Logs are bounded, not a full
  request transcript. Private client/proxy/coordinator RPC log persistence is
  deliberately disabled; use the panel's aggregate action history for those.
- For integrity, show `verify-five-release.mjs`/`verify-five-delivery.mjs` output.
  Checksums establish consistency with the trusted kit, not a signed audit.

## Failure and fallback

If authority shows FENCED, do not claim running containers mean access is ready.
The existing safety rules have closed that generation; it must not reopen.
Record/inspect the result and use the labelled fallback recording. Do not bypass
leases, turn errors into success, change time or refund uncertain dispatches.

If startup fails, the controller records uncertainty and attempts owned cleanup.
A confirmed removed fixture is not cleaned a second time. Abrupt host process
termination may leave owned containers; it is not a successful stop receipt.
If the local controller lock remains, verify the earlier process has ended
before investigating it. Never prune all Docker resources.

Open `presentation/TokenForge-Finals-Fallback.mp4` from the delivery kit if the
live laptop cannot continue. It is recorded from the actual replacement panel,
labelled as edited actual checkpoints with presentation holds; it is not a
continuous real-time recording or a live demonstration. The PDF
is a second fallback if PowerPoint is unavailable.

## Human completion gates (must be filled by Krish)

| Gate | Status | Record after doing it |
| --- | --- | --- |
| Official slot duration confirmed | Pending | Minutes and organizer instruction |
| Timed human rehearsal 1 | Pending | Date, elapsed time, result and any stumble |
| Timed human rehearsal 2 | Pending | Date, elapsed time, result and changes |
| Physical network-disconnected laptop run | Pending | Disable external network physically, import/start from the kit, exercise A/B, Stop, restore network |

Automated browser external-destination refusal and Docker internal networks do
not certify physical network disconnection. These manual gates remain pending
until Krish performs and records them. T07 separately measures the marginal
issuer recovery-persistence cost; old latency numbers are not relabelled.
