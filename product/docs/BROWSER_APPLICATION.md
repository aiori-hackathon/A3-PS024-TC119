# Browser SDK and Rust example application

Part 7 connects the TypeScript browser wallet to the actual Rust issuer,
verification gateway and protected application. The application serves compiled
assets and performs admission on the server. Node is build/test tooling only.
The IP/ARC/regional implementations remain unchanged.

This guide includes historical Part 7 component evidence. Subsequent packaged
TLS/native Chromium acceptance is in [DEPLOYMENT.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md) and the
frozen [release record](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md); current boundaries are summarized
in [SUPPORTED_SCOPE.md](SUPPORTED_SCOPE.md). Later source changes do not inherit
earlier browser receipts automatically.

## Integrating the SDK

Build with `node product/scripts/build-web.mjs` after installing the locked web
dependencies. Source exports are in `web/src/sdk.ts`; the standalone ESM bundle
is `web/dist/sdk.js`. The example bundle and static HTML/CSS live in that same
ignored build directory. No CDN, Node service or WASM runtime is required.

```typescript
const client = await createClient({ policy: approvedPolicy, onState: render });
await client.acquire({
  admit: async descriptor => registerWithYourAuthenticatedApp(descriptor),
  count: approvedPolicy.quota,
});
const text = await client.readResource();
```

The approved policy comes from a trusted application configuration. The SDK
validates it, retrieves the issuer configuration and requires an exact match;
it does not silently follow policy or origin changes. Issuer/gateway fetches use
`credentials: omit`, no referrer, no-store and redirect refusal. Responses have
a 65,536-byte cap and a five-second fetch deadline.

Acquisition creates a fresh nonextractable WebCrypto P-256 private key per token,
obtains its holder-bound challenge and prepares the pinned Privacy Pass client's
blinded requests. It retains the original key pairs, library instances, ordered
batch, voucher, registration/operation IDs and immutable descriptor in tab memory
before calling application admission. The application receives only the voucher
commitment, not its secret.

If a registration ACK or issuance response is lost, call `acquire` again with the
same count. The SDK uses the retained callback/descriptor and, after ACK receipt,
the exact retained issue envelope. No automatic network retry, reblinding,
replacement grant or new holder keys occurs. Finalization keeps completed item
state and releases the wallet only after the whole batch verifies. A terminal
cryptographic failure is refused rather than replaced with a fresh issuance.
Concurrent SDK operations are rejected locally.

`readResource` obtains and validates a new nonce, signs the frozen proof and
removes that wallet entry **before dispatching redemption**. It never retries
redemption or restores a token after uncertain delivery. A nonce-stage failure
does not dispatch redemption and leaves the entry available. A confirmed refusal
is shown as refused; transport/resource uncertainty after dispatch is shown as
`resource-outcome-uncertain`. Local wallet count is not issuer quota authority.

States include ready, acquiring, usable, issuance-retry-available, expired,
refused, resource-outcome-uncertain and disposed. `dispose` discards references
and prevents in-flight work from publishing a recovered wallet.

Client proof construction permits at most one second of future nonce skew using
the gateway's issued timestamp as a bounded time estimate. Larger differences
are refused. This fixes observed browser/gateway clock skew without changing
proof bytes, MACs or the gateway/Redis's strict authorization/expiry checks.

Reload/tab close loses wallet and pending blinding state. There is no storage export/import,
IndexedDB wallet, reload recovery, automatic refund or rotation migration.
Nonextractability prevents ordinary private-key export, not same-origin malicious
code invoking signing. Do not expose the client/keys through debug globals.

## Application authentication and admission

The example app uses a finite, operator-provisioned private inventory:

```json
{"accounts":[{"code_hash":"<SHA256 of the UTF-8 64-hex-character access code>","principal":"<32 lowercase hex characters>"}]}
```

