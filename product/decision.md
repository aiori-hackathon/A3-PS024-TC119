# Implementation decisions

This log records choices in the standalone holder product, with their reasons
and limits. It supplements the versioned protocol and technical documentation.
Dates refer to the work record, not a claimed production release.

## Part 5 — Rust issuer and signing service — 7 December 2026

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Reuse `blind-rsa-signatures` 0.19.0 and the frozen Type 2 adapter | The feasibility gate already proved interoperability; its private operation uses internal blinding and a public self-check | Dependency review and release audit remain necessary; Rust alone is not a security proof |
| Import a canonical private key and verify its exact approved PSS SPKI/key ID | A valid mathematical RSA key must not silently replace the policy's issuer identity | Provisioning is explicit; missing/mismatched keys refuse startup |
| Separate `keygen`, `init` and normal startup | Restart must not recreate keys, history or quota | Partial provisioning requires operator investigation |
| Permissioned Unix HTTP sockets, with private admission on a separate mount | Admit authenticated application principals without exposing a browser-callable arbitrary-principal endpoint; avoid publishing plaintext TCP before TLS integration | Linux single-host scope; filesystem/mount isolation is authority; TLS/browser deployment is later work |
| Name this mode `serve-local`; readiness stays unavailable | Ledger continuity cannot prove gateway/Redis readiness before lifecycle implementation | A functional component is not presented as an activated end-to-end deployment |
| One authoritative worker and no unbounded queue | Bound private-key work and ledger contention; acquire capacity before reservation | Simultaneous callers may receive explicit busy errors and must retry their same envelope |
| Reserve, release the SQL transaction, sign, then commit the whole result | Avoid holding SQL locks during crypto while ensuring success is durable before output | A crash can leave a reservation; exact deterministic recomputation is allowed, not a new allowance |
| Cache the entire ordered response batch | Recover an identical issuance without returning a partial result or signing another batch | Sensitive blinded-request/result metadata persists; retention work must preserve consumption tombstones |
| Recheck time and retirement after crypto | A request starting before expiry must not become a new successful issuance after the window closes | Work spent signing near expiry may be discarded; quota is not refunded |
| Avoid extra write transactions for cached-result lookup | Reservation already authorizes the exact envelope under exclusive writer ownership | The read remains inside the serialized issuer; this is not a multi-writer design |
| Keep the worker permit after HTTP disconnect | A timeout must not bypass the crypto bound or undo an uncertain committed operation | The request may complete without delivery; only an exact retry recovers it |
| Hyper HTTP/1 parsing with strict framing, size/time limits and no identity headers | Reuse maintained parsing and reject ambiguous or identifying envelopes before crypto | Chunking, HTTP/2, keepalive and arbitrary proxy header conventions are not supported in this initial adapter |
| Test through the actual issuer binary and independent TS finalization | A library-only test could miss HTTP/admission/result wiring errors | Local component evidence does not establish TLS, full lifecycle safety, browser SDK readiness or a Rust latency improvement |
| Isolate test process creation from unrelated live test ledgers | Linux fork temporarily inherits file-lock descriptions until exec; a diagnostic reproduced transient `AlreadyOpen` errors, while 30 runs excluding process creation passed | Product locks remain nonblocking and fail closed; ordinary ledger tests and the explicit registration race retain concurrency |
| Keep zeroize at the previously locked 1.9.2 release | Adding an explicit temporary-secret-buffer dependency should not downgrade the workspace's existing crypto support dependency | Version remains exactly pinned and audited with the full lockfile |

Earlier parts established the isolated workspace, crypto feasibility, frozen
holder-v2 contracts and durable ledger. Their commit/evidence summaries are in
[parts.md](parts.md); their detailed contracts remain the technical authority.
