# Presentation controls, Compose stack and process timeline

The current holder demo uses the same five SDK clients, shared proxy, TLS ingress,
two Rust gateways, separate issuer/admission/resource, shared Redis and private
coordinator. There are fourteen long-running containers. The controller creates
these through a real Docker Compose project; it still owns preparation,
supervision, activation and fencing. Start uses cached images and does not build
an image for each client or profile.

## Start

Keep Docker Desktop running and unpaused. In PowerShell:

```powershell
cd D:\aior3\A3-PS024-TC119
node product/scripts/serve-five-clients.mjs
```

Open the private URL printed in that terminal. Click **Start lab services** once
and wait for RUNNING. Keep the terminal open. Pausing Docker, suspending the
controller or closing its terminal can fence authority; resuming does not undo
that safety decision. A new disposable demo is a new synthetic service, not a
quota-restoring recovery of the previous one.

The Service status panel shows the actual Compose project name. The generated
configuration is `product/.runtime/<project>.compose.json`. Its services use the
existing readonly mounts, private subpaths, external owner-labelled networks and
state volume, non-root users, memory/PID limits and logging policy. No private
keys or vouchers are embedded in that Compose file. Preparation helpers remain
short-lived controller operations outside the fourteen-service group.

Do not start this supervised topology with a bare `compose up`: Compose alone
does not perform its private bootstrap or keep the coordinator supervised. The
Node command is the supported entry point.

## Suggested clicks

1. Show the fourteen-service project in Docker Desktop and five client cards.
2. Get A's allowance. The timeline shows actual SDK progress and native service
   events for preparation, grant registration, issuance and finalization.
3. Send one request from A. The protected-resource panel displays the text
   actually returned through the gateway. Client, receipt time and latest outcome
   identify that response. A later refusal labels retained content as previously
   received; it does not present it as a new delivery.
4. Exhaust A, then show another client's independent allowance/access.
5. Click **Run holder protection**. This uses client E's own credential with a
   fresh unrelated signing key. The negative request must be refused, with no
   additional origin arrival or replay spend. The legitimate owner's request
   then uses the same retained credential and must add exactly one delivery/spend.
6. Repeat the holder button. It uses another token in the warm E wallet while
   available, without recreating the stack. If E needs an allowance, ordinary
   admission/quota rules apply; the check never resets its budget.
7. If time permits, show the automatic quota rollover and old-token/new-allowance
   overlap described in [ROLLING_WINDOWS.md](ROLLING_WINDOWS.md).

The holder result is PASS only when independent before/after counters agree.
Unavailable evidence or an unexpected response remains INCONCLUSIVE. An uncertain
negative attempt cannot trigger an automatic owner retry. This is a controlled
negative-proof simulation inside the wallet, not a tool for extracting someone
else's tokens. Token bytes and holder private keys are never exported by it.

## Logs for judges

In another PowerShell window, use the project name shown in Service status:

```powershell
$demoProject = 'paste-the-displayed-project-name'
docker --context desktop-linux compose --project-name $demoProject --file "product/.runtime/$demoProject.compose.json" ps --all
docker --context desktop-linux compose --project-name $demoProject --file "product/.runtime/$demoProject.compose.json" logs --tail 50 issuer a b origin
```

The native events are emitted by the issuer, gateways and origin themselves.
They use `tf-demo-event-1`, timestamp, per-process sequence, service, fixed step and
observed cumulative dropped count. Steps distinguish proof verification, atomic
claim, resource preparation and gateway receipt. A resource-prepared event is not
itself a client-delivery receipt; the UI response and independent counters provide
that separate evidence.

The opt-in Rust logger uses a bounded 128-event nonblocking channel and a separate
writer thread. Normal service work never waits for the log writer. Default
non-demo services leave it disabled. Docker role logs remain bounded; interactive
client/proxy/coordinator channels retain their existing no-persistent-log policy.

SDK progress is emitted separately over the private bounded actor channel. The
UI labels client activity and native service sources. It keeps the latest 200
events; it is not a complete forensic history. Dropped values are observations
carried on subsequent events, not a guarantee that a final lost tail is known.
No token, voucher, cookie, nonce contents, private key, principal identifier or
shared issuance-to-redemption tracking identifier is logged.

## Checks and delivery

Focused scripts:

```powershell
node product/scripts/check-five-compose.mjs
node product/scripts/check-actor-progress.mjs
node product/scripts/check-five-control.mjs
node product/scripts/check-five-live-ui.mjs
node product/scripts/check-five-presentation.mjs
```

The last command exercises real local containers and both holder checks, verifies
Compose ownership labels and native logs, checks resource/origin/spend evidence,
then fences and removes only its owned resources. UI fixture checks are labelled
separately from this cryptographic/container acceptance run.

The offline bundle and recorded video remain deferred until Krish confirms the
interface and behavior are finalized. Build-file dependency lists are maintained
for that later packaging step; the existing frozen bundle is untouched.
## Recorded acceptance — 13 December 2026

The final real run at clean source `3753e87` passed all 15 checks. Its
[public receipt](presentation-controls-acceptance.json) and
[checksum](presentation-controls-acceptance.sha256) are preserved unchanged.
It verified fourteen genuine Compose services, actual protected content, two
warm controlled holder checks, native event logs and matching independent
counts of three legitimate origin deliveries and three spends. The test confirmed
fencing and removal of its owned resources. No expiry-between-probe-and-owner
fault was injected in this finite run; the SDK includes an explicit entry-identity
guard so such expiry cannot silently select another credential.

Offline Rust workspace format, Clippy, all-target build, CLI checks and 64 tests
passed (one existing private helper ignored). Native Chrome's nine UI checks use
a separately labelled synthetic fixture. The older initial receipt at source
01aedbc remains local history rather than being rewritten as final evidence.
