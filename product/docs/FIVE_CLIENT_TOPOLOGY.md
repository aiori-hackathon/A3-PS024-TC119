# Five clients through a shared proxy (T04)

The network fixture connects the separate [T03 services](TWO_GATEWAY_RUNTIME.md)
to five real SDK client containers. Each client has its own process, wallet,
application session and private internal Docker network. All five must traverse
one fixed-destination CONNECT proxy and verified TLS ingress. The single-window
manual controller is described in [T05](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FIVE_CLIENT_CONTROL.md); this guide
describes transport and acceptance tools.

```text
Client A ─┐
Client B ─┤                 ┌─ app/admission ─ private grant registration ─┐
Client C ─┼─ shared proxy ─ TLS ingress                                   issuer
Client D ─┤                 ├─ issuer public path via fixed app edge ─────┘
Client E ─┘                 └─ gateway routing ─┬─ Rust gateway A ─┐
                                               └─ Rust gateway B ─┼─ resource
                                                      │          │
                                                  shared Redis ──┘
```

Redis is an authorization dependency of both gateways, not a hop through which
resource content passes. The Rust issuer has its own persistent SQLite ledger.
Admission, issuer, gateways, protected resource and coordinator are distinct
containers. Multiple containers reuse compiled Rust binaries/images; starting
an actor does not build a fresh image. Network mode stages TLS/proxy/client actors
before starting the coordinator and explicitly activating its short safety
leases. Containers created during staging cannot accept token work merely
because their processes are running.

## Routing and isolation

- Each client joins only its own internal network, shared with the proxy. The
  proxy also joins an internal egress network with TLS ingress. No witness relay
  or TLS interception is required in this topology.
- Clients have no backend socket, Redis, issuer-key, ledger, origin or Docker
  mounts. Their only source mount is a compiled SDK/transport bundle. They expose
  no host port. Private backend roles have no network interface route to clients.
- The proxy accepts only the three configured application/issuer/gateway CONNECT
  authorities. TLS still verifies the approved hostname and locally provisioned
  CA. The CA private key remains in the operator volume; clients receive only
  the public CA certificate.
- Nginx routes gateway requests across the two actual gateway Unix sockets,
  with no automatic upstream retry. Both gateways retain the same fixed-member
  authority and shared replay namespace. Nonces and redemptions need not land
  on the same gateway.
- The existing Rust application edge handles app/admission and approved issuer
  public routes. Gateway ingress has a restricted Origin/preflight policy and
  refuses identity credentials. The protected origin and lifecycle controls
  are never exposed as TLS routes.

Response observations use Nginx's actual peer address and upstream socket.
The controller verifies that every client saw the proxy's same egress address
and that accepted resources used both gateway sockets. It exports only aggregate
route counts and a common-egress match, not raw addresses or request contents.
Those observations are ingress/client transport evidence, not service-written
gateway telemetry. Independent Redis and origin counts are reconciled separately.

The shared proxy can see client peers, CONNECT destinations, timing and sizes.
Ingress terminates TLS and can see inner HTTP. This does not hide transport IPs
or establish non-collusion or resistance to traffic correlation.

## Run the acceptance check

From the repository root, after the current Rust binaries, fixture helper,
SDK dependencies and cached Docker images are prepared:

```powershell
node product/scripts/check-five-clients.mjs
```

No images are pulled. The check provisions isolated synthetic state and a local
CA using cached OpenSSL, without changing Windows trust. Its policy uses an
actual fifteen-minute UTC-aligned allowance window. If less than four minutes
remain before setup, it waits for the next window rather than changing time.
The five clients are provisioned distinct principals; A's alias maps to A.

The check runs these observed phases:

| Phase | Origin arrivals / resource handling / spends |
| --- | --- |
| Baseline, path controls and A acquisition | 0 / 0 / 0 |
| A redeems its five tokens | 5 / 5 / 5 |
| A is refused another allowance; its fresh alias is also refused | 5 / 5 / 5 |
| B receives a resource | 6 / 6 / 6 |
| C receives a resource | 7 / 7 / 7 |
| D receives a resource | 8 / 8 / 8 |
| E receives a resource | 9 / 9 / 9 |

Direct TCP attempts to the known ingress address must fail for all five clients,
with a successful proxy route as positive control. Disabling the proxy must
block every client; resuming it must restore the routes without restarting the
backend. Unapproved CONNECT authorities, untrusted CA and wrong SNI are refused.
The configured credential-free gateway preflight is also checked.

A's exhausted wallet refuses a further local SDK read. The independently
enforced remote limit is the issuer's 403 refusal of another allocation, including
through A's fresh alias/holder keys. The gateway does not learn a principal ID
or implement an IP-derived per-person counter. It verifies each token/proof and
atomically prevents another use, as verified in T03.

This is a disposable lab run with a fresh synthetic service identity. Destroying
that test fixture is not a supported way to reset a live application's quota.
Normal same-window restart/rotation must preserve the issuer ledger, as T03
verifies. The manual UI must not disguise lab reprovisioning as quota recovery.

## Evidence and cleanup

Results are written under ignored `product/evidence/five-clients-<run>/`:
`report.json`, `report.sha256` and a self-contained `index.html`. Verify a complete
receipt with:

```powershell
node product/scripts/five-client-report.mjs D:/path/to/run/report.json
```

PASS requires every phase, both gateways, common egress, path controls, matching
origin/spend counts, observed fencing and confirmed owned-resource cleanup.
Unavailable observations cannot be filled with zero. A functional run whose
cleanup cannot be confirmed remains incomplete. Reports identify development
source and binary hashes; they are not signed audits or clean release receipts.

The reusable `FiveClientRuntime` keeps actors/services warm until its owner
explicitly fences and finishes it. The automated acceptance command finishes
them after testing. Window expiry stops authorization, independently of container
lifetime; [T05](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FIVE_CLIENT_CONTROL.md) provides the warm single-window operator
journey. Its Stop is terminal for that disposable lab service.

Network resources and containers carry a per-run owner label. Cleanup targets
only recorded owned resources; it does not prune other Docker projects. Keys,
cookies, vouchers, tokens and proofs are neither report fields nor image layers.
The native-browser presentation, full CORS integration, offline release and
final metadata inventory remain T06 acceptance gates.
