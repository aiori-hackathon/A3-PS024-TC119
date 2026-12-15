# Implementation decisions

This log records choices in the standalone holder product, with their reasons
and limits. It supplements the versioned protocol and technical documentation.
Dates refer to the work record, not a claimed production release.

Parts 1â€“4 were added retrospectively from their commits and recorded checks on
7 December 2026. Their boundaries describe what existed at each part's end;
later implementation does not turn an earlier feasibility check into product
acceptance evidence.

## Part 1 â€” isolated Rust workspace â€” `f89ee4c`

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Put the finals implementation under a separate `product/` tree | Preserve the working regional submission, IP baseline, ARC and existing contracts while building the holder product | Two implementations coexist; product v2 needs its own integration and deployment |
| Use one Cargo workspace for protocol, issuer, gateway, admin and example app | Share versioned protocol code and build settings without duplicating service contracts | Shared dependencies and contract changes must be checked across the workspace |
| Use digest-pinned Rust 1.89.0 in Linux Docker | Build reproducibly on the Windows laptop without requiring host Rust/C++ installation; match the existing Rust baseline | Docker Desktop and an initial toolchain download are required; suitability still needed the Part 2 dependency gate |
| Start without external Rust dependencies or active listeners | Establish a small, verifiable foundation before choosing cryptography and authorization behavior | Part 1 provided scaffolding only, not a functional security service |
| Make incomplete commands return exit code 78 without side effects | An unfinished service must not look ready or silently create security state | Only help/version worked at this stage |
| Run later workspace checks offline and ignore generated artifacts | Separate reproducible source/lockfiles from disposable build cache and runtime data | A fresh cache still needs an explicit dependency download |
| Reuse one finals branch with Krish as sole developer | Keep implementation history reviewable and avoid altering the accepted `main` baseline during development | Integration into `main` remains a separate authorized step |

## Part 2 â€” cryptographic and browser feasibility â€” `89218f5`

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Select released `blind-rsa-signatures` 0.19.0 with resolved `rsa` 0.10.0 | Integrate an existing implementation behind exact Type 2 framing; verify the published artifact and patched dependency path | Library/source inspection and interoperation are not an independent side-channel audit |
| Preserve RSA-2048, exponent 65537, SHA-384/PSS and exact PSS SPKI identity | Maintain the existing RFC Type 2 profile and interoperability, including its 259/256/354-byte request/response/token sizes | A generic RSA-encryption SPKI for the same key is not an interchangeable key identifier |
| Replace the initial P-256 0.13.2 candidate with 0.14.0 | The earlier candidate pulled crypto-bigint 0.5.5 and failed the recorded advisory audit; the final tree resolved 0.7.12 | No vulnerability ignore was added; future dependency audits are still required |
| Keep the client in browser-safe TypeScript/WebCrypto with the pinned Cloudflare library | Prove real blinding/finalization and browser key/signature behavior before committing to the Rust backend path | No Rust/WASM client rewrite; SDK, browser lifecycle and deployed HTTPS were not implemented here |
| Generate a fresh nonextractable P-256 key per token in the product design | Avoid a reusable holder key becoming a stable cross-token identifier while resisting ordinary private-key export | Same-origin malicious code can still invoke signing; token/key/request correlation is not universally eliminated |
| Use a local ephemeral-key stdin/stdout feasibility binary | Exercise real cryptography without exposing an unauthenticated signing service | Test signer and tooling must be excluded from runtime images |
| Copy reference-library inputs to standalone byte arrays | Some decoders assume zero ArrayBuffer offset; pooled Node Buffers can violate that assumption | Adapter copies add small overhead but avoid incorrect decoding; browser WebCrypto also needs owned buffer types |
| Accept valid high-S and low-S P1363 signatures | Preserve interoperability with the browser/reference verifier | Signature bytes cannot serve as replay identity; Part 3 binds spending to the token instead |
| Use the installed browser and locked build dependencies | Verify actual secure-context/WebCrypto behavior without another browser download | Loopback Chrome success does not establish Firefox, deployed TLS, CORS or persistent-wallet support |
| Treat audit and deterministic-repeat results as bounded evidence | Known-advisory scans and repeated blind-sign outputs answer specific feasibility questions | They do not prove an attack-free system, crash recovery or a Rust latency improvement |

## Part 3 â€” frozen holder-v2 contracts â€” `521c036`

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Version the product separately as TF-HOLDER-2.0.0 | Join Rust/browser consumers without mutating regional-v1 contracts or inventing a new RFC token type | Holder binding is an application profile; interoperability requires matching its framing and domains |
| Generate schemas and Rust/TS models from one source | Prevent field/type drift across consumers and make regeneration checkable | Structural generation does not replace semantic validation or authorization |
| Require bounded canonical ASCII JSON and unpadded base64url | Make commitments deterministic and reject duplicate fields, alternate spellings and ambiguous encodings | Strict clients must use the contract encoder; body/depth limits are explicit |
| Bind the real quota epoch, full issuer identity, policy, ordered batch, voucher commitment and operation before admission | Prevent a stolen voucher or changed retry selecting another batch; keep quota identity independent of holder keys and restarts | The actual ledger and authenticated application boundary still had to enforce the frozen rules |
| Keep standard token bytes unchanged; derive holder context through the RFC challenge | Bind the custom application context without adding nonstandard fields to Type 2 tokens | Expiry and holder policy need gateway enforcement; the token alone does not supply those semantics |
| Separate unsigned proof context from its holder signature and use authenticated fresh nonces | Specify exactly which token, key, request, resource and policy the holder authorizes | A valid structure or MAC input alone is not successful holder verification or a replay claim |
| Derive spend identity from policy plus the token's authenticator input | New nonces or equivalent signature encodings must not create another spend identity | Atomic enforcement remains the gateway/Redis responsibility |
| Use independent synthetic fixtures, with deliberately invalid signatures | Check cross-language bytes and validation without distributing real private keys or pretending shape validation verifies crypto | Golden-message success is not end-to-end authorization evidence |
| Freeze strict canonical HTTPS origins and one configured empty-body GET resource | Avoid caller-selected destinations and make request/context binding unambiguous | No IPv6, arbitrary proxy targets or general HTTP methods in this release |
| Keep application session credentials out of issuer/gateway SDK fetches | Avoid adding stable admission identity to anonymous redemption requests | Authenticated admission remains a separate application callback; transport IP visibility remains |
| Bind admin requests/replies with operation and expected generation/policy | Specify correlation and compare-and-swap behavior before lifecycle code | Message validation cannot establish worker fencing, readiness or authority |

## Part 4 â€” durable admission and quota ledger â€” `4139410`

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Use bundled SQLite 3.54.1, with a 3.51.3 runtime minimum, WAL and FULL synchronization | Provide durable single-host allocation and avoid the documented older WAL-reset issue | Local storage must honor synchronization; this is not HA or a power-loss proof |
| Separate explicit creation from normal open | Missing history must never be interpreted as permission to initialize a fresh allowance | Partial provisioning and uncertain storage require operator investigation |
| Key quota by service, stable authenticated principal and real epoch | Restart, a new holder key, voucher or deployment generation must not refill the same user's window | Authentication and principal derivation belong to the trusted application, not the browser |
| Allocate at registration and reserve against that allocation at issuance | Enforce the cap once while preserving exact-operation progress | Abandonment or retirement does not refund capacity |
| Persist the descriptor and identical registration ACK | Recover a lost registration reply without changing the authorized batch or charging quota again | Changed bindings conflict; a grant ID alone is not a credential |
| Store the voucher commitment rather than its plaintext | Verify the client's retained secret without retaining a reusable raw voucher in the database | Commitments, principals and blinded batches still require private storage and retention policy |
| Compare immutable prebinding before reserving | A thief with the voucher must not pin a substituted batch and consume the owner's grant | Stolen authenticated application sessions remain an admission-layer risk |
| Hold a single-writer OS lock in a private canonical directory | Prevent accidental concurrent issuer authority and reject unsafe paths/permissions | Advisory locking assumes trusted local processes; it is not protection from root or snapshot rollback |
| Validate schema, policy, integrity, foreign keys and accounting on open | Refuse incompatible or inconsistent persisted state instead of guessing a recovery | Startup checks can reduce availability; they do not authenticate arbitrary disk contents |
| Persist observed clock high-water marks and a fault latch | Detected regression or storage uncertainty must not silently reopen issuance | Unobserved clock excursions and dishonest storage remain outside the guarantee |
| Make retirement durable without releasing allocation | Preserve budget consumption when an issuer generation stops | Issuer retirement alone is not a completed gateway fence; activation was not implemented here |
| Bound grants and database pages, refusing capacity exhaustion | Avoid unbounded application state while retaining anti-reissue history | The page cap does not cap total WAL/filesystem use; pruning and deployment disk limits remain later work |
| Test reopening across two containers on a synthetic named volume | Demonstrate persistence beyond one process and stable ACK/reservation/quota | Normal close/reopen does not test kill-at-every-commit, real power loss or signed-result recovery |

## Part 5 â€” Rust issuer and signing service â€” 7 December 2026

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

## Part 6 â€” Rust holder verification gateway â€” 7 December 2026

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Verify holder context, nonce MAC, RSA token and P-256 signature before claiming | A token-only thief's invalid proof must not burn the owner's access | A copied complete valid proof remains raceable; first successful claim wins |
| Reuse the exact frozen holder-v2 transcript and canonical key parsing | Keep browser signatures, approved resources and server context unambiguous | This remains a custom application profile using standard Type 2 tokens |
| Recheck time after crypto and at the atomic claim | Verification starting before expiry must not authorize an expired token/nonce later | Work near expiry may be discarded; wall/monotonic trust assumptions remain explicit |
| Put guard, actual Redis incarnation, time/deadline checks and SET NX in one Lua operation | A separate check followed by a claim could race authority loss or another worker | Redis remains the single live spend authority; no HA/replica fallback is claimed |
| Retain spends to window end plus guard, using token-derived identity | A different nonce or equivalent ECDSA signature must not reopen access | Spend metadata remains for the validity horizon even when the nonce expires |
| Require a pre-staged guard and atomically consume one gateway attachment | Empty Redis and a gateway restart must not automatically resume old token acceptance | Full durable staging/fencing/activation is Part 9; this local component cannot be published as the release lifecycle service |
| Use a separate component namespace | Keep the unfinished local activation path distinct from regional state and future product activation | Production lifecycle integration must deliberately replace or migrate this component-only boundary |
| Close all workers permanently on Redis uncertainty, without reconnect or claim retry | A timeout is not evidence that a claim did not execute | Availability is sacrificed; connectivity/guard restoration cannot reopen this process |
| Add a caller deadline around the single Redis connection attempt | Source inspection showed the library's Unix connect occurs before its handshake timeout applies | A late startup connection is dropped without attaching a guard; one blocked startup helper is terminated when the failed CLI exits, never retried by request workers |
| Use memory-only, finite noeviction Redis | State must not silently evict spends; persistence cannot justify unsupported same-generation recovery | Any uncertain replay-state continuity requires retirement/fresh activation, not restoration of a stale snapshot |
| Forward one fixed GET through a private origin socket only after a confirmed claim | Prevent direct public-origin access, arbitrary upstream routing and token/identity forwarding | One text resource is supported; origin failure consumes the token and can lose delivery |
| Bound workers, connections, bodies and deadlines; retain permits through native work | Disconnects and overload must not create unbounded detached verification jobs | Busy requests are distinct from replay failures; full endpoint budgets/hostile-load evidence remain Part 10 |
| Verify with actual Rust child processes, real Redis, TS signatures and an independent origin counter | Client success alone cannot establish whether a rejected/replayed request reached the resource | Local integration is not deployed TLS/browser acceptance, a power-loss test or a performance benchmark |
| Report actual race admission and timeout execution outcomes | Four-worker backpressure and an unexecuted timed-out claim must not be presented as twenty successful claim checks or post-commit ACK loss | Exact ACK-loss injection and complete lifecycle testing remain required later |

## Part 7 â€” browser SDK and Rust application â€” 7 December 2026

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Keep SDK in TypeScript with native WebCrypto and the pinned Privacy Pass client | Reuse the proven browser crypto path while Rust owns the servers | No WASM rewrite, Node runtime or persistent wallet is introduced |
| Pin/compare approved policy and retain the original pending acquisition | Lost ACKs/responses must not cause reblinding, new grants or changed batches | Same-tab retry only; reload can lose an already charged allowance |
| Publish a wallet only after whole-batch finalization; track finalized items | Avoid partial local success or a second finalize call after progress | Cryptographic failure is terminal rather than replaced with a fresh issuance |
| Remove a wallet entry before sending redemption and never auto-retry it | Response loss cannot safely prove the token was unspent | Conservative delivery uncertainty can lose a token; no refund is claimed |
| Use finite reusable CSPRNG access codes mapped to stable private principals | Provide an actual authentication example without a public arbitrary-principal enrollment endpoint | These are sign-in credentials, not one-time vouchers; code theft and production identity/Sybil policy remain application concerns |
| Let alias codes share a principal and keep sessions separate from quota | Another login/profile/app restart must not create another allowance | Sessions are in memory and restart requires login; durable quota stays in the issuer ledger |
| Use host-only Secure/HttpOnly/Strict cookies plus Origin and CSRF checks | Keep admission authenticated while isolating session credentials from token redemption | HTTPS and same-origin application security are deployment assumptions; XSS can still invoke holder signing |
| Put narrow host-based routing/CORS in the Rust example edge | Join real browser origins without changing anonymous issuer/gateway semantics or adding a Node proxy | This edge is trusted with TLS-side request visibility; it forwards only fixed public routes and never private admission/origin |
| Separate public assets/app admission from the protected origin socket | Prevent browsing directly to the resource and bypassing claims | Correct private mount permissions are required; a privileged host attacker remains outside this boundary |
| Bundle assets ahead of startup with a restrictive CSP and text-only rendering | Deliver a usable frontend with no CDN/runtime build or HTML injection of protected content | Asset build provenance and full TLS packaging are later release checks |
| Use a real browser with a controlled transport bridge for this stage | Exercise actual SDK, cookies, Rust admission and real protected delivery without modifying host certificate trust | This is not a deployed certificate/TLS/DNS/CORS acceptance claim; that gate remains open |
| Test edge preflight responses directly and label browser interception limits | Request fulfillment bypasses native preflight traffic, so absent OPTIONS observations were a harness limitation | Exact backend CORS policy is checked, but native deployed CORS remains a release gate |
| Bound the SDK's nonce-time estimate to one second of future skew | An actual browser run refused a valid nonce because its local clock lagged the gateway; diagnostic timing delayed the response and initially concealed the issue | Larger skew is refused; the frozen proof bytes and strict gateway/Redis authorization time checks remain unchanged |

## Part 8 â€” issuer crash recovery â€” 7 December 2026

| Decision | Why | Tradeoff or boundary |
| --- | --- | --- |
| Require an explicit fault-injection feature and separate build directory | Exercise real internal boundaries without adding a remote/environment-controlled production failure switch | Test artifacts/installers must stay out of runtime images; default builds remain the release path |
| Kill actual issuer children while retaining gateway/Redis and client blinding state | An isolated library reopen would not prove the supported same-generation continuation conditions | This tests issuer-only crashes; gateway/Redis/host restart remains a separate retirement/fencing problem |
| Observe SQL state, client completion and independent origin arrivals | Client success or a counter from the killed process alone is insufficient evidence | Controlled metadata observations are not proof of physical storage behavior |
| Recompute only the exact reserved batch with the same key | Recover lost work without giving another allowance or changing the owner's authorized request | Private operations may repeat physically; one-sign-call-across-crashes is not claimed |
| Compare private test fingerprints without publishing them | Prove pre-commit recomputation/cached results match without logging response material or per-item identifiers | Reports carry booleans/counts; fingerprints remain private test memory |
| Distinguish call entry, batch interruption and partial client delivery | Avoid claiming a kill inside RSA arithmetic or at an exact on-wire byte position | The controlled guarantees are checkpoint boundaries and incomplete client delivery |
| Use SQLite's real page limit plus explicit pre/post-commit errors | Exercise database-full and conservative uncertainty handling without filling the laptop's disk or adding unsafe VFS code | These are not physical disk-full, failed-device-fsync or power-loss tests |
| Latch closed if post-commit acknowledgement becomes uncertain | A stored response must not turn a reported storage fault into silent continued readiness | Preserve the whole result/allocation; trusted lifecycle recovery is still required |
| Inject issuer expiry/retirement after signing with separate fresh fixtures | Verify refusal before result release and preserve already allocated quota | This is not a complete emergency gateway fence; fresh fixtures are not production resets |
| Write a bounded aggregate report with source-state metadata only after success | Make the campaign reviewable without raw credentials or a stale implicit PASS | Dirty development evidence is distinct from a clean release run and formal audit |

Implementation and verification summaries for every completed part are in
[parts.md](parts.md). Versioned contracts and component documents remain the
technical authority for exact interfaces and security boundaries.

