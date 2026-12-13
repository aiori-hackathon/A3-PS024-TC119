> Historical compact deployment. Use [FINALS_TOPOLOGY_RUNBOOK.md](FINALS_TOPOLOGY_RUNBOOK.md) and [TOPOLOGY_RELEASE_ACCEPTANCE.md](TOPOLOGY_RELEASE_ACCEPTANCE.md) for the separate five-client replacement.

# Single-host Docker deployment

This bundle separates the TLS proxy, Rust application/protected origin,
managed Rust issuer/gateway, and memory-only Redis. The managed roles still
share one process; this is not distributed fencing or high availability.
The browser wallet remains tab-local TypeScript/WebCrypto. No Node runtime,
compiler or test harness is shipped in the application image.

**Current local validation:** the repaired Docker environment passed activation,
37 real TLS/container checks and 31 native Chrome browser assertions, including
quota/replay refusal and sixty seconds of idle readiness. The optimized Part 12
campaigns also passed. These are finite local observations, not a guarantee of
future clock stability, universal browser support or high availability. The
final offline rehearsal and release freeze remain Part 14 work. Runtime clock,
lease and dependency checks remain authoritative and unchanged.

## Build once with internet

Requirements: Docker Desktop Linux engine (or Linux Docker), Node 24, `rg`, the
cached product Rust toolchain/Cargo dependencies, and the locked web dependencies.
The first image build downloads digest-pinned Debian/Nginx bases and Debian's
current certificate tools. Subsequent offline execution uses exported images,
not an online rebuild.

From the repository root:

```powershell
node product/scripts/build-release.mjs
node product/scripts/check-deployment.mjs
```

The builder compiles optimized production binaries and browser assets, then
copies an explicit four-binary/four-asset allowlist into a small runtime image.
Keys, fixture/test executables, Cargo, Node, source trees, ledgers and inventory
are outside that image context. Base digests are in `deploy/images.json`.
`product/.runtime/release-build.json` records actual image IDs, binary hashes,
package inventories, parent commit and dirty-tree status. It is an inventory,
not a vulnerability audit, signature or reproducible-build attestation. Debian
package installation is frozen by the resulting image ID; an uncached rebuild
can receive newer patched packages. Review and regenerate the bundle deliberately.

The old `nginx:stable-bookworm` tag was inspected but is not the selected TLS
base. The selected current stable image is pinned by its resolved digest.

## Provision and start

For portable `docker save`/`load`, Redis also gets the dedicated local tag
`tokenforge-product-redis:finals`. Its source registry digest stays in the base
pin record and its exact local image ID is checked, just like the Rust/TLS
images. Offline startup does not depend on registry digest metadata surviving
an image archive. A tag pointing to another bundled image is also refused.

```powershell
node product/scripts/deploy.mjs init
node product/scripts/deploy.mjs start
node product/scripts/deploy.mjs codes
node product/scripts/deploy.mjs activate
node product/scripts/deploy.mjs status
```

`init` creates only named volumes in the `tokenforge-product` project. A bounded
root bootstrap can change ownership/mode of **unused root-owned volumes only**;
all cryptography and ordinary services run as UID/GID 10001. Provisioning refuses
existing or partial contents. It creates real RSA/holder-context/nonce keys,
five finite application principals and one alias for client 1, private inventory,
a durable ledger, and a STAGED generation. Login codes are different from
issuance vouchers. `codes` explicitly prints private login credentials; do not
record/share its output as public evidence.

The real quota window is the current fixed fifteen-minute epoch, at five uses
per authenticated principal. It is not fifteen minutes from clicking Start.
No script changes clock time or creates a fresh quota just to restart a process.

`start` requires all project services stopped. It checks the offline STAGED
ledger, removes only known stale socket files, creates fresh containers, and
waits for actual startup markers. It starts Redis and application/origin before
the managed runtime, then TLS. It does not activate anything. Repeated container
startup cannot resume an already consumed ACTIVE generation. Services have no
automatic restart policy and no inactivity shutdown timer.

