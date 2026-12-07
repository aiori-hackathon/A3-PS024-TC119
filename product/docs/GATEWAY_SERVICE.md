# Rust holder verification gateway

Current update: [LIFECYCLE.md](LIFECYCLE.md) describes the implemented managed
supervisor, leases/fencing and separate product Redis namespace. The component
mode described below deliberately keeps its original not-ready authority scope.

Part 6 implements the holder-v2 gateway as a Linux local component, joining the
real Rust issuer, a TypeScript Privacy Pass client, real Redis and a fixed
protected origin. The IP/ARC/regional implementations remain unchanged.

## Request flow

1. The browser creates a fresh P-256 key for each token and sends its canonical
   public SPKI to `POST /v2/holder/prepare`.
2. The gateway validates the key and returns an RFC Type 2 challenge. Its
   redemption context authenticates the approved policy and holder-key hash
   using a server-only context key. The Type 2 token format is unchanged.
3. The client blinds requests, obtains a privately pre-registered grant and asks
   the issuer to sign its exact batch. The client independently finalizes and
   verifies those responses. Issuance/quota behavior is described in
   [the issuer document](ISSUER_SERVICE.md).
4. Before access, the client calls `POST /v2/holder/nonce` with its token hash and
   public key. The gateway returns 32 random bytes in an authenticated nonce
   bound to token, key, service, generation, policy and time. Nonces expire after
   30 seconds or at the policy boundary, whichever comes first.
5. The client signs the frozen holder proof using its private key and submits
   token, public key, nonce and P1363 signature to `POST /v2/holder/redeem`.
6. Before any spend mutation, the gateway checks framing/bindings, nonce MAC,
   authenticated holder context, RSA token signature and actual P-256 proof.
   Time/nonce validity is checked again after crypto.
7. A single Redis Lua operation checks the guard, owner, actual Redis incarnation,
   server time, policy window, nonce deadline and gateway-derived request
   deadline, then atomically claims the token with `SET NX`.
8. Only a confirmed successful claim can produce a forwarding receipt. The
   gateway rechecks local closure, time and receipt deadline before sending one
   fixed empty-body GET over the private origin socket. The receipt is consumed
   by this forwarding path; it is not a reusable browser credential.

A token-only thief cannot substitute a different holder key or forge the owner's
signature. A failed proof does not claim the owner's token. Someone copying a
complete valid proof may still race the owner; the system promises at most one
claim, not identification of the rightful sender of an identical packet. TLS and
same-origin application security remain necessary.

Spend identity comes from policy plus the token's 98-byte authenticator input,
not the holder signature or nonce. A fresh nonce or equivalent high-S/low-S
signature does not create another spend. Spend TTL extends to window end plus
30 seconds; it does not expire with the shorter nonce.

## Redis authority and component startup

The gateway has no Redis initialization, reset, reconnect or replica fallback
path. A trusted local stager must have installed an unused guard for the exact
policy and actual Redis `run_id`. On attachment, Lua atomically changes that
guard from `STAGED` to `ATTACHED` and records a random gateway-process owner.
A second gateway or same-generation restart cannot attach to that used guard.

The component namespace is separate from both regional state and future product
activation: `tf:holder:component:<service_id>`. The guard is `<namespace>:guard`;
spends are `<namespace>:spent:<generation_id>:<token-derived digest>`.
Guard fields are `phase`, `run_id`, `generation`, `policy`, `start`, `end`,
`last_now`, plus `owner` after attachment. The guard is not an expiring allowance.

Startup verifies Redis is a master, has snapshots and AOF disabled, has a finite
memory cap and uses `noeviction`. A claim checks the actual incarnation inside
Lua, rather than trusting a copied identity field. Its Redis TIME high-water
mark detects observed regression. The local process also compares observed wall
and monotonic progress and allows at most one second of drift between Redis and
gateway wall time on the same host. These are explicit single-host assumptions,
not clock synchronization or rollback-proof storage guarantees.

Missing/mismatched state, Redis command failure/timeout, uncertain or late claim
completion, or observed clock uncertainty closes the process to further work.
Every worker shares that terminal closure flag. Recovered connectivity or a
restored guard cannot reopen it. The synchronous Redis connection has 250 ms
caller-side startup and read/write timeouts and is not recreated after failure. Source
inspection found that the library's handshake timeout does not cover its initial
blocking Unix connect. One startup helper therefore opens only the connection,
behind a separate 250 ms caller deadline; it cannot attach a guard. A late result
is dropped, and a stalled helper ends when the refused CLI process exits. Request
workers do not create connection helpers. No claim retry
is issued. Admission quota remains the separate issuer ledger's authority.

**This staging interface is component-only.** The test harness stages only fresh
synthetic service/generation/key identities in a dedicated Redis deployment.
It is not the release admin service and is not exposed to browsers. An operator
must not manually restage an old generation after Redis loss. Durable tombstones,
supervisor leases, confirmed worker fencing and safe fresh activation belong to
Part 9; this stage does not establish them. Redis mutation by a privileged
operator is not treated as untrusted client input. `/health/ready` remains 503.

