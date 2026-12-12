# Separate-service finals topology: T01 design

Date: 12 December 2026. Status: T01 design reviewed with Astra and accepted for implementation; no replacement runtime is delivered by this document.

This design supersedes the cohosted deployment choice for the primary finals demonstration. It preserves the public [holder contract](../contracts/README.md) and the behavior listed in [the preservation checklist](TOPOLOGY_PRESERVATION.md). Existing [lifecycle documentation](LIFECYCLE.md) describes historical single-process behavior until its implementation is replaced and verified. Neither the previous executable freeze nor its evidence is modified here.

## Goal and limits

Five distinct client containers use one common forward proxy. Two separate Rust gateway containers share one replay Redis. The Rust issuer and protected resource run in separate containers. One local browser window controls all five client actors and displays actual outcomes. Supporting admission, TLS and lifecycle roles remain visible.

This is a single-Linux-host reference deployment, not multi-host HA. Container isolation does not establish non-collusion or traffic-analysis resistance. Redis remains volatile and failure closes authorization conservatively. The issuer keeps its durable SQLite ledger and complete-response recovery; their incremental cost is considered only after topology acceptance.

The local `PS-024.pdf` was re-read for T01. It requires issuer/client/gateway, a controlled origin with isolated key material, single redemption, invalid/reused/wrong-context checks, a shared-proxy test, timing and metadata analysis. It does not prescribe five clients, two gateways or a Redis count. Those are our explicit demonstration commitments, not additional requirements attributed to the PDF. ARC remains a separate unchanged optional extension; no new token cryptography or sliding-window quota claim is introduced.

## Process and transport decisions

```text
Browser control window -> authenticated loopback host controller
                                  |
                    fixed bounded actor commands over Docker exec pipes
                                  |
          Client A   Client B   Client C   Client D   Client E
               \       |          |          |       /
                 one fixed-destination CONNECT proxy
                                  |
                           verified TLS ingress
                          /          |          \
                 app/admission     issuer      gateway router
                       |            |          /           \
                 private grant   SQLite      gateway A   gateway B
                 registration    ledger          |  \   /  |
                       +----------> |             | Redis  |
                                                  \       /
                                               fixed resource
```

Redis is a separate dependency of both gateways, not a hop through which resource traffic passes. The resource has no public port and no admission responsibility.

Use permissioned Unix-domain sockets for backend data and private control on this single Linux Docker host. Keep backend containers at `network_mode: none` where possible. Shared socket volumes are mounted only into named consumers. Do not expose issuer registration, lifecycle control, Redis or origin on a bridge network merely to separate processes.

Each client has one private internal bridge connected to the forward proxy. The proxy also joins one internal egress bridge shared with TLS ingress. Only ingress is reachable through the proxy's fixed CONNECT authority. Clients have no ingress/egress bridge membership and no direct address route to backend roles. TLS verifies the approved host/CA end to end through CONNECT; the proxy does not decrypt TLS. Ingress terminates TLS and sees inner HTTP; its metadata remains part of the threat model.

The host controller serves only the loopback panel. Docker management remains on the host; no Docker socket is mounted into any runtime container. Fixed actor entry points receive bounded command frames over supervised stdin/stdout. Runtime actor connections are long-lived where needed to retain wallet state; re-executing a fresh process per click must not discard the wallet silently. No UI field becomes an arbitrary command, URL, path or Docker selector.

## Role permissions

| Role | Private material / volumes | Permitted interfaces |
| --- | --- | --- |
| Five TS client actors | Each actor's own session, pending envelope and token keys in memory | Proxy CONNECT plus host-supervised command pipe; no host filesystem or other client wallet mounts |
| Proxy | Fixed destination configuration; bounded aggregate counters | Five client networks and ingress egress network only |
| TLS ingress/router | TLS leaf/key, compiled static public assets as needed | Public issuer/app/GW socket directories only; no admission/control/Redis/origin mount |
| App/admission, Rust | Provisioned hashed inventory, sessions; no issuer signing key | App public socket and issuer private registration socket |
| Issuer, Rust | Exclusive issuer key, persistent SQLite/WAL/SHM and ledger lock | Issuer public socket, private registration socket, separate issuer lifecycle socket |
| Gateway A, Rust | Approved generation context/nonce secrets and public policy | Gateway-A public/control sockets, Redis socket, fixed-origin socket |
| Gateway B, Rust | Same approved generation context/nonce secrets and public policy | Gateway-B public/control sockets, Redis socket, fixed-origin socket |
| Redis | Volatile replay state; bounded noeviction memory | Private socket mounted into both gateways and coordinator |
| Resource, Rust | Fixed resource; separate optional origin authentication key if used by existing integration | Private origin socket for A/B; independent operator observation interface |
| Coordinator, Rust | Fixed policy/member inventory, local boot identity and private control state | Issuer lifecycle socket, A/B control sockets, Redis socket, private operator socket; no signing key or SQLite mount |
| Host operator/controller | Permission to execute fixed owned commands and supervise owned containers | Loopback panel; private operator/observation commands via fixed Docker exec helpers |

