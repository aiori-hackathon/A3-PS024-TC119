// Isolated offline --release build + contract/binary provenance manifest for Demo-Flow Step 2+.
// Preserves product/rust/target/debug/ and product/rust/target/step5-storage/release/ completely untouched.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { computeStep3SourceHashes, readBinaryHashes } from './verify-issuer-redis-step3.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ctx = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
export const DEMO_FLOW_BIN_DIR = 'product/rust/target/demo-flow/release';
export const DEMO_FLOW_BUILD_REL = 'product/.runtime/demo-flow-build.json';
export const DEMO_FLOW_BUILD_SCHEMA = 'tf-demo-flow-build-1';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

export async function readContractDigests(repoRoot = root) {
  const out = {};
  for (const rel of [
    'product/contracts/holder-v2.json',
    'product/contracts/holder-v2.schema.json',
    'product/contracts/demo-flow-1.json',
  ]) {
    out[rel] = sha256(await readFile(repoRoot + rel));
  }
  return out;
}

export async function readDemoFlowBinaryHashes(repoRoot = root) {
  const names = [
    'tokenforge-issuer',
    'tokenforge-gateway',
    'tokenforge-example-app',
    'tokenforge-admin',
    'examples/separated-fixture',
  ];
  const binaries = {};
  for (const name of names) {
    const rel = `${DEMO_FLOW_BIN_DIR}/${name}`;
    assert.ok(existsSync(repoRoot + rel), `missing demo-flow release binary: ${rel}`);
    binaries[name] = sha256(await readFile(repoRoot + rel));
  }
  return binaries;
}

export async function verifyDemoFlowBuild(repoRoot = root) {
  assert.ok(existsSync(repoRoot + DEMO_FLOW_BUILD_REL), `missing build manifest: ${DEMO_FLOW_BUILD_REL}`);
  const manifest = JSON.parse(await readFile(repoRoot + DEMO_FLOW_BUILD_REL, 'utf8'));
  assert.equal(manifest.schema, DEMO_FLOW_BUILD_SCHEMA, 'unexpected build manifest schema');
  assert.equal(manifest.target_dir, DEMO_FLOW_BIN_DIR, 'unexpected build target_dir');
  const currentContracts = await readContractDigests(repoRoot);
  assert.deepEqual(manifest.contract_digests, currentContracts, 'contract digests mismatch build manifest; rerun build-demo-flow.mjs');
  const currentBins = await readDemoFlowBinaryHashes(repoRoot);
  assert.deepEqual(manifest.binaries, currentBins, 'binary hashes mismatch build manifest; rerun build-demo-flow.mjs');
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const allowDirty = process.argv.includes('--allow-dirty');
  assert.ok(
    process.argv.slice(2).every(arg => arg === '--allow-dirty'),
    'Usage: node product/scripts/build-demo-flow.mjs [--allow-dirty]',
  );

  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const excludedDocs = ['product/docs/FINALS_TOPOLOGY_RUNBOOK.md', 'product/docs/FIVE_CLIENT_CONTROL.md'];
  const dirtyFiles = execFileSync('git', ['status', '--porcelain', '--', 'product'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const nonDocDirty = dirtyFiles.filter(line => !excludedDocs.some(d => line.endsWith(d)));
  if (!allowDirty) {
    assert.equal(nonDocDirty.length, 0, 'commit executable/source product changes before building clean demo-flow release');
  }

  const sourceHashes = await computeStep3SourceHashes(root);
  const contractDigests = await readContractDigests(root);
  const normalDebugBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);
  const step5Before = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
  const imageRef = 'tokenforge-product-toolchain:rust-1.89.0';
  const toolchainImage = JSON.parse(
    execFileSync('docker', [...ctx, 'image', 'inspect', imageRef], { encoding: 'utf8' }),
  )[0].Id;

  const runCargo = args => {
    const res = spawnSync(
      'docker',
      [
        ...ctx,
        'run', '--rm', '--pull=never', '--network=none', '--read-only',
        '--tmpfs', '/tmp:rw,nosuid,size=256m',
        '--env', 'CARGO_HOME=/cargo',
        '--env', 'CARGO_TARGET_DIR=/workspace/rust/target/demo-flow',
        '--mount', 'type=volume,source=tokenforge-product-cargo,target=/cargo',
        '--mount', `type=bind,source=${root}product,target=/workspace`,
        '--workdir', '/workspace/rust',
        imageRef,
        ...args,
      ],
      { stdio: 'inherit' },
    );
    if (res.status !== 0) process.exit(res.status ?? 1);
  };

  runCargo(['cargo', 'fmt', '--all', '--', '--check']);
  runCargo(['cargo', 'clippy', '--workspace', '--all-targets', '--locked', '--offline', '-j', '2', '--', '-D', 'warnings']);
  const cargoBuildCmd = [
    'cargo', 'build', '--release', '--workspace', '--bins', '--example', 'separated-fixture',
    '--locked', '--offline', '-j', '2',
  ];
  runCargo(cargoBuildCmd);

  const sourceAfter = await computeStep3SourceHashes(root);
  assert.deepEqual(sourceAfter, sourceHashes, 'source changed during build');
  const normalDebugAfter = await readBinaryHashes(root, 'product/rust/target/debug', false);
  const step5After = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
  assert.deepEqual(normalDebugAfter, normalDebugBefore, 'target/debug binaries changed during demo-flow build');
  assert.deepEqual(step5After, step5Before, 'step5-storage/release binaries changed during demo-flow build');

  const binaries = await readDemoFlowBinaryHashes(root);
  const receipt = {
    schema: DEMO_FLOW_BUILD_SCHEMA,
    built_at: new Date().toISOString(),
    profile: 'release',
    features: [],
    cargo_command: cargoBuildCmd.join(' '),
    target_dir: DEMO_FLOW_BIN_DIR,
    toolchain_image: toolchainImage,
    source: {
      commit,
      executable_dirty: nonDocDirty.length > 0,
      excluded_user_runbooks_dirty: dirtyFiles.filter(line => excludedDocs.some(d => line.endsWith(d))),
      ...sourceHashes,
    },
    contract_digests: contractDigests,
    binaries,
    preserved_targets: {
      step5_storage_release: step5Before,
      debug: normalDebugBefore,
    },
  };
  await mkdir(root + 'product/.runtime', { recursive: true });
  await writeFile(root + DEMO_FLOW_BUILD_REL, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ built: true, schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR, commit, executable_dirty: receipt.source.executable_dirty }));
}
