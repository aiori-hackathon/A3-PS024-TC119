# Current finals delivery

The current `tokenforge-final-*` offline kit combines the IP-only baseline and the approved five-client holder demo. It defaults to separate issuer Redis (15 containers), with explicit SQLite support (14). It does not replace or mutate old `tokenforge-five-*` releases.

## Build on the prepared laptop

Commit the source freeze first. With cached images, prepared isolated release binaries and Node build dependencies:

```powershell
node product/scripts/build-demo-flow.mjs
node product/scripts/build-final-delivery.mjs
```

The builder creates a unique directory under `product/.runtime/releases/`, writes its location to `product/.runtime/final-delivery-latest.json`, and exports the current runtime plus baseline images. It uses the local Docker base by image ID, packages current release binaries and the actor/host bundles, and records SHA-256 identities. Existing releases are left untouched. Private runtime state, secrets, compiler caches, dependencies and `.git` are excluded. The historical fallback MP4 is deliberately excluded because it predates the current flow.

## Copy, verify and start

Copy the entire generated directory to the presentation laptop. Node 24, Docker Desktop Linux engine and a browser must already be installed. No Rust toolchain, npm install, registry download or cloud service is needed at startup.

```powershell
node product/scripts/verify-final-delivery.mjs .
node product/scripts/import-final-delivery.mjs .
node start-ip-baseline.mjs
```

In another terminal in the same kit:

```powershell
node product/scripts/serve-five-clients.mjs
```

Open `http://127.0.0.1:4174/` for IP, and the private 8787 link printed by finals. Use the [current presenter guide](FINALS_LIVE_DEMO.md). Keep controller fragments and generated runtime directories private. First baseline launch generates fresh seven-day TLS credentials locally; no such credentials are delivered in the archive.

The manifest checks consistency with a trusted original copy; checksums are not publisher signatures. Verify the full archive before import. Startup also checks the packaged files, and actual runtime image IDs are checked before use. Retain the original manifest checksum separately when transferring a trusted release.

## Scope

The frozen kit at source `38026b49d5b8` passed the [delivery acceptance](FINAL_DELIVERY_ACCEPTANCE.md), including the real IP baseline, fifteen-role Redis flow, fourteen-role SQLite alternative and actual terminal launcher. The clean prepared-laptop copy is `D:\aior3\deliverables\TokenForge-Finals-38026b49d5b8`. Copy that clean distribution rather than a test directory containing generated runtime state.

Automated copied-kit acceptance and the exact source/image identity belong in the delivery receipt produced during closeout. Old topology and benchmark receipts retain their original source. This is a trusted single-host deployment, not transparent Redis failover or multi-issuer HA. An automated no-pull launch is not a physical cable/Wi-Fi-disconnected certification.

Still manual: official slot confirmation, two timed human rehearsals and one physical disconnected-network check. A refreshed fallback recording remains deferred by the user.
