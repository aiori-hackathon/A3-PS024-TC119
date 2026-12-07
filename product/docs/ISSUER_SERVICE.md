# Rust issuer component

Current update: [managed lifecycle](LIFECYCLE.md) is now implemented separately
from this component mode. A standalone issuer command refuses managed ledgers;
only managed startup binds their live authority. Recovery evidence is in
[ISSUER_RECOVERY.md](ISSUER_RECOVERY.md); the browser SDK is also implemented.

The issuer now has real Type 2 signing and HTTP/1 request handling. This is the
local component stage of the standalone product; gateway activation, browser SDK,
TLS deployment and the full recovery campaign are subsequent steps. It does not
change the regional services under `src/`.

## Boundaries and commands

The binary deliberately offers `serve-local`, not an unrestricted TCP server.
Two permissioned Unix socket directories must be mounted separately:

| Socket | Caller | Routes |
| --- | --- | --- |
| `PUBLIC_DIR/issuer.sock` | Future trusted TLS frontend proxy; local integration checks now | `GET /v2/holder/config`, `POST /v2/holder/issue`, `GET /health/live`, `GET /health/ready` |
| `PRIVATE_DIR/admission.sock` | Trusted application backend deriving an authenticated principal | `POST /v2/private/register-grant` |

Socket directories are canonical absolute Linux paths with mode `0700`; sockets
are `0600`. File permissions and separate mounts are the private admission
authorization boundary. This does not authenticate end users: the application
must derive the principal from its own authenticated, CSRF-protected session.
Do not mount the admission directory, ledger or secrets in a public proxy or
untrusted container. Do not forward private admission through the public socket.

Commands have fixed option order and run inside the Linux environment:

```text
tokenforge-issuer keygen --secrets-dir /private/issuer-secrets
tokenforge-issuer init --state-dir /private/issuer-state --policy /config/policy.json --key /private/issuer-secrets/issuer-key.der
tokenforge-issuer serve-local --state-dir /private/issuer-state --policy /config/policy.json --key /private/issuer-secrets/issuer-key.der --public-socket-dir /run/issuer-public --admission-socket-dir /run/issuer-admission
```

`keygen` creates an RSA-2048 private key in canonical PKCS#8 and the corresponding
PSS SPKI file, with create-new semantics and file/directory synchronization.
Supply the actual approved public SPKI/key ID and real window in a canonical
holder-v2 `Policy` before `init`. The later administration/deployment steps will
provide the operator provisioning workflow; the commands above are the component
interface, not a completed deployment quickstart.

`init` verifies the key-policy match before explicitly creating a ledger.
`serve-local` only opens existing state. Neither missing keys nor databases cause
automatic regeneration. Partial provisioning is an operator investigation, not
permission to delete state and retry. Existing socket paths are refused, never
silently unlinked. A trusted supervisor must confirm the owning process exited
before removing a stale socket. The synthetic test supervisor does this after
waiting for its child; runtime supervision is later work.

`/health/live` reports process liveness. `/health/ready` intentionally returns
503 `DEPENDENCY_UNCERTAIN`: this stage cannot prove gateway/Redis continuity or
whole-product activation. Local issuance is available for component integration
only. Do not publish it or represent it as an activated product deployment.

## Signing and durable response ordering

1. Parse the bounded, canonical holder-v2 envelope; validate type, full policy
   binding, batch count/order/digest, representatives and voucher commitment.
2. Compare the grant against the private pre-registration. Atomically reserve
   the existing allocation and persist the exact ordered blinded batch.
3. If that authorized operation already has a completed batch, validate and
   return it. A changed envelope never selects a different stored result.
4. Otherwise sign the entire batch using the pinned `blind-rsa-signatures`
   0.19.0 SHA-384/PSS deterministic-message suite. The adapter strips the RFC
   request framing only after validation. The dependency performs randomized
   internal RSA blinding and a public-operation self-check. No custom RSA
   arithmetic or key reuse with another signing protocol is introduced.
5. Recheck server time, window and issuer retirement after signing. Atomically
   store the entire ordered `IssueResponse` and mark its operation `COMPLETED`.
6. Only after commit succeeds can HTTP return status 200 and success bytes.