## Part 9 â€” lifecycle decisions

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Add an explicit managed local profile; retain the existing component modes | Production activation must not inherit a test-installed Redis guard or report process startup as readiness | Managed issuer/gateway share one Rust process with separate sockets; this is not process-compromise isolation or a distributed deployment |
| Use a shared process-local worker fence and duplicate the existing OS lock into the authority/receipts | Offline recovery must not obtain ownership merely because an issuer object dropped while a gateway claim is still alive | Recovery waits for every ownership reference or full process death; an unreachable worker cannot be acknowledged as fenced |
| Commit a consumed boot before enabling Redis/local acceptance | A crash or lost activation ACK must never permit same-generation gateway resurrection | Ambiguous activation can cost availability and allocated tokens; query status, fence/retire and use fresh keys |
| Keep durable STAGED/ACTIVE/REVOKING/RETIRED states and a distinct completed-fence marker | Issuer-side retirement or writing REVOKING is not evidence that gateway work has settled | Only actual drain or exclusive offline ownership permits the supervisor's completed retirement path |
| Renew a 1.5-second local/Redis lease every 250 ms; check Redis lease/incarnation inside claim Lua | A paused supervisor, empty Redis or connection uncertainty must stop acceptance before replay state can be reused | Scheduling stalls may close a healthy deployment; correctness takes precedence over availability; renewal does not wait behind RSA workers |
| Preserve independent service/epoch/principal allocations across emergency rotation | New generation, keys, voucher or client must not give another same-window allowance | Already allocated but lost/unusable tokens are not automatically refunded |
| Reject overlapping next windows and require three fresh keys plus a fresh generation | Default no-overlap rotation makes old acceptance easy to explain and test, with fewer coexistence rules | Planned rotation is operator-controlled; it may briefly interrupt access and is not a seamless-overlap/HA mechanism |
| Refuse managed ledgers in standalone issuer startup | A component command must not bypass managed authority by reading an ACTIVE database directly | Component test/recovery mode remains useful on its own separately provisioned ledger |
| In managed mode, retire on whole-supervisor crash | Local, inspectable fencing is safer than introducing a partially implemented distributed supervisor | The Part 8 separate issuer-only continuation remains a component capability; this mode does not claim separate issuer OS-process recovery while preserving its gateway |
| Upgrade experimental ledger schema to 2 without auto-migration; retain generation/key history with a finite cap | Silent replacement/migration or pruning can destroy quota/revocation continuity | Older development ledgers refuse; existing live state must not be deleted to work around this; safe migration/pruning/backup procedures remain later work |
| Exercise actual post-commit Redis ACK loss with a private test RESP proxy | A connection timeout before claim does not prove the dangerous committed-but-unacknowledged branch | Test proxy/harness stay outside runtime builds; aggregate evidence never includes tokens, vouchers or raw Redis dumps |
| Keep readiness scoped to local activation/lease and document remaining TLS/deployment gates | A 200 readiness response should mean an implemented check, rather than imply the final release is already packaged | Whole browser/TLS deployment and operational release evidence remain subsequent parts |
| Build/test all workspace targets together | Separate package example builds repeatedly changed the unified Tokio feature set and relinked the same dependencies on this laptop | Required-feature fault examples remain disabled; this changes verification orchestration, not runtime cryptography |

See [LIFECYCLE.md](docs/LIFECYCLE.md) for exact commands and trust boundaries.

## Part 10 â€” security hardening decisions

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Establish a deterministic failure mechanism before changing the harness | Twelve paired passes did not explain the historical exit 101 | The discarded historical stderr cannot be reconstructed; do not claim a proven historical source line |
| Read complete bounded HTTP frames instead of unwrapping read-to-EOF | Linux AF_UNIX can return a full BUSY response followed by reset when a rejected body remains unread; the targeted reproducer established this | Complete errors are valid observations; truncated/ambiguous responses, early reset and write-failed success still fail |
| Preserve the first diagnostic, operation phase and drained-stderr panic location; bound cleanup | An intermittent failure must stay diagnosable instead of being overwritten or hanging teardown | No raw request/token material is printed and no unavailable counter becomes zero |
| Reuse the existing SDK nonce-time helper in the gateway test | The reproduced test-client raw-clock assumption differed from the actual client | No extra gateway/Redis clock or expiry tolerance was introduced |
| Reserve crypto workers after bounded body collection | Four slow bodies demonstrably occupied all gateway crypto capacity; the issuer shared the same ordering | Keep 32 connection slots, 64 KiB/two-second bounds and one/four crypto workers; connection/CPU exhaustion can still refuse clients |
| Preserve rather than strip a UTF-8 BOM in TypeScript decoding | The old TS decoder demonstrably accepted noncanonical BOM-prefixed wire bytes Rust refused | This corrects existing canonical conformance without changing protocol version, accepted cryptography or replay identity |
| Add a shared bounded rejection-only raw header guard before Hyper | The actual HTTP campaign proved identical duplicate lengths were normalized before handler validation | Hyper remains the HTTP parser; preserve original bytes, cap headers/time/count, and keep the outer deadline. External TLS/proxy behavior still needs deployment tests |
| Pin the public P-256/P1363 Wycheproof corpus and license without changing crypto dependencies | Independent negative vectors cover arithmetic/scalar/encoding edge cases beyond self-generated happy paths | Corpus checks and Node WebCrypto do not establish an audit, constant-time behavior or unexecuted browser support |
| Run focused differential cases, two fixed 10,000-mutation seeds and bounded ten-minute parser targets | Reproducible finite exploration is inspectable and can be executed offline | Mutation smoke fuzzing is neither exhaustive nor coverage-guided; accepted structure is never authorization |
| Probe actual admin peer credentials under a different UID, independently of filesystem permissions | Private-directory denial alone would not prove the implemented same-UID check | Only synthetic container tmpfs permissions are temporarily relaxed/restored; no host account or permission change |
| Reconcile hostile-workload results with origin and Redis state | HTTP/client PASS alone could conceal unauthorized forwarding or lost evidence | Small debug-workload RSS/fd observations and BUSY counts are not production capacity or Rust speedup claims |
| Keep deployed TLS/CA/SNI/native CORS at the deployment gate | Routed local browser checks cannot prove those properties | Do not call full T10 or final release acceptance complete on local HTTP evidence alone |
| Leave the signer adapter unchanged after inspecting its bounds | Existing pre-reservation batch validation already rejects zero/out-of-range and duplicate blinded requests; the library checks size/range and self-checks private operations | Do not invent another signing-oracle feature or add unnecessary cryptographic state to address an already enforced boundary |

## Part 11 â€” aggregate observability decisions

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Add fixed counters/histograms rather than per-request traces or arbitrary labels | Operators need useful activity/refusal/timing information without introducing client/holder identifiers | Service/current-generation configuration is visible; aggregate workload correlation is still possible for the trusted operator |
| Retain two five-minute in-memory buckets and use separate housekeeping | Bound request-telemetry storage and idle retention without depending on viewer activity | This is a bucketed five-to-ten-minute range, not an exact sliding window; exported files have explicit operator-managed retention |
| Use try-lock/drop with a visible quality count | Observability contention must not block or authorize work | Counters are best-effort and unsuitable as billing or acceptance proof; missing data stays unknown |
| Separate fresh/cache results, confirmed claims, send attempts, validated origin replies and prepared resource responses | A counter must describe the boundary actually observed | No claim of client delivery or independent origin arrival; uncertain Redis commits can exist without confirmed-claim telemetry |
| Split success/failure histogram bins and label quantiles as upper bounds | Fast rejections must not look like latency improvement | Coarse operational p50/p95 only; no p99 or language speedup claim; full benchmark work remains Part 12 |
| Recheck the existing permit before releasing a completed origin body | Instrumentation exposed the missing final recheck required by the declared forwarding contract | Late/fenced outcomes remain uncertain and spent; no refund, retry or changed claim identity |
| Use a separate same-UID read-only observer socket | Reading metrics must not share admin mutation semantics or become a public information endpoint | No TCP observer service; client and server check ownership/credentials; viewer loss never becomes authority renewal or quota reset |
| Export a self-contained capture instead of adding another live web service | A usable operator view can be delivered without new authentication/CORS/listener machinery | Manual regeneration/reload; capture time and stale/missing status are explicit |
| Restrict exports to a marked, private, dedicated directory with fixed names | A viewer command must not overwrite issuer state or key files accidentally | Refuse unexpected contents, wrong owners, links and public permissions; do not auto-repair unrelated directories |
| Enforce a closed snapshot schema and text-only/CSP rendering | Guard against accidental identifier leakage and unsafe rendered data | Explicit schema review is required to add fields; an exported snapshot is not a signed attestation |

## Part 12 â€” benchmark decisions

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Measure actual optimized services through private Linux HTTP sockets | Avoid attributing Docker CLI/test control-bridge overhead to server latency | Unix sockets, test RESP pass-through proxy and serialized counted origin are declared; native TLS/browser timings remain deployment work |
| Preserve production quota and allocate fresh synthetic benchmark principals | Sample count must not require weakening the five-use admission rule | Private synthetic grants bypass application login; this is a protocol load driver, not a real-user population or SDK browser benchmark |
| Keep acquisition, exact durable retry and full access separate | Signing, client blinding and redemption have different costs; the old redemption-only timer omits nonce/proof work | Acquisition is a five-token batch; stage percentiles must not be added |
| Freeze scored settings after one unscored pilot | Bound laptop work without tuning scored results for a favorable headline | Fixed five alternating batches, sample/preparation/time caps and incomplete outcomes remain visible |
| Use planned send times and count work that cannot start | Client backpressure must not conceal overload | Bounded concurrency drops scheduled work explicitly; excessive scheduler lag invalidates capacity interpretation |
| Publish all numeric samples and exact nearest-rank statistics | Quantiles must be reproducible and failures must not improve successful latency | Suppress p99 below 10,000 successes; operational histogram bounds stay distinct |
| Add paired same-input crypto measurements without a production legacy profile | Useful primitive evidence does not justify another runtime verification mode or protocol adapter | Not a replacement for B01 legacy HTTP/TLS parity or B02 full issuer transport; no whole-service/language speedup claim |
| Record tmpfs, shared client/server CPU and unverified power state | These can materially alter fsync cost and scheduling | Logical WAL/FULL behavior is retained, but persistent-disk latency, power-loss durability and isolated service capacity remain unmeasured |
| Bind measurements to source, locks, optimized binaries and a build manifest | Prevent timing stale binaries and silently changed source | Hashes are reproducibility aids, not signed attestations; development dirty-tree status stays truthful |
| Leave legacy IP/ARC unchanged and label unexecuted comparisons NOT_RUN | Different security work must not be presented as a language comparison | Existing regional evidence is preserved separately; release gates still need their actual topology |
| Refuse scored traffic after a clock-only preflight observes wall-clock rollback | Actual gateway closure correlated with a roughly 93 ms backwards Redis/host time step; an independent minute saw steps of 104 and 100 ms | Do not weaken the production rollback check, lease or RPC bounds; VM repair and fresh measured campaigns remain required |
| Keep draining the managed child's stderr after test readiness and preserve missing telemetry as unavailable | Dropping that pipe can hide diagnostics or introduce BrokenPipe panics; the earlier snapshot command panicked when the viewer was unavailable | Test-only collection must survive an expected closure; missing telemetry is not zero and cannot become PASS |
| Add fixed credential-free fault categories with a nonpanicking sink after terminal closure | The initial generic uncertainty could not distinguish clock rollback from Redis guard/transport loss | Close the relevant authority/replay path before diagnostic I/O and release its clock lock; no token/request data or per-principal label; error category never authorizes work |

## Part 13 â€” deployment packaging decisions

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Keep the managed issuer/gateway process and add a separate Rust operator binary | Reuse the tested ownership/fence model without a new network control plane | One trusted Linux host; no distributed authority or automatic failover |
| Ship an explicit four-binary/four-asset allowlist | Build caches, test harnesses and credentials must never enter runtime layers | Node remains host build/operator tooling; no Node or compiler in the runtime image |
| Run services as UID 10001 with read-only roots, dropped capabilities and bounded tmpfs | Preserve Unix ownership checks and reduce writable/runtime surface | A scoped root bootstrap changes only unused root-owned volume directories |
| Give only TLS a loopback-published bridge network | Docker Desktop refused the published listener on the internal bridge despite Nginx running | Private roles have network mode none; proxy egress is not separately firewalled, but its upstream is a fixed socket |
| Keep role-specific key, ledger, inventory, operator and socket volumes | Public routing must not grant private admission/admin/origin or signing-key access | Managed roles still share a process; privileged host operators remain trusted |
| Generate a local CA and leaf certificate; never auto-install trust | TLS tests need real verification, and users must control certificate-store changes | Node uses an explicit CA; native browser trust/journey is a separate gate; no validation bypass |
| Require explicit provisioning, activation and stopped-service rotation | Starting containers must not refill quota or resume uncertain authority | Init refuses existing/partial state; activation is clock-gated; rotation retains the real epoch and uses fresh keys |
| Use persistent volumes and fixed fifteen-minute epochs | Durable accounting needs persistent storage; restart must not move the window | Five uses per provisioned principal; advancing requires a real elapsed boundary |
| Validate proxy configuration and trusted TLS handshake before reporting startup | Container creation is not a usable listener | Reports started/STAGED, not activated or end-to-end ready |
| Preserve partial rotation files and refuse automatic repair | Durable staging and policy-file replacement are not one transaction | Interrupted replacement can require private reconciliation; no ledger reset or rollback restore |
| Export only images and integrity manifests | Offline startup must not download dependencies or leak running-service secrets | Export is not a state backup; hashes do not authenticate an untrusted bundle author |
| Use three dedicated local image tags bound individually to frozen image IDs | An archive must remain usable without registry metadata and must reject swapped role tags | Redis's source registry digest remains recorded; local tags alone never establish image identity |
| Keep clock/browser acceptance open after TLS checks | The VM still regresses and no browser trust store was modified | TLS boundary PASS is not sustained readiness, full browser support or final benchmark acceptance |

## Part 12 follow-up - repaired environment and matched protocol

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Update Docker Desktop before changing security behavior | The old environment repeatedly stepped wall time backwards; the user installed 4.102.0 and a five-minute observation then saw zero backward steps | Strict rollback refusal, 1500 ms lease and heartbeat/RPC bounds remain unchanged; a finite observation is not a future stability guarantee |
| Allow Docker startup separately from the clock sampling interval | The first five-minute command timed out without a clock result | A timeout is not PASS; the in-container five-minute sampling interval is retained and a new bounded observation is required |
| Replace the unimplemented historical B01/B02 scopes with explicitly named current-protocol comparisons | The user approved the same current holder-bound protocol in both languages instead of a separate regional compatibility adapter | Historical B01/B02 were not executed; B01-v2-reference/B02-v2-memory-vs-durable cannot establish a historical migration speedup |
| Build a benchmark-only TS reference using real protocol validation, crypto and unchanged claim Lua | Full access comparison needs equivalent authenticated work, not a primitive ratio presented as a service ratio | Reference is newly constructed; volatile issuance lacks Rust's crash recovery; storage/crypto differences prevent an isolated language conclusion |
| Use one TS signer worker and hold four gateway slots through origin completion | Blind signing must not block heartbeats; concurrency bounds must cover actual protected work | Shared two-CPU budget and a serialized fixture origin limit interpretation; this is not production capacity |
| Terminate matched TLS in a separate common fixture process | Both lanes need the same TLS version, DNS/CA checks and connection policy without coupling TS signing to TLS scheduling | Actual TLS 1.3, fresh connections and verified fixture CA; not production Nginx or native browser timing |
| Pin RESP2 for the reference connection | The private fault proxy and Rust client use RESP2; the installed ioredis defaults to RESP3 | Explicit compatibility setting fixes the test connection; no protocol or replay policy is weakened |
| Require meaningful negative crypto fixtures and independent counters before scoring | A malformed MAC or token-type mutation can be rejected before authentication and cannot prove HMAC/RSA enforcement | Correctly shaped mutations, matching nonce/proof, exact ACCESS_DENIED and unchanged origin/spend counts; twelve finite prerequisites are not exhaustive certification |
| Keep pilots, failures and scored reports separate and verify raw results | Test plumbing must be corrected before any speedup statement; successful latency cannot hide refused work | All outcomes, per-process scope, dirty-source status and tmpfs/durability caveats remain visible; no p99 below 10000 successes |
| Preserve incomplete scored workloads instead of tuning for PASS | The matched TS reference missed 17/250 offered accesses and the independent Rust campaign missed 134/10000 | Both campaigns completed and verified but retain INCONCLUSIVE completion; hostile safety/availability and finite readiness are separately reported |
| Redact arbitrary assertion values in failed paired runs | Exception messages can embed synthetic issuance-response bytes | Keep fixed failure categories, phase and source location; diagnostic-only hardening after scoring does not relabel the measured source identity |

## Part 12 performance follow-up - immutable policy validation

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Investigate client work before increasing server limits | 133/134 Rust load misses never reached the gateway; old traces show the client used roughly three times the managed process CPU at concurrency one, and proof preparation repeatedly imported the issuer RSA key | A driver capacity miss is not an unauthorized resource request or proof of a gateway bug; shared-host scheduling remains a separate limitation |
| Memoize static validation, issuer modulus and digest for immutable policy objects | Policy structure, approved issuer key and digest cannot change for the actual SDK's frozen flat policy; importing/exporting the same RSA key repeatedly adds avoidable client work | Weak maps do not retain discarded policies; one pending promise shares concurrent validation; rejected promises are evicted |
| Require frozen plain data, excluding accessors and nested values, before caching | Object.freeze alone does not make a getter's result immutable | Mutable policies and frozen accessor objects still receive full validation every call; no attacker-controlled mutable value becomes trusted from an earlier check |
| Keep window/nonce checks and all request authentication outside the static cache | Expiry and token/holder/request bindings must be checked for each actual request | No changes to gateway proof validation, quota, Redis atomic claim, lease, RPC bounds or concurrency; no automatic retry or token refund |
| Freeze private benchmark policies to match the real SDK | The actual client already freezes its cloned approved policy; the driver must exercise that supported path | Same protocol, offered rates and resource limits; old and new evidence remain separate and timings are not pooled |
| Use an unscored short diagnostic before a full campaign | Check whether the targeted change helps before another long laptop run | Three 250-token batches per load plus CPU cgroup evidence; not a substitute for full scored or hostile-workload acceptance |
| Accept the optimization only after fresh unchanged full campaigns | The short diagnostic still had three driver skips around one scheduling pause | Fresh paired comparison delivered 250/250 per lane and full Rust campaign 10000/10000; both strict verifiers passed; original failures stay visible and no future real-time guarantee is implied |

