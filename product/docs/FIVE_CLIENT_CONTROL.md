# Five-client operator panel (T05)

This local panel controls five real SDK containers behind the shared proxy and
separate Rust services described in [FIVE_CLIENT_TOPOLOGY.md](FIVE_CLIENT_TOPOLOGY.md).
It does not turn one browser into five network clients: selecting A-E sends a
fixed action to the corresponding already-running container. Keys, wallet bytes,
application sessions and retained issuance envelopes stay inside those actors.

## Start on this laptop

Have Docker Desktop running with its Linux engine. Use Node 24 from the repository
root, with the existing cached images, prepared checkout `--release` binaries
(`node product/scripts/build-issuer-redis-step5.mjs` -> `product/rust/target/step5-storage/release`),
built web assets and `product/web/node_modules`. No image is pulled or compiled
at demo launch.

```powershell
# Current checkout primary mode: 15 roles (separate memory-only issuer-redis)
node product/scripts/serve-five-clients.mjs

# Explicit 14-role SQLite WAL/FULL mode (same-source release binaries; also the only mode in historical T06 offline kits)
node product/scripts/serve-five-clients.mjs --issuer-storage sqlite
```

Open the **private local URL** printed in that terminal. Its fragment bootstraps
one operator session, then disappears from the address bar. Keep the terminal
open. The panel binds only `127.0.0.1:8787`; it does not publish client or backend
ports. The URL grants local Docker lab control: do not publish it or include it
in a recording. After authentication, refresh the clean URL normally.

A controller lock prevents two CLI instances sharing this command's default
operator slot. If startup says the slot is locked, check that the earlier terminal
has actually stopped before inspecting a stale lock. Never delete a live lock
or run a global Docker prune. A forcibly terminated controller loses supervision;
this closes authority, but manual inspection/cleanup of its owned resources may
still be required. Abrupt process death is not confirmed cleanup.

## Presenter sequence

1. Click **Start lab services** once. Wait for RUNNING and five client cards.
   Startup provisions a new synthetic service and local CA, then starts the
   separate backend, shared proxy and five clients before coordinator activation.
   It does not rebuild images. A closed authority is shown as FENCED rather than
   silently reactivated, even if the containers are still running.
2. On **Client A**, click **Get allowance**. The wallet shows five tokens.
3. Select **A**, enter **6** in the editable request field, then click
   **Access resource**. Five requests deliver the resource. The sixth reports
   `NO_TOKEN`: no extra redemption was sent from an empty SDK wallet.
4. Click A's **Get allowance** again. `ALLOWANCE_REFUSED` is the actual remote
   admission refusal for the same principal/window, not an IP block.
5. Optionally click **Use A's alias with fresh wallet**, then A's **Get allowance**.
   The issuer still refuses another allocation. Fresh SDK/holder keys do not
   create a fresh principal allowance.
6. On B, C, D and E, acquire an allowance and send one request each. They continue
   to receive resources through the same proxy after A exhausts its allocation.
7. Point to the independent origin arrivals, resource handling and Redis spends.
   After that sequence, each is nine. Counts are cumulative for this generation;
   wallet counters and browser action history are different observations.
8. Repeat a request from B: the same containers and service generation stay warm.
   Refreshing the panel also preserves actual wallets and principal allocations.
9. Click **Show recorded topology evidence** for a separate verified historical
   T04 receipt. Its date/source distinguish it from live counters. If no complete,
   checksum-valid receipt is present, the panel says so; it invents no benchmark.
10. Click **Stop services** only at the end. STOPPED requires observed fencing and
    owned-resource removal. Stop is terminal for that lab run; the Start button
    stays disabled. Exit with Ctrl+C when finished.

The allowance is fixed at five per provisioned principal and the actual aligned
fifteen-minute window shown on screen. The request-count field changes how many
SDK access attempts the operator asks for; it does not change service policy.
Policy cannot be mutated mid-run. Expiry disables authorization, independently
of container lifetime. The controller does not silently renew the policy or
refill wallets. Restarting this disposable lab command creates a **new synthetic
service**, not a recovery/reset path for an existing production service.

## Results and status

- The page refreshes cached operator state every two seconds. Independent
  observations run serially after actions and approximately every fifteen seconds
  while idle. Their age is displayed; observations older than thirty seconds are
  labelled stale. This timer never stops or recreates the services.
- Service rows say **Process running**, not protocol readiness. The coordinator's
  observed acceptance state and issuer availability are shown separately. Existing
  two-gateway lease/fencing rules still decide whether requests may succeed.
- Missing origin/Redis observations display an em dash. Client-process loss makes
  that wallet unknown/unavailable; it is never recreated as a fresh allowance.
- Issuance uses the SDK's retained pending envelope. When its state permits it,
  **Retry retained issuance** repeats the existing operation. No new grant is
  invented to resolve uncertainty. There is no automatic redemption retry/refund.
- A failed/uncertain dispatch stops that batch instead of automatically repeating
  it. The action history is bounded to one hundred aggregate entries; tokens,
  private keys, cookies and proof bodies are not exported to the browser.
- Mutations are serialized: concurrent actions receive `ACTION_IN_PROGRESS`.
  The panel requires local authorization, exact Host/Origin, same-origin fetch
  metadata, CSRF on actions and fixed bounded action schemas. It accepts no
  arbitrary command, upstream, principal or file path. Docker remains host-only.

## Checks and remaining delivery work

```powershell
node product/scripts/check-five-control.mjs
node product/scripts/check-five-control-browser.mjs
```

The first command exercises controller state and loopback HTTP contracts with
explicit test doubles. The second launches native Chrome against the operator
panel and real cached Docker actors/services, records actual UI-driven resource
counts and confirms warm identities, fence and cleanup. Its ignored output is
`product/evidence/five-control-<timestamp>/`, with JSON, checksum and screenshot.
The screenshot contains no bootstrap fragment or wallet credential bytes.

This is native-browser **operator-panel** acceptance; token networking and crypto
run in the Node SDK containers. It does not replace the separately scoped native
SDK-browser/TLS checks. The full topology-aware sink inventory, integration of
the approved holder demonstration, refreshed deck/recording and clean-source
offline delivery remain T06. Recovery-cost measurements remain T07. Historical
IP/ARC implementations, bundles and benchmark labels are unchanged.
