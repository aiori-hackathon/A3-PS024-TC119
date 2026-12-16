# Supported scope and evidence boundaries

This is a single-host reference integration, not a highly available service or
a claim of general production readiness. Use [RELEASE_ACCEPTANCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md)
for the accepted executable freeze and its exact receipts. Later source changes
do not update that accepted bundle automatically. For the local F02 token-theft
and single-redemption judge harness, see [JUDGE_DEMO.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/JUDGE_DEMO.md). For
the local F03 shared-egress proxy proof and read-only preflight, see
[SHARED_EGRESS.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/SHARED_EGRESS.md). For F04 metadata retention, threat
boundaries, PS-024 coverage, and the runnable integration guide, see
[PRIVACY_THREAT_MODEL.md](PRIVACY_THREAT_MODEL.md),
[REQUIREMENTS_EVIDENCE.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/REQUIREMENTS_EVIDENCE.md), [INTEGRATION.md](INTEGRATION.md), [DEPLOYED_TIMING_PLAN.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYED_TIMING_PLAN.md),
[DEPLOYED_TIMING_RESULTS.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYED_TIMING_RESULTS.md), and [FINALS_PRESENTER_RUNBOOK.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINALS_PRESENTER_RUNBOOK.md).

| Area | Implemented scope | Boundary |
| --- | --- | --- |
| Token protocol | Standard RFC 9578 Type 2 blind issuance with a pinned Privacy Pass client | Holder proofs and admission are a separate versioned application profile, not a new standardized token type or new cryptography |
| Holder possession | Fresh per-token nonextractable P-256 key; proof binds token, request and fresh nonce; proof checked before spend | Protects against copied token bytes, not malicious same-origin signing, stolen app credentials or an attacker racing a copied complete signed request |
| Allowance | Server-admitted stable principal, fixed real fifteen-minute epoch; aliases/reload/rotation do not refill allocation | Provisioned example accounts are not proof of unique humans or a public anti-Sybil enrollment system |
| Single redemption | Atomic Redis claim across live workers before fixed-origin forwarding | At-most-once authorization/dispatch under the stated authority assumptions, not guaranteed delivery or exactly-once business effects |
| Issuance retry | Retained exact envelope retrieves the durable complete response while authority remains valid | Requires original tab state; separate issuer-process crash continuation requires continuously valid gateway/Redis, not managed supervisor restart |
| Managed deployment | Logical issuer and gateway workers share one supervised process; application/origin and TLS proxy are separate roles | Issuer/gateway are not process-compromise isolation domains; common operator and timing correlation remain trust boundaries |
| Failure handling | Uncertain gateway/Redis continuity retires the generation; fresh keys and preserved admission accounting | No transparent same-generation replay failover, automatic refund, HA or safe old-snapshot restore |
| Browser wallet | Tab-local holder keys, tokens and pending issuance | Reload/tab crash loses wallet without replenishing charged quota; no persistent wallet or cross-tab recovery |
| Integration | Rust services, TS browser SDK and one fixed protected GET with example access-code authentication | A real integrator must supply trusted admission identity; not arbitrary-resource proxying or a complete identity provider |
| Capacity/storage | Finite grant/generation limits, SQLite FULL/WAL issuance state, fail-closed storage handling | No automatic ledger pruning; database page limit excludes WAL/SHM and total disk; operator must manage available storage |
| Privacy | Blind issuance and cookie-free holder requests under the documented role/metadata assumptions | Does not hide transport IPs, establish issuer/gateway non-collusion or prove anonymity against traffic correlation |
| Measurements | Retained local workload, matched-reference and bounded F05 native browser receipts | UDS, common Node TLS fixture and packaged Nginx/browser tests are different populations; no universal Rust speedup, physical-SSD fsync or production latency guarantee |

## Current versus historical checks

- [Release acceptance](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/RELEASE_ACCEPTANCE.md): frozen bundle `9c8a6f3`, two
  native-browser rehearsals and their exact scope. This remains the accepted
  fallback until a replacement is built and verified.
- [Deployment](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEPLOYMENT.md): packaged TLS/container and verified native
  Chromium coverage; not mocked routing or universal browser support.
- [Benchmark results](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/BENCHMARK_RESULTS.md): actual source identities,
  measurement paths, successful and incomplete campaigns.
- [Issuer recovery](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/ISSUER_RECOVERY.md) and [lifecycle](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/LIFECYCLE.md): distinct
  component continuation and managed retirement guarantees.
- [Browser application](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/BROWSER_APPLICATION.md) and [security hardening](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/SECURITY_HARDENING.md):
  component-stage evidence remains historical; subsequent deployment checks
  do not change which transport those earlier tests used.

## Logout confirmation

The example now reports confirmed sign-out only after a successful logout HTTP
response. A refusal, transport failure or five-second deadline leaves the tab
wallet intact and reports that server logout is unconfirmed. It does not
automatically retry or assume whether a lost response followed server revocation.
Reload queries the actual session but still loses tab-local wallet state.
Confirmed logout discards the wallet and protected-resource display; the next
explicit sign-in initializes a new empty client without changing server quota.

Run the focused UI check with:

```powershell
npm.cmd --prefix product/web run test:logout
```

This executes the actual frontend entry point with synthetic DOM, wallet and
session transport. It checks HTTP refusals, transport loss before/after simulated
revocation, timeout, success and sign-in afterward. It is not native-browser,
cryptographic, Rust-session or TLS evidence. The changed source is separate from
the previously accepted frozen frontend until a new package is validated.