`activate` first performs the one-minute VM clock observation. A detected
rollback refuses activation. Even a passing observation cannot guarantee future
clock stability: the runtime's strict checks, leases and Redis scripts remain
authoritative. Clock/dependency uncertainty closes the generation. `status`
reports durable state; ACTIVE alone is not an end-to-end readiness certificate.
Deployment uses `check-benchmark-clock.mjs --runtime`: the observer is part of
the bundled Rust operator, so no Node Docker image is required. The developer
benchmark's default Node-based clock observation remains a separate option.

## TLS and browser trust

The only published listener is `127.0.0.1:8443`. The three origins are:

- `https://app.localhost:8443`
- `https://issuer.localhost:8443`
- `https://gateway.localhost:8443`

They must resolve to loopback. If the platform resolver does not resolve these
names, explicitly add those three names to its loopback hosts entry. Do not
redirect them to another server or use a proxy that changes the approved Host.

Provisioning exports only the public development CA to
`product/.runtime/tokenforge-product/ca.crt`. **No certificate store is changed
automatically.** To use a normal browser, explicitly trust that CA for your
development profile/user following the browser/platform's certificate import
procedure. Confirm its SHA-256 fingerprint against your local CA file first.
Remove that trust when finished. Never bypass certificate validation or trust
an unverified CA from another team's bundle. Native Node TLS checks use this
explicit CA file without changing OS/browser trust.

### Reproduce native browser acceptance without changing ordinary trust

With port 8443 free, cached deployment/Node images, Node 24 and installed Chrome
or Edge:

```powershell
node product/scripts/check-native-deployment.mjs
node product/scripts/verify-native-deployment.mjs
```

The checker uses a fresh `tokenforge-check-*` deployment and disposable browser
profile. It verifies the exported CA against the operator's public CA, first
proves native certificate refusal, then adds only that CA to the temporary
profile's Chromium certificate database. It refuses an unknown database schema
or existing profile certificate inventory. Chromium's profile-local service is
described in its [profile service factory](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/net/server_certificate_database_service_factory.cc).
This helper is test tooling tied to the checked schema, not a stable Chromium
import API or a change to the application's trust policy.

The browser uses real DNS/loopback HTTPS, TLS 1.3, Nginx, Rust services and Redis.
It does not ignore certificate errors, fulfill browser requests, install a
Windows root, change normal browser profiles or use a mock transport. Network
events are observed read-only through Chrome to include native CORS preflights.
Removal of the profile CA must restore native certificate refusal before cleanup.
The temporary profile and only the checker-owned volumes are removed afterward.

Native checks cover login, five-token acquisition, protected delivery, copied
request replay, quota after exhaustion/reload/alias login, an independent honest
principal, cookie/credential boundaries, logout, a sixty-second idle interval
and explicit acknowledged fencing. Origin arrivals and real Redis spends are
independently reconciled. This is not fault recovery, browser timing or an
extended availability test. A check may wait for the next real quota epoch if
too little of the current fixed window remains; it never moves the clock or
refills an existing principal's allowance.

Evidence is ignored `product/evidence/native-deployment-check.json` with a
SHA-256 sidecar. The verifier checks integrity and recorded invariants; it is
not an independent attestation. Only credential-free metadata is retained.
The successful Chrome 158 run recorded 31 assertions, seven origin deliveries,
seven spends and 42 native preflight requests. Earlier setup failures were
corrected before this PASS; neither certificate refusal nor missing high-level
automation events were treated as a service success.

The local CA private key and login codes remain in the operator-only volume;
only the leaf key/certificate reach Nginx. The CA lasts 90 days and the leaf
30 days. Certificate renewal is an explicit operator maintenance action, not a
public endpoint or implemented auto-renewal feature.
The TLS certificate keys are separate from the RSA-2048 Privacy Pass issuer
key; certificate generation does not change the frozen token cryptography.