The actual file must be bounded canonical JSON, a regular `0600` file in a
canonical private `0700` directory. Generate codes from 32 CSPRNG bytes; do not
substitute weak human passwords. The file contains hashes and stable server-side
principals, never plaintext codes. At most 32 inventory rows are accepted.
Several codes may map to the **same** principal.

Codes are reusable sign-in credentials for that preassigned principal, not
one-time enrollment vouchers or a public identity-creation API. Code reuse,
another browser profile, session restart and alias codes do not create a new
principal or refill the issuer's real-window quota. Theft of a code before
admission remains an authentication/allowance-theft boundary; holder binding is
not a cure for compromised application credentials. A real integrator should
replace this finite example authentication with its own trusted identity system.

Login creates a random session and separate CSRF secret. The host-only
`__Host-tokenforge-session` cookie has Secure, HttpOnly, SameSite=Strict and
Path=/, with no Domain. Sessions last at most 15 minutes and end at the policy
boundary. There are at most 128 sessions globally and four per principal. They
are in memory: app restart logs users out but leaves inventory identity and
issuer allocations unchanged. Reauthentication can resume the retained admission
operation in a surviving tab. Sign out discards this tab's wallet.

| App route | Responsibility |
| --- | --- |
| `GET /app/config` | Approved policy; no session secret or inventory |
| `POST /app/login` | Authenticate one provisioned access code; issue session |
| `GET /app/session` | Return that session's CSRF secret/expiry, not its principal |
| `POST /app/admit` | Validate CSRF and descriptor, derive principal from session and privately register the grant |
| `POST /app/logout` | Validate CSRF, invalidate session and clear cookie |

The frontend confirms logout only after a successful HTTP response. HTTP
refusals and transport/deadline uncertainty preserve this tab's wallet and
explicitly leave server logout unconfirmed. A lost response can follow actual
session revocation; reload queries the server's session state but still loses
the tab wallet. Confirmed logout discards the wallet without requesting another
client configuration; the next explicit sign-in initializes a fresh empty
client, and server-side allocation remains charged.

State-changing app requests require exact app Origin and application/json.
Admission/logout additionally require the session and its CSRF header; comparison
uses the constant-time helper. The browser sends only `GrantDescriptor` to admit.
It cannot submit `RegisterGrant`, assert another principal or access inventory.
The app never holds its session mutex across issuer I/O. Identical registration
is recovered by the issuer's durable ACK logic. Private RPC has bounded framing,
body size and a three-second combined connect/response/body deadline.

## Three public origins and separate private sockets

The Rust example app also supplies the small trusted frontend routing adapter
needed for this vertical slice. The public Unix socket accepts only three
configured Host authorities: application, issuer and gateway. A future trusted
TLS frontend must preserve Host and send traffic to this socket.

For the issuer/gateway authorities, the adapter permits only the frozen public
holder routes. It rejects application cookies/Authorization, strips other browser
headers and forwards only the fixed method/path, canonical body and fixed Host
over the configured issuer/gateway sockets. It never exposes private admission,
an arbitrary destination, an HTTP CONNECT tunnel or the protected origin.
Issuer/gateway errors retain the frozen holder error envelope.

CORS is owned at this trusted routing edge: only the configured application
origin is allowed, with exact route methods and the content-type request header.
No wildcard or Access-Control-Allow-Credentials is emitted on holder responses.
Application authentication routes do not grant cross-origin access. CSP allows
only local scripts/styles and the approved issuer/gateway connections; it blocks
framing, inline scripts, base URL changes and other default sources. Content is
rendered using textContent, not HTML injection. No token, code, session, principal,
voucher, proof or private key is logged.

The protected resource is a **different permissioned socket**, serving only the
fixed private GET to the gateway. A private aggregate evidence route reports
resource arrivals and admission-call counts for verification; it is absent from
the public route map. It contains no per-user history. Public access to the
resource path is refused. Directory mounts must preserve this separation.

Inside Linux, after explicit issuer provisioning and component guard staging:

```text
tokenforge-example-app serve-local --policy /config/policy.json --app-origin https://app.example --inventory /private/app/inventory.json --assets /assets --admission-socket /run/issuer-admission/admission.sock --issuer-socket /run/issuer-public/issuer.sock --gateway-socket /run/gateway/gateway.sock --public-dir /run/app-public --origin-dir /run/app-origin
```

The app binds `app.sock` and `resource.sock` separately at mode `0600` in
canonical `0700` directories. It refuses existing socket paths. HTTP/1 uses
bounded connections, header/body/parser limits and deadlines. Public and private
listeners each cap accepted connections at 32. There is no public reset, code
provisioning, admin activation or runtime Node process. This standalone app
listener reports readiness unavailable; managed issuer/gateway authority is
implemented separately as described in [LIFECYCLE.md](LIFECYCLE.md).

## Verification boundary

From the repository root:

```powershell
npm.cmd --prefix product/web run typecheck
node product/scripts/build-web.mjs
node product/scripts/check-workspace.mjs
node product/scripts/check-browser-journey.mjs
```

The browser check uses installed Chrome/Edge and a pinned network-disabled Redis
test deployment. A test-only transport bridge fulfills controlled HTTPS URLs
through the actual Rust public edge and its real downstream sockets. This tests
the actual frontend/SDK in a real browser, with native WebCrypto and cookie
behavior. **It does not establish DNS, certificate trust, network TLS or deployed
CORS acceptance.** Browser request fulfillment bypasses native preflight traffic;
the Rust edge's exact preflight policy is tested directly through the bridge.
No certificate-verification bypass flag is enabled. Subsequent verified
TLS/native-browser/network checks are recorded in [DEPLOYMENT.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md);
they are separate evidence, not properties established by this routing bridge.

The test bridge provisions only synthetic fresh identities, retains credentials
in private test memory, outputs aggregate results and cleans up its containers
and volume. It injects response loss only after the real backend responded, so
exact descriptor/envelope retries can be checked against actual committed work.
It also checks resource delivery/uncertainty, no automatic redemption retry,
quota preservation after reload/alias sign-in, CSRF and public-origin isolation.
The test harness/stager must not ship in runtime images. Subsequent crash,
hostile-load, lifecycle and benchmark evidence is indexed in
[RELEASE_ACCEPTANCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md), with its actual source identities.

Verified on 7 December 2026: 28 Chrome 158.0.8127.108 journey assertions and six
SDK clock-boundary checks passed. Two Rust auth tests and all existing gateway,
ledger, issuer-service and protocol tests passed, along with the 54-check real
gateway integration suite. Formatting, Clippy, build, TypeScript and bundling
passed. Rust cached audit reported zero vulnerabilities/warnings across 157
dependencies; npm audit also reported zero vulnerabilities.

The Part 7 journey's independent origin count was four: three requests from
the first principal (one response deliberately lost) and one from a separate
admitted principal. Reload/alias acquisition refusals made no resource arrivals.
The rendered UI was visually inspected at that stage. Those results retain the
controlled-transport limitations above; they did not themselves close deployed
TLS/CORS or full lifecycle gates.

### Finals F01 follow-up, 11 December 2026

The focused `npm.cmd --prefix product/web run test:logout` check passed 53
assertions against the actual frontend entry point with synthetic DOM, wallet
and session transport. It covers success, HTTP 403/500, transport loss before
and after simulated revocation, timeout and sign-in after logout.

The extended real Chrome/Rust routing-bridge journey passed 38 assertions,
including HTTP-refusal injection with a still-valid real session, a deliberately
lost successful Rust logout reply with actual session revocation, reload session
resolution, and sign-in after acknowledged logout without quota refill. Four
independent resource deliveries remained unchanged by these failure tests.
Typecheck, bundling and all 139 contract checks passed. These are source-change
checks; the existing native-TLS frozen bundle retains its original identity.