The quota allocation belongs to registration. Issuance and retries never debit
another allowance, refund a reservation or create a new operation. No SQL
transaction remains open during RSA computation. A first issuance uses one
reservation commit and one completion commit; a cached retry observes time and
authorization without re-signing. The result lookup does not add another write
transaction. Entire-batch success avoids exposing a partially signed allowance.

A still-valid `RESERVED` operation can be recomputed with the same key and exact
requests. Normal issuer-process restart and stored-result retrieval are tested
here. The kill-at-every-stage, disk-failure and lost-response campaigns belong to
the later recovery part. This code is not evidence of tested power-loss recovery.
Gateway/Redis continuity must be established by future lifecycle control before
any same-generation product resumption. A gateway restart is not an issuer-only
restart and cannot use this continuation rule.

Private keys are imported only from canonical, size-bounded, regular `0600`
files in a `0700` directory, with no symlinks or hard links. Import validates the
key and approved PSS identity. Temporary DER buffers use `Zeroizing`; dependency
key types own their private components. This does not claim zeroization of every
OS/compiler/library copy. Secrets stay outside SQLite and image layers.

## HTTP resource limits and privacy

- Hyper parses HTTP/1; the implementation does not invent an HTTP parser.
- At most 32 accepted connections across both sockets; one work permit shared
  by registration/signing, with no application job queue. Saturation returns
  `BUSY` or `ISSUANCE_BUSY` rather than reserving another grant.
- Two-second header and body deadlines, ten-second connection lifetime, 32
  headers and an 8 KiB parser buffer. JSON body limit 65,536 bytes before parsing.
- Explicit canonical `Content-Length` and `application/json` for POST. Reject
  chunking, compression, duplicate headers, noncanonical JSON, query strings,
  absolute-form targets and unexpected methods/routes.
- Require the policy issuer Host on public requests and
  `issuer-admission.local` on private requests. Reject cookies, Authorization,
  proxy credentials and forwarding identity headers on both sockets.
- Responses use `no-store`, JSON content type and `nosniff`. No body, voucher,
  private key, principal, signature or underlying exception is logged.
- Keepalive is disabled for this initial component. Connection reuse and matched
  performance measurements will be introduced deliberately, not inferred from
  these checks. TLS, CORS and browser delivery are not implemented by this socket
  adapter; the public deployment must add the planned trusted boundary.

A blocking worker retains its capacity permit when a peer disconnects or the
connection times out. It can finish the durable operation; the client may retry
only its exact retained issuance envelope. Closing an HTTP connection cannot
spawn unbounded detached signers or undo already committed consumption. A stuck
private operation can reduce availability; it does not authorize a second writer.

## Reproduce the component checks

After the setup in [the product README](../README.md), from the repository root:

```powershell
node product/scripts/check-workspace.mjs
node product/scripts/check-issuer.mjs
node product/scripts/check-ledger-persistence.mjs
node product/scripts/audit-rust.mjs --offline
```

The workspace script also builds the **test-only** `issuer-harness` example.
The Node check sends private synthetic envelopes through its stdin bridge inside
a network-disabled container. The bridge starts the actual issuer binary and
calls its two Unix HTTP sockets. It is not an alternate signer or a product
control API and must not be included in runtime images.

The pinned Cloudflare TypeScript client creates three distinct blinded requests,
finalizes the Rust HTTP responses and independently verifies their signatures.
The check also exercises stable ACK/result retries, stolen-voucher substitution,
quota continuity after actual issuer process restart and HTTP identity isolation.
It prints only aggregate results. Browser holder preparation/redemption and
gateway replay enforcement are outside this component check.

Verified on 7 December 2026: 24 TypeScript/HTTP assertions, six service tests,
11 ledger tests, six protocol groups and both separate-container persistence
phases passed. Formatting, deny-warning Clippy, build and startup refusal passed;
cached cargo-audit found zero vulnerabilities across 123 dependencies. This is a
cached advisory snapshot; refresh before release. There is no latency benchmark
or complete product-readiness claim in these results.

Test process creation is isolated from unrelated test ledgers: Linux
[file locks can be shared by inherited descriptors](https://man7.org/linux/man-pages/man2/flock.2.html).
Without isolation, parallel fork/exec briefly caused safe `AlreadyOpen` refusals
in immediate-reopen assertions. Runtime lock checks were not relaxed. Ordinary
ledger cases and the explicit registration race still exercise concurrency.