## Part 13 follow-up - activation and native browser validation

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Rerun packaged activation after the clock repair | Earlier TLS tests had left the generation STAGED because of real clock rollback | All 37 deployment checks now pass with activation true; strict rollback/lease policy is unchanged |
| Use only fresh test deployments and a disposable browser profile | A real browser needs a trusted CA, but acceptance must not change Windows trust or ordinary user profiles | Unique checker volumes, public CA verified against the operator, guarded profile-local Chromium v1 database, no OS CA or enterprise policy modification |
| Prove certificate refusal before trust and after removal | A successful page alone cannot distinguish real certificate verification from a bypass | Fresh untrusted CA and removed trust both receive native authority errors; no certificate-ignore flag, mock transport or browser response fulfillment |
| Observe preflights through read-only Chrome network events | Playwright's high-level events omit frame-less Chromium requests; an initial assertion incorrectly interpreted their absence | Native OPTIONS requests are actually observed; no Fetch interception, manufactured preflight response or disabled CORS |
| Reconcile browser actions with independent origin/Redis observations | UI balance or a successful fetch alone cannot establish protected-delivery/replay behavior | Seven actual deliveries match seven spends; replay adds neither; reload/alias cannot refill a principal and another admitted principal retains access |
| Use a finite sixty-second no-traffic idle observation and explicit stop | Verify the reported inactivity concern in the real packaged topology without promising continuous availability | Gateway remained ready with unchanged origin/spend counters, then delivered another browser resource; manual stop acknowledged fencing; real epoch expiry remains enforced |
| Keep proof metadata credential-free and scoped | Browser automation can expose login codes, cookies or full token/proof bodies in errors/traces | No trace/HAR/body export; fixed failure categories, public metadata and checksummed evidence; default user deployment and private volumes untouched |

## Part 14 - offline release and rehearsal decisions

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Put a bounded read-only clock observer in the existing Rust operator | Activation otherwise required a Node Docker image absent from the three-image runtime archive, a clean-machine offline dependency gap | Same zero-tolerance backward-step observation and 60/300-second bounds; no authority, signing or request-path change and no new crate |
| Preserve the developer Node clock probe as a separate path | Existing benchmark tooling and scoped results should not silently change their prerequisite implementation | Deployment explicitly selects `--runtime`; the new observer has rollback/forward/invalid-duration regressions and real VM sampling |
| Package only a clean committed freeze and matching built images | A portable demo must identify its exact code and refuse stale/dirty build metadata | Three images, two built-in Node operator scripts, pinned configuration, public guides and scoped evidence; checksums are not author authentication |
| Keep all authority and browser trust out of the factory bundle | Shipping private ledger/keys/login state would undermine admission/recovery and portability | New machine provisions fresh private state; existing real users are never reset or restored from the archive |
| Rehearse through imported images and copied bundle scripts twice | Image save/load alone did not prove usable offline startup | Two timed six-minute native-browser flows with private observations, no registry/package fetch and browser external DNS blocked; laptop network remains on and no fresh-OS certification is claimed |
| Wait for real epoch boundaries instead of inventing a demo window | Startup/preflight plus six minutes must fit the real allowance lifetime | Rehearsal may wait for the next actual epoch; no clock adjustment, quota refill or policy-duration exception |
| Keep earlier performance/fault evidence tied to its actual source | Only deployment preflight and packaging change here; repeating all load tests would not test a changed request path | Reuse verified scoped records with original identities; frozen-release receipts separately identify the new operator/image bundle |
| Stop after final evidence and runbook acceptance | Finals preparation needs a reproducible usable artifact, not another feature cycle | Preserve single-host/fail-closed and browser/dependency limitations; no main merge or unrelated presentation/legacy changes |
| Retain the clean executable freeze separately from later result documentation | Final receipts are produced only after building and rehearsing the committed artifact | Bundle remains bound to 9c8a6f3 and its immutable manifest; later documentation does not pretend to be the measured source |
| Close acceptance after both imported-bundle rehearsals passed | Two complete six-minute runs each passed 34 assertions, with seven deliveries/spends and native trust removal | Same prepared laptop, browser external DNS blocked, no physical network disconnection/fresh-OS claim; all test state cleaned and ordinary authority preserved |

## Finals readiness F01 - logout truthfulness and current status, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Confirm server logout only after a successful HTTP response | The old handler ignored HTTP 403/500 and displayed a false success while the server session could remain valid | A successful response acknowledges logout under the existing authenticated endpoint contract; no auth/protocol changes |
| Preserve the wallet and report unconfirmed logout on HTTP refusal or transport uncertainty | A refused request is not session revocation; a lost reply can occur before or after revocation | No automatic retry, refund, new grant or claim that the session definitely survived. Reload queries actual session state but loses tab memory |
| Give logout a five-second abort deadline | An unavailable endpoint must not hold the UI working indefinitely | Timeout is uncertainty, not evidence that the server did not process logout |
| Defer fresh client initialization until explicit sign-in after acknowledged logout | Re-fetching issuer configuration after logout could turn confirmed sign-out into a generic failure and added an unnecessary dependency | Disposed wallet is never resurrected; fresh client has no allocation authority and cannot refill charged quota |
| Use focused synthetic UI checks plus the existing real browser/Rust bridge | Pure helper tests could miss the actual handler; HTTP-status mocks alone cannot prove real session revocation after a dropped response | 53 UI assertions and 38 bridge assertions passed. Bridge failure injection is test-only, and is not native TLS/deployed package acceptance |
| Publish one supported-scope table and link historical component records to current evidence | Completed lifecycle/native tests were still described as future work in current-facing docs | Keep historical reports and exact artifact identities; the accepted 9c8a6f3 bundle remains unchanged until a later replacement freeze |
| Avoid unrelated protocol/backend changes and broad load reruns | F01 changes frontend behavior and documentation; earlier load/recovery work is not invalidated as evidence of its original source | No new crypto, wallet persistence, refunds, HA, legacy changes or main integration |

## Finals readiness F02 - local judge theft/replay demonstration, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Keep the F02 controller and actors as host-side scripts outside runtime images | Judges need a clear demonstration without adding debug globals, signing/reset endpoints, or Node tooling to shipped images or the browser SDK | Uses isolated Node/WebCrypto actors over real TLS 1.3; this is not native-browser SDK acceptance, and controller source identity stays separate from `9c8a6f3` images |
| Isolate `owner` and `thief` in separate child processes over bounded JSON IPC | Enforces that the `thief` receives only copied token bytes and public context, never the owner's nonextractable P-256 key, access code, cookie, or voucher | Proves token-only copying resistance and single redemption; does not prevent malicious same-origin signing, stolen sessions, or an attacker racing a copied valid signed request |
| Replace `Uint8Array` identity inequality (`!==`) with canonical byte comparison (`policiesEqual`) and fix `makeProof` `CryptoKey` parameter (`signProof`) | Initial review and live execution uncovered both test-actor defects (`judge-d5e72389b9e5` failed at issuance; `judge-cf4fce8e7bb4` failed at `token-theft`) | Retains strict policy equality and WebCrypto key nonextractability; failed receipts remain honestly labelled rather than discarded |
| Reconcile every phase with independent container, Redis `run_id`/`spent:*`, and private-origin counters | Client errors or green UI alone cannot prove no token consumption or origin delivery occurred | Missing observer output becomes `UNKNOWN`/`INCONCLUSIVE`, never zero or `PASS`; container/Redis restarts invalidate attribution |
| Keep `owner-redemption` and `request-replay` unpaused in `--interactive` and hold the warm fixture at the final gate | An interactive pause between redemption and replay could expire the 30-second nonce and turn a replay check into `EXPIRED`; presenters still need time to explain before fencing | Insufficient remaining epoch time (`< 5` minutes) or an occupied `8443` port refuses upfront without altering clocks or quotas |
| Export allowlisted JSON, SHA-256 sidecar, and strict-CSP static HTML (`default-src 'none'`) | Shows sanitized deltas and status without exposing tokens, keys, cookies, vouchers, nonces, or proof bodies, and without adding a live control server | HTML refreshes only while `RUNNING`; finished receipts are explicitly labelled as recorded evidence; checksums verify integrity, not independent attestation |

## Finals readiness F03 - shared-egress proof and read-only preflight, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Route isolated Node SDK containers through a fixed `CONNECT` proxy and TCP witness without TLS interception | Proves two clients share an upstream proxy peer while maintaining independent quotas, without adding a browser proxy or weakening TLS 1.3 verification | Uses the actual compiled TS SDK in Node containers; this is not native-browser proxy/CORS acceptance, a public VPN test, or proof of unique-human admission |
| Enforce direct-bypass blocking, pause/resume outage controls, and unapproved-target refusals before quota steps | A configured proxy without negative controls cannot distinguish proxy traversal from accidental direct access | Witness observes the proxy's egress peer; Nginx observes the witness, and witness counts include negative TLS controls rather than only deliveries |
| Verify private `/inventory/accounts.json` alias-to-principal mapping in controller memory without exporting identifiers | Confirms `client-1` and `client-1-alias` map to the same principal (and `client-2` differs) before the live fresh-alias refusal | Exports only boolean `fresh_alias_refused` and `a_reallocation_refused`; no access codes, code hashes, or principal IDs enter receipts |
| Validate RPC replies before clearing pending state, reject post-ready `{ready: true}`, and kill timed-out sidecars | A malformed reply or stray ready line must settle promptly with rejection instead of hanging or falsely continuing | Covered by focused fake-stream regressions in `check-egress.mjs`; sidecar containers remain read-only, non-root, and cap-dropped |
| Guard `ProxyAgent` against pre-aborted signals and CONNECT-after-cancel races | Focused cancellation testing caught a pre-aborted `AbortSignal` still opening a proxy connection and missing `finished` guard on `connect` | Verified against local ephemeral `127.0.0.1` fixtures across pre-connection, CONNECT, and TLS setup cancellation without leaving sockets open |
| Inspect all Docker volumes before launching read-only preflight observers and report `UNKNOWN` grant/generation counts | Prevents unprovisioned preflight from implicitly creating named volumes and avoids inventing healthy/zero utilization without a counter API | Reports database/WAL/SHM/other/total + filesystem free space with a 5-minute epoch and 64-MiB local presentation heuristic (`CHECKS_PASS_WITH_LIMITS`); not a clock probe or capacity guarantee |

## Finals readiness F04 - privacy, requirements, and integration packet, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Document metadata retention strictly from inspected code/config/sinks without inventing short ledger TTLs | SQLite retains `principal`, `grants`, and `issuance_operations` blinded batches without automatic pruning; policy expiry does not delete durable rows | Automatic retention/pruning remains deferred (`f07.md`); operators must treat `ledger` and `operator` volumes as sensitive private state |
| Distinguish standard RFC 9578 Type 2 bytes, application holder binding, and cohosted managed roles | Prevents overclaiming novel cryptography, browser hardware attestation, or independent issuer/gateway compromise domains | Single-host managed runtime cohosts issuer and gateway in one `tokenforge-admin` process; transport IP visibility and timing correlation remain |
| Map every `PS-024.pdf` requirement to its exact evidence class and source/bundle identity | Separates current component/Node-SDK/frozen-bundle receipts from genuine remaining gaps (native-browser proxy `O1`, F05 timing slice, F06 deck/rehearsal) | Ignored local `product/evidence/` receipts include regeneration commands; historical `src/` IP/ARC proof is never relabelled as Rust product evidence |
| Reuse the existing `example/main.ts` + `createClient` + `tokenforge-example-app` rather than inventing another SDK or endpoint | Matches the actual packaged architecture and keeps the `9c8a6f3` runtime images and public SDK API unchanged | Integrators replace `/inventory/accounts.json` + `/app/login` with their IdP/principal derivation and `/v2/private/resource` with their single GET upstream; arbitrary-resource proxying and HA are not supplied |
| Verify sinks and integration boundaries using a live synthetic canary script (`check-integration-sinks.mjs`) | Inspecting `docker logs`, `nginx.conf`, Redis `KEYS *`, `metrics.sock`, and read-only SQLite tables proves canary absence empirically alongside static code inspection | Runs `createClient` in Node over TLS 1.3 against the packaged `9c8a6f3` containers; does not replace native Chromium acceptance or serve as a formal third-party audit |

## Finals readiness F04 follow-up - privacy and evidence precision, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Distinguish narrow admission handler inputs from full `tokenforge-example-app` and Nginx process visibility | Both `tls` (Nginx) and `app` (`example-app/src/server.rs` edge forwarding) handle decrypted `/v2/holder/*` bodies transiently in RAM; disabled Nginx logs prevent persistence, not process visibility | The single-host package does not provide privacy against its shared trusted edge/operator; it does not claim every transcript yields a 1:1 principal mapping when cohorts overlap |
| Inspect Redis guard/spent values in addition to key names and inspect SQLite only after fencing/stopping the writer | Key-name scanning alone omitted Redis values, and copying live WAL files (`ad38aefed2ef`) is not a coherent snapshot while the supervisor runs | Earlier `ad38aefed2ef` receipt stays preserved honestly; `865bc2c57b03` inspects live logs/Nginx/metrics/Redis values, stops/fences, checks shutdown logs, then reads quiescent SQLite |
| Record controller source scope, `sdk_bundle_hash`, deployment IDs, and sanitized failure reasons, verified by `verify-integration-sinks.mjs` | Hashing only the checker script left SDK/protocol identity implicit, and raw `try/finally` errors could leak strings | Verifier (`verify-integration-sinks.mjs`) checks schema, expected check names, counts, and checksum; checksums are integrity, not third-party attestation |
| Align retry, uncertainty, canonical framing, Nginx version, and F01-vs-`9c8a6f3` descriptions with actual code | `DEPENDENCY_UNCERTAIN` (`503`) and `BUSY` (`503`) are `retry: "none"`; post-dispatch `DEPENDENCY_UNCERTAIN` reports `refused` while `RESOURCE_OUTCOME_UNCERTAIN` reports `resource-outcome-uncertain` | Both post-dispatch uncertainty paths consume/strand the wallet entry without retry or refund; canonical frames use `frame(...)`, not literal concatenation |

## Finals readiness F05 - native-browser and persistent-storage timing slice, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Freeze `DEPLOYED_TIMING_PLAN.md` before running the live campaign with `n = 5` acquisitions and `n = 25` nested accesses | Measures all five provisioned principals (`client-1`..`client-5`) within one real 15-minute UTC epoch without changing quota rules, adding enrollment, or tuning parameters after seeing numbers | Descriptive small sample only (first sample, min, median, max, raw samples); excludes p95/p99, statistical significance, and `client-1-alias` |
| Time inside Chromium via capture `click` + `MutationObserver` on `#signout` cycle + read-only CDP confirmation + outside-timing `observe()` | Avoids Playwright IPC wall-clock noise, never counts `wallet.shift()` or stale `#resource` text alone as delivery, and leaves frozen `9c8a6f3` runtime images and CORS/keepalive settings unchanged | Measures UI interaction + end-to-end protocol over non-keepalive TLS 1.3 (`keepalive_timeout 0`, no TLS session cache/tickets); cannot be pooled with UDS or tmpfs Node-TLS benchmarks |
| Inspect named-volume `ledger` mount metadata live and SQLite `PRAGMA journal_mode`/`synchronous` only after `stop` + `compose down` | Uses the real persistent Docker volume (`local`, container `ext4`, `wal`, `synchronous=2` FULL) without unsafe live WAL reads or altering deployment durability | Docker Desktop WSL virtual disk; `sync` calls do not measure physical SSD `fsync` latency or prove power-loss durability |
| Keep every offered action, assign `null` (never `0 ms`) to failed/unavailable timings, and validate via offline verifier `--self-test` before measuring | Prevents incomplete campaigns or wallet-only decrements from counting as latency-only passes or corrupting summaries | Receipt checksums (`verify-deployed-browser.mjs`) verify schema, counters, and raw sample reconciliation, not third-party execution attestation |

## Finals readiness F05 follow-up - evidence provenance and failure retention, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Retain every offered action via per-action `try/finally` (`executeOfferedAction`) even if CDP collection or `observe()` throws | Previously, an exception after `measureUiAction` omitted the attempted click from `actions`, undercounting offered work on failures | Unobserved counters become `null` (never `0`) with `duration_ms: null` and sanitized `reason`; campaign stops without fabricating unattempted future actions |
| Separate DB-header `sqlite_journal_mode` observation from frozen-source writer `synchronous = FULL` (`storage.rs`) in `tf-f05-deployed-browser-2` | `PRAGMA synchronous` is per-connection, so a fresh post-stop reader reporting `2` coexists with a `0` (`OFF`) writer and cannot prove writer settings | Preserves scored `3ccf1062910a` (`v1`) untouched with an explicit addendum; `v2` rejects `post-stop-reader-pragma` as writer evidence without rerunning live tests or altering Rust |
| Distinguish `epoch_remaining_at_setup_start_ms` from `epoch_remaining_at_measurement_start_ms` and HTML-escape static report strings | Clarifies exact epoch capture timing and prevents unescaped schema-valid strings in `browser`, `storage`, or `scope` from becoming HTML markup | Local static receipt hygiene only; frozen `9c8a6f3` runtime images and scored `3ccf1062910a` raw latencies remain unchanged |

## Finals readiness F06 - presentation sequence, fallback recording, and replacement freeze, 11 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Run only the native Chromium deployment live on `127.0.0.1:8443` (activated pre-timer) and show F02/F03 from verified static receipts and the MP4 fallback | Ordinary app, F02, and F03 all bind port `8443` and run 60-second clock checks on startup; restarting fixtures mid-pitch burns stage time and risks window exhaustion | Assumes a 6-minute slot (target ~5 minutes with ~1 min margin) until Krish confirms organizer rules; never claims F02/F03 ran inside the live browser stage deployment |
| Record `TokenForge-Finals-Fallback.mp4` from actual Chromium screenshots of the `15eb67d` deployment + `judge-99234b0f25d2` / `egress-747e2afd4ba5` HTML receipts via cached `ffmpeg` | Avoids downloading unapproved Playwright ffmpeg dependencies while delivering a 73.57s offline playable MP4 with zero exposed secrets or access codes | Labelled `RECORDED FALLBACK EXECUTION`; represents agent-operated automated recording rather than human live rehearsal |
| Freeze clean source (`15eb67d`), rebuild & package replacement 3-image runtime archive (`tokenforge-15eb67db17d3-ea226a`), and preserve `tokenforge-9c8a6f35307d-729691` untouched | Incorporates F01's confirmed logout UI into the packaged runtime while preserving the two-rehearsal `9c8a6f3` bundle and clean 3-image contract | F02â€“F05 harnesses (`node:24.22.1-bookworm-slim` + `product/web/node_modules`) stay documented as prepared-laptop repository tools rather than inflating the 3-image runtime promise |
| Distinguish automated technical validation from Krish's required human rehearsals and physical offline laptop test | Browser scripts cannot verify human speech pacing, Q&A handling, or true hardware Wi-Fi disconnect | Technical F06 package is complete and verified; human acceptance remains explicitly unchecked until Krish executes the runbook checklist |
## F07 optional checks, 12 December 2026

