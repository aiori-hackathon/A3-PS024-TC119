// Step 3 build & integration acceptance provenance + strict receipt verifier.
// Keeps historical tf-issuer-redis-step3-1 receipts untouched while enforcing
// clean-source, build-binding, isolated-SQLite, and prefix-owned cleanup invariants on tf-issuer-redis-step3-2.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const STEP3_BUILD_SCHEMA = 'tf-issuer-redis-step3-build-1';
export const STEP3_REPORT_SCHEMA = 'tf-issuer-redis-step3-2';
export const STEP3_BIN_DIR = 'product/rust/target/step3-redis/debug';
export const STEP3_IMAGES = [
  'tokenforge-product-toolchain:rust-1.89.0',
  'tokenforge-product:finals',
  'tokenforge-product-tls:finals',
  'node:24.22.1-bookworm-slim',
  'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe',
];
export const REQUIRED_STEP3_ASSERTIONS = [
  'sqlite default mounts isolated newly built binaries rather than old target/debug',
  'sqlite default creates 14 compose services',
  'sqlite default acquire works',
  'sqlite default access works',
  'sqlite independent observation matches',
  'sqlite default fence completes',
  'sqlite default cleanup complete',
  'controller exposes redis storage mode',
  'controller started cleanly',
  'redis opt-in creates 15 compose services',
  'issuer-redis hardened & bounded',
  'issuer-redis live server config matches noeviction memory-only 0600 unix',
  'issuer-redis socket and state mount isolation',
  'redis A acquired and delivered 5',
  'redis exhausted A refused',
  'redis A refill refused',
  'redis alias refill refused',
  'redis B independent delivery',
  'redis holder protection rejects wrong key without spend then delivers to owner',
  'controller snapshot omits sensitive codes',
  'issuer stop sets issuer_available=false while A/B stay active',
  'acquire refused while issuer process stopped',
  'existing issued tokens redeem while issuer stopped',
  'restarted issuer reattached to original coordinator cleanly',
  'resumed acquisition on C succeeds',
  'both gateways active and handling traffic in redis mode',
  'redis primary stop fenced and cleaned up',
  'loss test: A acquired 5',
  'loss test: A read 1 before redis loss',
  'redis replacement permanently closes issuer_available without closing cluster authority',
  'B acquire refused against replaced issuer-redis',
  'already-issued valid tokens continue through A/B after issuer-redis loss',
  'issuer_available remains permanently latched false',
  'fence refuses to fabricate issuer retirement on lost store',
  'healthy offline_retire refuses replaced redis',
  'faulted offline retire distinguishes history-lost anchor seal',
  'loss test cleanup complete',
  'zero leftover step3 owned containers/volumes/networks',
];

const repoRootDefault = fileURLToPath(new URL('../../', import.meta.url));
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function policyEpochRemainingMs(policy, nowMs = Date.now()) {
  const rolling = policy?.rolling;
  assert.ok(rolling && Number.isSafeInteger(rolling.quota_anchor_ms) && Number.isSafeInteger(rolling.quota_period_ms) && rolling.quota_period_ms > 0, 'rolling policy bounds required');
  assert.ok(Number.isSafeInteger(policy.window_end_ms), 'policy window_end_ms required');
  const elapsedInAnchor = Math.max(0, nowMs - rolling.quota_anchor_ms);
  const posInEpoch = elapsedInAnchor % rolling.quota_period_ms;
  const epochRemainingMs = rolling.quota_period_ms - posInEpoch;
  const horizonRemainingMs = policy.window_end_ms - nowMs;
  return { epochRemainingMs, horizonRemainingMs };
}

export async function chunkedSleep(totalMs, { maxChunkMs = 15000, maxTotalMs = 60000, signal = null, onChunk = null, sleepFn = sleep } = {}) {
  assert.ok(Number.isFinite(totalMs) && totalMs >= 0 && totalMs <= maxTotalMs, `bounded wait exceeded: ${totalMs} > ${maxTotalMs}`);
  let remaining = totalMs;
  while (remaining > 0) {
    if (signal?.aborted) throw signal.reason ?? new Error('wait-aborted');
    const step = Math.min(remaining, maxChunkMs);
    if (onChunk) onChunk({ remainingMs: remaining, stepMs: step });
    await sleepFn(step, undefined, signal ? { signal } : undefined);
    remaining -= step;
  }
}