Provisioning/offline maintenance is a distinct trusted operator action. It may access issuer state only after confirmed fencing/termination and exclusive ownership. Do not grant the live coordinator an alternate writable SQLite connection.

Backend UIDs, socket directory owners and mount modes must enforce this matrix in Compose and startup checks. A mounted volume is a permission boundary only when its actual access is constrained. Split formerly combined app/origin volumes and combined managed sockets. Keep route mounts separate so ingress cannot connect to private controls merely because they share a directory with public routes.

## Contracts and state ownership

Preserve `TF-HOLDER-2.0.0`, 354-byte Type 2 tokens, canonical holder proof, fixed empty-body GET, original response/error semantics, stable-principal epoch accounting and SDK behavior. Add a distinct internal contract, proposed identifier `TF-LIFECYCLE-2G-1`, for independent role control. Its schema/fixtures are implementation work; this text does not claim generated validators exist.

Every private request/reply binds version, action, operation ID, generation, policy digest, coordinator boot identity and intended role/role boot identity. Reject unknown fields, stale operation IDs, mismatched targets and unexpected role identities. Authenticate the private peer using socket ownership/peer credentials and the provisioned socket path, not a role name supplied by a public caller. Serialize lifecycle mutations. Status/metrics are read-only and cannot renew authority.

Only the coordinator and fixed offline operator helper mount issuer lifecycle control; the application mounts registration only, gateways mount neither. Each gateway control directory is exposed only to that gateway and coordinator. A common UID alone does not authenticate a role: mount reachability, directory permissions and peer checks act together. The runtime command API grants only the coordinator renewal/revocation actions. Redis access remains within the trusted gateway/coordinator boundary; do not claim that socket access or client-side command restrictions isolate a compromised Redis-capable gateway from guard mutation. Fine-grained hostile-service isolation is not a guarantee of this design.

The durable issuer ledger remains the authority for quotas, grant bindings, results, consumed activation, generation history and completed retirement. Only the issuer changes it online. The coordinator requests validated transitions over the issuer-private control channel. Redis owns the live global guard, fixed member registrations/leases and atomic spends. Neither database reconstructs missing authority from the other.

The coordinator starts with a fresh unpredictable boot identity and acquires a private exclusive single-host operator lock, separate from the issuer's ledger lock. Fixed deployment container/process identities and that lock prevent a second live coordinator. Old coordinator death is not inferred from stale timestamps. Coordinator restart cannot resume an active generation, replace live members or overwrite a Redis guard.

The two gateway boot identities are enrolled exactly once, before activation, under fixed logical slots A and B. A gateway process restart is a new member boot and is refused within the same generation. Issuer restart is a different, restricted operation described below. No dynamic membership or rolling gateway replacement is supported.

## Activation and leases

Durable generation phases remain `STAGED -> ACTIVE -> REVOKING -> RETIRED`. Live readiness additionally distinguishes issuer unavailable, member unready and authority uncertain; those are observations, not new quota epochs.

1. Start fresh staged roles with closed admission. Validate identities, policy, key hashes, real window, transport permissions and both gateway members. Create a fresh Redis guard only if absent; an existing/ambiguous guard cannot be replaced.
2. Persist consumed activation and `ACTIVE` in the issuer before any global claim authority can become active. Both gateways must be enrolled and acknowledge the intended boot/policy while closed.
3. Install the global guard and member leases, then permit role activation only after correlated acknowledgement of the approved generation. Readiness requires all required local/global checks. Incomplete activation is unavailable, not success.
4. A lost activation acknowledgement requires correlated read-only status. Never repeat activation as a new boot or refill. Unresolvable uncertainty requires retirement and fresh-key staging.

Keep the existing nominal 250 ms renewal cadence and 1500 ms authority horizon initially. Do not increase them to hide overloaded startup. Heartbeats run independently of browser requests and expensive client actions.