The Chromium fixture uses a temporary loopback proxy with fixed destinations.
It checks whether each fresh browser context depends on that path before
measuring the two clients. The original Docker shared-egress receipt remains
the evidence for the separate TCP-witness topology.

Preflight reads both capacity counts in one SQLite statement on a read-only
mount. It checks the schema version and configured generation and reports
`UNKNOWN` if the snapshot is unavailable. This keeps the counts advisory and
keeps the operator and authorization code unchanged.

## T01 - separate-service topology design, 12 December 2026

The primary finals demonstration will restore five client containers, one shared
proxy, two separate Rust gateways, one replay Redis, a separate Rust issuer and
protected resource, with one local browser control window. The previous compact
deployment remains a labelled fallback. See [the design](docs/TOPOLOGY_DESIGN.md)
and [feature-preservation mapping](docs/TOPOLOGY_PRESERVATION.md).

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Reuse holder crypto/SDK and retain all applicable 14+7 improvements; change service composition and lifecycle explicitly | Restores the requested regional interaction and role separation without reverting finals behavior | Separate containers are not proof of HA, non-collusion or traffic-analysis resistance; changed deployment evidence must be regenerated |
| Keep issuer-only SQLite ownership, WAL/FULL and complete-response recovery until T07 measures marginal cost | Current whole-browser timing does not isolate recovery overhead; topology acceptance must not mix durability changes | No new storage benchmark or database migration in T01; later behavior changes require affected acceptance/package renewal |
| Introduce one private coordinator, fixed A/B boot membership, an explicit coordinator lease and shared generation-wide spends | Current managed guard has one owner and shared process/lock; running it twice is invalid | No same-generation gateway replacement or transparent partial-failure service; loss of required gateway/coordinator/replay continuity closes the generation |
| Preserve original-expiry bounded authority, terminal closure and both-member drain/termination proof | Delayed control traffic must not extend authority; issuer lock release cannot prove independent gateway death | New private lifecycle schema/implementation is still pending; no successful fence from timeout or unavailable Redis revocation |
| Keep gateway renewal independent of issuer health; permit restricted issuer-only reattachment | Preserves exact issuance recovery during a separate issuer outage while original gateways/coordinator/Redis remain continuous | New issuer boot needs fresh correlated authorization and unchanged ledger/key/policy; consumed activation is never repeated; uncertainty refuses continuation |
| Use private role-specific Unix sockets and mounts; keep Docker on the host | Separates backend interfaces without exposing private ports, management or key material to clients | Common UID alone is not role authentication; Redis-capable services remain trusted and are not isolated against malicious guard mutation by this design |
| Browser controls five persistent TS SDK actors; it does not hold their wallets | Recreates regional single-window interaction while retaining real per-client state | Panel refresh differs from actor restart or native-browser tab loss; all three must be labelled truthfully |
| Preserve accepted bundles and leave pre-existing five-client script edits unstaged in T01 | Current partial fixture still uses cohosted backend and is not replacement acceptance | Commit documentation only; T02-T07 remain unimplemented/unaccepted |

Astra reviewed the design and identified the issuer-liveness dependency,
coordinator lease, caller-authorization and fence-evidence requirements now
included above. Model review is design input, not a cryptographic audit or
runtime test result.

## T02 - extract application and resource services, 12 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Add `serve-app` and `serve-origin` commands; retain the original combined `serve-local` | Enables actual separate admission/resource containers while preserving working historical integrations | Uses the same Rust application binary in distinct role processes; image count need not equal container count |
| Resource mode loads no app inventory, session, issuer key or ledger | Separates protected resource handling from identity admission and signing | Single fixed private GET and aggregate evidence socket only; trusted operator/gateway socket access remains a trust boundary |
| Reuse existing issuer/gateway component modes for this transitional check | Separates service composition from the higher-risk two-member authority implementation | T02 is not the new managed deployment; coordinator leases and completed two-gateway fencing are T03 |
| Mount only role-specific volume subdirectories, run roles non-root with no network and use a test-only UDS SDK adapter | Proves process/mount separation and real protocol interoperability before introducing proxy/TLS orchestration | Adapter does not establish deployed TLS, five-client proxy traversal or native-browser behavior for this fixture |
| Keep private issuer state and exact-response retry across confirmed issuer container exit | Ensures extraction retains an implemented finals improvement rather than reverting to lost-allocation behavior | Gateway/Redis container identities stay unchanged in the controlled fixture; future managed issuer reattachment still needs T03 authority evidence |
| Count resource arrivals before route validation and successful handling separately | Avoids success-only evidence hiding an unexpected forwarded resource request | Counts are handler observations, not proof of client delivery; actual SDK read is checked separately |
| Override Redis image's implicit `/data` volume with bounded tmpfs | The first mount-inventory run revealed an unused anonymous volume outside the intended map | Redis replay state remains deliberately volatile; fixture cleanup also removes anonymous volumes attached to its owned containers |
| Preserve old compact bundles, primary Compose and pre-existing five-client script work | Avoids calling an intermediate component fixture a finals replacement | New service extraction is accepted only within the documented T02 scope; all later topology gates remain pending |

See [component commands and check](docs/SEPARATED_SERVICES.md). No protocol,
cryptographic suite, quota allocation or SQLite durability decision changed.

## T03 paused design review - 12 December 2026

T03 remains unaccepted. Astra identified that independent service boundaries also
require bounded total private RPC time, issuer-independent gateway renewal,
immediate authority close outside signing locks, and observed origin disposition.
The pending implementation addresses those using capped RPC workers, separate
issuer renewal, cached private role phase, original-expiry grants and a private
origin barrier/observation socket. The latter extends the T01 mount map: the
coordinator receives only that dedicated socket, not the protected resource socket.
A completed fence must observe closed origin acceptance and zero active work;
unavailable observation remains unknown and cannot become successful completion.
These are pending decisions under implementation review, not proven guarantees.
The current Rust build has a type-inference error in the activation closure.
User requested pausing before completion; no T03 commit or release was made.

## T03 - fixed two-gateway authority and verified continuation, 12 December 2026

This completed entry supersedes the paused T03 checkpoint above. Commands,
assumptions and evidence scope are in [TWO_GATEWAY_RUNTIME.md](docs/TWO_GATEWAY_RUNTIME.md).

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Keep one fixed coordinator and exactly two enrolled gateway boot identities | Separate processes cannot reuse the old shared-lock/single-owner safety argument | No dynamic membership, same-generation gateway replacement or HA promotion |
| Check coordinator/member leases and generation/incarnation atomically with one shared spend | A token accepted at A must not gain another use at B | Redis uncertainty closes the generation; no independent replay caches or state reconstruction |
| Store original challenge expiry in the receiving role; echo nonce/sequence and subtract transit time | Avoids serializing Rust Instant or comparing Windows/Linux clocks while preventing delayed grants from gaining a fresh TTL | Existing local/global authority must still be live before renewal; missed ACK is uncertainty |
| Bound the complete private RPC and cap outstanding workers; recheck expiry after connect/before sends | Connect and partial-response stalls must not freeze coordination, and a late connection must not send a stale mutation | Already-sent operations can still complete after caller timeout; they are not automatically undone |
| Retain coordinator ownership in independent issuer and outstanding RPC workers | A timeout/detached worker is not proof that old authority work disappeared | Offline maintenance remains refused until all ownership references end or the process is terminated |
| Make issuer renewal independent of gateway renewal and issuer signing locks | Preserves A/B redemption across a multi-lease issuer outage and supports exact response recovery | New issuer boot needs fresh authorization and current original coordinator/member/Redis continuity; no wallet recovery/refill |
| Isolate format 3 from legacy format-2 mutation paths | The old recover-retire inference from issuer lock alone would be invalid for independent gateways | Base quota metadata version 2 is retained deliberately inside the full format-3 database; no automatic live migration |
| Add a private origin barrier and observed work/counters before completed retirement | Gateway drain alone cannot prove disposition of previously dispatched origin work | Late arrivals may be refused after the barrier; previous resource effects cannot be reversed; missing observation is null/incomplete |
| Require actual per-role kernel ownership plus ledger ownership for offline retirement and successor staging | Replaces an unsafe issuer-only inference with independent stopped-work evidence | Trusted local operator, same-host permissions and honest storage/clock remain assumptions; no JSON stop attestation is accepted |
| Keep same-window quota allocation across fresh-key successor activation | Rotation/restart must not manufacture allowance | Old contexts are refused; changing keys is not a new quota epoch |
| Retain historical compact release and limit this acceptance to the component runtime | Keeps a working fallback while finishing the requested presentation topology | Five-client proxy, UI, complete telemetry integration and packaged release remain T04-T06 gates; recovery-cost decision remains T07 |

Astra's focused source reviews identified and checked the control-plane fixes.
Runtime evidence is the actual local campaign and regression checks, not the
review itself. No new cryptography, pure-language speedup, exactly-once delivery
or production availability claim is introduced.

## T04 - five isolated clients through one shared proxy, 13 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Give A-E one internal Docker network each; connect one proxy to all five and a separate ingress network | Demonstrates shared egress through a real intermediate process rather than labelling requests from one browser as five network clients | Controlled single-host Docker topology; not evidence about public VPNs or independent devices |
| Tunnel TLS directly through the fixed-destination CONNECT proxy | Preserves hostname/CA verification and the required one-proxy path without an extra witness relay | Proxy sees transport peers and tunnel destinations; Nginx terminates TLS and sees inner HTTP |
| Route gateway HTTPS requests across actual A/B Unix sockets with automatic upstream retries disabled | Exercises both independent Rust gateways and cross-member nonce/redemption against one replay namespace | Fixed two-member availability and fencing rules remain unchanged; this is not transparent failover |
| Reuse the T03 runtime through an extracted module | Keeps private membership, issuer recovery, original-expiry leases and origin barriers consistent between component and network checks | Full T03 regression is required after extraction and passed; no new crypto or authority protocol |
| Keep Node containers running the real TypeScript SDK | Tests protocol compatibility and independent wallet/session state while central issuer/gateway remain Rust | Native-browser networking/CORS acceptance is a later gate; one successful preflight is not full browser acceptance |
| Provision distinct A-E principals and an alias for A under a real aligned window | Shows A exhaustion and remote refill refusal without blocking B-E behind the same address | Enrollment defines principals; this does not establish unique humans. A local empty wallet is distinguished from the issuer's actual allocation refusal |
| Keep the issuer's durable SQLite ledger and the gateways' shared Redis | Preserves exact-response recovery and same-window allocation while exercising shared atomic redemption | No storage or latency policy was changed; measured recovery-cost decision remains T07 |
| Require independently matched resource/spend counts, both gateway routes, completed fencing and owned cleanup for PASS | A client-only success or ambiguous cleanup must not look like complete acceptance | Development source/binary fingerprint, not a signed audit or clean release attestation |
| Label every owned container/network/volume and inspect resource types explicitly | Prevents cleanup from resolving a same-named network as a container or touching another project | Trusted local Docker operator remains an assumption; no global prune |
| Archive old unaccepted cohosted five-client edits outside Git | Preserves earlier work without shipping a conflicting path or modifying legacy published behavior | T05 will build the single-screen journey on this separate-service runtime |

See [FIVE_CLIENT_TOPOLOGY.md](docs/FIVE_CLIENT_TOPOLOGY.md). Persistent manual UI,
full telemetry/sink reconciliation and replacement offline packaging remain
T05/T06. No latency improvement or production availability claim is made here.

## T05 - single-screen five-client operator, 13 December 2026

| Decision | Why | Boundary / tradeoff |
| --- | --- | --- |
| Run the control server on loopback with fixed host-side actions | Gives one screen over five real containers without Docker mounts in clients or a remote command interface | Trusted laptop operator remains privileged; no remote administration support |
| Bootstrap authorization from a private URL fragment, then use HttpOnly SameSite cookie plus action CSRF | Keeps initial operator capability out of HTTP URLs, referrers and page snapshots; protects mutations from unrelated origins | The printed local URL is itself private operator access; the fragment is removed immediately after loading |
| Serialize actions and return operation IDs immediately | Avoids overlapping SDK calls, duplicate UI clicks and timeouts mislabelled as success | Busy requests receive 409 rather than joining an unbounded queue; a batch is capped at 51 |
| Preserve the existing five actors and service generation across clicks and refresh | Makes the regional interaction model operate actual independent SDK wallets | Browser refresh is not actor restart; an unavailable actor's wallet is unknown and is not automatically replaced |
| Keep allowance policy fixed at five for the real aligned window | Prevents a UI input from silently mutating live allocation or confusing request count with quota | Editable request count selects SDK attempts, not a new per-principal allowance; no automatic next-window policy activation |
| Distinguish empty-wallet refusal from remote allocation denial | Shows exactly where the quota is enforced instead of claiming an absent token was rejected by the gateway | Empty SDK wallet sends no redemption; issuer 403 is separately observed for another allocation and A's alias |
| Keep process observations separate from authority and independent counters | A running container is not proof it may accept tokens; old observations are not current truth | Show process running, observed coordinator state, timestamp/age and null on failed independent observation; no fabricated zero |
| Observe in the background only while idle, without automatic teardown | Services remain warm until explicit Stop or their existing authority closure; expiry is distinct from removal | An observation may temporarily serialize with a user action; authority loss can close access while processes remain |
| Keep Stop terminal within one controller run | Avoids destroying disposable state and presenting a new synthetic service as recovery/refill | Re-launching the lab is explicitly a new synthetic service. Existing T03 retained-ledger restart/rotation remains separate |
| Use native Chrome for the operator-panel acceptance and real Node SDK containers for token requests | Verifies real clicks and real crypto/network execution without claiming five native browsers | Native browser SDK/TLS acceptance, approved holder-demo integration and clean offline release are T06 |

See [FIVE_CLIENT_CONTROL.md](docs/FIVE_CLIENT_CONTROL.md). Existing Rust protocol,
cryptography, replay authority, SQLite durability and legacy IP/ARC code are
unchanged. The controller never automatically retries an uncertain redemption.

T05 startup refinement: stage the five network actors and TLS/proxy before
starting the coordinator and its short supervision leases. A retained failure
receipt observed terminal closure during startup with processes still running;
network creation is not useful active service time. Deferring activation removes
that avoidable exposure without lengthening safety leases or allowing acceptance
before explicit activation. Same-generation reopening after closure remains
forbidden. The specific expiry source in the observed closed run was not exported
by the Rust coordinator, so it is not attributed to one member without evidence.

## T06 source freeze - 13 December 2026 (acceptance still pending)

The replacement kit uses five frozen images: production Rust services, a
separate trusted lab provisioner, Node SDK actors, Nginx and replay Redis. It
precompiles the SDK actor and removes the runtime dependency on esbuild,
node_modules, Rust sources and the compiler image. Legacy compact image tags
and bundles are preserved. An optional immutable package config pins image IDs;
CLI import and startup verify the trusted file manifest.

Private interactive RPC logging is disabled. Noninteractive service startup
logs use bounded local logging (one 1 MiB file, compression disabled). The
fourteen-container live inventory scopes its seven named canaries and never
claims a finalized-token or forensic-erasure audit. Native Chrome boundary
acceptance uses an explicitly additional proxy-ingress bridge and loopback-only
port in test mode; normal five-client presentation topology stays internal.
Disposable profile trust is removed; Windows/user CA trust is never changed.

Holder/recovery outcomes are displayed only from complete checksum-verified
nine-case component evidence, clearly labelled recorded. This avoids presenting
another test fixture's activity as live panel actions. No new protocol, token
format, replay behavior, SQLite durability or Rust source was changed in T06.
The deck generator and new runbook describe the actual separate topology.
Generated PPT/PDF/video replacement and frozen-kit acceptance occur AFTER this
source freeze. Human rehearsals and physical disconnection remain human gates.

## T06 delivery closeout - 13 December 2026

| Decision | Reason and observed boundary |
| --- | --- |
| Freeze actual runtime at bea9702; bind subsequent helper/media identities separately | Prevents changing the tested images beneath the presentation. The five-image kit has immutable IDs and a trusted file manifest; later test/media commits are not mislabelled as runtime rebuilds |
| Isolate the test browser driver from the copied controller | Initial comparisons placed Playwright, synchronous profile operations and screenshots in the heartbeat process, unlike normal CLI deployment. A >1.7s event-loop stall was observed; prepared-browser changes alone did not remove every failure. The worker architecture matches normal deployment and measures both processes separately |
| Keep original leases/expiry and fail-closed behavior unchanged | The failed runs correctly fenced; extending deadlines without identifying the failing budget would trade away safety semantics. Read-only Astra 6 advice informed the investigation; the reviewer ran no tests and the review is not a cryptographic audit |
| Give test IPC fixed operations, bounded messages/timeouts, cancellation checks and parent-disconnect cleanup | Process isolation must not leave an orphan renewing authority. Both preparation and active parent disconnection were tested with actual owned-resource removal (12 assertions) |
| Retain both fixed comparison matrices and targeted follow-ups | The isolated matrix had three report PASS and one media-only INCONCLUSIVE despite 46 functional checks. Those historical states are preserved, not rewritten. Retest after the media correction was limited to the affected combined mode |
| Use serialized actual checkpoints for the fallback | Continuous capture failed in otherwise functionally passing runs. The final 57-second walkthrough is an explicitly labelled edit, with 19 real frames held three seconds; its duration is not latency or evidence of a human rehearsal |
| Use current separate-topology slides and keep old measurements historical | Corrects the earlier cohosted architecture mismatch. The main deck shows actual containers and current counts; historical performance remains a scoped backup, not a new five-client SLO or pure Rust-language causation claim |
| Keep human gates open and T07 separate | Browser external-route refusal does not certify physical network disconnection. Two timed rehearsals and the physical laptop check require Krish; recovery-cost measurement has not yet justified any SQLite/durability change |

