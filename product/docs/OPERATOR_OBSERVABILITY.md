# Private aggregate observations

The managed holder runtime exposes an independent read-only operator socket,
`metrics.sock`, alongside its private control socket. It supplies current local
authority observations, bounded recent counters and coarse timing histograms.
The CLI can export JSON and a self-contained HTML dashboard. The HTML is an
**on-demand capture**, not a live network dashboard or a release benchmark.

No request, client, principal, voucher, holder key, token, nonce, operation ID,
request digest or IP address is accepted as a telemetry label or stored sample.
The service and current generation identify the deployment, not a client.

## Reading a running service

Start the managed service as described in [LIFECYCLE.md](LIFECYCLE.md). The
observer uses the existing private admin directory; no new listen-address or
public route is added.

```sh
tokenforge-admin metrics --socket /run/admin/metrics.sock

tokenforge-admin metrics --socket /run/admin/metrics.sock \
  --out-dir /private/operator-output

tokenforge-admin dashboard --socket /run/admin/metrics.sock \
  --out-dir /private/operator-output
```

The first command prints JSON. The export commands atomically replace the fixed
files `metrics.json` or `dashboard.html`. Use an empty, dedicated directory; it
is created as `0700`, marked `.tokenforge-observer`, and output files are `0600`.
An existing directory with other entries, a bad marker, public permissions,
wrong owner, symlink or hard-linked entry refuses. In particular, ledger/key
directories cannot be used as export directories. Failed validation preserves
the previous valid capture. Inspect/remove a leftover temporary file after an
interrupted export rather than reusing an unrelated directory.

Run the Linux CLI as the service UID. The server checks peer credentials and
admits at most two observer connections, with bounded request/reply size and I/O
deadlines. The client also checks the private directory, socket permissions,
owner and server peer UID. A static versioned observer request followed by
write-side EOF selects only an observation. Admin commands are not accepted on
this socket, and an observer request sent to the control socket cannot activate,
fence or replenish anything.

Open the exported HTML locally. Regenerate it and reload to obtain new data.
The page has no network access, remote assets, analytics, control actions or
automatic data refresh. A strict CSP allows only its hashed inline script/style;
all data is rendered as text. A stale/ended-window capture loses its green badge.
Missing recent telemetry is displayed as **Unknown**, not as zero activity.
Closing the file or CLI does not stop the service or renew its lease.

## What the snapshot means

| Section | Meaning and limits |
| --- | --- |
| `service`, `generation`, `window` | One current public configuration and quota setting; never a list of clients or their remaining allowance |
| `lifecycle.last_confirmed_state` | Last transition confirmed by the supervisor's durable operation, not a new database audit |
| `activated_ms` / `first_ready_ms` | Durable activation confirmation and first successful local activation, recorded separately |
| `revoking_ms` / `fenced_ms` | First observed retirement start and successful completed worker fence; a timeout never records completed fencing |
| `first_supervisor_fault_ms` | First supervisor fault observation, not every request error or a complete event log |
| `local_authority`, `ready_at_capture` | Read-only local lease/work observation plus local gateway/window state at capture; contention is unknown |
| `metrics.pools` | Current admitted connections and reserved/executing work, with configured limits. Canceled HTTP does not release a still-running worker gauge |
| `application_wait_queue_capacity` | No application queue waiting for crypto permits. Reserved work can still await OS/runtime scheduling |
| `dropped_samples`, `saturated` | Process-level quality indicators; observations are incomplete if samples dropped or counters reached their safe cap |

Reading observations does not query Redis, read per-principal ledger records,
renew authority, perform a resource request, reset counters by operator command,
or clear a fault. Local readiness is not a fresh Redis probe, an origin health
guarantee or proof of deployed TLS. A failed/unavailable observer returns an
error; it does not manufacture a zero snapshot or close an established gateway.

The observer is a separate task from the required supervisor heartbeat. The
authoritative generation/ledger/claim state never consults telemetry. Its fixed
in-memory storage uses nonblocking updates: contention drops an observation and
increments the quality counter instead of delaying authorization. Snapshot
fields are advisory observations, not an atomic billing/audit transaction.

