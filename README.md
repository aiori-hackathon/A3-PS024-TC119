# TokenForge

**Privacy Pass Token Issuance and Anti-Replay Gateway** — AIORI 3, PS-024.

Team **A3-PS024-TC119**, Pandit Deendayal Energy University. **Krish Sonpal · Mihir Goswami**. Faculty guide: **Dr. Kaushal Shah**.

TokenForge gives admitted clients independent allowance behind a shared network address. Each resource token is bound to a fresh client-held key. Two gateways share one replay authority, so the same token cannot win two spend claims.

## Final implementation

The runnable implementation is in [`product/`](product/README.md). Five SDK client containers use one shared CONNECT proxy and TLS ingress. Separate services provide admission, issuance, verification, protected content and lifecycle control.

```mermaid
flowchart LR
  C[Five SDK clients] --> P[Shared proxy]
  P --> T[TLS ingress]
  T --> A[Admission app]
  T --> I[Issuer]
  T --> G[Gateways A and B]
  A --> I
  I --> IR[(Issuer Redis)]
  G --> RR[(Shared replay Redis)]
  G --> O[Protected resource]
```

A private coordinator controls authority and recovery. The default has 15 container roles and a separate issuer Redis. SQLite is an explicit 14-role alternative. The host controller operates all clients from one private browser window.

## Start

Requires Node 24 and Docker Desktop's Linux engine. Install the client/build dependencies:

```powershell
npm.cmd ci --prefix product/web --ignore-scripts
```

For a prepared checkout:

```powershell
node product/scripts/serve-five-clients.mjs
```

Open the private loopback link printed by the controller, click **Start lab services**, and wait for **RUNNING**. See the [build/setup guide](product/README.md) for a fresh machine and the [demo guide](product/docs/FINALS_LIVE_DEMO.md) for the click sequence.

## What it does

- **Independent admission:** five individual vouchers per principal per 60-second quota period by default.
- **Selective issuance:** one voucher authorizes one token; vouchers have a 45-second exchange deadline and issued tokens are valid for up to ten minutes.
- **Holder protection:** verifies the bound key's request proof before consuming the token.
- **Shared replay prevention:** concurrent requests at both gateways compete for one atomic spend claim.
- **Exact issuance recovery:** stores completed issuance responses and fixes retries to the same operation.
- **Explicit history-loss recovery:** retires old authorization context while preserving intact issuer quota accounting.
- **Inspectable results:** service events, origin/spend counters, tests and recorded receipts.

Holder binding is an application profile around Privacy Pass Type 2. Token-only copying is covered by the tested threat model; full client/private-key compromise and owner-assisted sharing have separate limits. This is a trusted single-host deployment, with no active-active issuer or transparent Redis failover claim.

## Documentation and evidence

- [Documentation index](product/docs/README.md)
- [Combined test and benchmark report (PDF)](product/docs/TokenForge-Combined-Test-Report.pdf)
- [Current live demo](product/docs/FINALS_LIVE_DEMO.md)
- [Privacy and threat model](product/docs/PRIVACY_THREAT_MODEL.md)
- [Requirements and evidence](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/REQUIREMENTS_EVIDENCE.md)
- [Recorded tests and benchmarks](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/BENCHMARK_RESULTS.md)
- [Issuer storage decision](product/docs/ISSUER_STORAGE_FINAL_DECISION.md)
- [Offline packaging](product/docs/FINAL_DELIVERY.md)

Relevant automated tests and their fixtures remain with the final source. Start with `npm.cmd --prefix product/web run typecheck`, `npm.cmd --prefix product/web run test:contracts`, and the [test instructions](product/README.md#checks).

## Presentations and project history

- [Finals presentation: dark cover](product/presentation/finals/TokenForge-Finals-Dark-Cover.pptx) ? [PDF](product/presentation/finals/TokenForge-Finals-Dark-Cover.pdf)
- [Finals presentation: organizer-style cover](product/presentation/finals/TokenForge-Finals-Template-Cover.pptx) ? [PDF](product/presentation/finals/TokenForge-Finals-Template-Cover.pdf)
- [Previous finals presentation](product/presentation/finals/TokenForge-Finals-2026.pptx)
- [Regional presentation](docs/submission/regional/TokenForge-Regional-2026.pptx)
- [Earlier submitted presentation](PS-024_Presentation_TokenForge_v2.pdf)
- [Team introduction video](https://youtu.be/4pnofXzmptA)
- [Earlier system demonstration](https://youtu.be/SlHhNhLCCNw)

The complete development history, original implementation and regional demos remain on [`krish/finals-holder-rust`](https://github.com/aiori-hackathon/A3-PS024-TC119/tree/krish/finals-holder-rust). This branch's `main` tree contains the final implementation and preserved presentations. Historical receipts retain their own tested source; they are not relabeled as new tests of this cleanup.
