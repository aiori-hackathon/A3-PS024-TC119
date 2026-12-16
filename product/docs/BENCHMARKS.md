# Reproduce the local release benchmarks

These tools measure the optimized holder-v2 implementation without changing its
authorization rules. They are private test tools, excluded from runtime images.
They require the already cached Rust toolchain, Linux Node 24.22.1 and pinned
Redis images, installed `product/web` dependencies, Docker Desktop's Linux
engine and `rg`. No image pull, dependency installation or public listener is
performed by the campaign.

From the repository root:

```powershell
node --test product/scripts/check-benchmark.mjs
node product/scripts/build-benchmark.mjs
node product/scripts/benchmark.mjs
```

The campaign first runs a one-minute clock preflight. A backwards VM wall-clock
step stops gateway/load scoring and writes INCONCLUSIVE with explicit NOT_RUN
entries; it does not change the production rollback check. To inspect the clock
alone, run `node product/scripts/check-benchmark-clock.mjs` (exit 2 on a detected
rollback). For the separately scoped monotonic crypto comparison, run
`node product/scripts/benchmark.mjs --primitives-only`. That report remains
overall INCONCLUSIVE for gateway/release acceptance and retains the clock result.
`--pilot-only` is an unscored diagnostic, not performance acceptance.
An overall INCONCLUSIVE report exits 2; exit 0 is reserved for a completed PASS
campaign or an explicitly unscored successful pilot.

Verify the generated evidence without rerunning the workload:

```powershell
node product/scripts/verify-benchmark.mjs product/evidence/benchmark-RUN_DIRECTORY
node product/scripts/verify-benchmark.mjs product/evidence/benchmark-RUN_DIRECTORY --require-pass
```

The verifier checks every manifest file hash, cross-file consistency, raw
primitive samples, every paired ratio and reported quantile. `--require-pass`
exits 2 for an inconclusive report. These are integrity checks, not signatures
or independent proof that an untrusted author executed a workload.

The build can take several minutes the first time. Cargo uses the existing
cache, `--locked --offline` and release optimization. Rebuild after Rust,
contract or fixture changes: the campaign refuses source/binary hashes that do
not match `product/evidence/benchmark-build.json`. This detects stale artifacts;
it is not a signed build attestation. The campaign checks source/plan/lock/binary
identity again after execution and refuses a report if they changed.

`product/evidence/benchmark-latest.json` points to a unique ignored evidence
directory. It contains the unscored pilot, frozen plan, full numeric results,
readable `report.md`, `report.json` and a SHA-256 manifest. Evidence stays local
until reviewed for an explicit release. A report records its actual parent
commit and dirty-tree status; do not relabel development evidence as a clean
release execution. A failed campaign preserves numeric progress/failure phase
without publishing PASS or replacing the latest successful report.

## Measurement boundaries

The protocol driver, actual managed Rust issuer/gateway and independent counted
origin run on Linux in a container limited to two CPUs and 1 GiB RAM. The
container uses no network and exposes no host ports. Redis is a separate pinned
container with a private shared Unix socket, memory-only state, 32 MiB Redis
maxmemory and no eviction; its container CPU is not separately capped. The
synthetic issuer ledger is in private tmpfs, with SQLite WAL/FULL commits still
enabled. **This measures logical durability/commit overhead on tmpfs, not the
latency or power-loss durability of the intended persistent deployment disk.**

Traffic uses real HTTP/1.1 over Unix sockets with a fresh connection per request,
not TLS. The test-only RESP proxy passes requests to real Redis without fault
injection. That proxy and the serialized counted origin are part of the measured
topology. Timed requests go directly to sockets; Docker CLI and the serialized
test control bridge are outside request timing. The origin returns the fixed
15-byte `protected brief` body; successful bodies are checked in full.

This is the product-v2 **protocol load driver**, with independent TypeScript
finalization/verification. It does not time the actual browser SDK or application
login/session. Synthetic benchmark grants are registered through the real
private admission route, with fresh admitted principals and at most five tokens
per principal per window. There is no production quota increase, reset, token
reuse for access, or new public benchmark/admission endpoint. Every scored batch
gets a new synthetic deployment and real RSA key; setup is recorded separately.