## Local process and fixed origin

Inside the Linux environment, using a canonical holder-v2 policy, independently
generated distinct context/nonce secrets and an already staged guard:

```text
tokenforge-gateway serve-local --policy /config/policy.json --context-key /private/gateway/context.key --nonce-key /private/gateway/nonce.key --redis-socket /run/redis/redis.sock --origin-socket /run/origin/resource.sock --socket-dir /run/gateway-public
```

The command opens `gateway.sock` in a canonical private `0700` directory and
sets the socket to `0600`. Key files must be regular, private `0600` files in a
canonical `0700` directory; symlinks, hard links and wrong lengths are refused.
The two 32-byte keys must be distinct. There is no automatic key generation.
Secret buffers are held in zeroizing wrappers; this does not promise erasure of
every compiler/OS copy.

The origin is one configured Unix socket in a private directory, with a fixed
`GET /v2/private/resource`, Host `protected-origin.local` and no body. No token,
proof, admission principal, browser cookie, forwarding identity or arbitrary
destination/header is sent upstream. Only status 200, `text/plain`, valid UTF-8
and a body of at most 65,536 bytes are returned as successful content. The public
response uses text/plain with UTF-8, no-store and nosniff.

Origin connection/response/body work has a combined two-second deadline. Origin
failure or uncertain delivery returns `RESOURCE_OUTCOME_UNCERTAIN`, preserving
the spend. A retry cannot refund or forward that token again. A process crash
after claim can lose access; exactly-once delivery and refunds are not promised.
The origin must be inaccessible directly from a public client. Filesystem mount
isolation provides this local boundary; full deployment/TLS integration follows.

There are four blocking workers, no application work queue and at most 32
accepted connections. Worker permits remain held through actual crypto/Redis/
origin work even if the HTTP peer disconnects. Hyper handles HTTP/1 parsing with
32 headers, an 8 KiB parser buffer, two-second header/body limits, a 65,536-byte
body limit and a ten-second connection lifetime. The authorization budget begins
when verification starts and lasts at most two seconds; it is separate from
the ingress and origin deadlines. Keepalive is disabled in this component mode.

Canonical Content-Length/application-json POST framing is required. Duplicate
headers, chunking, compression, query strings, absolute-form targets, cookies,
Authorization/proxy credentials and forwarding identity headers are refused.
The Host must match the configured gateway origin. No raw request, signature,
nonce content, token, private key or underlying exception is logged. TLS, CORS,
per-endpoint rate budgets and the full hostile-load campaign are later gates;
bounded workers alone are not an Internet DDoS claim.

## Verification and reproduction

After building/caching the toolchain and installing the locked test client as
described in [the product README](../README.md):

```powershell
node product/scripts/check-workspace.mjs
node product/scripts/check-gateway.mjs
node product/scripts/audit-rust.mjs --offline
```

The gateway script uses the cached immutable image
`redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe`.
If absent, explicitly fetch that digest before running offline. Each run creates
its own containers and synthetic Redis volume, publishes no TCP ports and uses
`--network=none`. Redis is memory-only. The test bridge, stager and independently
counted origin are outside the actual gateway child process. They must not be
copied into runtime images. The script cleans up only its uniquely named test
containers/volume and prints aggregate evidence.

Checks cover real issuance/finalization and holder redemption, token-only theft,
forged holder/nonce proofs, modified RSA authenticator, off-curve public keys,
identity/framing rejection, exact and changed-nonce replays, equivalent ECDSA
signatures, a 20-attempt copied-proof race, origin failure without refund, missing
guard/restore closure, second gateway refusal and Redis timeout closure.

Race reporting distinguishes replay refusals from busy requests: not all twenty
HTTP attempts necessarily reach the claim operation with only four workers.
Independent origin arrivals and Redis spend counts establish the observed
at-most-once behavior. The timeout test pauses real Redis and reports whether a
spend was observed; it does **not** claim that a committed claim ACK was lost.
That precise post-commit ACK-loss injection and the complete lifecycle/crash/
clock-boundary campaigns remain later acceptance work. No latency improvement,
deployed browser compatibility or whole-product readiness is claimed here.

Verified on 7 December 2026: 54 gateway integration assertions, three gateway
configuration tests, 11 ledger tests, six issuer-service tests and six protocol
groups passed; the 24-check issuer interoperability/restart suite also passed.
Formatting, deny-warning Clippy, build and startup refusal checks passed. Cached
cargo-audit reported zero vulnerabilities/warnings across 157 dependencies.

The recorded race had one success, three replay refusals, 16 busy responses and
one origin arrival. The final Redis timeout run observed one eventual spend but
zero origin arrivals, and the gateway remained closed after recovery. Earlier
runs observed no spend for that timeout; both outcomes are allowed, and neither
permits speculative forwarding. Full controlled post-commit ACK-loss testing
remains a later requirement. No additional benchmark or browser claim follows
from these results.
