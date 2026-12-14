// Isolated offline --release build + provenance manifest for Step 5 storage benchmarks.
// Uses ZERO dev/fault features (no fault-injection, no storage-measurement).
// Preserves product/rust/target/debug/ and historical artifacts completely untouched.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { computeStep3SourceHashes, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import {
  STEP5_BIN_DIR,
  STEP5_BUILD_SCHEMA,
  readStep5BinaryHashes,
  validateStep5BuildReceipt,
} from './verify-issuer-redis-step5.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ctx = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(
  process.argv.slice(2).every(arg => arg === '--allow-dirty'),
  'Usage: node product/scripts/build-issuer-redis-step5.mjs [--allow-dirty]',
);

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'product'], { cwd: root, encoding: 'utf8' }).trim() !== '';
if (!allowDirty) {
  assert.equal(dirty, false, 'commit clean product changes before creating frozen Step 5 release build');
}

const sourceHashes = await computeStep3SourceHashes(root);
const normalBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);
const imageRef = 'tokenforge-product-toolchain:rust-1.89.0';
const toolchainImage = JSON.parse(
  execFileSync('docker', [...ctx, 'image', 'inspect', imageRef], { encoding: 'utf8' }),
)[0].Id;

function runCargo(args) {
  const res = spawnSync(
    'docker',
    [
      ...ctx,
      'run', '--rm', '--pull=never', '--network=none', '--read-only',
      '--tmpfs', '/tmp:rw,nosuid,size=256m',
      '--env', 'CARGO_HOME=/cargo',
      '--env', 'CARGO_TARGET_DIR=/workspace/rust/target/step5-storage',
      '--mount', 'type=volume,source=tokenforge-product-cargo,target=/cargo',
      '--mount', `type=bind,source=${root}product,target=/workspace`,
      '--workdir', '/workspace/rust',
      imageRef,
      ...args,
    ],
    { stdio: 'inherit' },
  );
  if (res.status !== 0) process.exit(res.status ?? 1);
}

runCargo(['cargo', 'fmt', '--all', '--', '--check']);
runCargo([
  'cargo', 'clippy', '--workspace', '--all-targets', '--locked', '--offline', '-j', '2', '--', '-D', 'warnings',
]);
const cargoBuildCmd = [
  'cargo', 'build', '--release', '--workspace', '--bins', '--example', 'separated-fixture',
  '--locked', '--offline', '-j', '2',
];
runCargo(cargoBuildCmd);

const sourceAfter = await computeStep3SourceHashes(root);
const { step5Bins, untouchedDebug } = await readStep5BinaryHashes(root);
assert.deepEqual(sourceAfter, sourceHashes, 'source changed during Step 5 release build');
assert.deepEqual(untouchedDebug, normalBefore, 'default target/debug binaries changed during Step 5 build');

const receipt = validateStep5BuildReceipt(
  {
    schema: STEP5_BUILD_SCHEMA,
    built_at: new Date().toISOString(),
    profile: 'release',
    features: [],
    cargo_command: cargoBuildCmd.join(' '),
    target_dir: STEP5_BIN_DIR,
    toolchain_image: toolchainImage,
    source: {
      commit,
      dirty,
      ...sourceHashes,
    },
    step5_binaries: step5Bins,
    untouched_debug_binaries: untouchedDebug,
    source_unchanged: true,
    normal_binaries_unchanged: true,
  },
  { requireClean: !allowDirty },
);

await mkdir(root + 'product/.runtime', { recursive: true });
await writeFile(
  root + 'product/.runtime/issuer-redis-step5-build.json',
  JSON.stringify(receipt, null, 2) + '\n',
  { mode: 0o600 },
);
console.log(JSON.stringify({
  built: true,
  schema: STEP5_BUILD_SCHEMA,
  commit,
  dirty,
  profile: 'release',
  target_dir: STEP5_BIN_DIR,
  default_binaries_unchanged: true,
}));
