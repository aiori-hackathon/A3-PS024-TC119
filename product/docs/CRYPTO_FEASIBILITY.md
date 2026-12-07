# Type 2 and browser cryptographic feasibility

Checked on 7 December 2026, on the separate holder product branch. These results
select an implementation path; they do not establish a deployable gateway,
formal security proof, constant-time audit or measured performance improvement.
The legacy IP, ARC and TypeScript runtime paths were not modified.

## Resolved implementation

| Item | Checked version / role |
| --- | --- |
| Rust toolchain | 1.89.0; digest-pinned Docker builder, Linux x86_64 |
| `blind-rsa-signatures` | 0.19.0, published registry artifact; no default serde feature |
| `rsa` | 0.10.0, resolved by the Cargo lockfile |
| `p256` | 0.14.0; browser P1363 public verification |
| `crypto-bigint` | 0.7.12; no older parallel version in the final lockfile |
| Cloudflare client | `@cloudflare/privacypass-ts` 0.9.0 / `blindrsa-ts` 0.4.5 |
| Browser dependency override | `sjcl` 1.0.9, matching the existing reference override |
| Build / browser tools | esbuild 0.28.2, TypeScript 5.9.3, playwright-core 1.65.2 |
| Real browser | Installed Chrome 158.0.8127.108, headless Chromium engine |

Cargo and npm lockfiles fix the complete resolved versions and integrity hashes.
The downloaded blind-RSA registry archive SHA-256 was
`311741529f68acb40585a896993c9f0d2511405b3d5daaacdf07a2e18e56b9fa`.
This is a published artifact, not an unpinned upstream-master dependency.

The suite is explicitly `Sha384, PSS, Deterministic`: message preparation is
identity while PSS encoding still uses its 48-byte salt. The existing Type 2
request/response/token sizes remain 259/256/354 bytes. The crate's blind signer
checks representative size and range and calls `rsa_decrypt_and_check` with
an RNG for private-operation blinding and the public-operation fault check.
This source inspection is not an independent side-channel assessment.

The wrapper validates the public exponent as 65537 after removing representation
padding, requires a 2048-bit modulus and checks a byte-for-byte PSS SPKI
round-trip before public verification. Do not treat the crate's permissive SPKI
import alone as validation of the selected application parameters.

## Actual checks

The final interoperability run passed **31 checks**, including:

- Fresh Rust issuer public key imported by the pinned Cloudflare client.
- Node TypeScript blind request, Rust blind signature, TypeScript finalization,
  then independent TypeScript and Rust public verification.
- Identical blinded bytes signed twice produce the same response despite fresh
  internal private-operation blinding. This supports future same-request
  recovery; it does not implement the durable recovery ledger.
- The independent RFC 9578 public fixture already in `src/contracts/fixtures/`
  verifies in both implementations; no test private key is copied into product.
- Changed type, nonce, signature, key ID, context, short token and wrong PSS
  parameters fail. Short/long, wrong-type/key, zero and out-of-range blinded
  requests are refused.
- A modified blind response fails finalization; retrying the exact correct
  response succeeds without reblinding. Finalizing an already used Client fails.
- A real browser bundles the pinned client for the browser target, creates and
  finalizes a Rust-signed token, and verifies it with WebCrypto and in Rust.
- Browser P-256 private-key export is refused, two public keys are distinct,
  and raw 64-byte signatures verify in Rust. Equivalent high-S/low-S forms work;
  modifying the signed message fails.
- Browser TypeScript typecheck, offline workspace formatting, Clippy with
  warnings denied, compilation and existing scaffold startup checks pass.

All reference-library boundary inputs use standalone byte arrays; Node pooled
Buffer offsets must not leak into a decoder that assumes buffer offset zero.
The browser WebCrypto boundaries also copy library arrays into owned ArrayBuffers.
These adapter details are covered by the actual cross-language round-trip.

## Dependency security decisions

The live [RSA advisory](https://rustsec.org/advisories/RUSTSEC-2023-0071.html)
lists `rsa >=0.10.0` as patched. Checking only that dependency was insufficient:
the first P-256 candidate, 0.13.2, pulled `crypto-bigint 0.5.5` and failed audit
against [RUSTSEC-2026-0387](https://rustsec.org/advisories/RUSTSEC-2026-0387.html).
It was replaced by published P-256 0.14.0; no vulnerability ignore was added.

Final `cargo-audit 0.23.0` result: **0 vulnerabilities, no warnings**, scanning
83 lockfile dependencies. Advisory database commit:
`7720381ba9643c278c87f0a39c94c5e129d1522d`, last updated
`2026-12-05T00:15:37+01:00` (1617 advisories).
Final npm audit reports **0 vulnerabilities**, including development tooling.
An audit establishes absence of matching known advisories at that database
revision, not absence of unknown vulnerabilities. Refresh before release.

## Scope and remaining gates

`tokenforge-interop` is a local test process with ephemeral keys and stdin/stdout
commands. It opens no service port and implements no admission, policy lifetime,
holder proof transcript, replay authority or protected-resource authorization.
The Node harness serves only the temporary static bundle on loopback and bridges
test calls into this process; it closes both after the run. It is not a public
signing endpoint. Never include this test binary in a product runtime image.

The browser used loopback's secure-context exception. Deployed HTTPS, CORS,
Firefox, a complete holder-v2 transcript, adversarial parser coverage and actual
SDK wallet behavior remain later acceptance gates. Browser keys being
nonextractable does not prevent malicious same-origin code from invoking sign.
Pending blinding state remains in memory; page reload recovery is not provided.

No latency benchmark was run. Production Rust services are still placeholders.
The next part freezes product contracts and golden fixtures before service code.

## Reproduce

From the repository root, build the development image using `product/README.md`,
then run:

```powershell
node product/scripts/prepare-interop.mjs
node product/scripts/check-workspace.mjs
npm.cmd --prefix product/web ci --ignore-scripts
npm.cmd --prefix product/web run typecheck
npm.cmd --prefix product/web run test:interop
node product/scripts/audit-rust.mjs
npm.cmd --prefix product/web audit
```

The first dependency fetch/install needs internet. Checks use cached Rust crates
and the installed browser; no browser is automatically downloaded. Auditor setup
is documented separately in the README. Rust audit's `--offline` option explicitly
uses the previously fetched database. Output contains check names/counts and
versions, not token, voucher, holder proof or private-key material.
