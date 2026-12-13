// Isolated offline build + provenance manifest generator for Step 3 Issuer Redis acceptance.
// Keeps normal default debug binaries untouched and leaves legacy assets unchanged.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  STEP3_BIN_DIR,
  STEP3_BUILD_SCHEMA,
  computeStep3SourceHashes,
  readBinaryHashes,
  validateStep3BuildReceipt,
} from './verify-issuer-redis-step3.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ctx = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(
  process.argv.slice(2).every(arg => arg === '--allow-dirty'),
  'Usage: node product/scripts/build-issuer-redis-step3.mjs [--allow-dirty]',
);

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'product'], { cwd: root, encoding: 'utf8' }).trim() !== '';
if (!allowDirty) {
  assert.equal(dirty, false, 'commit clean product changes before creating frozen Step 3 build');
}

const sourceHashes = await computeStep3SourceHashes(root);
const normalBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);
const imageRef = 'tokenforge-product-toolchain:rust-1.89.0';
const toolchainImage = JSON.parse(
  execFileSync('docker', [...ctx, 'image', 'inspect', imageRef], { encoding: 'utf8' }),
)[0].Id;

const baseArgs = [
  ...ctx,
  'run',
  '--rm',
  '--pull=never',
  '--network=none',
  '--read-only',
  '--tmpfs',
  '/tmp:rw,nosuid,size=256m',
  '--env',
  'CARGO_HOME=/cargo',
  '--env',
  `CARGO_TARGET_DIR=/workspace/rust/target/step3-redis`,
  '--mount',
  'type=volume,source=tokenforge-product-cargo,target=/cargo',
  '--mount',
  `type=bind,source=${root}product,target=/workspace`,
  '--workdir',
  '/workspace/rust',
  imageRef,
];

function runDockerCargo(args) {
  const res = spawnSync('docker', [...baseArgs, ...args], { stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

runDockerCargo(['cargo', 'fmt', '--all', '--', '--check']);
runDockerCargo(['cargo', 'clippy', '--workspace', '--all-targets', '--locked', '--offline', '--', '-D', 'warnings']);
const cargoBuildCmd = [
  'cargo',
  'build',
  '--workspace',
  '--bins',
  '--example',
  'separated-fixture',
  '--locked',
  '--offline',
];
runDockerCargo(cargoBuildCmd);

const sourceAfter = await computeStep3SourceHashes(root);
const normalAfter = await readBinaryHashes(root, 'product/rust/target/debug', false);
const step3Bins = await readBinaryHashes(root, STEP3_BIN_DIR, true);
assert.deepEqual(sourceAfter, sourceHashes, 'source changed during build');
assert.deepEqual(normalAfter, normalBefore, 'default target/debug binaries changed during isolated build');

const receipt = validateStep3BuildReceipt(
  {
    schema: STEP3_BUILD_SCHEMA,
    built_at: new Date().toISOString(),
    source: {
      commit,
      dirty,
      ...sourceHashes,
    },
    cargo_command: cargoBuildCmd.join(' '),
    target_dir: STEP3_BIN_DIR,
    toolchain_image: toolchainImage,
    step3_binaries: step3Bins,
    untouched_debug_binaries: normalAfter,
    source_unchanged: true,
    normal_binaries_unchanged: true,
  },
  { requireClean: !allowDirty },
);

await mkdir(root + 'product/.runtime', { recursive: true });
await writeFile(
  root + 'product/.runtime/issuer-redis-step3-build.json',
  JSON.stringify(receipt, null, 2) + '\n',
  { mode: 0o600 },
);
console.log(
  JSON.stringify({
    schema: receipt.schema,
    commit,
    dirty,
    product_source_sha256: receipt.source.product_source_sha256,
    step3_binaries: receipt.step3_binaries,
    normal_binaries_unchanged: true,
  }),
);
