# Final-only offline delivery

New packages contain the final holder solution, five isolated clients, shared proxy, two gateways, issuer, separate resource, stores and coordinator. The package manifest is `tf-final-delivery-2`. The existing `tf-final-delivery-1` dual-demo format remains readable by the verifier/importer.

## Build

From a clean committed checkout after the [first setup](../README.md#first-setup):

```powershell
node product/scripts/build-demo-flow.mjs
node product/scripts/build-final-delivery.mjs
```

The builder creates a fresh directory under ignored `product/.runtime/releases/`, freezes image/file identities and writes its manifest. It does not rewrite old kits. Archive export can take several minutes.

## Use the copied directory

Copy the whole package, including `images.tar`, to a prepared laptop with Node 24, Docker's Linux engine and a browser.

```powershell
node product/scripts/verify-final-delivery.mjs .
node product/scripts/import-final-delivery.mjs .
node product/scripts/serve-five-clients.mjs
```

Open the private controller link. Start/operate/stop through the UI. Use `--issuer-storage sqlite` for the explicit alternative. The package uses prebuilt local images and bundled client code; it does not need a compiler, npm install or a cloud API at startup. Initial laptop preparation and image import are separate steps.

## Verify

`node product/scripts/check-final-delivery.mjs` checks both manifest formats and their refusal rules. `check-final-delivery-cli.mjs <directory>` checks the idle launcher; `check-final-delivery-live.mjs <directory>` runs the actual browser/controller acceptance for the declared package format. Those checks create private local state and require their stated browser/Docker dependencies.

The older [acceptance record](https://github.com/aiori-hackathon/A3-PS024-TC119/blob/da7363ae8608be754929460ed0bb691f434d32f8/product/docs/FINAL_DELIVERY_ACCEPTANCE.md) describes the original frozen dual-demo kit, not a newly built final-only kit. This repository cleanup did not rerun or relabel its live acceptance. A new package needs its own acceptance before use.

Distribute only manifest-listed assets and the manifest/checksum, excluding generated `.runtime` material. Hashes establish consistency with a trusted manifest, not publisher identity. A physical network-disconnected rehearsal remains a separate manual check.
