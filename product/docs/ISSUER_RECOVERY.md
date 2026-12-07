# Issuer recovery evidence and operating boundary

Managed-mode distinction: [LIFECYCLE.md](LIFECYCLE.md) hosts issuer/gateway
workers in one process and retires their generation on supervisor death. This
document's separate issuer-process continuation requires an independently
continuous gateway/Redis and is not a promise of that process separation in the
managed deployment.

The issuer recovers one logical issuance by retaining the registered grant,
exact blinded batch and complete response. This part adds a controlled fault
campaign around that implementation. It does not add a public chaos/reset API
or make gateway/Redis restart safe.

## What recovery preserves

Registration already allocated its batch count from the stable principal/service/
real-window budget. Issuance commits a `RESERVED` operation before private RSA
work and commits the **entire** `COMPLETED` response before returning success.

After an issuer process crash with intact ledger/key, an exact authorized retry
can either resume that reservation or retrieve the stored response. Repeated
RSA blind signing of the same representative/key gives the same mathematical
response despite fresh internal operation blinding. The invariant is one logical
issuance, not one physical private operation across crashes. Changed operation/
batch bindings cannot take over the original grant. Nothing refunds the original
allocation or authorizes another grant by restarting.

Supported continuation also requires a still-valid generation and demonstrably
continuous gateway/Redis authority. The campaign keeps those processes running
and checks original gateway child identity/liveness and Redis incarnation around
each issuer attempt. It finalizes recovered responses with the retained TS client
instances, then redeems the actual tokens through that gateway and counts the
independent origin arrivals. It does not replace keys, policy or client blinding
state during a crash/retry case.

Any gateway/Redis/host continuity uncertainty still requires retirement and
fresh activation after a confirmed fence. That full lifecycle protocol remains
Part 9; a successful issuer database open alone is not permission to resume a
product deployment.

## Controlled checkpoints

The fault examples require the explicit Cargo feature `fault-injection`. They
are built under `rust/target/recovery/`, separate from default issuer/gateway
binaries. Normal default builds contain no hook installer, clock override or
page-limit control. No request header, body field, CLI switch or environment
variable enables faults in the normal issuer. Test-only result fingerprints
are not computed in the default signing path.

The private test worker reports a phase/index over its supervised pipe and waits
for the test supervisor. The supervisor performs an actual child `SIGKILL`, waits
for process exit before removing its known socket files, inspects the persisted
SQLite state, and restarts with the same ledger/key. Fault controls are never
mounted into or exposed by a release service.

| Checkpoint | Required observed recovery |
| --- | --- |
| Before reservation commit | Uncommitted reservation rolls back; registered allocation/ACK remain |
| Reservation committed | One reserved operation resumes without another allocation |
| Private-call entry | Resume the exact batch; this marker does not prove execution inside RSA |
| First private-call completion | Resume/recompute without releasing a successful prefix; multi-item case interrupts between items |
| Whole batch signed | Recomputed complete response matches the observed pre-crash fingerprint |
| Before result transaction commits | Uncommitted result does not survive as successful completion; exact recomputation matches |
| Result committed | Stored complete batch returns without another private call |
| Before success headers | Same stored batch returns without signing again |
| Client has read 64 response bytes | Truncated delivery is not treated as a complete result; retry returns the whole stored batch |

The campaign runs these boundaries with one-item and three-item batches, repeating
the before-result-commit boundary three times for each size: **22 crash cases**.
Every case also attempts a changed operation ID, checks the identical registration
ACK, repeats the completed issuance without signing and verifies every recovered
token through independent TS finalization and actual gateway/resource delivery.

Call-entry/completion markers are observations at the library boundary. A kill
at entry occurs before the private call; absence of a completion marker is not
proof of where CPU execution stopped. Interruption between batch items is
controlled; interruption inside the library's arithmetic is not claimed.

The truncated-delivery case reads real HTTP headers and a 64-byte body prefix
before killing the issuer and discarding the rest. The server/kernel may already
have buffered more bytes. It proves incomplete client delivery plus exact cached
recovery, not an exact byte-at-the-network-card kill point or physical power loss.

## Refusal and storage uncertainty

Five separate fresh-fixture conditions exercise terminal outcomes:

- Trusted issuer clock advanced to expiry after signing: no successful response
  or result completion, and allocation remains charged.
- Issuer generation durably marked retired while signing is paused outside its
  SQL transaction: result completion is refused. This is issuer-side retirement
  injection, not emergency gateway fencing or a production admin ACK.
- Injected storage error immediately before result commit: rollback and a
  persistent failure latch, with no successful result or memory fallback.
- Injected acknowledgement error after actual result commit: keep the complete
  stored result and allocation, but latch the issuer closed rather than releasing
  success or silently treating storage uncertainty as readiness.
- SQLite `max_page_count` constrained after a 64-item reservation: the real
  engine raises `SQLITE_FULL` when storing the response. No full host disk is
  needed; failure closes issuance without refund or partial success.

The page limit is test-only and applied to the issuer's actual connection. It
models database-full failure, not a failed device fsync. Pre/post-commit error
injection exercises conservative error handling, not an actual failing filesystem
or proof of power-loss durability. Storage still must honor synchronization, and
snapshot rollback/unknown backup completeness must not recreate authority.

Fresh fixtures for terminal conditions have new synthetic service/generation/key
identities. They are independent tests, **not** a runtime recovery path for the
failed generation. Persistent fault latches are not cleared by the campaign.

## Reproduce

With the normal toolchain/cache/client setup already prepared:

```powershell
node product/scripts/check-workspace.mjs
node product/scripts/prepare-recovery.mjs
node product/scripts/check-issuer-recovery.mjs
```

The prepare command is offline and uses cached dependencies. Its separate target
directory can require an initial compilation; it does not download another
toolchain. The check uses the same immutable Redis image as gateway checks,
publishes no ports and uses uniquely named network-disabled containers and a
synthetic volume. Cleanup removes only those owned containers/volume.

The default report is the ignored
`product/evidence/issuer-recovery.json`; `--out FILE` selects another destination.
It is replaced atomically only after the complete campaign passes. A failed run
does not make a prior report current: inspect its execution time and source
metadata. The report records scenario outcomes, allocation/operation counts,
observed call markers, recovery comparisons and origin evidence, not tokens,
voucher bytes, private keys, request bodies or signature/result fingerprints.

Source metadata includes the Git HEAD at execution, whether product changes were
uncommitted and a hash of the selected public source tree. Development evidence
may name the parent commit with a dirty tree; it is not a clean release attestation.
Release freeze must rerun from the intended source state. Aggregate source hashes
and comparison booleans are not a cryptographically signed audit or formal proof.

Do not copy the fault worker, supervisor, feature-enabled build output or private
test-control pipes into runtime images. The actual service's commands and
continuity limitations remain those in [ISSUER_SERVICE.md](ISSUER_SERVICE.md).

Verified on 7 December 2026: all 22 crash cases and five terminal cases passed
with 671 assertions and 44 recovered resource deliveries. The page-limit case
observed actual `SQLITE_FULL`; all declared refusal conditions retained their
allocations. Recovered signatures/whole responses matched pre-crash comparisons
where observed, and cached retries made no private calls. Feature build checks
and the normal feature-disabled Rust workspace passed, as did the normal
24-check issuer and 54-check gateway suites. Cached cargo-audit found zero
vulnerabilities/warnings across 157 dependencies.

The recorded run is development evidence with the parent Git HEAD and a dirty
tree explicitly marked; the public-source hash binds its tested code snapshot.
It is not a clean release attestation or a closure of the limitations above.
