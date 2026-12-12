# TokenForge F03: shared-egress proof and read-only preflight

This fixture proves that two isolated clients traversing one controlled forward
proxy share the proxy egress peer without sharing allowances: when client A
exhausts its five-token quota (and a fresh alias for A is refused), an
independent client B still obtains its allowance and receives its protected
resource. It also provides a read-only startup/storage preflight.

It is host-side test/operator tooling under `product/scripts/` using the actual
compiled TypeScript SDK inside isolated Node client containers. Runtime images,
cryptography, and the shipped browser SDK API are unchanged.

## Topology and controls

1. Two isolated client containers (`-a`, `-b`, plus `-alias` later) attach only
   to an internal `clients` Docker network with no host-published ports and no
   privileged access.
2. A fixed `CONNECT` proxy (`egress-network.mjs`, `proxy` role) bridges
   `clients` to an internal `egress` Docker network. It permits only
   `app.localhost:8443`, `issuer.localhost:8443`, and `gateway.localhost:8443`
   and forwards exclusively to the TCP witness (`witness:9443`). It performs no
   TLS interception, arbitrary destination forwarding, or proxy authentication.
3. A TCP witness (`egress-network.mjs`, `witness` role) bridges `egress` to the
   fixture's `public` network and forwards bytes to `tls:8443` (Nginx TLS 1.3).
   The witness observes the proxy's common peer IP; Nginx observes the witness's
   peer, not the proxy directly.
4. Negative route and TLS controls run before quota actions:
   - Direct TCP connection probes from both clients to the TLS and witness IPs
     fail.
   - Pausing the proxy blocks both clients; resuming restores both.
   - An unapproved `CONNECT` target (`example.invalid:443`) is refused with
     `403` without incrementing witness upstream connections.
   - Missing CA (`UNTRUSTED_CA`) and wrong SNI (`SNI_REJECTED`) are refused for
     distinct TLS reasons.
   - Anonymous issuer/gateway requests carry zero application session
     credentials (`anonymous_credentials === 0`).

## Prerequisites

- Docker Desktop Linux engine (`--context desktop-linux` on Windows).
- Cached release images matching `product/.runtime/release-build.json`:
  `tokenforge-product:finals`, `tokenforge-product-tls:finals`, and
  `tokenforge-product-redis:finals`.
- Cached `node:24.22.1-bookworm-slim` observer/client container image (never
  pulled during runs).
- Node 24 (`>=24 <25`) with locked web/esbuild dependencies installed:
  `npm.cmd --prefix product/web ci --ignore-scripts`.
- Free loopback port `127.0.0.1:8443`, no active `product/.runtime/judge-controller.lock`,
  and at least 7 real minutes (`420000` ms) remaining in the current fixed
  15-minute UTC quota epoch.

## Commands

Run from the repository root:

```powershell
# Synthetic receipt invariants, preflight, RPC failure, cancellation, and adapter contract checks
node product/scripts/check-egress.mjs
npm.cmd --prefix product/web run test:egress

# Full isolated shared-egress fixture (creates and cleans up a synthetic deployment)
node product/scripts/shared-egress.mjs

# Verify a completed PASS receipt's schema, invariants, and SHA-256 checksum
node product/scripts/egress-report.mjs product/evidence/egress-RUN_ID/report.json

# Standalone read-only preflight against an already provisioned deployment
node product/scripts/preflight.mjs
```

## Observed results and checkpoints

Each passing run (`product/evidence/egress-<12-hex>/`) records `report.json`,
`report.sha256`, and static CSP-hardened `index.html` across six checkpoints:

| Checkpoint | Redis spends | Origin deliveries | What is verified |
| --- | ---: | ---: | --- |
| `topology` | 0 | 0 | Isolated client networks; direct TCP probes blocked |
| `route-controls` | 0 | 0 | Proxy pause/resume, target allowlist, wrong CA/SNI refusals |
| `shared-access` | 0 | 0 | Client A (`client-1`) acquires 5 tokens through proxy |
| `client-a-exhaustion` | 5 | 5 | A redeems 5 times and is refused a second allocation (`403 ADMISSION_DENIED`) |
| `alias-refusal` | 5 | 5 | Fresh container with `client-1-alias` is refused (`403 ADMISSION_DENIED`) |
| `client-b-independent` | 6 | 6 | Client B (`client-2`) acquires 5 tokens and delivers its resource; zero anonymous credentials |

Recorded receipts:

- `egress-d8ab31fd6292`: retained initial `FAILED` run (proxy/witness containers
  lacked `--network-alias` before the alias fix; confirmed fencing and cleanup).