The technical kit/media acceptance is complete at the documented finite scope.
The current runbook and acceptance note are the primary pointers; older compact
records and media generators remain explicitly historical. No automatic main
merge, production availability assertion or patent/novel-cryptography claim was
introduced by this work.

## T08a live operator updates — 13 December 2026

Use authenticated same-origin SSE for server-to-browser snapshots; keep explicit
CSRF-protected POST commands. Reconnection returns current state and never
replays commands. Bound streams to eight, disconnect slow consumers instead of
queueing snapshots, and close streams during shutdown. Confirmed per-request
results and wallet status publish before Docker diagnostics. Periodic diagnostics
use a separate read-only path with no actor RPC, so they do not occupy the action
queue. Explicit Observe still refreshes actors under the action lock. Independent
counts retain observation timestamps and are not claimed as immediate receipts.
The frozen T06 kit remains unchanged. Clock separation is a separate protocol
change; SSE alone does not implement rollover.

## T08b independent clocks — 13 December 2026

| Decision | Reason |
| --- | --- |
| Add optional `rolling.version = 1` to the generation policy; retain v2 bytes when absent | Makes changed clock semantics explicit, keeps historical fixtures and the frozen kit valid, and causes unsupported clients to reject rather than downgrade |
| Keep the generation horizon separate from principal quota epochs | A quota boundary must not replace authority, keys, containers, policy digest or replay state; the existing fail-closed lifecycle remains intact |
| Derive new allocations from issuer registration time and an immutable schedule | A client, alias, voucher expiry or recovery rotation cannot move the quota anchor to refill allowance |
| Persist the original voucher deadline and enforce it through completion/retrieval | Exact retries can cross a quota boundary without charging its new budget; expiration never refunds allocation or extends an old grant |
| Bind a preparation-relative token deadline into the holder challenge and nonce/proof | A blind issuer cannot inspect hidden token context to establish signing-relative expiry. The gateway can authenticate its own preparation interval without changing standard 354-byte Type 2 tokens |
| Preserve valid old-wallet entries across quota rollover | Issuance quota and redemption rate are different policies. Overlap is intentional and must be explained rather than presented as a strict per-period delivery cap |
| Bound the local generation and rolling admission session to one hour | Avoids the previous 15-minute login silently interrupting the rolling demo. Logout remains effective; this does not add indefinite sessions or automatic recovery |
| Keep actor actions independent of slow diagnostics, with a coalesced final observation | Fast subsequent actions must neither wait for Docker inspection nor lose their eventual fresh counter sample |
| Publish only public expiration times alongside wallet counts | The browser can expire displayed counts locally without repeated status polling or exposing credential bytes |

Astra's read-only review identified and informed fixes for bounded preparation
clock skew, the SDK lock before its first await, preserving schedule/budget during
horizon-changing rotation, current-time allocation reads, and admission-session
lifetime. This was design/code review, not an independent cryptographic audit.
The older frozen T06 kit is not modified; current checkout changes require new
binaries and a later separately identified package if used as an offline kit.

## T09 presentation controls and orchestration — 13 December 2026

| Decision | Reason |
| --- | --- |
| Use real Compose create operations under the existing controller | Groups the actual services in Docker Desktop while preserving private preparation, fixed membership, activation, supervision and fencing; Compose labels are not imitated |
| Preserve externally created owner-labelled networks/volume and exact container restrictions | A UI/orchestration upgrade must not introduce public backend ports or remove readonly/non-root/resource bounds |
| Forward the actual actor resource response as text | Gives visible protected content without synthesizing a resource delivery or executing returned HTML; retained content is labelled as previous after a refusal |
| Use a controlled unrelated-key proof on E's own credential, then its owner | Demonstrates holder binding without token-extraction interfaces or arbitrary target support. A known refusal leaves that same token available; an unexpected/uncertain outcome stops the check |
| Gate holder PASS on independent origin/spend samples | A client-reported refusal alone cannot prove no forwarding or no consumption; owner success must add exactly one origin delivery and spend |
| Separate fixed-vocabulary native service events from SDK progress | The timeline identifies actual provenance rather than presenting inferred client milestones as server logs |
| Bound Rust telemetry with nonblocking enqueue and an independent writer | Logging must not hold cryptographic/authority work behind console I/O. Logging is opt-in for the demo and does not promise complete history |
| Avoid stable cross-party trace identifiers and credential contents | A diagnostic trace should not add issuance-to-redemption linkage or retain tokens/keys/vouchers/cookies |
| Keep bundle/video regeneration deferred | Krish requested both only after finalization; maintaining the later packaging dependency list is not a rebuild |

T09 same-credential positive-control detail: the SDK pins the exact entry that
received the known unrelated-key refusal. If expiry removes it before the owner
step, that step stops as expired instead of silently using the next wallet token.
An inconclusive outcome is preferable to a misleading same-credential claim.

## T07 issuer storage planning — 13 December 2026

Astra 6 reviewed the current issuer/lifecycle code and the final
[storage plan](docs/T07_ISSUER_STORAGE_PLAN.md) read-only. The plan is accepted as
a documentation-only next-step design, not as implemented storage support.

- Keep SQLite WAL/FULL as the current default and known working baseline.
- A separate memory-only issuer Redis is valid for issuer-process recovery while
  the store remains continuous; accepting store-loss downtime is an explicit
  weaker recovery contract, not automatically a security defect.
- Store loss must not permit empty initialization, quota refill or replay of
  consumed generation activation. Fresh keys alone do not restore lost budgets.
- Measure SQLite's material cost first. A single-active Redis adapter is
  conditional; multiple active issuers require a separate authority/fencing gate.
- Keep issuer Redis independent of gateway replay Redis; account for all added
  resources and compare actual guarantees beside performance numbers.
- Five implementation parts, bounded local correctness/benchmark workloads and
  adoption gates are recorded in the plan. No storage backend or runtime changed.

Offline bundle and video regeneration remain deferred until finalization.

## T07.1 evaluation contract and first pilot — 13 December 2026

Freeze TF-ISSUER-STORE-EVALUATION-1.0.0 as a private evaluation/state contract,
not a changed runtime protocol or implemented storage adapter. Preserve every
current Ledger/lifecycle guarantee and normal runtime artifact. R/D remain
unimplemented candidates; S remains the working baseline.

Use a benchmark-only actor and existing proxy/SDK/Rust services for an initial
three-real-period acquisition pilot. Do not change runtime client commands or
instrument cryptographic/database paths merely to collect initial client timing.
Suppress only the imported actor's standalone self-start guard at fixture bundle
build time; record the separate bundle hash. Real SDK and transport remain intact.

Measure actor-local SDK acquisition and nested HTTP exchanges. Do not label those
as SQL transactions, fsync, backend-only service latency, UI latency or saturation.
Capture failed/offered work, keep the five real period budgets, discard unused
wallet tokens without refund, and redeem from each newly acquired batch as a
positive control. Read only aggregate settled database counts after confirmed
fence and issuer exit. Preserve writer-policy provenance rather than trusting a
reader connection's synchronous pragma.

The pilot is preliminary T07.2 work; detailed storage attribution and any absolute
adoption target remain pending. Offline bundle/video stay deferred.

T07.1 closure: the three-period pilot at cb06af9 reconciled 15 acquisitions,
75 allocations and 15 deliveries/spends. Keep the resulting 350.160 ms SDK median
and 102.231 ms issuance-HTTP median scoped to the measured flow. Neither number
is a SQLite/fsync duration. Continue with storage/signing attribution before
setting an adoption budget or entering the conditional Redis implementation.

## T07.2 detailed attribution - 13 December 2026

Use an opt-in issuer Cargo feature and fixture-only binary mount rather than
changing normal telemetry schemas, wire fields or storage behavior. Build into
a separate target directory and bind source/image/binary provenance. Normal
demo binaries remain intact. Measure actual transaction, lookup, signing-method,
issuer-core and blocking/mutex queue wall times. Transaction time is not isolated
fsync, and issuer core is not the full HTTP handler. Explicit scopes and overhead
are recorded in docs/T07_SQLITE_ATTRIBUTION.md.

Add one exact completed-response retry per accepted batch, with envelope/digest
retained only in private actor memory. Require equal bytes, no second signing
stage and unchanged settled allocation/delivery counts. Local numeric measurement
sequences group serial calls without exporting protocol IDs. Missing/dropped or
malformed records prevent PASS. Release stderr between event writes so native
audit progress remains independent.

No Redis adapter, default backend change or media/offline regeneration follows
from these fixtures alone. Assess the measured opportunity before setting an
absolute candidate adoption target.

T07.2 acceptance: the real 15-acquisition run reconciled all 45 method records,
15 exact cached responses, 75 allocations and 15 origin deliveries. The paired
registration/reservation/completion wall-time sum had median 15.938 ms versus
118.359 ms for five-token signing and 586.876 ms for SDK acquisition. These are
scoped, instrumented dev-build observations with uncontrolled host conditions.
They do not show SQLite as the main bottleneck or establish a Redis speedup.
Retain SQLite as the baseline. A Redis candidate remains conditional on a useful
measurable benefit or explicit shared-state requirement with its store-loss
contract; freeze the absolute target before scoring any future candidate.

## T07.5 storage selection - 13 December 2026

Retain profile S: one Rust issuer with the current SQLite WAL/FULL ledger;
two gateways continue sharing their existing replay Redis. The measured paired
registration/reservation/completion median is 15.938 ms. The run does not support
assuming that issuer storage dominates acquisition or that a Redis adapter would
produce a useful end-to-end improvement. Current deployment needs one active
issuer; a hypothetical second issuer is a separate authority/shared-state gate.

Use the reviewed early-exit gate rather than build a candidate merely to fill a
checklist. T07.3 was not undertaken and T07.4 was not run; neither is labelled
implemented or PASS. The direct marginal durable-recovery cost remains unmeasured.
A new candidate needs a concrete requirement, declared store-loss contract and
absolute adoption target before scoring. No runtime migration, fallback, new
container or binary rebuild is part of this decision.

Rationale and reopening conditions: docs/T07_ISSUER_STORAGE_DECISION.md. Offline
bundle/video regeneration stays deferred until Krish explicitly finalizes.

## Issuer shared Redis backend - Step 1 design and contract freeze - 13 December 2026

Reopen shared issuer Redis evaluation (Profile R, 1 active issuer initially) as
shared-state groundwork while keeping SQLite WAL/FULL (Profile S) as the working
default and preserving all historical cb06af9/f9cb344 receipts unchanged.

- Enforce strict backend separation behind a closed Rust store boundary in
  tokenforge-issuer: explicit CLI/config selection, no silent SQLite fallback,
  no online dual-write, and no split authority.
- Isolate issuer Redis in its own container/Unix socket (15th container when active)
  with maxmemory-policy=noeviction, appendonly=no, save="", role:master, never shared
  with gateway replay Redis so replay availability survives issuer-store faults.
- Keep RSA signing outside Redis scripts, preserve initial 1 worker permit / issuer
  mutex parity for storage comparisons, and enforce validate-before-mutate Lua
  scripts with whole-response commit before HTTP 200 release and fail-closed fault
  latching on OOM, wrong type, clock regression, or ambiguous I/O.
- Keep three clocks independent (60s quota, 30s voucher, 120s token; 1h horizon),
  prohibit TTL-based silent eviction, and preserve initial MAX_GRANTS=10000 and
  MAX_GENERATIONS=256 bounds conservatively until future explicit compaction.
- Bind continuity via pinned Redis run_id, deployment_id, store_lineage, monotonic
  write_seq, coordinator memory, and a static 0600 local anchor/flock on /state:
  support issuer-only crash recovery under continuous store/coordinator/gateways/replay,
  and enforce terminal issuance closure + epoch-safe recovery (waiting past last
  reachable lost epoch end without quota-anchor reset) on volatile store loss.
- Gate multi-issuer ownership/fencing and concurrent signing pools separately after
  single-active Step 2-5 verification/benchmarking. Freeze Step 5 release targets
  only after the matched Profile S baseline, before scoring Profile R.

Details: docs/ISSUER_REDIS_DESIGN.md and unimplemented contract
contracts/issuer-redis-store-1.json (TF-ISSUER-REDIS-STORE-1.0.0). Offline
bundle and recorded video regeneration stay deferred until explicit finalization.

### Step 1 contract and design revision (TF-ISSUER-REDIS-STORE-1.1.0) - 13 December 2026

Following coordinating-agent and Astra review of ec23b3a, updated the
unimplemented design and contract before Step 2 implementation:

- Allocation.reserved parity: align alloc.reserved with SQLite
  Ledger::allocation_at() by summing grant.count over grants in state='RESERVED'
  (including already-completed operations, never decremented on commit_whole_response);
  track non-completed operations separately in auxiliary pending_op_tokens and
  guard cleanup on op.state != 'RESERVED' and drained runtime workers.
- Ambiguous-write terminal latch vs crash recovery: eliminate the contradiction
  between durable terminal_faulted=true and automatic restart reconciliation; keep
  detected Redis timeout/EOF/OOM/WRONGTYPE terminal on open/reconnect, recover
  issuer-only SIGKILL crashes only when pending_mutation is absent and no fault
  was latched, and add offline_retire_faulted (requiring kernel flock confirmation
  of stopped roles, retaining meta.faulted='1') for legal decommission.
- Partial-mutation detection surviving issuer death: adopt 4-phase Lua script
  discipline with in-store tf:issuer:v1:{service_id}:pending_mutation written
  before first domain mutation and cleared only with final meta.write_seq commit,
  without claiming rollback or distributed atomicity with local anchor fsync.
- Bounded cross-record consistency: distinguish empty alloc_grants from missing
  alloc hashes on retained accounting, verify O(1) index/op consistency at
  runtime and bounded set sums at strict_open without unbounded KEYS scans.
- Continuity vocabulary and limits: standardize meta.write_seq and coordinator
  observed_write_seq (1..=9007199254740991), state exact advance/sampling rules
  and >250ms unobserved-write / snapshot limitations, and isolate checks from
  gateway replay renewal.
- Precision fixes: split RED-03 across actual 400/403/409 Rust paths, clarify that
  Redis WAIT alone does not prove strong failover and replica promotion may keep
  existing run_id, and state memory headroom assumptions explicitly as estimates.

### T07 Step 2 â€” Profile R Redis backend inside `tokenforge-issuer` (isolated checks only)

- Closed backend boundary: Kept all Redis state transitions inside `tokenforge-issuer`
  behind boxed `LedgerBackend::{Sqlite, Redis}` in `product/rust/issuer/src/ledger.rs`,
  leaving SQLite WAL/FULL (`StorageConfig::Sqlite`) as the default working backend and
  keeping `tokenforge-protocol`, deterministic blind RSA (`Signer`), `server.rs`
  1-worker serialization, `TF-HOLDER-2.0.0`, and the 14-container demo unchanged.
- Storage contract and parity fixes (`TF-ISSUER-REDIS-STORE-1.1.0`): Implemented all
  23 named contract operations across `redis_store.rs` and 10 concatenated Lua 5.1
  scripts (`product/rust/issuer/src/lua/*.lua`), avoiding unsupported Lua 5.1 regex
  alternation and `tostring` float precision loss above `1e14`.
- `Allocation.reserved` and `stage_successor` epoch bounds parity: Maintained
  `alloc.reserved` as Reserved-only grant sums (unchanged on `commit_whole_response`,
  separate from `alloc.pending_op_tokens`) and derived `stage_successor` rolling
  `quota_epoch_id` from `protocol::anchor_bounds(next)` rather than `window_start..end`.
- Cross-backend and crash safety: Enforced pre-lock directory guards rejecting SQLite
  files when `issuer-redis-anchor.json` exists or vice versa (`PolicyMismatch`),
  retained `0700`/`0600` anchor/lock `flock` guarantees, applied 4-phase
  `pending_mutation` guards, implemented `offline_retire_faulted` keeping
  `meta.faulted='1'`, and moved SQLite-only fields out of shared `StorageStatus` into
  `BackendDetails::{Sqlite, Redis}`.
- Coordinator continuity boundary: Implemented read-only `coordinator_issuer_store_check`
  over dedicated Unix socket (`/issuer-redis/redis.sock`, 250ms bounded I/O); left
  live 15th-container Compose/admin wiring, `RED-01..RED-16`, and matched release
  benchmarks for Steps 3-5 (`runtime_migration_implemented` stays `false`).
### T07 Step 2 follow-up â€” crossed-epoch retry, read-path latch, Redis checkpoints & bounds

- Crossed-epoch registration idempotency (`redis_store::register`, `lua/register.lua`):
  Removed the pre-idempotency Rust `quota_epoch` gate and enforced
  `d.quota_epoch_id == cur_epoch_id` inside `LUA_REGISTER` *after* exact `idx:reg`
  lookup, conflict, and original `expires_ms` checks (matching SQLite precedence
  without shifting rolled-over grants into the new epoch or charging new quota).
- Read-path terminal fault latch (`Mutex<FaultState>` + persistent `Mutex<Connection>`):
  Eliminated unlatched `?` returns across `&self` read paths (`status`,
  `allocation`, `allocation_at`, `is_managed`, `fence_complete`,
  `generation_state`, `coordinator_binding`, `check_generation_keys`) and
  `write_seq` / post-EVAL decode paths. Live `RedisLedger` now latches in memory
  and best-effort persists `terminal_faulted = true` + `meta.faulted = '1'`
  without remote `HSET` on foreign `run_id` mismatches and without claiming anchor
  persistence when local `write_anchor` fails; `server.rs` `Authority` closure on
  `Storage | Faulted | UnsafeClock` was verified intact.