const exact = (obj, keys) => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj));
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort());
};

function assertNoSensitiveKeys(value, depth = 0) {
  assert.ok(depth <= 16, 'max report nesting exceeded');
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    assert.ok(
      !/token_b64|private_key|cookie|voucher_b64|nonce_b64|admission_principal|authorization|password|secret/i.test(k),
      `disallowed key name in receipt: ${k}`,
    );
    assertNoSensitiveKeys(v, depth + 1);
  }
}

async function listMatchingFiles(baseRoot, startRel, filterFn, skipRelPrefix = null) {
  const results = [];
  const startAbs = resolve(baseRoot, startRel);
  if (!existsSync(startAbs)) return results;
  async function walk(curAbs, curRel) {
    const entries = await readdir(curAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const nextRel = curRel ? `${curRel}/${ent.name}` : ent.name;
      if (skipRelPrefix && (nextRel === skipRelPrefix || nextRel.startsWith(skipRelPrefix + '/'))) {
        continue;
      }
      const nextAbs = join(curAbs, ent.name);
      if (ent.isDirectory()) {
        await walk(nextAbs, nextRel);
      } else if (ent.isFile() && filterFn(nextRel)) {
        results.push(nextRel);
      }
    }
  }
  await walk(startAbs, startRel.replaceAll('\\', '/'));
  return results;
}

async function hashRelPaths(baseRoot, relPaths) {
  const sorted = [...new Set(relPaths)].sort();
  const pairs = [];
  for (const rel of sorted) {
    pairs.push([rel, sha256(await readFile(resolve(baseRoot, rel)))]);
  }
  return sha256(JSON.stringify(pairs));
}

export async function computeStep3SourceHashes(baseRoot = repoRootDefault) {
  const rustFiles = await listMatchingFiles(
    baseRoot,
    'product/rust',
    rel => /\.(rs|toml|lock|lua|json|sql)$/.test(rel),
    'product/rust/target',
  );
  const contractFiles = await listMatchingFiles(baseRoot, 'product/contracts', rel => /\.json$/.test(rel));
  const fixtureFiles = await listMatchingFiles(baseRoot, 'product/fixtures', rel => /\.json$/.test(rel));
  const rustContractsFixtures = await hashRelPaths(baseRoot, [...rustFiles, ...contractFiles, ...fixtureFiles]);

  const scriptFiles = await listMatchingFiles(baseRoot, 'product/scripts', rel => /\.(mjs|js)$/.test(rel));
  const controlFiles = await listMatchingFiles(baseRoot, 'product/control', rel => /\.(html|js|css)$/.test(rel));
  const webFiles = [
    ...(await listMatchingFiles(baseRoot, 'product/web/src', rel => /\.(ts|tsx|js|json)$/.test(rel))),
    ...(existsSync(resolve(baseRoot, 'product/web/package.json')) ? ['product/web/package.json'] : []),
    ...(existsSync(resolve(baseRoot, 'product/web/package-lock.json')) ? ['product/web/package-lock.json'] : []),
  ];
  const deployFiles = await listMatchingFiles(baseRoot, 'product/deploy', rel => /\.(conf|json)$/.test(rel));
  const runtimeScriptsWebControl = await hashRelPaths(baseRoot, [...scriptFiles, ...controlFiles, ...webFiles, ...deployFiles]);

  return {
    rust_contracts_fixtures_sha256: rustContractsFixtures,
    runtime_scripts_web_control_sha256: runtimeScriptsWebControl,
    product_source_sha256: sha256(JSON.stringify([rustContractsFixtures, runtimeScriptsWebControl])),
  };
}

