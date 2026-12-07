# Durable issuer admission ledger

Current update: schema **2** adds managed generation/key/fence history and
refuses older experimental state without automatic migration. Managed lifecycle
and rotation are in [LIFECYCLE.md](LIFECYCLE.md); the component description below
retains its original scope. The completed issuer-only fault campaign is in
[ISSUER_RECOVERY.md](ISSUER_RECOVERY.md).

This library implements holder-v2 admission accounting and issuance reservation.
Part 5 added [the local HTTP issuer and signing coordinator](ISSUER_SERVICE.md),
including durable whole-result completion and exact retry retrieval. The full
crash/fault campaign and lifecycle activation remain subsequent steps. The
existing regional services do not use this database.

## Admission and quota

An application must authenticate its user and derive a stable, private admission
principal server-side. The ledger accepts that principal through a **private**
registration call; validating its format does not authenticate a user. Never let
a browser choose an arbitrary principal or call this boundary directly.

Before admission, the SDK prepares a voucher secret and an ordered blinded-token
batch. Its immutable descriptor binds the voucher commitment, batch digest,
registration ID, operation ID, policy and generation. The ledger stores the
descriptor and commitment, not the plaintext voucher.

1. `Ledger::register` allocates the batch's token count against
   `(service_id, admission_principal, quota_epoch_id)` in one transaction.
2. The same principal and byte-identical descriptor return the same stored
   acknowledgement, including the same random grant ID. This does not debit
   quota again. Reusing registration, operation or voucher bindings differently
   is refused.
3. `Ledger::reserve` validates the actual voucher, registered descriptor and
   blinded batch. It atomically reserves that existing grant for its operation.
   Registration already allocated the budget; reservation does not allocate it
   a second time.
4. An identical retry returns `Pending`. It is the same reservation, not another
   allowance or permission to generate a different result. The coordinator now
   returns a stored completed batch or signs the exact reserved batch and commits
   its whole result before success. A reserved batch can be recomputed after an
   issuer-only restart under the continuity conditions in the service document.

An attacker with a stolen voucher cannot replace its pre-registered blinded batch
or operation. Refused substitutions leave the legitimate reservation available.
This does not protect a stolen authenticated application session; that remains
the application's authentication responsibility.

Each epoch fixes its actual start/end times and cap. Reopening with a changed
generation, policy or quota is refused. This part provides no successor-generation
activation API: future activation must preserve epoch allocations and first
confirm gateway fencing. Restarting is never a budget refill.

## Storage and state

| Table | Stored responsibility |
| --- | --- |
| `epochs` | Service/window boundaries and immutable quota |
| `generations` | Exact policy binding and issuer-side `CURRENT`/`RETIRED` state |
| `metadata` | Deployment ID, current generation, schema fingerprint, observed clock high-water mark and fault latch |
| `allocations` | Total allocated tokens for one principal/service/epoch |
| `grants` | Registered descriptor, commitment, stored ACK and `REGISTERED`/`RESERVED` state |
| `issuance_operations` | Reserved operation digest, ordered blinded batch and durably completed response bytes |

`CURRENT` is an issuer storage binding. It does not establish that a gateway or
Redis is ready. `Ledger::retire` durably refuses further admission/reservation;
it does not itself fence a gateway. Likewise, successful database open proves
neither replay-state continuity nor permission to resume traffic.

Provisioning (`create`) and normal startup (`open`) are separate. Normal open
never creates missing state. A partial/failed provisioning attempt requires
operator investigation, not automatic deletion and retry. Existing data must
not be silently replaced to regain availability.

The supported storage environment is a private local Linux filesystem/volume:

- Absolute canonical directory, mode `0700`; database and lock files `0600`.
  Symlink paths, sidecar symlinks, hard-linked files and unsafe permissions are
  refused. The private directory must not be writable by an untrusted process.
- One writer owns an OS file lock for the ledger lifetime. The lock file remains
  in place after close; it must not be unlinked to bypass ownership.
- Bundled SQLite **3.54.1**, runtime minimum **3.51.3**. The minimum avoids the
  [documented WAL-reset issue](https://www.sqlite.org/wal.html).
- Every writing connection sets and checks WAL, `synchronous=FULL`, foreign keys,
  trusted schema disabled and defensive mode. The
  [FULL/WAL guarantee](https://www.sqlite.org/pragma.html#pragma_synchronous)
  depends on the OS and storage honoring synchronization requests.
- Immediate transactions serialize allocation/reservation. Business denials
  roll back their mutations while retaining the observed clock high-water mark.
  Storage faults latch this instance closed; persisting that latch is best effort
  if storage itself has failed. A recorded clock regression persists a fault.
- Opening checks schema version/fingerprint, SQLite integrity and foreign keys,
  exact policy, allocation totals and reservation consistency.
- At most 10,000 grants and 65,536 database pages of 4,096 bytes (256 MiB).
  Capacity exhaustion refuses work. The page bound does not bound WAL/SHM or
  total filesystem use; deployment disk limits and retention are later work.

No raw voucher, signing private key or finalized token is persisted here. Blinded
requests, private admission principals, commitments and acknowledgements are
sensitive metadata: keep the volume private and out of Git. No pruning is
implemented yet. Do not place this database on a network filesystem. Root-level
tampering, restoring old snapshots and dishonest disk synchronization are outside
this storage guarantee. The observed clock check cannot detect every unobserved
physical clock excursion.

## Verification

From the repository root, after the toolchain/cache setup in the
[product README](../README.md):

```powershell
node product/scripts/check-workspace.mjs
node product/scripts/check-ledger-persistence.mjs
node product/scripts/audit-rust.mjs --offline
```

The workspace check runs formatting, deny-warning Clippy, build, startup refusal,
six protocol test groups and **11 issuer ledger tests**. Ledger coverage includes
stable registration/reopen, simultaneous identical registration, quota limits,
immutable bindings, stolen-voucher substitution, explicit-open behavior, policy
mismatch, expiry/clock regression, durable retirement, unsafe schema/permissions,
cross-process writer exclusion, voucher non-persistence, corrupt stored ACKs and
unsafe sidecars. The simultaneous-registration test deliberately uses a shared
mutex around the single authoritative writer; it does not claim multi-writer
support.

The intentionally ignored `process_driver` is a subprocess helper, invoked
explicitly by the writer-exclusion test and the persistence script. It is not an
unimplemented acceptance test. The persistence script creates a synthetic ledger
in `tokenforge-ledger-checks`, closes the first container, then opens it from a
second container. It checks the identical ACK, existing reservation and unchanged
allocation, and removes only that synthetic run's directory.

Verified on 7 December 2026 with SQLite 3.54.1: all 11 ledger tests, six protocol
groups and both separate-container phases passed. Cached cargo-audit reported
zero vulnerabilities across 103 dependencies. This checks the cached advisory
snapshot, not future disclosures; refresh before release.

These checks establish transaction/reopen behavior under normal filesystem
operation. They do not prove power-loss behavior, kill-at-every-commit recovery,
the full signed-result recovery fault matrix or end-to-end replay safety.
Part 5 separately checks normal issuer-process restart and result retrieval.
Full acceptance requires the subsequent gateway, lifecycle and recovery steps.
