# Managed local lifecycle

The managed Rust mode adds explicit activation, bounded leases, worker fencing
and durable retirement. It uses the same cryptography, HTTP routes and quota
ledger as the component modes. Its permissioned Unix sockets are now packaged
behind the Docker/TLS deployment described in [DEPLOYMENT.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md).
This guide retains the component/lifecycle evidence from its implementation
stage; [RELEASE_ACCEPTANCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md) identifies the accepted
bundle, and [SUPPORTED_SCOPE.md](SUPPORTED_SCOPE.md) states its boundaries.

## Trust and process boundary

`tokenforge-admin serve` hosts one issuer worker and four gateway workers in
one supervised process, on separate permissioned HTTP sockets. The application
and protected origin remain separate. This makes the initial fence a local
worker/OS-ownership proof; it is not a distributed or high-availability fence.
Issuer and gateway are separate logical roles, not process-compromise isolation
domains in this mode. A privileged operator is trusted.

The process owns the issuer's exclusive OS lock. The gateway authority and every
worker/claim receipt retain a duplicate of that lock. Dropping the issuer alone
therefore cannot let offline recovery run while a gateway worker still exists.
An unresponsive worker prevents a successful fence. Stop the old process and
wait for OS ownership release; never label a timeout as successful retirement.

The standalone issuer-only SIGKILL/exact-retry campaign remains supported as
described in [ISSUER_RECOVERY.md](ISSUER_RECOVERY.md), with an independently
continuous gateway/Redis. In this **managed mode**, killing the supervisor loses
both roles, so recovery conservatively retires the generation. It does not
promise separate issuer-process restart while retaining the managed gateway.
HTTP response loss still permits the original exact issuance retry while the
managed generation remains active. Browser reload still loses its tab wallet.

## Durable and volatile state

| Location | State and rule |
| --- | --- |
| SQLite, WAL and `synchronous=FULL` | Quota allocations, immutable grants/results, generation history, key hashes, activation-consumed flag, completed-fence marker |
| Private key files | Existing approved RSA key plus distinct 32-byte context/nonce secrets; validate permissions and fsync material before staging |
| Process authority | Monotonic 1.5-second lease, terminal closure flag, actual in-flight worker count and duplicated ownership lock |
| Private Redis primary | Fresh generation-specific guard, Redis incarnation, owner, lease and atomic spends; no persistence, eviction or reconnect fallback |

The state machine is `STAGED -> ACTIVE -> REVOKING -> RETIRED`. An unused
component ledger starts as `CURRENT` and needs explicit adoption before managed
startup. Component `serve-local` cannot open a managed issuer ledger and bypass
its authority. Component Redis keys and managed Redis keys have different
namespaces.

Activation commits the consumed-boot record **before** enabling the Redis guard
and local authority. An ambiguous activation is not retried as a new activation:
query status and readiness; retire on uncertainty. Starting a process does not
activate it. `status` reports durable state and does not renew leases.

The supervisor renews both authorities every 250 ms. Redis renew/claim scripts
check the actual Redis incarnation and time. A missed/expired lease, missing or
changed guard, restart, clock uncertainty or lost claim acknowledgement closes
acceptance. Restoring an old guard cannot reopen a locally closed gateway, and
an `ACTIVE`/`REVOKING`/`RETIRED` ledger cannot start another managed gateway.
Final claims check the guard and unexpired Redis lease atomically with spending.

## Operator commands

All options below have fixed order. Paths are absolute canonical Linux paths.
Use existing issuer `keygen`/`init` commands to provision a new unused ledger
and its approved policy; see [ISSUER_SERVICE.md](ISSUER_SERVICE.md). Supply two
independent cryptographically random 32-byte secrets in private `0700`
directories with `0600` single-link files. Never put these in Git, arguments as
literal bytes, image layers or public directories.

```sh
tokenforge-admin stage-initial --policy /private/policy.json \
  --state-dir /private/state --issuer-key /private/issuer/issuer-key.der \
  --context-key /private/gateway/context.key --nonce-key /private/gateway/nonce.key

tokenforge-admin serve --policy /private/policy.json \
  --state-dir /private/state --issuer-key /private/issuer/issuer-key.der \
  --context-key /private/gateway/context.key --nonce-key /private/gateway/nonce.key \
  --redis-socket /redis/redis.sock --origin-socket /origin/resource.sock \
  --public-dir /run/issuer-public --admission-dir /run/issuer-private \
  --gateway-dir /run/gateway --admin-dir /run/admin
```

Start the fixed origin first. Create `/run/admin` as a canonical `0700`
directory; keep all socket directories private and separate. Existing socket
paths are never unlinked by a service that guesses an old process is dead.
After verified shutdown, the trusted operator may remove only the known stale
socket paths before the next launch. For the packaged deployment, use the
operator automation in [DEPLOYMENT.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md), rather than removing
runtime socket paths manually.

