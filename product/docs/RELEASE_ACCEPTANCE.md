# Finals local release acceptance - 9 December 2026

**PASS within the scope below.** The offline-capable bundle was built from clean
source freeze `9c8a6f35307d6b4b37d2d89bb27a1e86645372a4` and rehearsed twice.
This acceptance record is a later documentation update; it does not relabel
earlier evidence as a run of this document's commit.

## Frozen artifact

Local directory:

```text
product/.runtime/releases/tokenforge-9c8a6f35307d-729691
```

`product/evidence/release-latest.json` identifies the same directory. Copy the
whole folder to carry the release. Its root README and
`product/docs/FINAL_DEMO.md` give the startup and presentation sequence.

The immutable manifest binds 36 files, including three factory images, two
Node built-in deployment scripts, pinned configuration, public runbooks and
credential-free earlier evidence. It contains no private keys, login codes,
private authority volumes or browser profile. New deployments provision their
own private state. Node 24, Docker's Linux engine and a browser must already
exist; runtime startup needs no compiler, npm installation, registry pull,
Cloudflare API or extra Node Docker image.

Release manifest SHA-256:

```text
a7d5f0a036fb0fc1831a962f36fa3c61942a5350480c277b162c96744531c4c0
```

## Frozen-bundle rehearsals

| Run | Demo flow duration | Assertions | Origin deliveries / spends | Result |
| --- | ---: | ---: | ---: | --- |
| 1 | 6 min 2.2 sec | 34 | 7 / 7 | PASS |
| 2 | 6 min 1.8 sec | 34 | 7 / 7 | PASS |

Provisioning, browser trust setup and activation's clock check occur before the
timed demo flow. Both runs imported the archive and used the bundle's copied
operator scripts against fresh isolated fixtures. Browser external DNS was
blocked; local verified TLS 1.3, Nginx, Rust services and real Redis remained
active. No routing fulfillment, certificate-ignore flag, automatic quota refill
or clock change was used. The second run waited for a real quota epoch.

The flows covered actual login/issuance/access, a copied redemption rejected as
ALREADY_SPENT, quota after exhaustion/reload/alias, another principal's
independent access, sixty idle seconds, subsequent delivery, logout and an
acknowledged manual fence. Native certificate refusal was demonstrated before
profile-local trust and again after removal. Each run retained its own JSON
and checksum under the bundle's `verification/` directory. Browser profiles,
temporary containers and checker volumes were removed; ordinary demo authority
and Windows/normal-browser trust were untouched.

Rehearsal report hashes:

```text
1: 4f590e3f54e721256e1fde87eb79630c66d3b5d97b69dc9fa6e8d42ff7a4ed95
2: 0c71e7f9ba900069c4fdb1b8f9b9bba04561d862966c9370037cfce6696aed01
```

`verification/acceptance.json` summarizes both receipts. From the full repository:

```powershell
$release = Get-Content product/evidence/release-latest.json -Raw | ConvertFrom-Json
node product/scripts/verify-release.mjs $release.directory --require-rehearsals
```

The verifier passed the frozen file/image/config hashes, original clean source
identity, two six-minute receipts, bundled Rust clock implementation and native
trust/counter invariants. Checksums provide integrity, not independent proof of
execution or authentication of an unknown bundle author.

## Other retained proof

Pre-freeze workspace checks passed formatting, Clippy with warnings denied,
all-target compilation, 49 Rust tests and CLI startup refusal. One pre-existing
opt-in fault test remains outside the default suite. All 139 TypeScript contract
checks and typecheck passed. The added Rust clock observer's rollback/forward/
invalid-duration tests and a real sixty-second observation passed.

The issuer, managed admin/gateway and example-app executable hashes are
byte-for-byte unchanged from the prior tested package. Only the operator adds
the bounded offline clock command; no request-path optimization or protocol/
authority change was introduced during final packaging. Prior scoped records
are retained with their actual source identities:

- Part 12: 10000/10000 Rust workload deliveries; 250/250 accesses in each
  comparison lane; bounded hostile workload with 240 honest completions and
  480 invalid proofs rejected. See [BENCHMARK_RESULTS.md](BENCHMARK_RESULTS.md).
- Part 13: 37 packaged TLS/container checks with real activation and 31 native
  Chrome assertions. See [DEPLOYMENT.md](DEPLOYMENT.md).
- Earlier issuer exact-response/crash recovery and lifecycle/security records
  remain in their guides; they were not repeated as unrelated load campaigns.

## Practical boundaries and next action

This proves a no-fetch rehearsal on this prepared laptop with Chrome
158.0.8127.108. It does not claim a physically disconnected host, fresh OS
installation, universal browser support, production-disk benchmark or high
availability. Runtime clock/lease/dependency uncertainty still closes authority.

Test services are stopped. Before presenting, use [FINAL_DEMO.md](FINAL_DEMO.md)
to start the real demo, configure its dedicated browser trust, prepare private
login codes and check the actual window remaining. Remove development trust
when finished. The implementation sequence is complete for this local release;
presentation delivery and any move to `main` remain deliberate user actions.