The host controller owns a persistent authenticated operator pipe to the coordinator through the fixed private helper. The coordinator issues a new sequence/challenge every 250 ms with an original 1500 ms expiry measured by its Linux monotonic clock. The controller must answer the correlated challenge before that deadline; a valid reply permits supervision only until the challenge's original expiry, not a new receive-time TTL. The coordinator checks this lease and caps its own Redis/member authority by that horizon. Pipe EOF or expired supervision closes coordinator authority terminally; outstanding late replies cannot reopen it. This avoids comparing Windows and Linux monotonic clock values. The browser page does not grant or renew this lease; closing/refreshing the page leaves the healthy host controller running. The exact bounded pipe framing and scheduling are part of the new internal contract and T03/T05 checks.

Private renewal messages carry increasing sequence numbers and the original expiry in a shared-host monotonic clock domain; receiving delayed messages must not start a fresh full TTL. Linux same-host clock assumptions must be checked/documented in implementation; Rust `Instant` values are not serialized directly. Bound message/ACK time within the remaining lease. Expiry is terminal, including when status was not polled while expired.

Every final Redis claim atomically validates global active generation/policy/incarnation, an explicit unexpired coordinator lease bound to its boot identity, claimant identity, and **both** fixed gateways' current authorized leases before the shared token claim. A member may not renew itself into membership or bypass the coordinator. Member deadlines cannot outlive the original coordinator authorization. Redis wall-clock/window checks remain separate from local monotonic lease checks. Clock uncertainty closes acceptance.

The coordinator requires fresh correlated responses from both gateways to continue gateway authority. **Issuer liveness is not a prerequisite for renewing already-active gateway authority.** Otherwise any issuer restart would invalidate the promised separate-issuer recovery. Issuance/admission closes during issuer outage, but previously issued tokens can remain redeemable while both gateways, coordinator, window and Redis continuity are demonstrably valid.

The implementation must define lease-update ordering so late renewals cannot extend a dead/expired member or global authority. Merely collecting two health endpoints or writing two TTL keys is insufficient. T03 acceptance covers delayed grants, missing ACKs and resumed paused members.

## Issuer-only restart and exact retry

Supported only while the same coordinator boot, both original gateway boots and Redis incarnation/guard remain continuously live, with an unexpired window. No gateway replacement, guard reconstruction or coordinator restart is allowed.

The coordinator explicitly supervises issuer shutdown/exit, records its attempt correlation, and verifies the same ledger/key/policy before a restricted issuer reattachment. The ledger's `ACTIVE` phase is not sufficient by itself to open issuance. A new issuer process generates a fresh boot identity and stays closed until it receives a fresh correlated coordinator authorization bound to that boot, the original generation/policy/key and original continuously observed gateway/Redis identities. Bind the exchange to a fresh challenge, sequence and original expiry. An expired gateway lease, fault latch, lost continuity or retired generation cannot be bypassed. Consumed activation remains consumed: reattachment itself cannot replay activation, allocate/refill quota or accept an old coordinator message. Ordinary separately authorized admission for an eligible principal can resume after successful reattachment under the unchanged accounting rules. A gateway must never retain a duplicate issuer ownership lock in this design, because that would block the intended independent issuer reopening.

Only exact retained request/blinding state can recover the existing logical issuance. Preserve reservation/result commit ordering and storage fault latches. Missing/corrupt/unknown state, changed key/policy, expired generation, or uncertain gateway/Redis continuity refuses continuation. A restarted issuer cannot clear a fault latch or restore a lost client wallet.

Separate issuer crash recovery therefore changes a current implementation boundary: existing `open_managed` and lock/authority coupling must be adapted deliberately. The standalone historical recovery campaign is supporting evidence, not proof that this new managed reattachment works.

## Fencing, interruption and recovery

On required gateway/coordinator/replay uncertainty: close local acceptance immediately where reachable, stop renewal and atomically close global claim authority when Redis is reachable. Attempt local shutdown independently of Redis closure; do not block local closure on a failed Redis request or a SQLite RPC. If Redis is unreachable, no claim fallback exists; expiry/local closure still applies. Failed Redis revocation is uncertainty, not a successful fence, and requires confirmed process termination before offline recovery.

Request durable `REVOKING` from the issuer and instruct both gateway members and issuer to close/drain. A completed fence requires closed claim authority, correlated closure/drain evidence from both member boots, no surviving claim-capable work, explicit disposition of issued claims/forwarded requests, and durable `RETIRED`/completed-fence state. Stopping a container without checking process exit is not enough; a timeout is not acknowledgement. Confirmed process termination can substitute for that process's unavailable drain reply only as evidence that its work cannot resume; origin effects still require independent observation and may remain unknown. Record those conditions separately in the result schema.