- `egress-3eed17585ab3`: first complete `PASS` across all six checkpoints
  (`6` spends, `6` deliveries, `53` witness/proxy connections).
- `egress-747e2afd4ba5`: post-review `PASS` across all six checkpoints after
  adding pre-aborted/CONNECT-cancel guards, RPC post-ready/timeout hardening,
  and private `/inventory/accounts.json` alias-to-principal verification
  (`6` spends, `6` deliveries, `53` witness/proxy connections, confirmed cleanup).

## Read-only preflight and limits

`product/scripts/preflight.mjs` defaults to the ordinary `tokenforge-product`
project unless an allowed fixture `TOKENFORGE_DEPLOY_PROJECT` is set:

- Inspects all expected Docker volumes before starting any read-only observer
  container, so an unprovisioned deployment fails with `UNAVAILABLE` (`exit 1`)
  without silently creating named volumes.
- Reads aggregate counts through a private SQLite connection on a read-only
  mount. It does not checkpoint WAL, prune, reset, activate, rotate, or renew
  leases.
- Reports `/ledger/state/ledger.sqlite3`, `-wal`, `-shm`, `other`, `total`, and
  filesystem free bytes (`filesystem_free`).
- Combines durable `ACTIVE` authority state with a live read-only probe of
  `/gateway/gateway.sock` `/health/ready` (`authority.state === 'ACTIVE' && live.ready`).
- Returns `CHECKS_PASS_WITH_LIMITS` (`exit 0`) only when active, `remaining_ms >= 300000`,
  `storage.database > 0`, and `filesystem_free >= 67108864` (64 MiB). The
  64-MiB floor is a local presentation heuristic, not a guarantee of future
  writes or production disk capacity. Returns `NOT_READY` (`exit 2`) when any
  threshold is unmet, or `UNAVAILABLE` (`exit 1`) when observations cannot be read.
- Reports the grant and generation counts against the 10,000 and 256 limits.
  Both counts come from a single SQLite statement for the configured generation.
  An unavailable snapshot or unsupported layout yields `UNKNOWN` for both.
  Counts are advisory and can change after the snapshot. The original F03
  receipt schema continues to record capacity as `UNKNOWN`.
- Reports `clock: "CURRENT_AUTHORITY_OBSERVATION_NOT_A_NEW_CLOCK_PROBE"` (not a
  replacement for the 60-second clock observation) and
  `browser_trust: "MANUAL_CHECK_REQUIRED"`.

## Cleanup and scope boundaries

- On completion, failure, or `SIGINT`/`SIGTERM`, the controller drains/kills
  sidecars, removes only project-labelled containers and internal networks,
  performs acknowledged fencing (`deploy.mjs stop`), tears down Compose services,
  verifies `com.docker.compose.project` labels before removing fixture volumes,
  and releases `judge-controller.lock`.
- Missing observations produce `UNKNOWN`/`INCONCLUSIVE`, never `0` or `PASS`.
- This fixture uses the actual TypeScript SDK in Node with a custom `CONNECT`
  tunnel adapter. It is not native-browser proxy/CORS acceptance, a public
  VPN/iCloud Private Relay test, or proof of unique-human Sybil resistance.
- Witness connection counts include deliberately failed negative TLS controls
  and are not counts of authenticated resource deliveries.

## Chromium check through a shared local proxy

From the prepared repository, start Docker Desktop and run:

```powershell
node product/scripts/check-native-deployment.mjs --shared-proxy
```

This uses the existing Chromium and cached images plus a temporary local proxy.
Keep port 8443 free. The check verifies both sessions depend on the proxy,
client A uses five resources and cannot refill through its alias, and client B
still succeeds. The fixture observes proxy connections and independent delivery
and spend counts. Its topology is a host loopback proxy, distinct from the F03
Docker bridge and TCP witness. Certificate and browser CORS checks stay enabled.
A successful run writes a separate `product/evidence/browser-shared-proxy-*.json`
receipt and SHA-256 file. The receipt contains the capacity counts before and
after the measured browser actions.

On 12 December 2026, Chromium `158.0.8127.108` passed 32 checks in run
`browser-shared-proxy-9a1f7c4bbf59`. Client A and its alias stopped at five
deliveries and five spends. Client B brought both counts to six. Preflight
recorded zero grants initially and two after both acquisitions, with one
generation throughout. Rotation was outside this run.
- Checksums verify file integrity, not independent execution attestation; the
  packaged `9c8a6f3` release bundle remains unchanged.
