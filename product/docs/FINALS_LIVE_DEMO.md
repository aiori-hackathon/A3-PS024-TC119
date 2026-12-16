# Finals holder demo: startup and sequence

From a prepared repository checkout:

```powershell
node product/scripts/serve-five-clients.mjs
```

Open the private printed loopback link. Click **Start lab services** and wait for **RUNNING**. Default is issuer Redis (15 roles); `--issuer-storage sqlite` selects 14 roles. A fresh machine needs the [build preparation](../README.md#first-setup).

## Main sequence

1. Show five real SDK clients, one shared proxy, separate issuer/resource and two gateways sharing replay state.
2. Select A, **Get vouchers**: five available vouchers and zero tokens.
3. Set **Tokens wanted = 1**, **Get tokens**: four vouchers and one token.
4. **Access resource** once: show the brief and one spend/origin increment.
5. Exchange A's remaining vouchers before their deadline, then demonstrate same-period allowance refusal. B can obtain its independent allowance and access.
6. **Run holder protection**: D's wrong-key copy attempt is refused; E redeems the same token. Check independent evidence.
7. Select a fresh client and **Race same token (GW A & B)**: one winner, one already-spent refusal; one spend/arrival/resource.

Quota period is 60 seconds; voucher exchange deadline is 45 seconds; token validity is up to ten minutes. If quota rolls over during narration, a new allowance is expected. Voucher expiry does not reset quota; valid older tokens can overlap a later period.

## Recovery, if time permits

Retain unused tokens and at least one unexchanged voucher. **Kill & restart issuer** preserves its separate store. **Lose replay Redis** closes old authorization after history loss. **Recover generation** stages and synchronizes a successor while preserving intact issuer accounting. **Test retired credentials** checks retained old material remains refused. Missing material is not a PASS.

Use [recovery controls](DEMO_CONTROLS.md), [voucher rules](INDIVIDUAL_VOUCHERS.md), [privacy model](PRIVACY_THREAT_MODEL.md) and [recorded evidence](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEMO_FLOW_EVIDENCE_INDEX.md) for details.

## Stop

Click **Stop services**, wait for closure, then Ctrl+C the controller. Do not delete a live controller lock. Keep the laptop awake, Docker running and the controller process open during the slot.

## Preserved regional problem demonstration

The earlier IP-only demonstration is on the development branch and in the already prepared historical dual-demo kit. It can still be used locally to show the problem; it is not part of this final-only source tree or new package builder. The existing accepted kit retains its old launcher and manifest. Do not overwrite it or substitute new files into it.

For new final-only offline packages, follow [offline delivery](FINAL_DELIVERY.md). Timed human rehearsal and physical network-disconnected checks remain distinct from automated receipt verification.