The raw private control socket is `admin.sock`: one canonical `AdminCommand`,
then write-side EOF, followed by one bounded reply. It is `0600`, in a `0700`
directory, and checks peer UID against directory ownership. There is no public
HTTP admin route. The listener admits at most eight connections, bounds input
and I/O time, and serializes lifecycle mutations. No control command accepts
an arbitrary secret/path from the browser.

Create a local canonical command file using the configured generation ID and
policy digest, then call:

```sh
tokenforge-admin command --socket /run/admin/admin.sock --file /private/activate.json
```

An activation file has exactly these fields (replace the example values):

```json
{"action":"activate","expected_generation_id":"11111111111111111111111111111111","expected_policy_digest":"2222222222222222222222222222222222222222222222222222222222222222","operation_id":"33333333333333333333333333333333","profile":"TF-HOLDER-2.0.0"}
```

Other online actions are `status`, `fence` and `retire`. They target the same
expected generation/policy. For global `status`, both expected fields may be
null. The CLI validates reply correlation; a stale identity cannot activate or
retire the current generation. Repeated activation refuses rather than refilling
or reopening anything. After a lost activation ACK, use `status`, not a new boot.
`stage` is deliberately an offline command using independently trusted files.

Before activation, issuer and gateway `/health/ready` return 503. After activation
they can return 200 while the authority lease is live. After closure/fence they
return 503 or the process is unavailable. These are **local service readiness**
checks; they do not attest deployed TLS, the application login journey or a
healthy origin response.

## Emergency revoke and rotation

1. Submit a targeted `fence`/`retire` command. Local admission closes immediately.
2. Persist `REVOKING`, prevent further work/claims and drain real workers,
   including claim receipts waiting on the origin.
3. Only after drain succeeds, persist `RETIRED` and the completed-fence marker.
   Only then may a reply claim `fence_complete=true`.
4. Stop the old runtime and wait for exclusive ownership to be released.
5. Generate a fresh RSA key and fresh context/nonce keys, stage a successor and
   launch/activate it explicitly.

Requests already sent to the origin cannot be undone. A fence reports their
prior arrival separately; it guarantees no further claims after its ACK, not
that no pre-fence network bytes can finish delivery. An uncertain claim is not
retried/refunded, even when Redis committed it and the gateway lost its reply.

```sh
tokenforge-admin stage-successor --policy /private/old-policy.json \
  --next-policy /private/new-policy.json --state-dir /private/state \
  --issuer-key /private/new-issuer/issuer-key.der \
  --context-key /private/new-gateway/context.key \
  --nonce-key /private/new-gateway/nonce.key
```

Emergency same-window rotation **must retain the exact quota epoch, window and
quota**. Existing allocations still consume that principal's allowance; old
grants/results are retained, not refunded. Issuer/context/nonce keys and
generation identity must be fresh. Context and nonce secrets cannot be swapped
and reused across generations. Old token/challenge/proof contexts stop working.

Scheduled rotation uses a non-overlapping next window. A successor window may
not start before the old window ends. Stage after fencing; launch/activate at
the next configured window. There is no acceptance overlap or silent new epoch
on emergency restart. Only a genuinely new approved window brings a new quota.

## Crash recovery

If the runtime died before a fence completed, do not restart `ACTIVE` on Redis
that appears intact. After the entire old runtime is gone:

```sh
tokenforge-admin recover-retire --policy /private/old-policy.json \
  --state-dir /private/state
```

Exclusive lock acquisition proves all old managed authority/worker ownership
references are gone under the supported implementation. Recovery retires the
old generation, preserves quota and then permits fresh-key staging. It never
clears a storage fault or repairs a missing database. Even an orphan pre-active
Redis guard is not overwritten/reused; retire its generation and stage fresh
material. Missing/unknown history or a faulted ledger remains unavailable.

Schema version **2** deliberately refuses older experimental product ledgers;
there is no automatic migration or replacement of a live state directory.
Legacy `src/` contracts/deployments are unaffected. Generation/key tombstones
are retained, with a 256-generation limit, and the existing 10,000-grant/storage
bounds remain. No automatic pruning, backup rollback acceptance or HA promotion
is implemented. Restored history with unknown completeness must not activate.
Root-level rollback, dishonest fsync and physical power-loss behavior are not
proved by these software tests.

## Verification

```sh
node product/scripts/check-workspace.mjs
node product/scripts/check-lifecycle.mjs
```

The second command uses only the cached toolchain/Redis images, isolated
synthetic containers and a disposable Redis socket volume. It runs the real
admin CLI and private control socket, issuer/gateway HTTP, independent TypeScript
issuance/finalization/proofs and an independently counted origin. Its test-only
RESP proxy can drop a reply **after real Redis acknowledges the claim**; no
runtime failure hook or fabricated spend is needed. It also pauses/kills real
supervisors and restarts/flushes Redis. A completed PASS writes aggregate evidence
to ignored `product/evidence/lifecycle.json`, with source/time/dirty-tree metadata
and explicit limitations. The harness/proxy never belongs in runtime images.