export async function readBinaryHashes(baseRoot = repoRootDefault, relDir = STEP3_BIN_DIR, includeFixture = true) {
  const map = {
    admin: sha256(await readFile(resolve(baseRoot, `${relDir}/tokenforge-admin`))),
    issuer: sha256(await readFile(resolve(baseRoot, `${relDir}/tokenforge-issuer`))),
    gateway: sha256(await readFile(resolve(baseRoot, `${relDir}/tokenforge-gateway`))),
    'example-app': sha256(await readFile(resolve(baseRoot, `${relDir}/tokenforge-example-app`))),
  };
  if (includeFixture) {
    map.fixture = sha256(await readFile(resolve(baseRoot, `${relDir}/examples/separated-fixture`)));
  } else {
    map.operator = sha256(await readFile(resolve(baseRoot, `${relDir}/tokenforge-operator`)));
  }
  return map;
}

export function validateStep3BuildReceipt(build, { requireClean = false } = {}) {
  exact(build, [
    'schema',
    'built_at',
    'source',
    'cargo_command',
    'target_dir',
    'toolchain_image',
    'step3_binaries',
    'untouched_debug_binaries',
    'source_unchanged',
    'normal_binaries_unchanged',
  ]);
  assert.equal(build.schema, STEP3_BUILD_SCHEMA);
  assert.equal(build.target_dir, STEP3_BIN_DIR);
  assert.match(build.toolchain_image, /^sha256:[a-f0-9]{64}$/);
  assert.equal(build.source_unchanged, true);
  assert.equal(build.normal_binaries_unchanged, true);
  exact(build.source, [
    'commit',
    'dirty',
    'rust_contracts_fixtures_sha256',
    'runtime_scripts_web_control_sha256',
    'product_source_sha256',
  ]);
  assert.match(build.source.commit, /^[a-f0-9]{40}$/);
  assert.equal(typeof build.source.dirty, 'boolean');
  if (requireClean) assert.equal(build.source.dirty, false, 'clean source required for frozen build');
  for (const field of ['rust_contracts_fixtures_sha256', 'runtime_scripts_web_control_sha256', 'product_source_sha256']) {
    assert.match(build.source[field], /^[a-f0-9]{64}$/);
  }
  exact(build.step3_binaries, ['admin', 'example-app', 'fixture', 'gateway', 'issuer']);
  exact(build.untouched_debug_binaries, ['admin', 'example-app', 'gateway', 'issuer', 'operator']);
  for (const h of [...Object.values(build.step3_binaries), ...Object.values(build.untouched_debug_binaries)]) {
    assert.match(h, /^[a-f0-9]{64}$/);
  }
  for (const shared of ['admin', 'issuer', 'gateway', 'example-app']) {
    assert.notEqual(
      build.step3_binaries[shared],
      build.untouched_debug_binaries[shared],
      `isolated binary ${shared} must differ from old debug fallback`,
    );
  }
  return build;
}

