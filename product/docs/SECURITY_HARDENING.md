# Local security hardening and evidence

This gate covers the holder product's local parsers, primitives, HTTP boundaries
and bounded hostile workloads. It is not a security audit. These component-stage
checks do not themselves establish deployed TLS acceptance. Subsequent packaged
TLS/native-browser evidence and the accepted freeze are recorded separately in
[DEPLOYMENT.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md) and [RELEASE_ACCEPTANCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md).
Legacy IP/ARC code is unchanged.

## Harness panic investigation

Part 9 observed a Rust test-harness exit 101 while issuer/gateway checks ran
together. Only its stderr byte count was retained. That historical occurrence
cannot be assigned an exact source line retrospectively. Twelve subsequent
paired runs passed; those passes alone were not considered a fix.

A targeted Linux Unix-socket reproducer then established a real defect in the
same harness: a server may write a complete, correctly framed `503 BUSY` response
and close while request bytes remain unread. `read_to_end` can collect the whole
response and still return `ConnectionReset`. The old helper unwrapped that error
and panicked. Worker overload/early rejection makes that transport behavior
plausible in the original race, but the missing original trace prevents claiming
the historical event was conclusively this branch.

The shared **test-only** HTTP client now reads a bounded HTTP/1.1 response frame,
requiring one canonical Content-Length and the entire declared body. It does not
wait for EOF after a complete frame. Unsupported transfer encoding, duplicate or
missing length, oversize, truncated headers/body, and reset/timeout before frame
completion remain failures. A write failure can count only as a complete framed
error response; it cannot become a successful resource delivery. Header/body
writes are combined. Deterministic tests reproduce the old reset error and prove
both complete-response handling and continued truncated-response refusal.

Gateway campaign diagnostics preserve the first failure, its public operation
phase and sanitized panic location after stderr drains (`close`, not `exit`).
Cleanup is bounded; an unresponsive harness requires forced cleanup and fails
the check instead of hanging indefinitely. Production claim deadlines/retries
are unchanged. Test telemetry does not substitute zero for unavailable evidence.

A distinct reproduced client-test defect used raw laptop time in nonce proof
construction. The test now uses the existing SDK's bounded client time helper;
gateway/Redis remain authoritative and accept no extra expiry grace.

## Slow request bodies and worker capacity

Before this change, four incomplete gateway bodies reserved all four crypto
workers; a valid prepare request returned 503. The issuer had the same ordering
with its single worker. Body readers now use the existing 32-connection cap,
two-second header/body deadlines and 64 KiB body bound **before** reserving crypto
capacity. Crypto capacity remains one issuer/four gateway workers, with no
unbounded work queue, and permits remain held until actual work finishes.

The maximum bounded body payload across 32 readers is 2 MiB, plus parser,
connection and runtime overhead. This is not a total-RSS bound. The hostile-mix
campaign records actual process RSS and file descriptors separately. Connection
exhaustion and CPU overload can still deny legitimate requests; this change
does not claim general denial-of-service immunity or production capacity.

## Canonical parser compatibility

The native HTTP campaign also demonstrated that Hyper correctly normalizes
identical duplicate Content-Length headers under general HTTP semantics. That
normalization hid duplicates from the application's stricter profile check.
`rust/transport` now checks the original bounded header prefix before Hyper:
at most 8 KiB, 32 unique case-insensitive header names and a two-second deadline.
Duplicate fields are rejected before normalization. The original bytes, including
any already-read body prefix, are replayed unchanged to Hyper. This is a narrow
rejection-only guard, not a replacement HTTP parser; the existing ten-second
outer connection deadline still includes this step. All three local HTTP
services use it. External TLS/proxy normalization still needs the deployment
gate's native tests.

The browser TextDecoder previously stripped a leading UTF-8 BOM. That allowed
the TypeScript decoder to accept bytes forbidden by the canonical contract and
rejected by Rust. The decoder now preserves the BOM so JSON parsing rejects it.
This is a conformance fix to the existing wire format, not a new protocol.

`check-parser.mjs` compares all message decoders with focused malformed cases
and two fixed seeds of 10,000 mutations each. These exercise duplicate/unknown
fields, whitespace, BOM, invalid UTF-8, wrong shapes, depth and size limits.
Acceptance refers to structural decoding, never authorization or a valid token.

The unmodified [pinned Wycheproof corpus](../fixtures/wycheproof/README.md) contains
262 public P-256/SHA-256/P1363 cases. Rust and Node WebCrypto must agree with the
declared valid/invalid results. Correct high-S signatures remain valid; changing
their representation cannot change the token-derived replay identity.

`check-parser-fuzz.mjs` runs one ten-minute seeded mutation target each for Rust
and TypeScript, with bounded generated inputs and explicit process budgets.
These are finite deterministic mutation campaigns, not coverage-guided fuzzing,
exhaustive exploration, a constant-time proof or a replacement for review.

## Native boundary and hostile-mix campaign

`check-hardening.mjs` drives real managed issuer/gateway HTTP, Redis and an
independently counted origin. It checks malformed framing, duplicate/misleading
headers, forbidden identity/forwarding headers, path/method confusion, invalid
UTF-8, oversized inputs, malformed P-256 SPKIs and invalid signatures/MACs.

The admin peer-credential probe deliberately relaxes **only synthetic tmpfs test
socket traversal permissions** after the real listener starts. A process under
UID 65534 must establish a socket connection but receive no admin result or
lifecycle change. Permissions are then restored. This checks the actual peer-UID
guard independently of the normal private-filesystem barrier. It changes no
host accounts or host directory permissions and is absent from runtime images.

A controlled 20-request crypto mix includes known honest/invalid requests while
eight peers hold incomplete bodies. Reports reconcile successful honest delivery
with independent origin arrivals and Redis spends; invalid requests must never
be accepted. BUSY is an explicit bounded refusal, not hidden success. One
positive owner request is also tested with slow peers, and later requests/fence
must work after slots drain. RSS/descriptor observations are tied to this small
debug-build workload, not extrapolated as release throughput or latency claims.

## Running and interpreting results

```sh
node product/scripts/check-workspace.mjs
node product/scripts/check-parser.mjs
node product/scripts/check-hardening.mjs
node product/scripts/check-gateway.mjs
node product/scripts/check-browser-journey.mjs
node product/scripts/check-parser-fuzz.mjs
```

Use the installed toolchain, Redis image and browser. Only the public pinned
test corpus/license was newly downloaded for this part; ordinary checks run
offline. Fuzzing intentionally takes approximately ten minutes with both
targets running together; wait for completion rather than repeatedly polling.

Aggregate development reports are ignored files under `product/evidence/`.
They carry actual results, source/time information and declared scope; they
never embed tokens, vouchers, proofs, raw private admission data or secret keys.
A missing report or an earlier PASS is not evidence a new run succeeded. Read
the actual process exit status and source identity. The clean final freeze and
its environment are recorded separately in [RELEASE_ACCEPTANCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md).

Actual CA/SNI failures, trusted TLS and native browser CORS across the packaged
deployment passed the separate deployment gate. Existing routed Chrome tests
cannot prove those properties. Firefox/WebKit support is not claimed without
execution. Matched performance/capacity results and release packaging are
recorded in [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md) and
[RELEASE_ACCEPTANCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md). Automatic operational
retention/pruning remains unimplemented; see [SUPPORTED_SCOPE.md](SUPPORTED_SCOPE.md).
