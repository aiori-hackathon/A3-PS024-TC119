import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.argv.slice(2).some(arg => arg !== '--offline')) {
  console.error('Usage: node product/scripts/audit-rust.mjs [--offline]');
  process.exit(2);
}
const offline = process.argv.includes('--offline');
const workspace = fileURLToPath(new URL('../rust', import.meta.url));
const context = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const result = spawnSync('docker', [
  ...context, 'run', '--rm', '--pull=never', ...(offline ? ['--network=none'] : []),
  '--mount', `type=bind,source=${workspace},target=/workspace,readonly`,
  '--mount', 'type=volume,source=tokenforge-product-cargo,target=/cargo',
  '--env', 'CARGO_HOME=/cargo', '--workdir', '/workspace',
  'tokenforge-product-toolchain:rust-1.89.0',
  '/cargo/bin/cargo-audit', 'audit', '--file', 'Cargo.lock', '--json', ...(offline ? ['--no-fetch'] : []),
], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