## Counters and timing stages

- `issuance_fresh_batches_confirmed` / `issuance_fresh_tokens_confirmed` count
  freshly completed issuance results observed after the durable completion API
  succeeds. They are not the durable allocation table and cannot resolve an
  uncertain storage commit. Cached exact retries have their own counter and do
  not add another fresh issuance or signing sample.
- Admission and issuance refusals are distinct from malformed-input, bad-proof,
  replay, expiry, retirement, busy and dependency categories. Counters overlap
  across layers; do not sum them as a single total.
- `claims_confirmed` counts only successful acknowledged atomic claims. A Redis
  commit whose reply was lost can leave a spend without this counter increasing.
- `origin_dispatch_attempts` records reaching the fixed-origin send boundary.
  It does not prove the origin received the request. `origin_validated_responses`
  records a complete valid origin response. Neither is a replacement for the
  independent origin evidence used in acceptance tests.
- `resource_success_responses_prepared` is the gateway's prepared successful
  response, not proof that a browser received it. `origin_outcome_uncertain`
  remains separate. A validated body arriving after local closure is refused
  before resource-success preparation; its claim is not refunded.

Timing stages cover issuer operations, whole signing batches (including adapter
validation/encoding), holder verification/gates, Redis claims, origin fetch,
gateway handlers, activation and worker fencing. They exclude full browser access
latency. Handler timing ends at response preparation and excludes raw-header
intake and delivery to the browser. Health queries are excluded from handler
timing. These stage durations overlap and must not be added as a pipeline total.

Each stage separates successful and failed observations into ten fixed bins:
100, 500, 1,000, 5,000, 10,000, 50,000, 100,000, 500,000 and 2,000,000 microseconds,
then overflow. `p50_upper_us` and `p95_upper_us` are **bucket upper bounds**, not
exact percentiles. Empty samples and a percentile landing in overflow are null;
the explicit count/overflow fields explain why. No p99 is emitted. Fast refusals
cannot be presented as improved successful-access latency. Matched release
benchmarking remains Part 12.

## Retention and privacy

Request counters and timing bins retain only the current and previous
five-minute process-relative buckets: approximately five to ten minutes,
not an exact sliding ten-minute history. No raw durations or request records are
kept. Reads/updates expire old buckets; an independent 30-second housekeeping
task also clears them while idle. Storage/cardinality is fixed. Pools, lifecycle
observations and quality flags describe the current process and disappear on
restart. Counters are capped at JavaScript's safe integer maximum.

There is no durable telemetry journal, cross-generation history or automatic
export. Explicitly exported files can outlive the process; keep them private and
remove/replace them after review. This retention does not prune the issuer's
separate security ledger or generation tombstones. Metrics reset/loss cannot
grant a new allowance. Aggregate timing/counts can still reveal workload patterns
to the trusted operator; this is not differential privacy or collusion-proof
anonymity.

The versioned `tf-operator-1` reader validates an exact allowlist of fields,
counter/stage names and histogram structure before rendering/exporting. This
prevents accidental addition of per-client fields to the export surface without
a deliberate schema change. It is not cryptographic attestation of a snapshot.

## Verification

```sh
node product/scripts/check-workspace.mjs
node product/scripts/check-observer.mjs
```

The targeted campaign uses real private sockets, CLI exports, TypeScript token
issuance/proofs, Redis and an independently counted origin. It checks identifier
absence, cached/fresh and success/failure separation, non-renewing observation,
same-UID access, unchanged quota, missing-observer isolation and real in-flight
fencing. Installed Chrome renders the actual export without external requests;
derived UI fixtures check missing/stale data. Those fixtures are not described
as live backend observations. Unit tests cover retention without waiting ten
minutes and exercise contention, safe export and schema rejection.

Ignored development artifacts are `product/evidence/observer-check.json`,
`operator-metrics.json`, `operator-dashboard.html` and a rendered PNG. Source
hashes include the operator's JS/CSS assets. These remain development evidence;
deployment/TLS, release benchmark and final rehearsal gates are separate.
