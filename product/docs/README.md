# Final system documentation

## Start and demonstrate

- [Live demo: startup, clicks and shutdown](FINALS_LIVE_DEMO.md)
- [Voucher and token rules](INDIVIDUAL_VOUCHERS.md)
- [Recovery and timeline controls](DEMO_CONTROLS.md)
- [Offline packaging](FINAL_DELIVERY.md)

## Understand and integrate

- [Five-client architecture](FIVE_CLIENT_TOPOLOGY.md)
- [Two gateways and shared replay state](TWO_GATEWAY_RUNTIME.md)
- [Application integration](INTEGRATION.md)
- [Privacy and threat model](PRIVACY_THREAT_MODEL.md)
- [Trust boundaries in the separate topology](TOPOLOGY_PRIVACY.md)
- [Supported scope and limitations](SUPPORTED_SCOPE.md)
- [Issuer storage decision and tradeoffs](ISSUER_STORAGE_FINAL_DECISION.md)

## Evidence

- [Combined regional and finals test report (PDF)](TokenForge-Combined-Test-Report.pdf)

The PDF summarizes recorded tests and benchmarks; each result retains its original source and scope. It does not replace live observations or certify untested deployments.

Detailed reports and intermediate receipts remain available in the [preserved development snapshot](https://github.com/aiori-hackathon/A3-PS024-TC119/tree/da7363ae8608be754929460ed0bb691f434d32f8/product/docs) and in existing local copies. Two Step 3 receipt/checksum files remain here because existing CI verifier tests read them. The dashboard's runtime evidence remains under `product/evidence/`.
