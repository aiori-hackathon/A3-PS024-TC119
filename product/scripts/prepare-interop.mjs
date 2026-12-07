import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../rust', import.meta.url));
const context = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const result = spawnSync('docker', [
  ...context, 'run', '--rm', '--pull=never',
  '--mount', `type=bind,source=${workspace},target=/workspace`,
  '--mount', 'type=volume,source=tokenforge-product-cargo,target=/cargo',
  '--env', 'CARGO_HOME=/cargo', '--workdir', '/workspace',
  'tokenforge-product-toolchain:rust-1.89.0',
  'cargo', 'fetch', '--locked',
], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
