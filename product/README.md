# TokenForge holder product

This workspace is the standalone Rust implementation path for holder-bound
Privacy Pass Type 2. The existing implementation, IP baseline and ARC remain in
`src/` and use their existing deployment.

## Current status

Bootstrap only. The Rust workspace builds a shared protocol crate and four
command-line entry points: issuer, gateway, admin and example application.
They support `--help` and `--version`. All other invocations return exit code 78;
no service listens, signs, authorizes, forwards or changes persistent state.
There are no external Rust dependencies yet. This is not a functional gateway.

| Path | Responsibility |
| --- | --- |
| `rust/protocol` | Shared product encodings and validation, to be frozen with fixtures |
| `rust/issuer` | Restricted issuance and durable admission/result recovery |
| `rust/gateway` | Holder/token verification, atomic replay claims and forwarding |
| `rust/admin` | Private activation, fencing, rotation and recovery |
| `rust/example-app` | Application sessions, admission adapter, static frontend and protected GET |

The browser SDK/frontend will be TypeScript. The deployed product will not need
a Node service. Node is used here only for development checks. Browser code and
cryptographic dependencies follow after the interoperability feasibility gate.

## Build and check on Windows with Docker Desktop

Run these commands from the repository root with Linux containers enabled:

```powershell
docker --context desktop-linux build --tag tokenforge-product-toolchain:rust-1.89.0 --file product/deploy/Dockerfile.toolchain product/deploy
node product/scripts/check-workspace.mjs
```

The first build downloads the digest-pinned Rust base and its formatter/linter
components if they are not cached. Later workspace checks run with no network
and never pull images. Rust and Windows C++ build tools are not required on the
host. Generated outputs stay under the ignored `product/rust/target/` folder.
The workspace `Cargo.lock` is tracked.

The toolchain currently matches the existing ARC build baseline, Rust 1.89.0.
Its suitability and the exact cryptographic dependency versions must be checked
at the next feasibility gate before product dependencies are selected. This
bootstrap pin is not a claim of cryptographic readiness or latest-version status.

With the pinned native Rust toolchain installed, the corresponding checks are:

```text
cd product/rust
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked --offline -- -D warnings
cargo build --workspace --locked --offline
```

Keep runtime secrets, databases and evidence out of Git. Existing Type 2 token
bytes and legacy contracts stay unchanged; the holder product gets its own
versioned application contract during implementation.