If the issuer is down, durable retirement may need offline completion after all old roles are confirmed terminated and issuer exclusive ownership is acquired. If a gateway is unreachable, distinguish confirmed process termination from an uncertain process. Do not claim global fence completion from the issuer's lock becoming free. Already-sent origin work must be counted/settled independently; termination cannot recall network effects.

After coordinator death, do not resume its generation on apparently intact Redis. The trusted operator confirms original containers/process trees exited, retains unresolved state until uncertainty is resolved, obtains exclusive maintenance ownership and retires the old generation. Missing ledger history is an error, not a request to initialize a new ledger. A fresh generation uses fresh issuer/context/nonce keys, preserves same-window allocations and never overlaps old acceptance. Only a genuinely new approved quota epoch replenishes allowance.

| Event | Gateway/resource behavior | Issuance and next action |
| --- | --- | --- |
| Browser controller page closes | No change while host coordinator/actors remain healthy | Reconnect to actual status; no automatic restart/refill |
| Host controller/supervision dies | Its coordinator session/lease expires; fail closed | Confirm stops and retire; not silent UI relaunch |
| Issuer-only exit | Existing gateway authority can continue with original members/Redis | Issuance unavailable; restricted same-generation issuer retry possible |
| Gateway A or B loses continuity | Whole generation closes within bounded authority horizon; no HA claim | No gateway replacement; fence/retire before successor |
| Coordinator or Redis loses continuity | Whole generation closes | No guard reconstruction or automatic same-generation restart |
| Window expires | Authorization stops; containers can remain running | Show expired status; only explicit approved next-window lifecycle replenishes quota |
| Confirmed claim, origin/delivery fails | Access may remain spent | No automatic refund/retry; report outcome uncertainty accurately |

## Single-window control behavior

Client actors keep wallet/key/session state in their own container process. A browser refresh reconnects to the same actors and does not destroy/reset them. An actor restart loses that actor's wallet without restoring its allocation. This differs from the separate native-browser product, whose tab reload loses its wallet; retain truthful labels for both modes.

Allowed actions: preflight, start, status, stop, select client, acquire allowance, exact issuance retry, send a bounded number of fixed-resource requests, and run an existing approved local demonstration. No policy mutation while active. Existing request-count/limit inputs must be genuinely editable, validated and applied only to the intended action/new approved configuration.

Show window countdown separately from server/process state, actual accepted/refused/uncertain outcomes, gateway A/B aggregate counts and independent resource arrivals/deliveries. Missing observation is unknown, not zero. Distinguish retained receipts from live results. Repeated demonstration actions reuse warmed services when valid; they do not reset authority or allocations behind the page.

Browser control uses loopback binding, authenticated local session/capability, strict Host/Origin/CSRF checks and fixed bounded actions. No secrets in URL parameters, browser storage, action logs or exported receipts. The host controller has powerful Docker permission and remains trusted; do not describe this as remote multi-user administration.

## Implementation gates

T01 completes documentation, preservation mapping and expert review only. T02 separates services with one gateway as a transitional component fixture; it is not the accepted finals topology. T03 adds the reviewed two-member authority. T04 proves five-client proxy traversal. T05 adds manual UI. T06 revalidates/releases the replacement. T07 measures recovery cost; runtime changes require renewed affected acceptance/package checks.

Each part updates [decisions](../decision.md) and [work records](../parts.md), uses the existing branch and commits only its own verified paths. The two currently modified five-client scripts remain unaccepted partial work; T01 must not stage them accidentally. No download, Docker build or long benchmark is required for this design gate.

## T03 implementation refinements

The [implemented private runtime](TWO_GATEWAY_RUNTIME.md) retains each challenge's
original expiry locally and exchanges challenge/sequence references rather than
serializing a shared monotonic timestamp. This preserves original-expiry grants
without comparing Windows and Linux clock values. Remaining time is translated
conservatively into Redis deadlines.

The resource now has a separate private observation/fence socket mounted only
into the coordinator/operator. That interface closes new resource acceptance
and reports actual outstanding work; it cannot return protected content.
Observed origin settlement does not freeze arrival counters: late arrivals may
still be refused. Unknown observations cannot complete a fence.

Each role retains its own ownership lock through real outstanding work. Offline
retirement/successor staging requires all coordinator, issuer-role, A/B and
resource ownership locks plus the issuer ledger lock. Timed-out coordinator
RPCs and the independent issuer worker retain coordinator ownership until they
actually finish; caller timeout is not proof of termination.
