import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../rust', import.meta.url));
const context = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const image = 'tokenforge-product-toolchain:rust-1.89.0';
const check = spawnSync('docker', [
  ...context, 'run', '--rm', '--pull=never', '--network=none', '--read-only',
  '--tmpfs', '/tmp:rw,nosuid,size=256m',
  '--env', 'CARGO_HOME=/cargo',
  '--mount', 'type=volume,source=tokenforge-product-cargo,target=/cargo',
  '--mount', `type=bind,source=${workspace},target=/workspace`,
  '--mount', `type=bind,source=${fileURLToPath(new URL('../contracts',import.meta.url))},target=/contracts,readonly`,
  '--mount', `type=bind,source=${fileURLToPath(new URL('../fixtures',import.meta.url))},target=/fixtures,readonly`,
  '--workdir', '/workspace', image, 'bash', '-euc', `
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked --offline -- -D warnings
cargo build --workspace --locked --offline
cargo build -p tokenforge-issuer --example issuer-harness --locked --offline
cargo build -p tokenforge-gateway --example gateway-harness --locked --offline
cargo build -p tokenforge-example-app --example browser-harness --locked --offline
cargo test -p tokenforge-protocol -p tokenforge-issuer -p tokenforge-gateway -p tokenforge-example-app --locked --offline
for component in issuer gateway admin example-app; do
  binary="target/debug/tokenforge-$component"
  "$binary" --help
  "$binary" --version
  set +e
  "$binary" >/tmp/tokenforge-startup.log 2>&1
  status=$?
  set -e
  if [ "$status" -ne 78 ]; then
    cat /tmp/tokenforge-startup.log
    exit 1
  fi
done
`,
], { stdio: 'inherit' });

if (check.error) {
  console.error(check.error.message);
  process.exit(1);
}
process.exit(check.status ?? 1);
