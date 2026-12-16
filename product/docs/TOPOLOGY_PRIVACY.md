# Metadata and trust inventory: separate finals topology

This document supersedes compact-deployment assumptions for the T01-T06
fourteen-container holder demo. Historical F04 canary receipts retain their
original source and single-managed-process scope. They are not acceptance of
the new role layout. This inventory makes no formal unlinkability claim.

| Role / channel | Can observe or retain | Boundary and lifetime |
| --- | --- | --- |
| Client A-E SDK processes | Their own session/CSRF, pending issuance envelope, holder private keys, finalized tokens and transport observations | Five independent in-memory actors, no signing-key/ledger/Redis/Docker mount. Panel refresh preserves actors; actor loss loses wallet, not principal allocation |
| Shared CONNECT proxy | Five private peers, approved tunnel authority, timing and byte sizes | Relays encrypted TLS; cannot decrypt inner HTTP. RPC stdout/log persistence disabled; trusted host still sees attached control replies |
| TLS ingress | Inner HTTP headers/bodies, transport peer, SNI and timing | Terminates verified TLS. Read-only TLS key and fixed upstream sockets. No issuer signing-key/SQLite mount; access log off and error log /dev/null emerg |
| App/admission | Code hashes mapped to principals, session/CSRF and transient grant/issuer envelopes | Separate Rust process. Stable principal, no IP-based per-person quota. No protected-resource role |
| Issuer | Principal/window allocations, grants, blinded requests, saved complete issuance responses and private signing key | Sole SQLite writer, WAL/FULL. 0700/0600 state, source-defined bounds, no transparent response refund. Saved responses and blinded records are retained; do not claim immediate erasure |
| Gateway A/B | Anonymous token/proof, nonce/context, approved generation and fixed resource request | Separate Rust processes. No admission principal/issuer signing key or ledger mount. Claim checks both enrolled members and coordinator leases |
| Shared Redis | One guard/spend namespace, member identities/leases, policy binding and opaque spent-token identifiers | Volatile, bounded noeviction. No automatic state-loss recovery under old keys; opaque spends are not a unique-human quota database |
| Protected resource | Authorized forwarded request and aggregate arrivals/handling/active work | Separate private Rust process/socket. No public route and no admission/key/ledger mount. Counters prove handling, not client receipt on their own |
| Coordinator private RPC | Correlated operations, original-expiry grants and member/host control challenges | Trusted local management only. RPC stdout log persistence disabled, retained kernel ownership and observed origin fence required |
| Host controller / browser panel | Fixed commands, wallet counts, aggregate outcomes, timestamps, source/run references | Privileged trusted operator. Loopback auth/Host/Origin/CSRF checks; no arbitrary upstream/file/identity input. No token/key bytes exported to browser |
| Noninteractive service logs | Startup/lifecycle messages | Docker local driver bounded to 1 MiB/one file with compression disabled. Not a request-level audit. Logs removed with owned containers; no forensic deletion guarantee |
| Evidence and offline kit | Sanitized counts, names, hashes, observed checks and public media | No private volumes, runtime keys/codes, browser sessions or controller URL packaged. Hashes require a trusted original manifest; not cryptographic proof of correct execution |

Private RPC Docker logs are disabled for five clients, the proxy, TLS ingress
and coordinator. Attached host pipes still carry private operator information;
the trusted host, kernel, Docker daemon and TLS edge remain in the threat model.
No container separation conceals traffic timing from a colluding operator.

The T06 read-only live inventory checks fourteen owned containers, mount
restrictions, non-root/read-only settings, eight disabled RPC logs, six bounded
service logs, Docker inspection fields and Nginx logging configuration. The
canaries are the five synthetic access codes, A's alias code and one known
synthetic principal. It does NOT export finalized tokens/private keys to create
new canaries, scan every possible disk page, prove deletion, or establish formal
non-correlation. Saved issuer response retention remains explicitly documented.

The optional native Chromium boundary probe is additional acceptance traffic,
not a sixth main demo client. During that check only, the same proxy receives a
temporary localhost-only published test port on an extra ingress bridge. The
five actors retain their private internal networks. The ordinary presenter
controller publishes no proxy/backend port. Native trust is scoped to a fresh,
validated disposable Chrome profile and removed afterward; Windows/user trust
and certificate-error checks are unchanged.

Use [the runbook](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINALS_TOPOLOGY_RUNBOOK.md) for current commands and honest
result labels. The primary demonstration is a supervised synthetic lab with
real protocol operations, not an assertion of production HA or anonymous
unique-person enrollment.
