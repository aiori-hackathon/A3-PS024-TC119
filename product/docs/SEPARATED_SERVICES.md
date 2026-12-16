# T02: separate service components

This transitional fixture separates the existing Rust issuer and one gateway,
the Rust application/admission edge and the protected resource into distinct
containers. Redis and a TypeScript SDK actor are also separate containers.
The approved two-gateway lifecycle in [TOPOLOGY_DESIGN.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/TOPOLOGY_DESIGN.md)
is T03, not a capability supplied by this fixture.

## Service extraction

`tokenforge-example-app` now has two additional fixed commands:

```text
serve-app --policy FILE --app-origin HTTPS_ORIGIN --inventory FILE --assets DIR --admission-socket FILE --issuer-socket FILE --gateway-socket FILE --public-dir ABS_DIR
serve-origin --origin-dir ABS_DIR
```

`serve-app` starts only the public app/admission routing listener. It does not
create a resource socket and does not require access to the origin volume.
`serve-origin` loads no policy, inventory, application session, issuer key or
SQLite ledger. It serves one fixed private GET resource and aggregate evidence
through a permissioned Unix socket. Both commands refuse unexpected arguments
and existing socket collisions instead of unlinking a possible live listener.

The original combined `serve-local` remains for historical component tests and
the accepted compact fallback; it is not renamed to imply separate roles.
Issuer and gateway use their existing standalone component commands in T02.
No token bytes, proof format, principal/window rules, signing implementation,
SQLite durability setting or public endpoint contract was changed.

## Disposable end-to-end check

Prerequisites: Docker Desktop Linux engine, cached pinned Rust toolchain and
Redis/Node images, built current Rust debug binaries/examples, built web SDK
and its existing dependencies. No container image is pulled by the check.

From the repository root:

```powershell
node product/scripts/check-workspace.mjs
node product/scripts/check-separated-services.mjs
```

The workspace check builds the test-only `separated-fixture` example as well as
the service binaries. On first preparation it can take time. The service check
uses a uniquely named disposable volume and containers, publishes no ports,
runs runtime roles as UID 10001 with read-only roots and no network, and mounts
only each role's required volume subdirectories. A one-time root helper sets
ownership of the new disposable volume; it does not run any service as root.

The real SDK actor uses a bounded test-only HTTP-over-Unix-socket fetch adapter
to reach the application edge. That edge routes approved issuer/gateway paths.
The fixture therefore demonstrates real SDK/crypto/HTTP/service separation,
not native-browser TLS, a common forward proxy or the final five-client UI.
The native-browser integration remains a separate check.

The check exercises acquisition with a deliberately discarded completed issuer
response, confirmed issuer process shutdown, retained-envelope retry against a
new issuer container with the same ledger/key, actual resource delivery, reused
request refusal without another origin arrival, alias refill refusal, origin
unavailability without automatic refund, and confirmed service shutdown.
The original gateway/Redis container identities and start times are retained
around issuer restart. This supports this controlled component fixture's
continuity; it does not establish the future two-member managed authority.

The actor has only the public app socket volume, the SDK/contracts and its test
script. It cannot connect to origin, private issuer registration, Redis or
issuer state because those private volumes are absent. Public-route checks
also confirm that the app cannot forward private resource/control paths.
The trusted fixture provisioner/observer is a separate temporary operator
helper, not a route exposed to the actor or a packaged production service.

## Observations and failure handling

The separate resource records `protected_requests_received` before validating a
resource-path request and `resources_served` when constructing a successful
response. These count server handling, not proof that the client received the
response. The actor's successful SDK read supplies the separate delivery check.
The private evidence read does not increment resource counters. No tokens,
keys, cookies, grant bodies or identifying request contents are logged.

The service check writes ignored `product/evidence/topology-t02.json` atomically
after cleanup, including named assertions, cleanup outcome, source revision and
a selected-source fingerprint. This is development evidence, not a clean
release attestation or complete build-reproducibility proof. A failed assertion
is FAIL; unconfirmed cleanup cannot be PASS. Inspect execution time and scope
before presenting a retained report.

T02's shutdown confirmation uses actual container process exit. It must not be
represented as the T03 multi-member fencing protocol or as evidence that an
already-forwarded origin effect was reversed. Standalone component guards do
not acquire the planned coordinator/member lease guarantees simply because
the components now live in separate containers. Use this fixture for extraction
acceptance only; keep the accepted release untouched until T06 replacement
acceptance.
