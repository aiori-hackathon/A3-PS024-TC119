// Isolated offline build + provenance manifest generator for Step 4 correctness campaign.
// Builds:
//   1) product/rust/target/step4-redis/debug (normal non-fault-injection workspace bins + separated-fixture)
//   2) product/rust/target/step4-recovery/debug/examples (fault-injection step4-fault-worker + step4-redis-harness)
// Leaves product/rust/target/debug/ default binaries completely untouched.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { computeStep3SourceHashes, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import {
  STEP4_BIN_DIR,
  STEP4_BUILD_SCHEMA,
  STEP4_RECOVERY_BIN_DIR,
  readStep4BinaryHashes,
  validateStep4BuildReceipt,
} from './verify-issuer-redis-step4.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ctx = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(
  process.argv.slice(2).every(arg => arg === '--allow-dirty'),
  'Usage: node product/scripts/build-issuer-redis-step4.mjs [--allow-dirty]',
);

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'product'], { cwd: root, encoding: 'utf8' }).trim() !== '';
if (!allowDirty) {
  assert.equal(dirty, false, 'commit clean product changes before creating frozen Step 4 build');
}

const sourceHashes = await computeStep3SourceHashes(root);
const normalBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);
const imageRef = 'tokenforge-product-toolchain:rust-1.89.0';
const toolchainImage = JSON.parse(
  execFileSync('docker', [...ctx, 'image', 'inspect', imageRef], { encoding: 'utf8' }),
)[0].Id;

function runCargo(targetDir, args) {
  const res = spawnSync(
    'docker',
    [
      ...ctx,
      'run', '--rm', '--pull=never', '--network=none', '--read-only',
      '--tmpfs', '/tmp:rw,nosuid,size=256m',
      '--env', 'CARGO_HOME=/cargo',
      '--env', `CARGO_TARGET_DIR=/workspace/rust/${targetDir}`,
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

runCargo('target/step4-redis', ['cargo', 'fmt', '--all', '--', '--check']);
runCargo('target/step4-redis', [
  'cargo', 'clippy', '--workspace', '--all-targets', '--locked', '--offline', '-j', '2', '--', '-D', 'warnings',
]);
runCargo('target/step4-redis', [
  'cargo', 'clippy', '-p', 'tokenforge-issuer', '--all-targets', '--features', 'fault-injection',
  '--locked', '--offline', '-j', '2', '--', '-D', 'warnings',
]);
runCargo('target/step4-redis', [
  'cargo', 'build', '--workspace', '--bins', '--example', 'separated-fixture', '--locked', '--offline', '-j', '2',
]);
runCargo('target/step4-recovery', [
  'cargo', 'build', '-p', 'tokenforge-issuer', '--features', 'fault-injection',
  '--example', 'step4-fault-worker', '--example', 'step4-redis-harness', '--locked', '--offline', '-j', '2',
]);
runCargo('target/step4-recovery', [
  'cargo', 'build', '-p', 'tokenforge-gateway', '--bin', 'tokenforge-gateway', '--locked', '--offline', '-j', '2',
]);

const sourceAfter = await computeStep3SourceHashes(root);
const { runtimeBins, recoveryBins, untouchedDebug } = await readStep4BinaryHashes(root);
assert.deepEqual(sourceAfter, sourceHashes, 'source changed during Step 4 build');
assert.deepEqual(untouchedDebug, normalBefore, 'default target/debug binaries changed during Step 4 build');

const receipt = validateStep4BuildReceipt(
  {
    schema: STEP4_BUILD_SCHEMA,
    built_at: new Date().toISOString(),
    source: {
      commit,
      dirty,
      ...sourceHashes,
    },
    runtime_target_dir: STEP4_BIN_DIR,
    recovery_target_dir: STEP4_RECOVERY_BIN_DIR,
    recovery_features: 'fault-injection',
    toolchain_image: toolchainImage,
    step4_runtime_binaries: runtimeBins,
    step4_recovery_binaries: recoveryBins,
    untouched_debug_binaries: untouchedDebug,
    source_unchanged: true,
    normal_binaries_unchanged: true,
  },
  { requireClean: !allowDirty },
);

await mkdir(root + 'product/.runtime', { recursive: true });
await writeFile(
  root + 'product/.runtime/issuer-redis-step4-build.json',
  JSON.stringify(receipt, null, 2) + '\n',
  { mode: 0o600 },
);
console.log(JSON.stringify({
  schema: receipt.schema,
  commit,
  dirty,
  product_source_sha256: receipt.source.product_source_sha256,
  normal_binaries_unchanged: true,
}));
