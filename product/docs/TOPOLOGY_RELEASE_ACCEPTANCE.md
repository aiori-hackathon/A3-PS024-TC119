# Separate-topology finals delivery: automated acceptance

Date: 13 December 2026. Runtime source freeze:
`bea9702b485c9732f24a7379281afa5e13620fbc`.

The replacement is a fourteen-container, five-client holder demo: five SDK actors,
one CONNECT proxy, TLS ingress, separate admission, issuer, gateways A/B,
protected resource, replay Redis and private coordinator. Five frozen images
reuse role commands. The issuer retains SQLite WAL/FULL and exact-response
recovery; ARC/IP reference implementations and historical bundles are unchanged.
This is prepared-laptop technical acceptance, not production HA or a completed
physical network-disconnection certification.

## Accepted automated evidence

| Check | Observed result | Scope |
| --- | --- | --- |
| Fixed-member lifecycle | 9 cases / 112 assertions PASS | Component/UDS fixtures from the runtime freeze, including separate issuer continuation, shared spend, ownership, drain, authority loss and rotation |
| Copied-kit UI journey | 46 checks PASS | Actual imported release images, copied controller in its own process, five real actors, selected-client actions, warm identity, refresh, idle and Stop |
| Native Chrome boundary | 11 checks PASS | Additional browser probe through the same proxy; verified TLS, auth cookie/logout and CORS; no token allocation; disposable profile trust removed |
| Metadata inventory | 77 checks PASS | Fourteen owned containers, restricted mounts, eight disabled RPC logs, six bounded service logs, seven named canary inputs; finite scope |
| Test-worker cancellation | 12 checks PASS | Parent IPC loss during preparation and active execution; no continued supervision, owned resources removed |
| Controller/HTTP regressions | 44 checks PASS | Action serialization, expiry, unknown evidence, failed-start cleanup, local authorization and bounded inputs |
| Legacy actor/RPC checks | 63 checks PASS | Compatibility after extracting the reusable actor channel |
| Kit-integrity fixtures | 11 checks PASS | Changed files, bad checksums/configuration, unsafe paths and other invalid manifests refused |

The final copied-kit run is `five-control-1797147001647`: actual final wallets
A-E were 0, 3, 4, 4, 4. Origin arrivals, resource handling and Redis spends were
10/10/10; ingress-observed deliveries used gateway A twice and B eight times.
The service stayed active through the recorded idle interval. Native trust was
removed, the actual fence completed, and owned containers/networks/volume were
removed. The receipt records its separate test-helper revision and source hash.

[Public evidence summary](../presentation/finals/topology-evidence.json) records
source/image identities, counts, observations and the verification-file hashes.
The offline kit's `verification/` directory contains sixteen original JSON
receipts, including failed/inconclusive comparisons. The public summary is not
a signed audit or cryptographic proof of execution; the code and prepared-kit
commands make these finite checks inspectable and repeatable.

## Investigated failures, not discarded results

The first fixed four-mode comparison hosted browser automation and the controller
in one Node process. Baseline and combined modes passed, but prepared-native and
recording-only modes fenced. A recording-only event-loop stall exceeded 1.7s;
the authority correctly closed. The exact first Rust closure cause was not
exported, so it is not assigned to a particular peer or deadline.

A focused read-only review recommended matching real deployment: the copied
controller runs in its own Node process, while browser/profile/recording work
runs in the driver. A preparation cancellation latch and parent-disconnect fence
were tested. The runtime images, Rust leases and original-expiry rules did not
change. Browser preparation happens before activation and trust removal after
fencing. Test timing reports distinguish worker and driver processes.

The isolated fixed matrix passed the normal, native and recording-only modes.
The combined mode completed all 46 functional checks, but its continuous-capture
output was INCONCLUSIVE. A targeted follow-up also retained the media failure.
We replaced continuous capture with serialized, real UI checkpoints. The final
affected-mode follow-up passed all 46 checks and produced the accepted video.
Earlier reports retain their original states; no fixed matrix is rewritten as
four unconditional PASS results. These observations support the prepared-laptop
workflow, not a statistical availability or latency guarantee.

## Offline kit and media

Prepared-laptop kit directory:
`product/.runtime/releases/tokenforge-five-bea9702b485c-c660ae`.
The image archive is 215,350,784 bytes (about 205 MiB). It includes no private
volumes, generated keys, codes, wallets, ledger or compiler. Runtime startup uses
prebuilt binaries and SDK code, with Node 24, Docker/Linux and a browser already
installed. The separate lab image contains the test-only separated provisioner;
normal images retain trusted local administration tools, not a public management
route. No new dependency or image download was needed for this work.

Runtime manifest SHA-256:
`1580ae7d8fb0ec4e7c35e9dc051b245bcc8fb1cdc8cb865455a95e7d6993080f`.

From the kit directory:

```powershell
node product/scripts/verify-five-release.mjs .
node product/scripts/import-five-release.mjs .
node product/scripts/verify-five-delivery.mjs .
node product/scripts/serve-five-clients.mjs
```

The runtime manifest binds the copied code/assets and image archive. The separate
presentation manifest binds the PPTX, PDF, architecture image, speech, MP4 and
public evidence JSON to that runtime manifest. That verified JSON contains the
hashes for the original `verification/` files. To check those additional files:

```powershell
$evidence = Get-Content presentation/topology-evidence.json -Raw | ConvertFrom-Json
foreach ($entry in $evidence.verification_files) {
  $actual = (Get-FileHash -LiteralPath $entry.file -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $entry.sha256) { throw "Verification receipt mismatch" }
}
```

Hashes establish consistency with a trusted original, not authenticity from an
unknown sender. The runtime source identity stays at its clean freeze; later
helper/media/documentation commits do not silently change the imported images.

Presentation assets are under `product/presentation/finals/` in the checkout and
`presentation/` in the kit. The MP4 is a 57-second **edited automated checkpoint
walkthrough** of a real run, with labelled edits and three-second holds. It is
not continuous footage, a human rehearsal or a latency measurement. It was
decoded successfully after generation. Use the separate simple speech for live
narration. Historical compact recordings are preserved in Git/backup storage.

The ten-slide PPTX passed installed package/layout/font-grid/import checks with
zero findings and was opened/exported by native PowerPoint. The ten-page PDF
was rendered and visually reviewed. Author metadata names Krish Sonpal. An
additional generic Office XML wrapper could not run because its optional
`defusedxml` package is absent; no package was downloaded to replace the existing
successful validation/PowerPoint checks.

## Remaining human gates and next coding part

Use [the current runbook](FINALS_TOPOLOGY_RUNBOOK.md). Krish must confirm the
slot, perform two timed human rehearsals and run the laptop physically disconnected
from external networking. Those remain **pending**; automation cannot certify
them. Browser external-destination refusal is a different observation.

T06 implementation, media and automated delivery acceptance are complete within
this scope. T07 remains the bounded measurement and explicit decision about the
marginal cost of issuer recovery persistence. SQLite durability was not changed
for an assumed performance benefit.
