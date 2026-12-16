# Fixed two-gateway runtime (T03)

This is the separate-service, single-host authority implementation described in
[the topology design](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/TOPOLOGY_DESIGN.md). Acceptance results are recorded in
[parts.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/parts.md). The default compact release is unchanged; this component
runtime is not the five-client/TLS presentation deployment, which follows in
T04-T06. Do not present historical compact receipts as tests of this runtime.

## Components and commands

Three separate containers execute the same Rust admin binary with fixed roles:

```text
tokenforge-admin serve-separated-role --role issuer
tokenforge-admin serve-separated-role --role a
tokenforge-admin serve-separated-role --role b
tokenforge-admin serve-separated-coordinator
```

These commands use fixed private mounted paths. They do not take a public
upstream URL, secret bytes or a browser-supplied principal. The coordinator's
stdin/stdout is a bounded private operator channel owned by the local controller;
it is not an HTTP endpoint. Only the issuer role loads its private signing key
and SQLite ledger. A/B load the generation context/nonce secrets and public
policy, connect to shared replay Redis and forward only the approved origin GET.

The supporting application/admission and protected resource use separate
[T02 service commands](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/SEPARATED_SERVICES.md). For this runtime, the resource
also exposes its dedicated private observation/fence interface:

```text
tokenforge-example-app serve-origin --origin-dir /origin --observer-dir /origin-observer
```

The gateways mount `/origin`, while the coordinator mounts only
`/origin-observer`. That separate socket can read aggregate observations or
close resource acceptance; it cannot deliver the protected resource. A read-only
filesystem mount does not make socket RPCs read-only. Clients and public ingress
mount neither private origin interface. The application has no origin mount.

## Private lifecycle contract

[lifecycle-2g.json](../contracts/lifecycle-2g.json) identifies
`TF-LIFECYCLE-2G-1`. Public holder messages and RFC Type 2 token bytes retain the
existing [holder contract](../contracts/README.md).

Every role request binds version, action, operation, generation, policy digest,
target role, target boot identity, coordinator identity, sequence, challenge and
membership digest. Replies echo their correlation and include actual phase,
remaining grant time and active work. Unknown fields and noncanonical frames
are refused. Private socket reachability, directory ownership/modes and peer UID
checks authenticate local callers together; a supplied role name or common UID
alone does not establish authorization.

Gateway slots A and B enroll once before activation. New gateway process boots
cannot join an existing generation. There is one shared spend namespace, so
changing gateways does not create another use. Both gateways share the approved
generation secrets deliberately: prepare/nonce through A and redeem through B
is supported without sticky routing.

Only the issuer can commit the consumed activation and coordinator/member binding
in SQLite. That commit precedes enabling shared claim authority. Redis staging
never overwrites a guard, and ambiguous activation is not another activation.
Use status or conservative retirement after uncertainty, not automatic reset.

## Leases and deadlines

The role issues a challenge and records its original local monotonic expiry.
The coordinator echoes that challenge, increasing sequence and exact boot/context.
Installing a grant uses that original expiry; it does not start a fresh TTL when
the message arrives. A grant cannot renew already-expired or closed authority.
Nominal horizon is 1500 ms and the coordinator renews every 250 ms.

The host supervisor follows the same challenge/echo rule. A browser panel refresh
is distinct from losing its host supervisor. Status and metrics do not renew
supervision. Mapping remaining grant time into Redis deadlines conservatively
subtracts transit/processing time. Every atomic claim checks the active generation,
policy, Redis incarnation, coordinator boot/lease and both original gateway leases.
Redis renewal checks the old deadlines before extending them; expiry cannot reopen.

Private role RPCs have an absolute caller deadline, including connect and partial
responses. Workers recheck the original deadline after connecting and before
sending. There are at most eight such outstanding workers. A request already
sent may complete after the caller times out: its state transition is treated
as uncertain, not automatically undone or repeated.

Outstanding RPC workers retain coordinator ownership until they actually end.
The independent issuer worker also retains that ownership, even if a shutdown
path cannot join it promptly. Ending the process releases its remaining work and
ownership. A timed-out caller cannot claim that those workers have disappeared.

## Issuer-only continuation

Gateway renewal does not wait for issuer signing, storage or restart. Issuer
renewal/reattachment runs independently, using the still-live host/member authority
and a fresh read-only Redis continuity check. Issuer heartbeat/grant handling
does not acquire the signing/ledger mutex; immediate authority closure occurs
before waiting for durable retirement.

