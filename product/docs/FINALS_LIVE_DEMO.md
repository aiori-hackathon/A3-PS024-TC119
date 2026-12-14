# TokenForge finals: live demo and startup

Show the **IP-only regional screen** for the problem, then the **finals holder-bound screen** for the solution. They have separate policies and state. Prewarm both before the slot. No ARC demonstration is needed. The older fallback video has not been rerecorded.

## Start from the checkout

Prerequisites: Node 24, Docker Desktop Linux engine, cached images and installed project dependencies. PowerShell terminal 1:

```powershell
cd D:\aior3\A3-PS024-TC119
node src/services/lab/src/controller/cli.ts regional --port 4174
```

If `.runtime/secrets` does not exist, run `node infra/scripts/provision-secrets.ts` once first. Do not overwrite a live secret directory. Open `http://127.0.0.1:4174/`. This checkout command prepares/builds its images, so start it before the slot.

Terminal 2:

```powershell
cd D:\aior3\A3-PS024-TC119
node product/scripts/serve-five-clients.mjs
```

Open the private `8787/#…` link printed by the controller; keep its fragment private. Click **Start lab services**, wait for **RUNNING**. Default: Redis issuer store, 15 roles. SQLite alternative: add `--issuer-storage sqlite` (14 roles). If prepared binaries are missing/outdated, run `node product/scripts/build-demo-flow.mjs` before the slot.

## Start from the final offline kit

Use the new `tokenforge-final-*` kit, not an older SQLite-only `tokenforge-five-*` kit. Copy the whole directory, including `images.tar`. From that directory:

```powershell
node product/scripts/verify-final-delivery.mjs .
node product/scripts/import-final-delivery.mjs .
node start-ip-baseline.mjs
```

In a second terminal in the same kit directory:

```powershell
node product/scripts/serve-five-clients.mjs
```

Node 24, Docker Desktop Linux engine and a browser must already be installed. Startup uses prebuilt local images and bundled code: no compiler, npm install, registry pull or cloud API. Import images before the presentation. Baseline TLS secrets are generated locally on first launch; their certificates last seven days. Generated runtime state is private and excluded from delivery.

## Core live sequence

This is a rehearsal target of about 3 minutes, not a confirmed official slot. Perform voucher exchange within 45 seconds.

| Step | Action | Observation / narration |
|---|---|---|
| IP problem | Shared IP limit 5 → Start demo. Select A, send 5 requests. Select B, send 1. | A delivers 5; B refused with no extra origin arrival. “A and B share one exit. A uses the limit, so B loses access.” |
| Finals topology | Switch to the prewarmed finals tab. | Five real SDK clients, one shared proxy, separate issuer/resource and gateways. “Both gateways share the spend decision.” |
| Vouchers | A → **1. Get vouchers**. | Five available vouchers, zero tokens. “This grants admission permission, not resource tokens.” |
| Selective issuance | Set **Tokens wanted = 1** → **2. Get tokens**. | Four available vouchers, one token. “One voucher authorizes one token with a fresh holder key.” |
| Delivery | **3. Access resource**, count 1. | Token balance decrements; research brief appears; origin/spend counters each increase once. |
| Quota isolation | A exchanges remaining four vouchers before expiry; tries Get vouchers again in the same quota period. B gets vouchers, one token and access. | A cannot refill; B remains independent. Existing A tokens are not destroyed by the refusal. |
| Holder protection | **Run holder protection**. | D wrong-key attempt refused with zero spend/arrival; E owns and redeems the same token. |
| Same-token race | Select a fresh client, usually C → **Race same token (GW A & B)**. | One delivered, one ALREADY_SPENT; one spend, one origin arrival, one handled resource. |

**Watch the clocks:** IP baseline has a separate five-minute window. Finals quota period is 60 seconds, voucher expiry 45 seconds, token validity up to ten minutes. If the quota rolled over while narrating, a new allowance is expected. Repeat the short quota sequence in the next period rather than claiming a refusal that did not happen. Voucher expiry does not reset quota; valid older tokens may overlap a later quota period.

## Extended recovery sequence

1. Expand **Process crash & recovery**. Retain unused A tokens and another client's unexchanged vouchers so the tests have actual old material.
2. **Kill & restart issuer** replaces only the issuer process and retains its separate store. Show successful reattachment. Valid tokens can still redeem during the issuance outage. This does not simulate losing issuer Redis.
3. **Lose replay Redis** destroys redemption-history continuity and closes the old generation. A fresh nonce cannot restore it.
4. **Recover generation** explicitly stages, activates and synchronizes a successor. Quota accounting and schedule remain. Usable wallet balance becomes zero; grey **Retired** counts show invalidated history.
5. Select a client with actual old credentials → **Test retired credentials**. Show real refusal codes and zero new spend/origin effects. An old voucher can return `410 GENERATION_RETIRED`. Missing material means NOT_TESTED/INCONCLUSIVE, not PASS. Testing does not decrement the retired-history count.

Say: “After losing spend history, we retire the old context. Previously spent tokens cannot become usable after Redis restarts. We preserve issuance accounting.”

## Timeline and evidence

- One bounded live timeline combines actual client/controller progress and native service events. Filters change the view, not the test.
- `op-006` is a local controller operation reference, not a token, nonce or identity.
- Race requests have different **redemption nonces** and signatures, but identical token bytes. The issuance challenge/token nonce is a different concept.
- Millisecond timing is hidden on the screen; recorded benchmarks retain their original source and deployment scope.
- **Show details** expands acquisition progress. Compact view avoids duplicate wallet-finalization summaries.
- Transport uncertainty or missing independent observations are not confirmed delivery/refusal.

Use [evidence index](DEMO_FLOW_EVIDENCE_INDEX.md), [voucher policy](INDIVIDUAL_VOUCHERS.md), [recovery controls](DEMO_CONTROLS.md), [privacy model](PRIVACY_THREAT_MODEL.md) and [speaking script](../presentation/finals/speech.md) for questions.

## Stop and remaining manual preparation

Click **Stop demo** on IP and **Stop services** on finals; wait for closure, then Ctrl+C both terminals. Never delete a live controller lock. Inspect its PID before removing a stale lock left by a crashed controller.

Official-slot confirmation, timed human rehearsals and a physical network-disconnected check remain manual. A refreshed video is deferred until requested. Do not claim these checks were completed by automated packaging.