Nginx allows TLS 1.3, rejects unknown SNI and mismatched SNI/Host, preserves the
approved Host, forwards only to the Rust routing socket and disables upstream
retries, caches and body buffering. It never selects an upstream from a user
header. Framing, body/header/time bounds and Rust canonical validation both
apply; TLS proxy normalization is part of the tested boundary. CORS and app
session/CSRF rules remain owned by Rust. Raw HTTP/access logs are disabled.
Reference behavior: [Nginx SSL module](https://nginx.org/en/docs/http/ngx_http_ssl_module.html)
and [proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

## Stop, recover and rotate

```powershell
node product/scripts/deploy.mjs stop
node product/scripts/deploy.mjs rotate
node product/scripts/deploy.mjs start
node product/scripts/deploy.mjs activate
```

`stop` attempts a real fence ACK before stopping the trusted owner process and
waiting for container shutdown. If fencing is unavailable, it reports no ACK;
process termination is not presented as an acknowledged graceful fence.
SIGINT gives the runtime its normal fence/drain path, with a finite Docker grace.

`rotate` requires all project containers stopped. It acquires exclusive ledger
ownership, explicitly retires the old generation, generates fresh RSA/context/
nonce keys and stages a successor. It keeps the same real epoch/allocation if
still inside the old window; it advances only to an actually elapsed subsequent
epoch. The identity inventory and ledger persist. Issuer and holder keys are
generation-specific; old history is not overwritten. No overlapping acceptance
or refund of already allocated quota is introduced.

A partial rotation leaves its files/state for inspection. In particular, a
crash after durable staging but before policy-file replacement can leave
`/config/next-policy.json`; startup must refuse mismatched state. There is no
automatic rollback, reset or repair. Preserve the ledger/key volumes and use
the underlying private lifecycle commands after inspecting the exact generation.
Never restore an old ledger snapshot as if it contained complete anti-reissue
history. Backup/restore and multi-host recovery are not supplied by image export.

## Export and import without internet

```powershell
node product/scripts/deploy.mjs export
node product/scripts/deploy.mjs import PATH_TO_OFFLINE_DIRECTORY
```

Export writes `images.tar` and a SHA-256 manifest under the project's ignored
`offline` directory. It contains runtime, TLS and Redis images and inventories,
**no private volumes or current users' credentials**. Copy the repository's
deployment/operator scripts alongside that directory. Node and Docker must
already exist on the destination laptop; no npm installation is needed to run
the deployment CLI itself.

Import checks the tar checksum and matching deployment files, loads the images,
then verifies actual image IDs before provisioning. It requires project services
stopped. Integrity hashes do not authenticate an untrusted author: import only
a bundle from a trusted source. A new machine runs `init` and creates its own
keys/CA/codes; image import does not restore an existing service's authority.

For a complete portable directory from a clean code freeze:

```powershell
node product/scripts/build-release.mjs
node product/scripts/package-release.mjs
node product/scripts/verify-release.mjs BUNDLE_DIRECTORY
```

The packager requires clean committed product source and images built from that
exact commit. It adds the two Node built-in deployment scripts, pinned Compose
configuration, public guides and verified earlier evidence to the image archive.
It excludes private volumes, CA keys, login codes and browser profiles. The
result and its immutable file manifest are under ignored `.runtime/releases/`;
`product/evidence/release-latest.json` identifies the output. Node, Docker and
a browser must already be installed; no compiler/npm install is required to
start the exported runtime. See [FINAL_DEMO.md](FINAL_DEMO.md) for actual commands.

Do not run `docker compose down -v` against an authoritative deployment: that
would destroy quota/recovery history. The deployment CLI supplies no reset
command. Integration tests use a separate random `tokenforge-check-*` project
and remove only their own synthetic volumes after stopping all their containers.

`check-deployment.mjs` records actual native Node TLS, SNI/Host, CORS, framing,
private-route and image/mount boundary checks in ignored
`product/evidence/deployment-check.json`. The separate native-browser check
records actual trusted HTTPS and a finite idle observation; Part 12 retains
its own performance evidence. Final offline rehearsal and extended/other-browser
coverage remain separate; do not infer them from a TLS-boundary PASS.
