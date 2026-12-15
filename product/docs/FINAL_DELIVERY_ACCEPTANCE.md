# Finals delivery acceptance — 15 December 2026

**Automated result: PASS.** The standalone dual-demo kit was built and imported, exercised from its packaged files, and copied into a clean distribution containing only manifest-listed assets and the two manifest files. Generated test credentials and runtime state were not copied.

## Identity and evidence

- Frozen kit source: `38026b49d5b8885612a51e7c2a1db74bd262f8a4`.
- Manifest SHA-256: `ae0b54f4551a6f01f0872b975df57c7ab0da39d82239fc059f0fd3018fc8b967`.
- Contents: 149 manifest-listed files; 151 files including manifest/checksum. Prebuilt finals role images plus IP-baseline images, presentation and guides. No compiler or installed Node dependencies are needed in the kit.
- [Acceptance receipt](final-delivery-acceptance-receipt.json) and [checksum](final-delivery-acceptance-receipt.sha256) bind the recorded source/manifest, behavior, CLI check and presentation hashes.
- Prepared-laptop distribution: `D:\aior3\deliverables\TokenForge-Finals-38026b49d5b8`. This local directory is not committed to Git. The image archive and generated runtime state must remain outside Git.

Later closeout documentation/test-runner commits do not change the frozen kit's source or relabel its evidence. The kit's original guide and runtime are bound by its manifest. [Current startup and clicks](FINALS_LIVE_DEMO.md) remain compatible.

## What actually ran

| Check | Observed result |
|---|---|
| Archive/import | Full file/archive hashes passed; all imported image identities matched. |
| Packaged IP baseline | A delivered five; B refused once; origin stayed at five; common proxy source confirmed. |
| Redis-primary finals | Fifteen runtime roles; independent voucher and token balances; selective issuance; quota refusal for A while B delivered. |
| Holder protection | D's unrelated-key attempt refused without spending; E redeemed the same token. |
| Concurrent same-token race | Exactly one spend, one origin arrival and one served resource across gateways A/B. |
| Issuer restart | Reattachment succeeded with separate issuer storage retained. |
| Replay-history loss/recovery | Successor synchronized; old voucher returned HTTP 410; two old A tokens became retired, not usable. Retired checks did not erase that count. |
| SQLite alternative | Fourteen roles; one voucher exchanged for one token; one resource delivered. |
| Actual finals CLI | Printed a usable private loopback link; authenticated state was IDLE with Redis selected by default; no services started for this smoke check. |
| Cleanup | Both live alternatives removed their owned runtime resources; IP run stopped; CLI test's confirmed-dead owner lock removed. |
| Clean distribution | Full verifier passed after copying only manifest assets; generated `.runtime` directories absent. |

The Windows CLI smoke test terminated an idle child process after inspection; it does not claim to reproduce a human Ctrl+C sequence. The live service tests used their explicit stop/close paths.

## Reproduce

From the prepared repository, with Node build/test dependencies and Docker available:

```powershell
node product/scripts/check-final-delivery.mjs
node product/scripts/import-final-delivery.mjs <kit-directory>
node product/scripts/check-final-delivery-live.mjs <kit-directory>
node product/scripts/check-final-delivery-cli.mjs <kit-directory>
```

The verifier has 13 positive/negative regression checks, including omission of the baseline Redis configuration. Live acceptance writes its own new local receipt under ignored `.runtime`; it does not modify historical evidence. Tests generate private local state: do not distribute a tested directory by copying it wholesale. Copy only the assets enumerated by its trusted manifest, plus the manifest and checksum, then verify the clean copy.

## Failures preserved and corrected

An initial image build used a bare image ID in `FROM`; BuildKit interpreted it as a registry name. The builder now uses a unique local tag created from the inspected image ID and verifies that identity after building.

The first packaged baseline failed at `setup-failed:redis-prepare`. Its Redis configuration bind source was missing from the package, so Docker created a directory at that path. The package now includes and requires the real configuration file. A fresh immutable kit passed the complete acceptance above. The failed kit and diagnostic receipt remain local; neither is presented as PASS. Existing service protocols and the approved finals UI were unchanged by these packaging corrections.

## Manual items and limits

Still manual: confirm the official slot, complete timed human rehearsals and run a physical network-disconnected laptop check. Automated use of cached images and no-pull settings is not physical disconnection certification. The refreshed fallback video remains deferred; the older video is historical and excluded from this kit. This is a trusted single-host system, not multi-issuer HA or transparent Redis failover.
