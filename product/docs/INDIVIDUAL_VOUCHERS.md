# Individual vouchers and selective token issuance

The current five-client demo collects its configured allowance as separate vouchers. Each voucher has `authorized_count: 1`, a separate secret/registration/grant and one immutable one-token issuance operation. With the default policy, Get vouchers collects five vouchers per principal per 60-second quota period. It creates no tokens and makes no gateway preparation requests.

Enter **Tokens wanted** (default 1), then click **Get tokens**. Requesting two exchanges two separate vouchers for two holder-bound tokens. Each token gets its own fresh holder key. Access resource spends one token per request; when the wallet is empty it can lazily exchange one available voucher, but never obtains new vouchers invisibly.

Voucher admission deadlines are 45 seconds. Token validity is now 600,000 ms (10 minutes) from gateway preparation, capped by the existing generation end. Quota rollover, voucher expiry and token expiry remain independent. Recovery requires sufficient remaining generation lifetime for the configured token validity; it does not extend the horizon or reset allocation. The frontend labels the horizon as **Authorization generation expires in**.

The wallet shows token and available voucher counts separately. Tokens wanted cannot exceed the configured quota; insufficient vouchers refuse before starting an exchange. Completed unit exchanges survive a later failure. Retrying an interrupted multi-voucher operation keeps its original requested count and retries the exact pending unit envelope, without repeating already completed units. Partial admission can leave valid vouchers available even when the aggregate request fails; the live counts remain authoritative for the client wallet.

The underlying issuer's existing validated grant/count enforcement is reused without changing Privacy Pass token encoding or cryptographic algorithms. The older SDK batch APIs (`getVoucher`, `getTokens`, `acquire`) and legacy issuance endpoints remain for compatibility. The current demo uses `getVouchers` and `getIndividualTokens` and generates only single-token grants. This one-voucher/one-token admission policy is TokenForge's application policy, not a requirement of RFC 9578.

Voucher-only log details are collapsed by default into **Vouchers acquired** or an actual refusal/uncertainty. **Show voucher details** restores intermediate voucher events; the underlying bounded history is retained. Other issuance, redemption, holder, race and recovery logs remain detailed. The service label is **Issuer**.

## Build, launch and verification

```powershell
cd D:\aior3\A3-PS024-TC119
node product/scripts/build-demo-flow.mjs
node product/scripts/serve-five-clients.mjs
```

Stop an older running demo through its own Stop button and close that controller before launching the updated release. Existing sessions retain their original immutable policy and wallet rules; a page refresh does not migrate them.

Focused checks:

```powershell
npm.cmd --prefix product/web run typecheck
node --experimental-transform-types product/scripts/check-demo-flow-step2-sdk.mjs
node product/scripts/check-unit-vouchers.mjs
```

The last command uses real issuer/gateway containers and headless Chrome for both Redis and SQLite modes. It writes a new local, sanitized report/screenshots under `product/evidence/unit-vouchers-*/`. Historical batch-era receipts are unchanged and are not new evidence for this behavior. Offline bundles, video, slides and main merge remain deferred.

## Recorded validation

- [Selective wallet acceptance](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/unit-voucher-wallet-receipt.json): both Redis and SQLite; tested source `0c4d751`.
- [Restart and recovery compatibility](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/unit-voucher-recovery-receipt.json): both Redis and SQLite; tested source `8b1550c`. Run with `node product/scripts/check-unit-vouchers.mjs --recovery-only`.
- SDK regression suite: 33 checks including partial admission/issuance response loss and unchanged exact pending envelopes.

One earlier recovery diagnostic failed with `stop incomplete` during cleanup, obscuring its preceding error. That failed local report is preserved; its underlying cause was not established. The subsequent run with improved original-error diagnostics passed both modes. These are scoped current observations, not new throughput benchmarks or human approval.

## Current operational horizon and retired wallet display

New rolling demo contexts use a 24-hour horizon (86400000 ms), independent of the 60-second quota window, 45-second voucher deadline and 10-minute token validity. The context countdown is omitted from the presenter screen but remains enforced and documented. Policy limits revision TF-POLICY-LIMITS-2 adds a separate max_generation_ms limit for rolling contexts; fixed-window, quota and credential lifetime caps retain their previous one-hour upper limit. Token wire format and cryptographic inputs are unchanged. Matching Rust/TS validation and boundary tests cover the longer rolling duration.

After recovery, usable wallet tokens reset to zero and a grey Retired count shows previously unspent tokens invalidated by recovery. This is bounded history (the last four retained generation probes), not usable allowance. The retired-credential test leaves that count visible and never restores old tokens or refunds quota. A representative old token is retained privately for refusal checks; the displayed count is metadata for the old wallet, not a promise that every archived token is retained. Historical receipts remain scoped to their original lifetimes and source.

Current policy/recovery evidence: [24-hour context and retired-wallet acceptance](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/context-24h-retired-wallet-receipt.json) (adjacent SHA256), tested source `ee2ba0c`, both Redis and SQLite. `node product/scripts/check-control-submission.mjs` is a separate real-browser deferred-POST/SSE fixture verifying local submission gating; it is not container/protocol evidence. Two earlier unsuccessful diagnostics remain under local evidence and were not promoted to PASS.