export function validateStep3Report(report, { requirePass = false } = {}) {
  assertNoSensitiveKeys(report);
  exact(report, ['schema', 'at', 'state', 'source', 'build', 'images', 'scenarios', 'assertions', 'cleanup', 'elapsed_ms', 'failure']);
  assert.equal(report.schema, STEP3_REPORT_SCHEMA);
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(Array.isArray(report.assertions));
  assert.ok(Number.isFinite(report.elapsed_ms) && report.elapsed_ms >= 0);

  if (report.state === 'PASS') {
    assert.equal(report.failure, null);
    validateStep3BuildReceipt(report.build, { requireClean: true });
    exact(report.source, [
      'commit',
      'dirty',
      'rust_contracts_fixtures_sha256',
      'runtime_scripts_web_control_sha256',
      'product_source_sha256',
      'unchanged_at_finish',
      'normal_binaries_unchanged',
      'binaries_dir',
      'binaries',
      'untouched_debug_binaries',
    ]);
    assert.equal(report.source.dirty, false);
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.normal_binaries_unchanged, true);
    assert.equal(report.source.binaries_dir, STEP3_BIN_DIR);
    assert.equal(report.source.commit, report.build.source.commit);
    assert.equal(report.source.rust_contracts_fixtures_sha256, report.build.source.rust_contracts_fixtures_sha256);
    assert.equal(report.source.runtime_scripts_web_control_sha256, report.build.source.runtime_scripts_web_control_sha256);
    assert.equal(report.source.product_source_sha256, report.build.source.product_source_sha256);
    assert.deepEqual(report.source.binaries, report.build.step3_binaries);
    assert.deepEqual(report.source.untouched_debug_binaries, report.build.untouched_debug_binaries);

    exact(report.images, STEP3_IMAGES);
    for (const imgId of Object.values(report.images)) {
      assert.match(imgId, /^sha256:[a-f0-9]{64}$/);
    }
    assert.equal(report.images['tokenforge-product-toolchain:rust-1.89.0'], report.build.toolchain_image);

    exact(report.scenarios, [
      'sqlite_default_14',
      'redis_primary_15',
      'redis_issuer_restart_recovery',
      'redis_store_loss_isolation',
    ]);
    const sSql = report.scenarios.sqlite_default_14;
    exact(sSql, ['prefix', 'binaries_dir', 'isolated_binary_mount_verified', 'compose_services', 'issuer_redis_present', 'acquired_count', 'delivered', 'origin_arrivals', 'origin_served', 'spends', 'fence_complete', 'cleanup_removed']);
    assert.match(sSql.prefix, /^tokenforge-t04-[a-f0-9]+$/);
    assert.equal(sSql.binaries_dir, STEP3_BIN_DIR);
    assert.equal(sSql.isolated_binary_mount_verified, true);
    assert.equal(sSql.compose_services, 14);
    assert.equal(sSql.issuer_redis_present, false);
    assert.equal(sSql.acquired_count, 5);
    assert.equal(sSql.delivered, 1);
    assert.equal(sSql.origin_arrivals, 1);
    assert.equal(sSql.origin_served, 1);
    assert.equal(sSql.spends, 1);
    assert.equal(sSql.fence_complete, true);
    assert.equal(sSql.cleanup_removed, true);

    const sRed = report.scenarios.redis_primary_15;
    exact(sRed, ['prefix', 'binaries_dir', 'compose_services', 'issuer_redis_present', 'issuer_redis_hardened', 'issuer_redis_config_valid', 'mount_isolation_valid', 'delivered_a', 'a_refused_after_exhaustion', 'a_refill_refused', 'a_alias_refused', 'delivered_b', 'holder_check_state', 'delivered_before_restart', 'origin_arrivals_before_restart', 'spends_before_restart', 'route_a', 'route_b', 'fence_complete', 'cleanup_removed']);
    assert.match(sRed.prefix, /^tokenforge-t04-[a-f0-9]+$/);
    assert.equal(sRed.binaries_dir, STEP3_BIN_DIR);
    assert.equal(sRed.compose_services, 15);
    assert.equal(sRed.issuer_redis_present, true);
    assert.equal(sRed.issuer_redis_hardened, true);
    assert.equal(sRed.issuer_redis_config_valid, true);
    assert.equal(sRed.mount_isolation_valid, true);
    assert.equal(sRed.delivered_a, 5);
    assert.equal(sRed.a_refused_after_exhaustion, 1);
    assert.equal(sRed.a_refill_refused, true);
    assert.equal(sRed.a_alias_refused, true);
    assert.equal(sRed.delivered_b, 1);
    assert.equal(sRed.holder_check_state, 'PASS');
    assert.equal(sRed.delivered_before_restart, 7);
    assert.equal(sRed.origin_arrivals_before_restart, 7);
    assert.equal(sRed.spends_before_restart, 7);
    assert.ok(sRed.route_a > 0 && sRed.route_b > 0);
    assert.equal(sRed.fence_complete, true);
    assert.equal(sRed.cleanup_removed, true);

    const sRec = report.scenarios.redis_issuer_restart_recovery;
    exact(sRec, ['epoch_remaining_before_outage_ms', 'issuer_available_during_outage', 'authority_during_outage', 'a_running_during_outage', 'b_running_during_outage', 'c_available_during_outage', 'outage_redeemed_e', 'e_delivered_after_outage', 'spends_after_outage', 'reattached', 'issuer_available_after_restart', 'resumed_c_available']);
    assert.ok(Number.isSafeInteger(sRec.epoch_remaining_before_outage_ms) && sRec.epoch_remaining_before_outage_ms >= 18000);
    assert.equal(sRec.issuer_available_during_outage, false);
    assert.equal(sRec.authority_during_outage, 'ACTIVE');
    assert.equal(sRec.a_running_during_outage, true);
    assert.equal(sRec.b_running_during_outage, true);
    assert.equal(sRec.c_available_during_outage, 0);
    assert.equal(sRec.outage_redeemed_e, true);
    assert.equal(sRec.e_delivered_after_outage, 2);
    assert.equal(sRec.spends_after_outage, 8);
    assert.equal(sRec.reattached, true);
    assert.equal(sRec.issuer_available_after_restart, true);
    assert.equal(sRec.resumed_c_available, 5);

    const sLoss = report.scenarios.redis_store_loss_isolation;
    exact(sLoss, ['prefix', 'binaries_dir', 'a_acquired', 'a_delivered_before_loss', 'issuer_available_after_swap', 'authority_after_swap', 'b_refused', 'a_continued_tokens_delivered', 'issuer_available_after_reads', 'fence_complete', 'a_drained', 'b_drained', 'issuer_retired', 'healthy_offline_retire_exit_code', 'offline_retire_faulted_output', 'cleanup_removed']);
    assert.match(sLoss.prefix, /^tokenforge-t04-[a-f0-9]+$/);
    assert.equal(sLoss.binaries_dir, STEP3_BIN_DIR);
    assert.equal(sLoss.a_acquired, 5);
    assert.equal(sLoss.a_delivered_before_loss, 1);
    assert.equal(sLoss.issuer_available_after_swap, false);
    assert.equal(sLoss.authority_after_swap, 'ACTIVE');
    assert.equal(sLoss.b_refused, true);
    assert.equal(sLoss.a_continued_tokens_delivered, 2);
    assert.equal(sLoss.issuer_available_after_reads, false);
    assert.equal(sLoss.fence_complete, false);
    assert.equal(sLoss.a_drained, true);
    assert.equal(sLoss.b_drained, true);
    assert.equal(sLoss.issuer_retired, false);
    assert.equal(sLoss.healthy_offline_retire_exit_code, 78);
    assert.ok(
      sLoss.offline_retire_faulted_output.includes('separated-faulted-history-lost') &&
      !sLoss.offline_retire_faulted_output.includes('redis-records-retired'),
    );
    assert.equal(sLoss.cleanup_removed, true);

    const prefixes = [sSql.prefix, sRed.prefix, sLoss.prefix];
    assert.equal(new Set(prefixes).size, 3);
    exact(report.cleanup, ['owned_prefixes', 'all_removed']);
    assert.equal(report.cleanup.all_removed, true);
    exact(report.cleanup.owned_prefixes, prefixes);
    for (const pfx of prefixes) {
      assert.deepEqual(report.cleanup.owned_prefixes[pfx], { containers: 0, volumes: 0, networks: 0 });
    }

    for (const reqAssertion of REQUIRED_STEP3_ASSERTIONS) {
      assert.ok(
        report.assertions.some(a => a === reqAssertion || a.startsWith(reqAssertion)),
        `missing required assertion: ${reqAssertion}`,
      );
    }
  }
  if (requirePass) assert.equal(report.state, 'PASS');
  return report;
}

export async function verifyReceiptFiles(reportPath, options = {}) {
  const raw = await readFile(reportPath, 'utf8');
  const stemShaPath = reportPath.endsWith('.json') ? reportPath.slice(0, -5) + '.sha256' : null;
  const dirShaPath = resolve(dirname(reportPath), 'report.sha256');
  const shaPath = stemShaPath && existsSync(stemShaPath) ? stemShaPath : dirShaPath;
  const expectedSha = (await readFile(shaPath, 'utf8')).trim();
  assert.match(expectedSha, /^[a-f0-9]{64}$/);
  assert.equal(sha256(Buffer.from(raw, 'utf8')), expectedSha, 'report checksum mismatch');
  return validateStep3Report(JSON.parse(raw), options);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/verify-issuer-redis-step3.mjs')) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node product/scripts/verify-issuer-redis-step3.mjs FILE [--require-pass]');
    process.exit(1);
  }
  const report = await verifyReceiptFiles(file, { requirePass: process.argv.includes('--require-pass') });
  console.log(JSON.stringify({
    schema: report.schema,
    state: report.state,
    assertions: report.assertions.length,
    verified: true,
    commit: report.source?.commit ?? null,
    dirty: report.source?.dirty ?? null,
  }));
}