- Honest Redis checkpoint boundaries (`checkpoints.rs`, `redis_store.rs`):
  Replaced misleading post-EVAL `BeforeReservationCommit` and pre-EVAL
  `BeforeResponseCommit` uses on Redis with explicit checkpoints
  `BeforeRedisReservationDispatch`, `BeforeRedisPhase3Commit`,
  `AfterRedisReservationReplyUnobserved`, and `BeforeRedisResponseDispatch`,
  preserving SQLite rollback checkpoints for SQLite alone.
- Secondary connection, endpoint, standalone scripting & OOM bounds:
  Verified `redis = "=1.8.4"` `ConnectionAddr::Unix` uses blocking
  `UnixStream::connect` without connect timeout; reused one persistent
  `Mutex<Connection>` on `RedisLedger`, capped `connect_unix` to `4` in-flight
  connector threads with `250ms` timeout and `0600` non-symlink socket /
  non-world-writable parent checks, enforced `CONFIG GET unixsocketperm == 0600`
  and non-empty `unixsocket`, documented standalone `numkeys = 0` `EVAL` scope,
  and qualified `maxmemory <= 70%` headroom as OOM-risk reduction rather than
  kernel OOM immunity.

### T07 Step 3 â€” Opt-in 15-container coordinator, Compose & five-client integration (13 December 2026)

- **Default preserved vs. opt-in 15-container topology:** Retained **14-container
  SQLite WAL/FULL** (`--issuer-storage sqlite`) as the default local runtime and
  offline kit target, and wired `--issuer-storage redis` cleanly across `tokenforge-issuer`,
  `tokenforge-admin` (`separated.rs` & CLI), `separated-fixture`, `separated-runtime.mjs`,
  `five-client-runtime.mjs`, `five-client-controller.mjs`, `serve-five-clients.mjs`, and
  `product/control/{index.html,control.js}`. Adding `issuer-redis` brings opt-in
  Redis runs to **15 long-running containers** using isolated builds under
  `product/rust/target/step3-redis/debug/` so `product/rust/target/debug/` stays untouched;
  `runtime_migration_implemented` remains `false`.
- **Preflight `map_fatal` `?` fix (`redis_store.rs`):** Eliminated three live read-path
  early `?` returns (`is_managed`, `generation_state`, `allocation`) by routing decode/I/O
  errors inside `.and_then(...)` into `self.map_fatal(...)` so read failures latch terminal
  storage faults identically across read and write calls, covered by mock RESP unit tests.
- **Socket & state mount boundaries (`separated-runtime.mjs`):** Added dedicated
  `issuer-redis` (`--port 0 --unixsocket /issuer-redis/redis.sock --unixsocketperm 600 --save "" --appendonly no --maxmemory 33554432 --maxmemory-policy noeviction --databases 1 --protected-mode yes`,
  started before provisioning creates the store). Mounted `/issuer-redis` ONLY on
  `issuer-redis`, `issuer`, `coordinator`, and ephemeral offline maintenance containers,
  mounted `/issuer-state:ro` ONLY on `coordinator` so it reads pinned
  `RedisStoreIdentity` (`store_lineage`, `deployment_id`, `redis_run_id`), and kept replay
  `/redis` strictly unmounted from `issuer` and `issuer-redis`.
- **Isolated coordinator continuity & partial-outage independence (`admin/src/separated.rs`, `issuer`):**
  Wired `CoordinatorIssuerStoreObserver` into `serve_coordinator_with_storage`, `activate`,
  and `spawn_issuer_worker` on its dedicated `/issuer-redis/redis.sock` client separate from
  `Cluster::tick()` gateway/replay renewals. Clean `issuer` stop/restart under a continuous
  store closes `issuer_available=false` while gateways A/B stay `ACTIVE` for existing tokens,
  then reattaches cleanly once continuity checks (`pending_mutation` absent, `faulted='0'`,
  matching `run_id`/`store_lineage`, `write_seq >= observed_write_seq`) pass. Replacement/lost
  `issuer-redis` latches `issuer_available=false` permanently, prevents honest `fence` from
  faking issuer retirement (`fence_complete=false`), blocks healthy `offline_retire`, and seals
  explicit `retire-faulted-separated-after-stop --storage-backend redis --redis-socket ...`
  after confirming all 5 role `flock` stops (`local-anchor-sealed-history-lost` vs `redis-records-retired`).
- **Controller outage observability & retry preservation (`five-client-runtime.mjs`, `egress-client.mjs`):**
  Separated `coreServiceIdentity()` (`a`, `b`, `origin`, `redis`, `coordinator`) and
  `observeNetwork({ allowIssuerOutage: true })` so `issuer` / `issuer-redis` stops render as
  degraded `'Unavailable'` while gateways stay live, and marked transient `503 ADMISSION_UNAVAILABLE`
  in `egress-client.mjs` as retryable (`'same-issuance'`) instead of poisoning `pending.terminal`
  (`400`/`403`/`409`/`410` remain non-retryable).
- **UI & verification limits:** Controller snapshot JSON/SSE, CLI `--issuer-storage redis`
  flag checks, and headless Docker integration verified end-to-end; live interactive desktop
  browser click-through of the added `issuer-redis` badge stays deferred to Step 6 rehearsal.

### T07 Step 3 follow-up â€” Continuity clock ordering and clean-source acceptance provenance (13 December 2026)

- **Post-response continuity clock ordering (`continuity_check.lua`, `redis_store.rs`, `separated.rs`):**
  Previously, coordinator supervision sampled `wall()` BEFORE calling Redis (`check_active(wall()?)`),
  causing healthy concurrent issuer writes (`t1 > t0` advancing `meta.last_now_ms`) to trigger
  false `ERR_UNSAFE_CLOCK` inside Lua and permanently close issuance. `continuity_check.lua` now
  omits pre-RPC `host_wall` and returns stored `last_now_ms` and `[window_start_ms, window_end_ms)`.
  Rust (`eval_continuity_with_clock`) samples `wall_before`, runs atomic Lua, checks a `1500ms`
  operation deadline, and samples a fresh trusted `wall_after` AFTER the response returns,
  requiring `wall_after >= store_last_now_ms`, `wall_after >= wall_before`, monotonic
  `observed_wall_ms`, and `[wall_before >= ws, wall_after < we]`. This eliminates healthy
  concurrency races with ZERO skew allowance while strictly rejecting real clock rollbacks,
  excessive stalls, and mid-RPC generation expiry (`LedgerError::WindowClosed`).
- **Narrow private API refinement:** Removed pre-sampled `host_wall_ms` from
  `IssuerStoreExpectation`, added `last_now_ms` to `IssuerStoreObservation`, changed
  `CoordinatorIssuerStoreObserver::{open_staged, activate_and_pin, check_active}` and
  `coordinator_issuer_store_check` to sample `server::now` internally before/after Redis I/O,
  and exposed `*_with_clock` helpers strictly in library testability paths (no public HTTP routes).
  SQLite interfaces and historical SQLite receipts (`pilot`, `attribution`) stay untouched.
- **Clean-source build binding, isolated SQLite proof & runner hygiene (`verify-issuer-redis-step3.mjs`, `build-issuer-redis-step3.mjs`, `check-issuer-redis-integration.mjs`):**
  Enforced clean product tree before acceptance build (`8128dd8`/`0140842`), SHA-256 digests over
  `rust+contracts+fixtures` and `scripts+control+web+deploy`, image ID matching (`5` images),
  distinct isolated binary mounts for BOTH the 14-container SQLite smoke lane (`isolated_binary_mount_verified`)
  and 15-container Redis lanes, policy-derived chunked waits (`<=15s` per sleep chunk, derived from
  `rolling.quota_anchor_ms`/`quota_period_ms` rather than modulo real-hour horizon waits), and
  prefix-owned Docker leftover tracking (`owned_prefixes` only, never touching unrelated containers).
  Controller/HTTP checks remain separate from human desktop browser click rehearsal.
## 2026-12-14 â€” Issuer Redis Step 4 Correctness & Recovery Design Choices

- **Isolated Step 4 build & `fault-injection` separation (`build-issuer-redis-step4.mjs`, `verify-issuer-redis-step4.mjs`):**
  Built standard runtime artifacts offline into `product/rust/target/step4-redis/debug` and
  test-only `fault-injection` examples (`step4-fault-worker`, `step4-redis-harness`, plus
  `tokenforge-gateway`) into `product/rust/target/step4-recovery/debug`, keeping
  `product/rust/target/debug/` untouched and excluding `fault-injection` from runtime images
  and normal binaries (`normal_binaries_unchanged: true`). Enforced clean frozen product trees,
  SHA-256 source/binary manifests, image digests, secret-key scan, prefix-owned cleanup checks,
  and all 16 non-skippable `RED-01..RED-16` IDs in `verify-issuer-redis-step4.mjs`.
- **Background checkpoint pump & deterministic Phase-3 `SIGKILL` (`step4-fault-worker.rs`, `step4-redis-harness.rs`):**
  `/v2/private/register-grant` invokes `inject_flag()` (`BeforeRedisPhase3Commit`), so bypassing
  worker stdout/stdin checkpoints caused a hung `spawn_blocking` task holding the single `worker`
  permit (`503 BUSY`). Pumping all worker checkpoints on a dedicated thread across every `POST`
  request, synchronizing `RED-01` drop on the first response byte before reading status/`GrantAck`,
  and returning `Err(LedgerError::Storage)` directly on `b'P'` (`BeforeRedisPhase3Commit` ->
  `LUA_REGISTER` Phase-3 abort -> `BeforeAnchorWrite` `SIGKILL` in `RED-14`) eliminates timing
  races across `RED-01`, `RED-02`, `RED-03`, `RED-05`, `RED-10`, `RED-11`, and `RED-14`.
- **Honest fault-boundary classification (`RED-02`, `RED-07`, `RED-09`, `RED-10`):**
  - `before-redis-response-dispatch` precedes `LUA_COMPLETE` and rolls back cleanly (`503` -> retry `200`, matching SQLite `BeforeResponseCommit`), whereas `response-committed` (`map_fatal`) permanently latches `faulted = true` (`503` retry + restart exit `78`).
  - Under real `2 MiB` `noeviction` Redis OOM (`RED-10`), Redis rejects `HSET faulted 1` as `CMD_DENYOOM`; local disk `issuer-redis-anchor.json` (`terminal_faulted: true`) is what enforces durable failure across OOM freeing and restart (`exit 78`).
  - In `RED-09`, empty-store replacement keeps disk `anchor` unsealed (`terminal_faulted: false`, exit `78` on startup/SQLite/pre-horizon staging) until `retire-faulted-separated-after-stop` writes `terminal_reason: "retired-history-lost"`; refused `stage-separated-successor-after-stop` advances `write_seq` during `open_version`'s clock check while keeping `generations_count: 1` and `current_generation` untouched.
## 2026-12-14 â€” Issuer Redis Step 4 Verifier Completeness Follow-Up

- **Full per-ID manifest & reused-evidence binding (`verify-issuer-redis-step4.mjs`):**
  Replaced the previous spot-check-only gate (which allowed partial `RED-02` lists, duplicate
  `RED-12` rows, missing per-ID variant fields, and unverified `verified: true` Step 3 metadata
  to pass) with exact per-ID manifest, duplicate-name/tuple, layer-set, non-negative safe-integer,
  and invariant checks across all `16` IDs (`47` declared subcases: `22` `RED-02` `SIGKILL`
  checkpoint/batch/repetition tuples + `4` `RED-02` terminal/storage subcases, all `4` distinct
  `RED-12` interruptions, and full critical property checks for every row). File verification
  (`verifyStep4ReceiptFiles`) now independently verifies the referenced Step 3 acceptance receipt
  file and `.sha256` checksum on disk, binds `sha256` and `commit`, and cross-checks reused
  scenario counts without mutating any historical Step 3 or Step 4 artifacts.
- **Explicit verifier scope limit:** Offline receipt verification rejects incomplete or internally
  contradictory Step 4 receipts under `tf-issuer-redis-step4-1`, but cannot independently attest
  runtime process behavior against a dishonest producer supplying consistent booleans. No runtime
  changes or Step 4 Docker reruns were made because the untouched `271e9d3` receipt already recorded
  every required observation. Keep the verifier-hardening commit separate from `271e9d3`.
## 2026-12-14 â€” Issuer Redis Step 5 Pre-Scoring Benchmark Target Freeze (Before Scoring R)

- **Baseline reference (clean release Profile S at `2f0b32b`, ZERO dev/fault features):**
  Observed SQLite WAL/FULL Lane A (`c=1` + cached retries) in
  `product/evidence/issuer-redis-step5-baseline-s-1a2737f5118/report.json`
  (SHA-256 `43d15057b8397b31185bb31a8d0e24ea2ef8f88a303e206c3cfb9e8317e947cd`):
  `register_c1` `p50 = 5.223 ms` (`126.60 req/s`), `issue_b1_c1` `p50 = 12.022 ms` (`51.45 batches/s`),
  `issue_b5_c1` `p50 = 23.751 ms` (`26.11 batches/s`), cached retries `4.800 ms` (`b1`) and `5.483 ms` (`b5`).
- **Frozen scheduled `c=5` offered rates (`product/contracts/issuer-redis-benchmark-1.json`):**
  `register_c5 = 180 req/s`, `issue_b1_c5 = 80 req/s`, `issue_b5_c5 = 40 req/s` under equal
  `worker = Semaphore(1)` and `Mutex<Issuer>`, so `503 BUSY` / `ISSUANCE_BUSY` contention is directly comparable.
- **Frozen performance-only adoption threshold (project engineering choice, NOT an external SLO; frozen BEFORE running scored Profile R):**
  To justify adopting 15-container memory-only Profile R on laptop performance alone (accepting terminal
  closure after store history loss and the extra `issuer-redis` container), R must achieve at median across 5 pairs:
  `register_c1` >= `2.0 ms` and `1.5x` `p50` improvement; `issue_b5_c1` >= `5.0 ms` and `>= 20%` `p50` improvement
  with `>= 20%` throughput gain; `issue_b5_c1` `p95 <= 1.05x S`; `issue_b5_c5` `BUSY <= S + 5` across 5 pairs;
  and full `Lane B` 3-period end-to-end `PASS` parity. Shared-state architectural suitability remains a separate Step 6 criterion.
## 2026-12-14 â€” Issuer Redis Step 5 Matched Release Benchmark Results & Recommendation

- **Equal-binary, equal-concurrency release evaluation (`39ff4cde30a8d27850d6b5c0fc1549d9d6bbfdf3`):**
  Both Profile S (`sqlite` WAL/FULL, `14` containers) and Profile R (memory-only `noeviction`
  `issuer-redis`, `15` containers) ran identical offline `--release` binaries without `fault-injection`
  or `storage-measurement`, keeping `worker = Semaphore(1)` and `Mutex<Issuer>` equal. Campaign
  completed in `1064.94s` (`state: PASS`, `target/debug/` untouched, zero Docker leftovers).
- **Separated storage latency vs end-to-end reality:**
  In direct AF_UNIX issuer-adapter Lane A (`5` alternating pairs), Redis substantially accelerated
  SQLite-bound operations without RSA (`register_c1`: `5.198 -> 1.367 ms` p50, `3.33x`; `cached_retry_b5_c1`:
  `4.775 -> 1.443 ms`, `3.23x`), cut `issue_b5_c1` p50 (`18.763 -> 12.331 ms`, `-34.28%`), and sharply
  reduced `503 BUSY`/`ISSUANCE_BUSY` refusals at fixed `c=5` rates (`102 -> 2`, `131 -> 17`, `75 -> 11`).
  However, `issue_b5_c1` drained throughput gained only `+12.70%` (`39.05 -> 44.01` batches/s), missing
  the pre-frozen `>= 20%` gate (`target_met: false`), because 5 RSA-2048 blind signs + long-tail jitter
  (`p95`: `29.873` vs `30.314 ms`) bound full 5-token throughput. In the descriptive 3-period 15-container
  Lane B slice (`15` acquisitions / `75` tokens each), end-to-end SDK acquisition took `352.23 ms` (`p50`)
  on S vs `486.61 ms` on R because client keygen/blinding/finalization, proxy/TLS hops, and laptop host
  jitter swamp backend storage gains.
- **Step 6 recommendation:** Retain **Profile S (SQLite WAL/FULL, 14 containers)** as the working default
  unless a deployment explicitly prioritizes `c=5` admission/issuance `BUSY` headroom, cached retry throughput,
  or decoupling issuer state from container disk under R's terminal `history-lost` contract; do not claim
  an end-to-end latency speedup or multi-issuer scaling from Step 5.
## 2026-12-14 â€” Issuer Redis Step 5 Interpretation & Verifier Follow-Up (No Rerun)

- **Corrected Lane A throughput & Pair 2 accounting scope (`ISSUER_REDIS_BENCHMARK_RESULTS.md`, addendum to plan):**
  Lane A throughput reports **client-paced workload wall time** (measured `httpPostUnix` intervals plus
  post-receipt validation, driver scheduling, and post-offer drain), not isolated issuer service capacity
  or reciprocal HTTP latency. Replaced the earlier unsupported Pair 2 tail-latency attribution with the
  exact sequential `c=1` decomposition from the unchanged `39ff4cd` receipt (`be000d0e...`): in Pair 2
  `issue_b5_c1`, Redis had lower summed HTTP (`1378.025 ms` vs SQLite `1493.395 ms`) but larger derived
  outside-HTTP wall time (`550.612 ms` vs `378.388 ms`), yielding `1928.637 ms` (`41.48 b/s`) vs S
  `1871.784 ms` (`42.74 b/s`); no specific client/host mechanism is isolated as causal.
- **Corrected Lane B descriptive scope & Step 6 decision framing:**
  Removed unsupported causal attribution in Lane B (separating `14`-container Profile S `p50 = 352.23 ms`
  from `15`-container Profile R `p50 = 486.61 ms` as un-decomposed descriptive slices that showed no
  end-to-end Redis speedup). Preserved `target_met: false` (`5/6` gates met is not a gate pass) and
  framed Step 6 cleanly as a deliberate engineering choice between retaining SQLite (default durability
  and simpler operations, Redis kept as verified opt-in) vs selecting Redis for its shared-state
  architectural direction under its terminal `history-lost` contract (acknowledging the performance gate
  was missed and multi-issuer/HA remain unimplemented).