Each acquisition records fresh holder-key generation, prepare HTTP, blinding,
private registration HTTP, durable issuance HTTP, finalization/verification and
wallet-ready total. The latter ends before the separately measured identical
issuance retry. Five-item acquisition observations are batch timings, not
single-token or browser percentiles. Fields do not form a complete additive
stage decomposition; framing, validation and descriptor work also occur.

Access begins before nonce acquisition and holder proof creation and ends after
the complete resource response. Report nonce HTTP, holder input/signing and
redemption HTTP separately. Never add stage percentiles. Server observer
histograms are coarse bucket upper bounds; driver samples use local monotonic
clocks and exact nearest-rank quantiles. No cross-process timestamp subtraction
is used. Per-process CPU ticks and RSS are auxiliary observations, not isolated
server capacity evidence: the Node driver and services share their CPU budget.

## Finite campaign and interpretation

The checked-in [plan](../tests/benchmark.json) specifies an unscored 50-token
pilot, five batches at concurrency limits 1 and 8, offered rates 20/s and 80/s,
60-second measured batch caps and a 90-second preparation cap. The pilot selects
1,000 tokens when its projected preparation is at most 60 seconds; otherwise
250. The choice is written before scoring. Later scored results never change
the settings to improve the headline. Loads alternate order by batch. Every
request has a bounded timeout and every missed/underfilled attempt is visible.
Earlier aborted development campaigns are not pooled with a later campaign.

The open-loop scheduler uses planned send times. It does not wait for capacity
or append an unbounded queue: an occupied concurrency limit produces a
`not_started_capacity` result. More than 100 ms scheduler lag produces
`not_started_scheduler_late` and marks the generator-limited batch inconclusive.
Report actual-send and planned-send latency, all refusals/timeouts, intended and
actual sample counts, and successful throughput. Fast errors are excluded from
successful latency; they remain in outcome counts. The pilot is never pooled
with scored samples. p99 is suppressed below 10,000 successful observations.

Five paired alternating primitive runs compare the pinned TS library/WebCrypto
path with the Rust dependencies using the **same key, message, token, holder
signature and blinded request**. Import/preparation is excluded and ten warmup
operations precede each sample set. P-256/SHA-256 plus RSA/PSS/SHA-384 verification
and RSA blind signing are measured separately at concurrency one. The blind
responses must have identical digests. This compares those implementations and
boundaries, not whole programming languages, endpoint security work or durability.
It is not the planned legacy regional-v1 HTTP/TLS parity benchmark B01, nor the
in-memory-versus-durable transport comparison B02. Those remain explicitly
NOT_RUN rather than being replaced by an invalid speedup claim.

## Current-protocol reference comparison (approved plan amendment)

The original historical regional-v1 B01 adapter is retired from this campaign.
The user approved comparing **the same current holder-v2 protocol** in both
implementations. The new scopes are **B01-v2-reference** (full access) and
**B02-v2-memory-vs-durable** (issuance). The original historical comparisons were
not executed; the new measurements do not establish a regional-to-finals
migration speedup.

```powershell
node product/scripts/check-benchmark-clock.mjs --seconds 300
node product/scripts/benchmark-paired.mjs --pilot
node product/scripts/benchmark-paired.mjs
node product/scripts/verify-paired-benchmark.mjs product/evidence/paired-RUN_DIRECTORY --require-pass
```

The paired runner requires a passing five-minute clock observation completed
less than thirty minutes earlier. The pilot is unscored and never satisfies
`--require-pass`. A unique ignored directory contains the readable report,
raw JSON and integrity manifest; `product/evidence/paired-latest.json` points to
the latest completed execution. The existing Rust B03/B04 runner and its
independent `benchmark-latest.json` remain separate.

The TS backend is a newly constructed, benchmark-only reference using the
existing protocol validators and pinned Cloudflare cryptographic library. It
checks the authenticated holder context, nonce HMAC, RSA token and P-256 proof
before invoking the unchanged atomic Redis claim Lua. A single signing worker
keeps its heartbeat independent of blind signing. It admits one issuance job
and four gateway flows, retaining a gateway slot through origin completion.
It explicitly uses RESP2 to match the Rust client and private fault proxy;
reconnection, offline queues and command resend are disabled.

Rust uses its real SQLite WAL/FULL ledger. TS uses volatile grant accounting
and whole-response caching and **does not offer crash recovery**. Both use
the same key, authorized descriptor, voucher and blinded batch; the TS
registration is privately bound to the actual Rust admission acknowledgement
outside issuance timing. A changed voucher is refused; a successful exact
retry must return identical bytes. This comparison includes those different
storage guarantees and cryptographic libraries, so it cannot isolate language
cost. SQLite lives on fixture tmpfs, not the intended persistent deployment disk.