A restarted issuer stays closed. It needs unchanged ledger/key/policy, a new
issuer boot challenge and authorization from the original continuously running
coordinator with both original gateways and Redis authority intact. Matching a
boot identity in a file is insufficient. Reattachment does not repeat consumed
activation or allocate quota. Ordinary authorized admission may resume for an
otherwise eligible principal; the existing principal/window budget still applies.

Exact issuance retry requires the client's original envelope/blinding state.
It does not recover a lost wallet, clear a storage fault or refund an uncertain
allocation. Gateway/coordinator/Redis uncertainty still closes the generation.

## Fencing and origin disposition

Closure stops renewal and revokes the shared guard where reachable. Local close
attempts proceed even if Redis revocation fails. Both gateways must report their
actual closed state and zero outstanding work; successful envelope correlation
alone is insufficient. Issuer retirement is durable only after its relevant work
has stopped.

The origin barrier closes new resource acceptance and reports independent
received/served counts and actual active connection work. A successful fence
requires that observed barrier and zero accepted work, as well as closed claim
authority, both gateway drains and durable issuer retirement. Missing/failed
observation is `null`/unknown and cannot produce `fence_complete=true`.

`origin_settled` means resource acceptance is closed and accepted work has drained.
It does not mean arrival counters can never change: an already-dispatched request
may arrive later and be refused. Previously served effects are not reversed.
The promise remains at-most-once authorization/dispatch under the stated
assumptions, not guaranteed client delivery or exactly-once business processing.

## Ledger format and offline maintenance

The complete separated database format has SQLite `user_version=3`. The retained
base quota schema still has metadata version 2; this combination is intentional.
The extension adds a fingerprint-checked coordinator/member binding table.
Legacy opens require format 2 and refuse format 3 before write-oriented database
configuration. No automatic live-ledger migration is performed.

Every separate role holds a private OS ownership lock. Gateway permits/receipts,
resource connection tasks and coordinator workers retain their corresponding
ownership. Releasing the issuer ledger lock proves only issuer ownership.

After the host operator confirms that old services have stopped, these private
maintenance commands independently require existing, validated ownership files
for coordinator, issuer role, A, B and origin, plus exclusive issuer ledger access:

```text
tokenforge-admin retire-separated-after-stop
tokenforge-admin stage-separated-successor-after-stop
```

Required mounts are `/config`, `/state`, `/coordinator`, `/issuer-control`,
`/a-control`, `/b-control` and `/origin-observer`. Missing ownership files or a
live owner cause refusal. No browser-provided JSON claim that a process stopped
substitutes for the kernel ownership checks.

Successor staging additionally mounts `/next-config/policy.json`,
`/next-issuer-key/issuer-key.der` and `/next-holder/{context.key,nonce.key}`.
It validates and synchronizes the new material before staging, requires completed
old retirement, preserves same-window allocations and rejects reused keys or
invalid overlap. Starting the successor still requires explicit activation.
The trusted operator removes only known stale socket files after confirmed stop;
services never unlink a socket on startup by guessing that its owner is dead.

## Verification

From the repository root with the cached Docker toolchain/images and built SDK:

```powershell
node product/scripts/check-workspace.mjs
node product/scripts/check-two-gateways.mjs
```

The bounded campaign uses isolated synthetic containers and private Unix sockets;
it publishes no ports or runtime fault API. Test-only relays exercise real missing
installation/claim acknowledgements, and a delayed origin adapter exercises
actual outstanding gateway work. Those helpers are not runtime image contents.

`--case NAME` selects a diagnostic subset; a successful subset is INCONCLUSIVE
for the full campaign. Required cases, actual assertions, source snapshot,
compiled-binary hashes and failure information are written atomically to ignored
`product/evidence/two-gateways.json`. Missing cases or cleanup failures cannot be
a full PASS. This is development evidence, not a clean release attestation.
T06 must build and accept the actual presentation/deployment package separately.

Single-host permissions, trusted operator/services and honest local storage/clock
behavior remain assumptions. No transparent Redis failover, dynamic membership,
multi-host HA, unique-human enrollment or resistance to a compromised trusted
gateway/coordinator is claimed. Legacy IP/ARC implementations remain unchanged.