- **Nonblocking verifier & driver hardening:**
  `verify-issuer-redis-step5.mjs` now enforces exact scheduled planned-arrival conservation
  (`offered === expectedScheduledArrivals(spec)`), and `step5-lane-a-driver.mjs` enforces an explicit
  `incomplete drain` error (`pending.size === 0` / settled workers) for future runs while preserving
  compatibility with the immutable `39ff4cd` receipt.
## 2026-12-14 â€” Issuer Redis Step 6 Current Checkout Presenter Selection & Boundaries

- **Dated current-checkout selection ([ISSUER_STORAGE_FINAL_DECISION.md](docs/ISSUER_STORAGE_FINAL_DECISION.md)):**
  Selected **Profile R (`redis`, `15` Compose roles with dedicated memory-only `noeviction` `issuer-redis`)**
  as the default primary mode of the current repository checkout presenter (`node product/scripts/serve-five-clients.mjs`),
  bound cleanly to verified offline `--release` binaries (`product/rust/target/step5-storage/release`,
  no `fault-injection` / `storage-measurement`, prepared separately by `build-issuer-redis-step5.mjs`), while
  retaining **Profile S (`--issuer-storage sqlite`, `14` roles)** on the same release artifacts.
- **Architectural choice kept distinct from Step 5 performance gate:**
  Selected R for Krish's shared-state architectural direction and lower non-RSA / `c=5` `503 BUSY` contention
  under its accepted terminal `history-lost` closure policy â€” explicitly **not** claiming that the Step 5
  pre-scoring performance gate passed (`target_met: false` retained; `5/6` gates met; Lane B descriptive
  slices showed no end-to-end Redis speedup), that multi-issuer/parallel-signing/HA are implemented, or
  that store-loss guarantees match SQLite WAL/FULL.
- **Scope separation preserved:** Historical T07 SQLite decisions/receipts, Step 3/4/5 receipts, lower-level
  test fixture defaults (`SeparatedRuntime`/`FiveClientRuntime` `'sqlite'`), immutable T06 SQLite-only offline kits
  (`packaged` refuses `--issuer-storage redis` and `--binaries-dir`), and `runtime_migration_implemented: false`
  remain preserved intact. Missing or stale build provenance under `step5-storage/release` refuses startup
  without silent fallback or auto-compilation.

## 2026-12-14 -- Demo-Flow Upgrade Step 1: Design & Contract Freeze (Unimplemented)

- **Frozen design & additive wire plan ([DEMO_FLOW_DESIGN.md](docs/DEMO_FLOW_DESIGN.md), [demo-flow-1.json](contracts/demo-flow-1.json)):**
  Defined Step 1 of the 6-step demo-flow upgrade without changing any runtime, SDK, frontend, or historical receipt/benchmark files.
- **Key architectural decisions & tradeoffs:**
  - **Voucher-first protocol separation without breaking legacy `TF-HOLDER-2.0.0`:** Chose an explicit additive extension (`routes_voucher_extension` v1: `/app/admit-voucher` -> `/v2/private/register-voucher` and `/v2/holder/bind-issue` + `VoucherDescriptor` / `RegisterVoucher` / `VoucherAck` / `BindIssueRequest` / `BindIssueResponse`) alongside explicit storage schema bump (`SQLite schema_version=3 / user_version=4`, `Redis format_version=4`), preserving legacy `GrantDescriptor` / `holder-v2-golden.json` / frozen `9c8a6f3` kits and refusing mismatched storage/build provenance fail-closed.
  - **Client-generated voucher secret (`voucher_commitment`-only authority):** Client creates 32-byte CSPRNG `voucher_b64url`; admission app and issuer store only SHA-256 `voucher_commitment` and `operation_digest`, preserving zero-knowledge across issuance/redemption and no-reconstruction-from-hash semantics on secret loss or alias swap.
  - **Independent clocks, authoritative expiry & FIFO overlap:** Keeps `60s` quota / `30s` voucher / `120s` token / `1h` horizon; repeats in same epoch fail `403` without erasing existing valid voucher/tokens; allows an expired retained voucher to reach `/v2/holder/bind-issue` to demonstrate real `410 EXPIRED` server refusal (`0` refund); `Access resource` redeems FIFO valid tokens first and lazily binds an `AVAILABLE` voucher only when `wallet` is empty.
  - **Deterministic cross-gateway race & kernel-locked replay-loss recovery (`R` and `S` parity):** Plans internal TLS `:8444` (`gateway-a`) / `:8445` (`gateway-b`) ingress slots in `nginx-separated.conf` for true two-container concurrent same-token double-spend races; plans `issuer-restart` reattachment under continuous `issuer-redis`/SQLite; and specifies `loss-replay-redis` -> `recover-generation` using kernel `flock`-verified `offline_retire` + multi-recovery-safe successor staging (preserving `service_id`, `quota_anchor_ms`, `quota_period_ms`, and `allocations`, retiring old-gen tokens/vouchers without refund) rather than faking a replay fence. Issuer-store loss (`history-lost`) stays explicitly non-recoverable/terminal.
  - **Theme-preserving UI & visual gates:** Preserves the `#071321`/`#0e2033`/`#63e4cb` operator baseline while specifying `1. Get voucher -> 2. Get tokens -> 3. Access resource` hierarchy, separate clocks, collapsible crash/recovery panel, single filtered `#events` timeline, and mandatory `1440x900` before/after screenshot + live-SSE interaction checks for Steps 2-6.

## 2026-12-14 -- Demo-Flow Upgrade Step 1 Follow-Up: Accounting, Retry & Resumable Staging Corrections

- **Updated unimplemented contract & design ([DEMO_FLOW_DESIGN.md](docs/DEMO_FLOW_DESIGN.md), [demo-flow-1.json](contracts/demo-flow-1.json) `TF-DEMO-FLOW-1.1.0`):**
  - **Shared mixed-mode quota & global ID uniqueness:** `batch_bound` (`/app/admit` -> `/v2/private/register-grant`) and `voucher_unbound` (`/app/admit-voucher` -> `/v2/private/register-voucher`) share ONE `(service_id, quota_epoch_id, admission_principal)` allocation budget and global uniqueness over `registration_id`, `grant_id`, `voucher_commitment`, and `operation_id`. Endpoint/mode mismatches refuse `409 ISSUANCE_CONFLICT` (`400` on wrong wire shape), and missing/corrupt `grant_mode` triggers `ERR_STORAGE` (`503 DEPENDENCY_UNCERTAIN`, `retry: "none"`).
  - **Retry vs terminal uncertainty separation:** Preserved exact `holder-v2.json` `retry` semantics across `example-app`, `egress-client`, and `sdk.ts`. Transport drops (`TRANSPORT_UNCERTAIN`) and `503 ISSUANCE_BUSY`/`202 ISSUANCE_PENDING` keep `retry: "same-issuance"`, whereas `503 DEPENDENCY_UNCERTAIN` (`retry: "none"`), `503 BUSY` (`retry: "none"`), and decode/finalization errors move to `TERMINAL_UNCERTAIN` and forbid ordinary retries.
  - **Issuer-restart consistency & resumable successor staging:** Removed the invalid inference that Lua atomicity guarantees an absent `pending_mutation` after issuer death; restarted `issuer` explicitly verifies `pending_mutation` absent, `faulted == 0`, continuous anchor/`write_seq`, and valid authority (refusing `ISSUER_FAULTED_TERMINAL` while keeping healthy `a`/`b` redemptions independent). Replaced ephemeral `next-*` overwriting with generation-keyed `candidates/<candidate_generation_id>/` subpaths and atomic `/state/recovery-candidate.json` (`PREPARED` -> `STAGED` -> `ACTIVATED`) so interrupted recovery reuses an already-staged candidate rather than generating another.
  - **Pre-bind bearer threat scope & control CSRF precision:** Documented that an unbound voucher is bearer admission authorization until first binding (post-issuance P-256 protection does not protect raw stolen `voucher_b64url` pre-bind) and separated private `/api/state` session CSRF transmission from strict redaction of `#events`, stderr logs, screenshots, and public receipts.

## 2026-12-14 -- Demo-Flow Upgrade Step 2: Voucher-First Acquisition, Binding, Expiry & UI

- **Implemented Step 2 (`Get voucher -> Get tokens -> Access resource`) across protocol, issuer, app, SDK, controller, and operator UI ([DEMO_FLOW_ACQUISITION.md](docs/DEMO_FLOW_ACQUISITION.md)):**
  - **Additive wire & storage separation without breaking historical targets:** Added `routes_voucher_extension` (`admit_voucher`, `register_voucher`, `bind_issue`) and `VoucherDescriptor` / `RegisterVoucher` / `VoucherAck` / `BindIssueRequest` / `BindIssueResponse` to [holder-v2.json](contracts/holder-v2.json) and generated schemas/models (`python product/scripts/generate-contract-schema.py --check`), bumped storage to SQLite `schema_version=3` / separated `user_version=4` and Redis `format_version=4` (failing closed on `format_version=3` or `PENDING_MUTATION`), and pinned Step 2 binaries to isolated `product/rust/target/demo-flow/release` + `product/.runtime/demo-flow-build.json` (`build-demo-flow.mjs`), leaving `product/rust/target/step5-storage/release`, `product/rust/target/debug`, `holder-v2-golden.json`, `9c8a6f3`, and Step 3-6 receipts untouched.
  - **Shared mixed-mode quota & strict error/retry fidelity:** Enforced single `(service_id, quota_epoch_id, admission_principal)` quota accounting and global `registration_id` / `grant_id` / `voucher_commitment` / `operation_id` uniqueness across `batch_bound` and `voucher_unbound` (`403 ADMISSION_DENIED` on exhaustion, `409 ISSUANCE_CONFLICT` on mode/endpoint/ID mismatch). Preserved exact canonical `Error` `{ code, retry }` through `example-app`, `egress-client`, and `sdk.ts` so `503 DEPENDENCY_UNCERTAIN` (`retry: "none"`) never degrades into a retryable state.
  - **Real server `410 EXPIRED` demonstration & FIFO lazy access:** Retained one expired voucher entry in `sdk.ts` so `2. Test expired voucher (410)` sends a real `BindIssueRequest` to the issuer and observes `410 EXPIRED` (`0` refund), while `3. Access resource` redeems earliest valid tokens FIFO and lazily binds an `AVAILABLE` voucher only when the wallet is empty.
  - **Theme-preserving UI & live DOM stability:** Updated `product/control/` (`#071321`/`#0e2033`/`#63e4cb`) with `1. Get voucher -> 2. Get tokens -> 3. Access resource` controls, card click selection, independent quota/horizon/voucher/token clocks, and stable `#count`/`#clients` DOM updates across live SSE events.

## 2026-12-14 -- Demo-Flow Upgrade Step 2 Follow-Up: Voucher Retention, Invalid-Response Separation & Evidence Precision

- **Preserved partial voucher admissions ([sdk.ts](web/src/sdk.ts)):**
  Removed `if(vouchers.length>2)vouchers.shift()` silent eviction. Live vouchers are retained up to `maxRetainedVouchers = policy.quota * (Math.ceil(voucher_ttl_ms / quota_period_ms) + 1)` in rolling mode (`policy.quota` otherwise), and any overflow is refused pre-admission with `VOUCHER_CAPACITY_REACHED` (`retry: "none"`) before invoking `admitVoucher`. Used and expired vouchers are pruned (`1` bounded expired voucher retained for the `410 EXPIRED` demonstration).
- **Separated transport uncertainty from invalid completed responses ([sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs)):**
  Restricted `TRANSPORT_UNCERTAIN` (`retry: "same-issuance"`) to `fetch`/stream transport failures. Completed HTTP responses (`VoucherAck`, `PrepareResponse`, `BindIssueResponse`, `IssueResponse`, `Nonce`, and `Error` bodies) that fail JSON/canonical/schema/context validation now throw `INVALID_RESPONSE` (`retry: "none"`) and mark the pending operation terminal (`TERMINAL_UNCERTAIN`), preventing silent replacement or extra epoch allowance on subsequent clicks.
- **Corrected Step 2 receipt semantics & Step 4 carry-forward ([verify-demo-flow-step2.mjs](scripts/verify-demo-flow-step2.mjs), [DEMO_FLOW_ACQUISITION.md](docs/DEMO_FLOW_ACQUISITION.md)):**
  Preserved `step2-demo-flow-receipt.json` (`tf-demo-flow-step2-1`) untouched while documenting that its `response_loss_*` flags tested repeated requests (exact retry) and `redis_bind_partial_mutation_refused` tested manual `pending_mutation` marker injection only. Introduced `tf-demo-flow-step2-2` ([step2-demo-flow-followup-receipt.json](docs/step2-demo-flow-followup-receipt.json)) requiring real suppressed-response committed-loss fixtures on both Redis and SQLite (`committed_response_loss_recovery`) and explicit `marker_detection_only: true` scoping. Recorded that `410 GENERATION_RETIRED` currently fails closed at protocol `generation_id` validation and remains deferred to Step 4.

## 2026-12-14 -- Demo-Flow Upgrade Step 2 Final Closeout: Typecheck Fix & Live Probe Claim Precision

- **Strict decoder type preservation ([sdk.ts](web/src/sdk.ts)):** Changed `decodeResponse<T>(kind: string, ...)` to `kind: Parameters<typeof c.decode>[0]` so `npm.cmd --prefix product/web run typecheck` passes cleanly without loosening schema-name checks or using `any`.
- **Narrowed live committed-response-loss claim ([check-demo-flow-step2.mjs](scripts/check-demo-flow-step2.mjs), [verify-demo-flow-step2.mjs](scripts/verify-demo-flow-step2.mjs)):** Kept `step2-demo-flow-followup-receipt.json` (`tf-demo-flow-step2-2`) immutable while documenting that its live `no_second_signing: true` reflected identical RSA-PSS response bytes (cached-result reuse, not a live signing-counter delta) and `alloc_unchanged: true` reflected a refused extra admission (`403 ADMISSION_DENIED`, no over-issuance). Updated future collector/verifier semantics (`tf-demo-flow-step2-3`) to record `no_over_issuance_extra_admit_refused: true` and `signing_count_measured: false`.

## 2026-12-14 -- Demo-Flow Upgrade Step 3: Holder Protection & Two-Gateway Same-Token Race

- **Deterministic slot routing without protocol mutation ([nginx-separated.conf](deploy/nginx-separated.conf), [egress-network.mjs](scripts/egress-network.mjs), [egress-client.mjs](scripts/egress-client.mjs)):**
  Kept `https://gateway.localhost:8443` load-balanced and added internal TLS 1.3 slots `:8444` (`unix:/gateway-a/gateway.sock`, `X-TokenForge-Gateway: a`) and `:8445` (`unix:/gateway-b/gateway.sock`, `X-TokenForge-Gateway: b`) with identical TLS 1.3, `$approved_authority` (`Host: gateway.localhost:8443`), `$approved_origin`, `$anonymous_credentials`, and `proxy_next_upstream off`. Restricted `:8444`/`:8445` CONNECT to `--direct-tls` proxy mode on the internal `egress` network (witness mode stays `:8443`-only) and kept Rust gateways free of routing headers.
- **One-token reservation, two-nonce concurrency & truthful outcome classification ([sdk.ts](web/src/sdk.ts), [five-client-controller.mjs](scripts/five-client-controller.mjs)):**
  `raceSameToken` removes exactly one FIFO token before dispatch (never restoring or retrying on transport uncertainty), fetches two distinct valid nonces (`:8444` and `:8445`) for the same token and bound holder key, signs two distinct P-256 proofs, and dispatches concurrently. Controller distinguishes `FAIL` (unexpected probe spend / duplicate claim), `CLAIM_ONCE_ORIGIN_UNCERTAIN` (`spends +1` without origin delivery), and `INCONCLUSIVE` (missing gateway header or observation), and emits explicit prerequisite `get-voucher`/`get-tokens` events for Client E holder protection.
- **Theme-preserving Step 3 UI (`product/control/`):**
  Added side-by-side `Holder protection` (`PASS · Thief refused -> Owner accepted` only on real completion) and `Same-token double-spend` (`Gateway A (:8444)` / `Gateway B (:8445)` boxes + deltas) in the existing `#071321`/`#0e2033`/`#63e4cb` layout.

## 2026-12-14 -- Demo-Flow Upgrade Step 3 Follow-Up: Race Body Validation, R/S Holder Parity & Real Proxy Tests

- **Strict race success validation ([sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs)):**
  Restricted `raceSameToken` delivery to HTTP `200` only (non-200 `2xx` becomes `INVALID_RESPONSE` / `uncertain: true`), validated `"TokenForge protected research brief"` in `egress-client.mjs` (mismatch becomes `INVALID_RESPONSE` / `uncertain: true`), included `origin_served > 1` in duplicate/invariant `FAIL` (`RACE_DUPLICATE_CLAIM`), and required `origin_served` invariance on negative holder probes.
- **SQLite holder verifier parity & real socket proxy tests ([verify-demo-flow-step3.mjs](scripts/verify-demo-flow-step3.mjs), [egress-network.mjs](scripts/egress-network.mjs), [check-demo-flow-step3-unit.mjs](scripts/check-demo-flow-step3-unit.mjs)):**
  Preserved `step3-demo-flow-receipt.json` (`tf-demo-flow-step3-1`) immutable while introducing `tf-demo-flow-step3-2` ([step3-demo-flow-followup-receipt.json](docs/step3-demo-flow-followup-receipt.json)) with a shared strict holder validator (`probe`, `owner`, `spends`/`arrivals`/`served` deltas, and `s.observations.final.origin_served`). Added bounded `TOKENFORGE_PROXY_PORT` test binding in `egress-network.mjs` so `check-demo-flow-step3-unit.mjs` executes real TCP/HTTP `CONNECT` refusal checks against witness-mode (`:8444`/`:8445` -> `403`) and `--direct-tls` (`evil.example:8443`, `:9999`, credentialed `Proxy-Authorization`, `GET` -> `403`) without port conflicts or silent skips.

## 2026-12-14 -- Demo-Flow Upgrade Step 4: Crash Recovery, Replay-Loss Fencing & Retired Generation 410

