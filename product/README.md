# TokenForge final implementation

The final holder-bound Privacy Pass system contains Rust services, a TypeScript client SDK and a private Node presentation controller. The original regional system is preserved on the development branch; it is not needed to build this workspace.

## Layout

| Folder | Purpose |
|---|---|
| `rust/` | Protocol, issuer, gateways, admission/resource, coordinator and operator |
| `web/` | Client SDK, protocol validation and example browser app |
| `control/` | Five-client operator screen with SSE updates |
| `contracts/`, `fixtures/` | Shared message rules and public test inputs |
| `deploy/` | Pinned container builds, TLS routing and deployment configuration |
| `scripts/` | Build, control, packaging, tests and evidence verification |
| `docs/` | Operating guides, technical references and recorded evidence |
| `presentation/` | Preserved finals slides and media |

## First setup

Requires Node 24, Docker's Linux engine and access to pinned dependencies/images during initial setup. Windows commands below use Docker Desktop's `desktop-linux` context; on Linux omit that context option. Run from the repository root.

```powershell
npm.cmd ci --prefix product/web --ignore-scripts
docker --context desktop-linux build --tag tokenforge-product-toolchain:rust-1.89.0 --file product/deploy/Dockerfile.toolchain product/deploy
node product/scripts/prepare-interop.mjs
docker --context desktop-linux pull node:24.22.1-bookworm-slim
docker --context desktop-linux pull redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
node product/scripts/build-release.mjs
node product/scripts/build-demo-flow.mjs
```

The first preparation downloads dependencies and images. The release/demo builds then use the locked prepared Cargo cache. Build scripts require a clean committed source tree unless an explicit development override is supported. Existing recorded kits retain their own source/manifest identities.

## Run

```powershell
node product/scripts/serve-five-clients.mjs
```

Open the private printed loopback link. **Start lab services** creates the default 15-role deployment, including issuer Redis. **Stop services** closes it. For SQLite, launch with `--issuer-storage sqlite` (14 roles).

Get vouchers, choose how many tokens to issue, then access the resource. Defaults: five vouchers per principal per 60-second quota period, 45-second voucher deadline and up-to-ten-minute token validity. Voucher expiry does not refill quota. The [live guide](docs/FINALS_LIVE_DEMO.md) explains the holder, replay and recovery demonstrations.

## Checks

```powershell
npm.cmd --prefix product/web run typecheck
npm.cmd --prefix product/web run test:contracts
node product/scripts/check-five-control.mjs
node product/scripts/check-five-compose.mjs
node product/scripts/check-final-delivery.mjs
```

With the prepared Docker toolchain/cache, `node product/scripts/check-workspace.mjs` runs formatting, Clippy, workspace builds/tests and component startup checks. Integration/fault/benchmark scripts in `scripts/` state their own prerequisites; they can create isolated Docker resources and take longer. [Documentation index](docs/README.md) links their evidence and limitations.

## Offline packaging

`node product/scripts/build-final-delivery.mjs` creates a new immutable **finals-only** package after source/build preparation. Use its printed directory, verify/import it, then run its bundled `serve-five-clients.mjs`. See [FINAL_DELIVERY.md](docs/FINAL_DELIVERY.md).

The verifier also reads historical dual-demo packages. Existing venue kits are preserved; they have not been rebuilt or relabeled by the repository cleanup.

## Scope

One active issuer, two gateway containers and one Docker host. Redis and SQLite issuer backends have different history-loss guarantees. Failed or uncertain origin delivery does not automatically refund a spent token. Consult the [privacy model](docs/PRIVACY_THREAT_MODEL.md) and [storage decision](docs/ISSUER_STORAGE_FINAL_DECISION.md) before integration.
