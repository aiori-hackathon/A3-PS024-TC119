# Initial SQLite-backed acquisition pilot — results

Date: 13 December 2026. State: **PASS for this finite pilot**.
Runtime/evaluation source: `cb06af9c0355e6256735e8ed9971ab23a0a42119`, clean tree.
[Original public JSON receipt](t07-sqlite-pilot-receipt.json) ·
[SHA-256](t07-sqlite-pilot-receipt.sha256) ·
[method and frozen scope](T07_SQLITE_PILOT.md) ·
[storage decision plan](T07_ISSUER_STORAGE_PLAN.md).

## Observed timing

All values below are actor-local elapsed milliseconds. HTTP exchanges include
CONNECT/proxy/TLS/response handling and the relevant service work.

| Measurement | Samples | p50 ms | p95 ms | Maximum ms |
| --- | ---: | ---: | ---: | ---: |
| Five-token SDK acquisition | 15 | 350.160 | 383.564 | 383.564 |
| One gateway preparation HTTP exchange | 75 | 9.247 | 12.905 | 16.344 |
| Admission HTTP exchange | 15 | 14.568 | 17.841 | 17.841 |
| Five-token issuance HTTP exchange | 15 | 102.231 | 123.939 | 123.939 |

Percentiles use exact nearest rank. With fifteen acquisition samples, p95 is the
largest observed acquisition; it is not a stable tail-latency/SLO estimate. Do not
sum or subtract table percentiles to derive storage, network or cryptographic time.
The raw same-attempt measurements are retained for later scoped analysis.

The pilot completed in about 178.4 seconds including staging, real quota-boundary
waits, observations, settled inspection and cleanup. It is not a throughput test.
First-call initialization effects were retained. The SDK timer excludes warm
setup/login, host RPC delivery and browser rendering; it includes new per-token
holder preparation, blinding, admission, signing response and finalization.

## Independent reconciliation

- Five fixed private principals, three consecutive real quota periods.
- Fifteen successful grants/whole issuance operations; seventy-five allocated
  tokens, with the same seventy-five summed across grant counts.
- Fifteen resource arrivals, fifteen handled responses and fifteen replay spends.
- Fifteen allocation rows: five principals across three epochs; one generation.
- No uncompleted issuance operation in the settled ledger.
- Original issuer/gateway/resource/Redis/coordinator identities unchanged.
- Common proxy exit confirmed for all five clients.
- Fencing and complete owned-resource removal confirmed.

A fresh wallet before each acquisition discarded unused tokens without refunding
quota. The following resource control read therefore used the newly acquired
batch. Neither wallets nor the timing driver reset issuer allowances or clocks.

## Machine and storage provenance

Observed CPU: Intel Core i5-1235U; 12 logical CPUs exposed to Docker. Docker's
recorded memory limit was 8,156,631,040 bytes, with 16,832,090,112 bytes of Windows
physical memory reported to the driver. The issuer container retained its 512 MiB
limit, PID limit 128 and private cgroup namespace. Power/thermal conditions were
not collected; do not treat these data as portable hardware guarantees.

Actual binary/image and fixture-bundle hashes are in the receipt. SQLite's
post-stop database journal mode was WAL. Writer synchronous FULL provenance comes
from the bound production source/binary, not a fresh reader's synchronous pragma.
Only bounded aggregate counts were exported from a private tmpfs database copy.

Issuer-container cgroup CPU rose from 222,988 to 4,317,100 microseconds over the
whole observed interval. This includes role supervision, native demo logs, probe
processes and waiting, not just signing/storage. Recorded container-cgroup lifetime
peak memory rose from 17,215,488 to 19,955,712 bytes. No cgroup CPU-quota throttling
was recorded; this does not exclude host contention or other scheduling effects.

## What this establishes and what remains

The current SQLite-backed flow works across the normal rolling windows and is
measurable without altering runtime services or cryptographic/storage policy.
It establishes an initial acquisition and exchange baseline on this laptop.

It does **not** measure individual SQLite transactions/fsync, backend-only handler
latency, cached retry, saturated capacity or a Redis implementation. The roughly
102 ms median issuance HTTP exchange includes RSA, validation, networking and
storage; it cannot be attributed entirely to SQLite. No evidence yet supports
replacing SQLite or claiming a Redis speedup.

T07.1 is complete. T07.2 has an accepted initial pilot, but detailed registration,
reservation, response commit, cached lookup/queue and signing attribution remains.
That decomposition is the next step before the conditional Redis adapter gate.
The absolute adoption target is not frozen from a supposed storage result that
has not been measured. Offline bundle/video production remains deferred.

Follow-up: T07.2 detailed attribution is now complete in a separate preserved
run. See [attribution results](T07_SQLITE_ATTRIBUTION_RESULTS.md). The original
receipt and its unmeasured-stage declarations above remain unchanged.