A separate common Node process terminates actual TLS 1.3 and forwards HTTP/1.1
to each backend's Unix socket. Each request uses a fresh connection with
verified fixture CA and the correct issuer/gateway DNS name; no session reuse
or upstream retry is used. This common benchmark frontend is not the production
Nginx deployment or a native browser timing measurement. A disposable certificate
is generated using the cached runtime OpenSSL; it never enters an OS trust store.

Each of five alternating pairs uses ten fresh five-token issuance requests,
with exact retries measured separately. The access samples split those fifty
tokens between concurrency limits one and eight (25 samples each), offered at
10/s and 40/s. Both lanes spend each token in independent Redis namespaces but
share the Redis primary, background heartbeat load and counted 15-byte origin.
The driver checks all origin arrivals and each namespace's actual spend count.
CPU ticks and RSS include the controller, common TLS frontend, TS backend
(including its worker) and Rust managed process. The fixture origin/harness and
Redis CPU are not independently isolated by these per-process observations.
The common container shares two CPUs and 1 GiB; Redis is separately uncapped.

Before any scored pair, twelve checks cover invalid holder proof, a correctly
shaped but incorrect nonce MAC, an RSA-signature mutation with matching nonce
and holder proof, wrong policy, an eight-request copied-proof race, fresh-nonce
replay refusal and a real lost-claim-ACK fault for each backend. Invalid crypto
must reach `ACCESS_DENIED`; malformed framing alone is not crypto evidence.
Failed attempts must leave origin/spend counts unchanged and the owner usable.
The ACK-loss check proves a real spend with zero origin arrivals and subsequent
refusal. These are comparison prerequisites, not exhaustive certification of
the constructed TS service or a replacement for product security gates.

The verifier recomputes raw nearest-rank quantiles, paired ratios, sample
counts and independent counter deltas and checks every manifest hash. As with
the other reports, these are integrity aids, not an independent attestation.
Prior failed development fixtures and successful pilots are never pooled with
the scored evidence. No runtime image or legacy IP/ARC source changes are made.

The hostile workload lasts two minutes, then drains for 30 seconds: legitimate
traffic at 2/s plus 16/s attacker traffic (50% valid prepare, 25% altered holder
signatures, 25% incomplete HTTP bodies). Valid prepare responses are expected;
they are not unauthorized resource access. No invalid proof may succeed, origin
arrivals and Redis spends must reconcile with honest completions, and all
instrumented pools must drain. Results report the legitimate completion rate,
RSS and CPU before/after/drain. This is a bounded healthy-Redis HTTP mix, not
TLS slow-client, delayed-Redis capacity, memory-stability proof or Internet DDoS
resistance. The hard campaign ceiling is 45 minutes excluding compilation.

Native browser/TLS, persistent disk behavior, legacy endpoint parity, alternate
keepalive transport and broader delayed-dependency capacity remain separate
deployment/release gates. No promised Rust speedup, deterministic latency,
high availability or production throughput follows from this local campaign.

Only public deployment configuration and bounded numeric observations belong in
evidence. Tokens, vouchers, blinded requests/responses, proof signatures,
holder keys, principal labels and private keys remain inside private temporary
process state. Primitive key material is synthetic and passed only through a
private process pipe; the synthetic issuer key already lives in the test tmpfs.
Reports are checked for forbidden credential field names and contain no
per-principal identifiers. Numeric request indexes identify scheduled attempts,
not users. Exported files require operator-managed retention.

## Latest execution

For a short unscored investigation, run
`node product/scripts/check-benchmark-capacity.mjs`. It executes three
250-token batches per existing load with the same limits, reconciles actual
spends/origin deliveries and records cgroup CPU and client event-loop data.
It does not replace the full frozen campaign or its hostile workload.

The SDK memoizes static validation only for frozen flat plain-data policy
objects. Expiry and request authentication remain dynamic. The private driver
and reference freeze their approved policy to match the real SDK path.

Actual results and any incomplete gates are recorded in
[parts.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/parts.md). Use the evidence report for measured values; do not copy
an old run's numbers into a new release claim without its manifest and scope.
