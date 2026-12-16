# Demo-Flow Evidence Index

All receipts below are checksum-verified (`<receipt>.sha256`), contain zero secrets, and remain immutable for their recorded source commits.

| Step | Scope | Receipt | Schema | SHA-256 | Verifier |
| --- | --- | --- | --- | --- | --- |
| Step 2 (follow-up) | Quota accounting, committed response-loss retry, expired `410` | [step2-demo-flow-followup-receipt.json](step2-demo-flow-followup-receipt.json) | `tf-demo-flow-step2-2` | `644e6b48b2b70658cfe7efada2c7e5e8a5f31d58700f2812bba1b45c55418b45` | `node product/scripts/verify-demo-flow-step2.mjs product/docs/step2-demo-flow-followup-receipt.json` |
| Step 3 (follow-up) | Holder protection + A/B same-token race (`R` & `S`) + proxy tests | [step3-demo-flow-followup-receipt.json](step3-demo-flow-followup-receipt.json) | `tf-demo-flow-step3-2` | `8eb92538db25479769c4e57cc280a9349a903a6ddaa4b7252a6c651750bace68` | `node product/scripts/verify-demo-flow-step3.mjs product/docs/step3-demo-flow-followup-receipt.json` |
| Step 4 (follow-up) | Reconciled recovery, `410 GENERATION_RETIRED`, outage/identity evidence | [step4-demo-flow-followup-receipt.json](step4-demo-flow-followup-receipt.json) | `tf-demo-flow-step4-2` | `726f24c254ade9e44a1ec74f57317a9fa10bac0c2c3c95a98aa3b01c72e02785` | `node product/scripts/verify-demo-flow-step4.mjs product/docs/step4-demo-flow-followup-receipt.json --require-pass` |
| Step 5 (live R/S) | Timeline UI, 200-row ring/drops, filters, autoscroll (`R` & `S`) | [step5-demo-flow-receipt.json](step5-demo-flow-receipt.json) | `tf-demo-flow-step5-1` | `e1d533660fd075fface0d7c3ef32c363acb7f4cf983c14fd21e3197ee9426951` | `node product/scripts/verify-demo-flow-step5.mjs product/docs/step5-demo-flow-receipt.json --require-pass` |
| Step 5 (follow-up) | Real `EventSource` disconnect/reconnect, `FAILED` vs `REFUSED`, monotonic timer | [step5-demo-flow-followup-receipt.json](step5-demo-flow-followup-receipt.json) | `tf-demo-flow-step5-2` | `2d9e6c46b0c9617d2c15cfb9c1d9e30b0dd483dddd497082e07939246f431afa` | `node product/scripts/verify-demo-flow-step5.mjs product/docs/step5-demo-flow-followup-receipt.json --require-pass` |
| Step 6 (final) | Combined CLI startup/restart + full connected `R` (`15`) & `S` (`14`) UI suite | [step6-demo-flow-receipt.json](step6-demo-flow-receipt.json) | `tf-demo-flow-step6-1` | `3d85cd7d08731bd1266ae54880a80d27441b2d244acfa4ce861c342ec306eb9f` | `node product/scripts/verify-demo-flow-step6.mjs product/docs/step6-demo-flow-receipt.json --require-pass` |

## Pending Manual & Deferred Items

- Human visual approval (`human_visual_approval: false`) and timed presenter rehearsal using [DEMO_FLOW_FINAL_DEMO.md](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/DEMO_FLOW_FINAL_DEMO.md).
- Final offline release bundle, fallback demo video, slide alignment, and `main` merge (explicitly deferred by user).