- **Authoritative `410 GENERATION_RETIRED` on old-generation `/v2/holder/bind-issue` ([allocation.lua](rust/issuer/src/lua/allocation.lua), [ledger.rs](rust/issuer/src/ledger.rs), [redis_store.rs](rust/issuer/src/redis_store.rs)):**
  Added read-only `generation_policy` lookup in `allocation.lua` and updated both SQLite (`ledger.rs`) and Redis (`redis_store.rs`) `bind_reserve` paths to check `request.descriptor.service_id` and `retired_policy` in `generations` before failing closed: an unbound old-generation voucher with valid shape/signature/policy binding against a `RETIRED` generation now returns `410 GENERATION_RETIRED`, while wrong `service_id`, unknown `generation_id`, or malformed JSON continue returning `400 INVALID_REQUEST`.
- **Issuer-only restart, replay-Redis loss & resumable offline-locked recovery ([separated-runtime.mjs](scripts/separated-runtime.mjs), [five-client-runtime.mjs](scripts/five-client-runtime.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs)):**
  Added `kill-issuer` / `restart-issuer` preserving issuer store, allocations, and active gateway authority (`ISSUER_OUTAGE` keeps existing token redemptions working while refusing new acquisitions and terminal store faults). Added `lose-replay-redis` replacing the replay Redis container (`REPLAY_LOST`), closing old-generation authority, and reporting `online_fence_complete: false` honestly when the original guard is lost. Added `recover-generation` running horizon check, container stop, offline-locked `retire-separated-after-stop`, atomic `recovery-candidate.json` (`PREPARED -> STAGED -> ACTIVATED`), unique `candidates/<candidate_generation_id>/` staging, `stage-separated-successor-after-stop`, successor startup, and `adopt-successor` across all 5 clients while preserving `service_id`, `quota_anchor_ms`, `quota_period_ms`, and per-principal allocations.
- **Retired-credential probes & expandable Step 4 UI ([sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), `product/control/`):**
  Added `captureRetiredProbe()` in `sdk.ts` (capturing `lastSpentRedeemWire`, unspent token, and unbound voucher privately in actor memory) and `test-retired` in `egress-client.mjs` (selecting the most recent probe with each artifact across repeated recoveries). Added collapsible `<details id="recovery-panel">` (`Process crash & recovery`) in the existing `#071321`/`#0e2033`/`#63e4cb` layout with `Kill & restart issuer`, `Lose replay Redis`, `Recover generation`, and `Test retired credentials` actions.

## 2026-12-14 -- Demo-Flow Upgrade Step 4 Follow-Up: Reconciled Recovery, Probe Refusal Fidelity & Strict Outage/Identity Evidence

- **Reconciled candidate recovery state machine ([five-client-runtime.mjs](scripts/five-client-runtime.mjs), [egress-client.mjs](scripts/egress-client.mjs)):**
  Refactored `recoverGeneration()` to persist and validate `candidate_policy_sha256`, `candidate_key_sha256`, `candidate_gen_index`, `old_generation_id`, and `phase` (`PREPARED -> STAGED -> SERVICES_STARTED -> ACTIVATED -> SYNCHRONIZED`) in `recovery-candidate.json` before mutating in-memory `this.seed.policy` or `this.activeCandidateDir`. Resume rechecks remaining horizon, cleans up partial `-gN` containers, reconciles already-activated coordinators (`st.state === 'ACTIVE'`) without re-fencing or generating an extra generation, and uses idempotent `adopt-successor` (`already_adopted: true`) so existing successor wallets/tokens are preserved. Also guarded `startNetwork()` against invalid/undefined `this.bundle` paths and safely removed the orphaned `undefined` esbuild artifact (480,358 bytes) created before `2ff4b4a`.
- **Retired-probe refusal fidelity & error classification ([sdk.ts](web/src/sdk.ts), [egress-client.mjs](scripts/egress-client.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [control.js](control/control.js)):**
  Replaced `requestRaw` in `sdk.ts::captureRetiredProbe` with bounded `fetch` preserving actual HTTP `status` and validated `WireError` (`status: null` + `TRANSPORT_UNCERTAIN` + `transport_error: true` on network/timeout failure; `INVALID_RESPONSE` on malformed error body; `refused: true` only on validated protocol refusals including `400 INVALID_REQUEST` for retired-policy `/nonce` mismatch and `410 GENERATION_RETIRED` for old-voucher `/bind-issue`). Updated `test-retired` in `five-client-controller.mjs` to classify `NOT_TESTED`, `INCONCLUSIVE`, `FAIL` (unexpected delivery or positive counter delta), and `PASS` with explicit per-probe `spent_status`, `unspent_nonce_status`, and `old_voucher_status`. Fixed `restart-issuer` and `recover-generation` error classification so unconfirmed unavailability or recovery interruption stays in an actionable safe state (`ISSUER_OUTAGE` / `REPLAY_LOST`) instead of fabricating `ISSUER_FAULTED_TERMINAL`. Updated `postAdmit` in `egress-client.mjs` to decode `example-app`'s `/app/*` JSON error (`{"code":"..."}`) cleanly.
- **Replacement receipt schema `tf-demo-flow-step4-2` ([verify-demo-flow-step4.mjs](scripts/verify-demo-flow-step4.mjs), [check-demo-flow-step4.mjs](scripts/check-demo-flow-step4.mjs)):**
  Preserved `step4-demo-flow-receipt.json` (`tf-demo-flow-step4-1`) untouched as historical evidence of the initial Step 4 pass while introducing `tf-demo-flow-step4-2` ([step4-demo-flow-followup-receipt.json](docs/step4-demo-flow-followup-receipt.json)) requiring direct `before_identity`/`after_restart_identity`/`after_replay_loss_identity`/`after_recovery_identity` checks, `online_fence_complete: false` + `fence_reason: 'replay-guard-lost'`, `outage_redeem` deltas/body verification, `outage_acquisition_refusal` code/retry, pending issuance recovery across clean issuer restart, canonical `BindIssueRequest` 400 semantic checks on both Redis and SQLite, natural quota rollover after recovery, and strict per-probe retired checks.

## 2026-12-14 -- Demo-Flow Upgrade Step 4 Final Follow-Up: Commit-After-Success Client Adoption

- **Atomic `adopt-successor` transition & explicit readiness ([egress-client.mjs](scripts/egress-client.mjs), [five-client-runtime.mjs](scripts/five-client-runtime.mjs)):**
  Extracted `adoptSuccessorTransition()` in `egress-client.mjs` to clear `client`, `configured`, `adopted`, and `adoptedPolicyDigest` (after capturing retired material once per transition and disposing the old client) BEFORE awaiting `login` or `createClient`. `adopted`, `adoptedPolicyDigest`, `configured`, and `client` are committed ONLY after both `login` and `createClient` succeed; `already_adopted: true` is returned only when a live initialized client matches the full candidate `generation_id` and `policy_digest`, and conflicting policies for the same `generation_id` are refused in both adopted and pending states. `status` reports `adopted: false` / `state: 'adoption-incomplete'` while an adoption is incomplete, and `recoverGeneration()` verifies both the `adopt-successor` acknowledgement and `status` readiness across all 5 clients before writing `SYNCHRONIZED`.

## 2026-12-14 -- Demo-Flow Upgrade Step 5: Shared Timeline, Attribution, Filters & Autoscroll

- **Single bounded timeline with honest attribution & status badges ([demo-events.mjs](scripts/demo-events.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs)):**
  Added deterministic `classifyEventStatus` (`PENDING`, `CONFIRMED`, `REFUSED`, `UNCERTAIN`, `INFO`) and `classifyEventCategory` (`acquisition`, `access`, `holder-race`, `recovery`, `system`) while preserving native `tf-demo-event-1` (`parseServiceEvent`). Native service milestones (`proof_verified`, `resource_prepared`, etc.) stay `INFO` rather than being promoted to end-to-end `CONFIRMED`, and generic service events (`request_received`, `request_refused`) keep `client: null`, `category: 'system'`, and no `demo_ref`. Controller attaches local `demo_ref` (`op-NNN`) and controller-measured `elapsed_ms` only to controller/client milestones, tracks real ring-buffer evictions (`events_dropped` at 200 rows) and per-service `source_events_dropped`, and preserves monotonic `id` across SSE snapshots.
- **Filters, stable DOM, autoscroll & SSE busy-race fix ([index.html](control/index.html), [control.css](control/control.css), [control.js](control/control.js)):**
  Added `Source` and `Category` filters, `Auto-scroll` checkbox with scroll-away pause + `Resume latest` button, and `Showing X / Y · Dropped: N` counts above the single chronological table (oldest-to-newest, distinct controller vs `svc` timestamps, `textContent`-escaped cells, deduplicated by `id` on SSE reconnects without triggering `/api/action` or resetting `#count` or filter selections). Also released `control.js`'s local `busy` flag after `POST /api/action` before `await refresh()` (`312be5d`) so rapid sequential operator clicks cannot be dropped while `GET /api/state` completes.

## 2026-12-14 -- Demo-Flow Upgrade Step 5 Follow-Up: Real SSE Reconnect, `FAILED` Status & Monotonic Elapsed Duration

- **Distinct `FAILED` status for invariant violations ([demo-events.mjs](scripts/demo-events.mjs), [index.html](control/index.html), [control.css](control/control.css), [control.js](control/control.js)):**
  Separated `HOLDER_CHECK_FAILED`, `RACE_DUPLICATE_CLAIM`, and `RETIRED_CREDENTIALS_FAILED` out of `REFUSED` into explicit `FAILED` (`ev-failed` red badge and `Failures` category filter), leaving normal denials (`ALLOWANCE_REFUSED`, `request_refused`, `unrelated_proof_refused`, etc.) as `REFUSED` and native milestones (`proof_verified`, etc.) as `INFO` without client attribution.
- **Monotonic action `elapsed_ms` ([five-client-controller.mjs](scripts/five-client-controller.mjs)):**
  Added `monotonicNow = () => performance.now()` for `currentOpStartedMono` and `elapsed_ms`, leaving `this.now()` solely for wall-clock timestamps and protocol expiry checks. Verified `-120s` and `+300s` wall-clock jumps during an action do not distort `elapsed_ms`.
- **Real browser `EventSource` disconnect/reconnect evidence (`tf-demo-flow-step5-2`, [serve-five-clients.mjs](scripts/serve-five-clients.mjs), [check-demo-flow-step5-followup.mjs](scripts/check-demo-flow-step5-followup.mjs), [verify-demo-flow-step5.mjs](scripts/verify-demo-flow-step5.mjs)):**
  Added `sseCount()` / `dropStreams()` to the `createControlServer` handle for deterministic server-side SSE disconnection. Preserved `step5-demo-flow-receipt.json` (`tf-demo-flow-step5-1`) untouched and produced `step5-demo-flow-followup-receipt.json` (`tf-demo-flow-step5-2`, sha256 `2d9e6c46b0c9617d2c15cfb9c1d9e30b0dd483dddd497082e07939246f431afa`) proving real browser `onerror` -> new `/api/events` subscription -> missed-event reconciliation without duplicate IDs, `/api/action` POSTs, lost `#count`/filter state, or autoscroll jump-back.

## 2026-12-14 -- Demo-Flow Upgrade Step 6: Final Combined Integration, Startup Reliability & Presenter Guide

- **Startup & lock/port diagnostics ([serve-five-clients.mjs](scripts/serve-five-clients.mjs), [five-client-controller.mjs](scripts/five-client-controller.mjs), [control.js](control/control.js)):**
  Enhanced `serve-five-clients.mjs` to inspect existing `five-control.lock` owner PID liveness (`alive` vs `not running`) and `EADDRINUSE` port conflicts without ever deleting an active lock, while retaining strict `verifyCheckoutBinaries()` refusal on missing/stale release artifacts. Exposed `startup_failure` (`stage`, `code`) in `FiveClientController.snapshot()` and rendered actionable failure details in `control.js` `#notice` when `phase === 'UNCERTAIN'`. Updated `demo-flow-1.json` (`status: STEP_6_IMPLEMENTED`, `step_6: IMPLEMENTED`).
- **Self-contained presenter runbook & evidence index ([DEMO_FLOW_FINAL_DEMO.md](docs/DEMO_FLOW_FINAL_DEMO.md), [DEMO_FLOW_EVIDENCE_INDEX.md](docs/DEMO_FLOW_EVIDENCE_INDEX.md)):**
  Authored click-by-click instructions for Primary R (`15` roles) and Explicit S (`14` roles), covering prerequisites, cached startup, private link handling, core and extended sequences, timing preconditions (`60s` quota, `30s` voucher, `120s` token, `3600s` horizon), timeline filters, troubleshooting, and explicit deferred/manual boundaries (`human_visual_approval: false`, timed rehearsal, offline bundle, fallback video, slides, and `main` merge).


### Individual voucher policy and selective issuance (14 December 2026)

Krish requested one voucher per token, selectable issuance count, 10-minute token validity, clearer wallet labels and simplified voucher logs. Reuse existing issuer count-1 grants instead of adding a second signing or accounting protocol. The new SDK pool retains completed units and exact pending envelopes across transport failures; requests beyond available vouchers fail before issuance. Legacy batch APIs/endpoints remain compatible and historical receipts retain their original scope. Token TTL is 600000 ms; recovery horizon checks now use policy TTL. Preserve full voucher history behind an optional details checkbox; other security/lifecycle logs remain detailed. No quota refund or generation extension is introduced.

Validation addendum: Current unit-voucher UI and holder/race behavior passed real Redis/SQLite acceptance at 0c4d751. Recovery compatibility passed both backends at 8b1550c, including issuer outage/restart, preserved rolling policy, synchronized successor clients and old-voucher HTTP 410. An earlier recovery run exited with stop-incomplete during cleanup and obscured its preceding error; it is retained as failed diagnostic evidence, not claimed as a successful run or a proven resolved root cause. The rerun with original-error preservation passed. Historical receipts are unchanged.


### Demo log clarity and separate copied-token client (15 December 2026)

Remove displayed per-action millisecond timing while retaining measured data in evidence. Rename voucher binding without obsolete batch wording; collapse SDK wallet-finalization rows when the same action has an issuance summary, retaining optional details. Keep fresh per-token holder keys and the correct same-token/two-nonce race: differing nonces must not bypass a token-keyed spend claim. Name each race nonce/proof by gateway and emit dispatch only when both requests are ready. For holder protection, Client D sends the actual copied-token negative request, while E retains its private key and later redeems the same token. The controlled copy crosses trusted private actor RPC only and is excluded from snapshots/events/logs; uncertain probes discard the reserved owner token. Document the explicit laboratory exception and distinguish old recovery incident history from current healthy authority.

Validation: approved changes passed the clean release build and real Redis/SQLite UI/container checks at b320549. The controlled negative proof is attributed to D from its actor progress; E owner redemption succeeds afterward. No token-copy fields occur in controller snapshots. Race proof/nonce events identify both gateways; SDK fixtures compare identical token bytes across both requests, with distinct nonce values and valid signatures. Displayed timeline has no millisecond duration or old batch wording. Recovery behavior itself is unchanged; its displayed prior-loss text is clarified.


### 24-hour demo context and visible retired wallet (15 December 2026)

Krish approved 45-second vouchers and a grey retired-token count, then requested a 24-hour authorization context with its countdown removed from the presenter screen. Add TF-POLICY-LIMITS-2 with max_generation_ms=86400000 for rolling policies rather than raising every short-clock cap. Rust and TS retain old fixed-window and credential limits. The horizon remains enforced and successors preserve its absolute deadline. Display usable and retired wallet counts separately, retaining only bounded history and representative private test material; testing old credentials does not erase this history or restore usability.

Validation addendum: The recovery UI checks exposed a pending-submission timing gap: controls could reflect server readiness while the local POST was unfinished. Gate controls on both local submission and server operation state. A deterministic real-browser deferred-POST/SSE regression now proves the buttons remain disabled and re-enable after the submission ends. Two earlier diagnostic runs (missing retired test material; response timeout) remain recorded locally and are not acceptance evidence. The final R/S recovery run passed at ee2ba0c with explicit voucher-acquisition/client-selection assertions.


### Finals presentation and dual-demo offline delivery (15 December 2026)

Krish authorized presentation, speech/demo guide, offline bundle and main integration together. Preserve the approved application flow and regional IP-only UI. Replace outdated slide claims with individual vouchers, separate issuer Redis, actual D-negative/E-positive holder protection, same-token cross-gateway replay and quota-preserving recovery. Use editable native architecture shapes and source-scoped notes; retain historical measurements and media without relabelling them.

Add a versioned Redis-primary packaged runtime alongside strict legacy SQLite-only compatibility. Package current isolated release binaries, source-pinned images and bundled host/client code. The IP launcher uses the existing prepareImages injection, never a runtime build. Baseline Compose is a packaged copy with no-pull policy; no legacy backend change. Separate issuer/replay stores and all 15 role boundaries remain intact. No generated secrets, private state, dependencies, image tar or old video enter Git. Human rehearsal and physical disconnection remain manual.


### Final offline delivery acceptance closeout (15 December 2026)

Diagnosed the packaged IP bootstrap failure as an omitted infra/redis/redis.conf bind source; Docker had created a directory at the missing path. Include that source and require it in the manifest verifier, with a negative regression. Keep existing regional backend and finals business logic unchanged. A bare image-ID FROM lookup was separately corrected with a verified unique local base tag. Preserve both initial diagnostic failures instead of relabelling them.

Source 38026b49d5b8 passed real copied-kit acceptance: IP A5/B refusal, R15 selective issuance/quota isolation, D-negative/E-positive holder proof, same-token A/B single spend, issuer restart, generation recovery and retired checks; S14 issue/redeem/cleanup also passed. The actual packaged CLI selected Redis and returned authenticated IDLE state. Copy only manifest-bound assets into a fresh distribution so test-generated secrets never accompany the kit. Keep frozen bundle identity even when later closeout documentation is committed. Main integration is authorized and follows this closeout; physical disconnection, human rehearsals and refreshed video are not asserted complete.
