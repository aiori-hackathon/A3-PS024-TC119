# Reading the demo and recovery controls

## Issuance and race logs

One voucher authorizes one token. Preparing a fresh holder key is still necessary for each issued token; that step did not belong only to the former batch model. The issuer label now says **Voucher bound to one token request**.

**Token added to wallet** is an internal SDK milestone. **Requested tokens issued** is completion of the operator action. The normal timeline collapses the internal wallet milestone when the corresponding action summary exists. Show voucher / wallet details restores it. Lazy issuance without a separate issuance-action summary retains its wallet milestone. Millisecond action durations are no longer displayed. Clock timestamps and gateway service timestamps remain; those are not benchmark measurements. Recorded benchmark results remain separate evidence.

The double-spend test uses one token and its one holder key. It obtains a distinct valid nonce from each gateway and signs each corresponding request with the SAME matching holder key. It then submits those requests concurrently. The token bytes are identical; the nonce and signature differ. Shared replay arbitration is keyed by the token, not by its nonce, so exactly one spend succeeds. A second request rejected for a bad signature would not demonstrate double-spend protection. Logs now name Gateway A/B for nonce and proof steps and distinguish preparation from actual concurrent dispatch.

## Holder protection: Client D and Client E

Client E is the owner. The trusted laboratory controller transfers only a controlled copy of its token/public context through private in-memory actor RPC to Client D. E's private holder key is never transferred. D obtains a nonce and submits the real negative request through its own container/proxy connection, signing with an unrelated key. The gateways must refuse it without claiming the token. Only after an explicit confirmed refusal and zero independent effects does E redeem the exact same surviving token with its real holder key.

This simulated token-copy transfer is an explicit exception to normal wallet isolation for the supervised test. It is not an implemented theft technique or a public HTTP endpoint. The copy never enters event history, browser state, diagnostic reports, disk or Docker client logs (client logging remains disabled). The operator already controls the synthetic clients and must be trusted. No client network boundary is opened between D and E. On an uncertain or unexpectedly accepted negative request, the owner's reserved token is discarded conservatively and no owner retry is authorized. D's ordinary wallet and quota are not used by the negative proof.

## Process crash & recovery

| Control | Actual operation | Expected result |
| --- | --- | --- |
| Kill & restart issuer | Stops and replaces only the issuer process, keeping its store and the gateway infrastructure intact. | Clean reattachment preserves accounting. A confirmed terminal store fault refuses reattachment; uncertainty is not reported as a proven terminal fault. |
| Lose replay Redis | Replaces the gateways' shared replay store with empty history. It does not delete the issuer store. | Old generation closes. Remembered token spends cannot safely be assumed, so ordinary access stays closed pending explicit recovery. |
| Recover generation | Retires the old authority under offline locks, activates a fresh authorization context and synchronizes all five clients, using the intact issuer ledger. | Same service/quota schedule and preserved allocations; old tokens do not return to usable wallets. A partial recovery resumes its candidate rather than refunding quota. |
| Test retired credentials | Tests retained old material from the selected client. | Confirmed protocol refusals and zero independent effects. Missing material is NOT_TESTED, network failure is INCONCLUSIVE. The unspent-token check is labelled as its nonce-stage test. |

**RECOVERED / ACTIVE / issuer available / SYNCHRONIZED** describes the healthy successor. A previous replay-store-loss entry describes the old incident, not a fault in the new active Redis. **Generations 3** means three authorization generations have existed in this laboratory run, not three gateways or three simultaneous active contexts. An old-voucher HTTP **410 GENERATION_RETIRED** means the issuer recognized a retired authorization context. **Deltas 0/0/0** means no additional replay spend, origin arrival or resource delivery was observed during that check.

Use recovery only with the issuer store intact. Issuer history loss is not repaired by creating a fresh quota budget. The generation horizon and voucher/token deadlines remain enforced. The combined restart button returns after restart; separate during-outage continuity is demonstrated by the recorded controlled tests, rather than pretending a manual access click occurred inside that combined action.

## Current validation

[Separate-client holder and race acceptance](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/separate-client-holder-receipt.json), with adjacent SHA256, records real Redis and SQLite UI/container checks at source `b320549`. SDK fixtures independently compare identical token bytes in the two race requests and verify their signatures. The live checks confirm Client D actor proof refusal, owner E success, no copy in controller snapshots, no displayed millisecond durations and no old batch wording. These checks do not constitute a universal leak audit or human approval.
