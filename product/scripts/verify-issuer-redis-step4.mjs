// Step 4 build provenance and strict RED-01..RED-16 correctness receipt verifier.
// Preserves Step 3 and SQLite receipts while refusing partial, skipped, unverified, or secret-bearing receipts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STEP3_BIN_DIR,
  computeStep3SourceHashes,
  readBinaryHashes,
  sha256,
  verifyReceiptFiles as verifyStep3ReceiptFiles,
} from './verify-issuer-redis-step3.mjs';

export const STEP4_BUILD_SCHEMA = 'tf-issuer-redis-step4-build-1';
export const STEP4_REPORT_SCHEMA = 'tf-issuer-redis-step4-1';
export const STEP4_BIN_DIR = 'product/rust/target/step4-redis/debug';
export const STEP4_RECOVERY_BIN_DIR = 'product/rust/target/step4-recovery/debug';
export const STEP4_IMAGES = [
  'tokenforge-product-toolchain:rust-1.89.0',
  'tokenforge-product:finals',
  'tokenforge-product-tls:finals',
  'node:24.22.1-bookworm-slim',
  'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe',
];
export const ALL_RED_IDS = Array.from({ length: 16 }, (_, i) => `RED-${String(i + 1).padStart(2, '0')}`);

const repoRootDefault = fileURLToPath(new URL('../../', import.meta.url));
const exact = (obj, keys) => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj));
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort());
};

export function assertNoSensitiveData(value, depth = 0) {
  assert.ok(depth <= 16, 'max receipt depth exceeded');
  if (typeof value === 'string') {
    assert.ok(
      !/-----BEGIN [^-]*PRIVATE KEY-----/i.test(value) &&
      value.length <= 2048,
      'unexpected private key or oversized raw dump in Step 4 receipt',
    );
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    assert.ok(
      !/^(?:token_b64url|token_b64|voucher_b64url|voucher_b64|private_key|cookie|admission_principal|authorization|password|secret|requests_json|response_json|responses_b64url|digest|body)$/i.test(k),
      `disallowed field in Step 4 receipt: ${k}`,
    );
    assertNoSensitiveData(v, depth + 1);
  }
}

export async function readStep4BinaryHashes(baseRoot = repoRootDefault) {
  const runtimeBins = await readBinaryHashes(baseRoot, STEP4_BIN_DIR, true);
  const recoveryBins = {
    'step4-fault-worker': sha256(await readFile(resolve(baseRoot, `${STEP4_RECOVERY_BIN_DIR}/examples/step4-fault-worker`))),
    'step4-redis-harness': sha256(await readFile(resolve(baseRoot, `${STEP4_RECOVERY_BIN_DIR}/examples/step4-redis-harness`))),
  };
  const untouchedDebug = await readBinaryHashes(baseRoot, 'product/rust/target/debug', false);
  return { runtimeBins, recoveryBins, untouchedDebug };
}

export function validateStep4BuildReceipt(build, { requireClean = false } = {}) {
  exact(build, [
    'schema',
    'built_at',
    'source',
    'runtime_target_dir',
    'recovery_target_dir',
    'recovery_features',
    'toolchain_image',
    'step4_runtime_binaries',
    'step4_recovery_binaries',
    'untouched_debug_binaries',
    'source_unchanged',
    'normal_binaries_unchanged',
  ]);
  assert.equal(build.schema, STEP4_BUILD_SCHEMA);
  assert.equal(build.runtime_target_dir, STEP4_BIN_DIR);
  assert.equal(build.recovery_target_dir, STEP4_RECOVERY_BIN_DIR);
  assert.equal(build.recovery_features, 'fault-injection');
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
  if (requireClean) assert.equal(build.source.dirty, false, 'clean source required for frozen Step 4 build');
  for (const field of ['rust_contracts_fixtures_sha256', 'runtime_scripts_web_control_sha256', 'product_source_sha256']) {
    assert.match(build.source[field], /^[a-f0-9]{64}$/);
  }
  exact(build.step4_runtime_binaries, ['admin', 'example-app', 'fixture', 'gateway', 'issuer']);
  exact(build.step4_recovery_binaries, ['step4-fault-worker', 'step4-redis-harness']);
  exact(build.untouched_debug_binaries, ['admin', 'example-app', 'gateway', 'issuer', 'operator']);
  for (const h of [
    ...Object.values(build.step4_runtime_binaries),
    ...Object.values(build.step4_recovery_binaries),
    ...Object.values(build.untouched_debug_binaries),
  ]) {
    assert.match(h, /^[a-f0-9]{64}$/);
  }
  for (const shared of ['admin', 'issuer', 'gateway', 'example-app']) {
    assert.notEqual(
      build.step4_runtime_binaries[shared],
      build.untouched_debug_binaries[shared],
      `isolated binary ${shared} must stay distinct from normal debug fallback`,
    );
  }
  return build;
}

export function validateStep4Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema',
    'at',
    'state',
    'source',
    'build',
    'images',
    'reused_evidence',
    'matrix',
    'diagnostic_attempts',
    'cleanup',
    'elapsed_ms',
    'failure',
  ]);
  assert.equal(report.schema, STEP4_REPORT_SCHEMA);
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(Array.isArray(report.diagnostic_attempts));
  assert.ok(Number.isFinite(report.elapsed_ms) && report.elapsed_ms >= 0);

  if (report.state === 'PASS') {
    assert.equal(report.failure, null);
    validateStep4BuildReceipt(report.build, { requireClean: true });
    exact(report.source, [
      'commit',
      'dirty',
      'rust_contracts_fixtures_sha256',
      'runtime_scripts_web_control_sha256',
      'product_source_sha256',
      'unchanged_at_finish',
      'normal_binaries_unchanged',
      'runtime_binaries_dir',
      'recovery_binaries_dir',
      'runtime_binaries',
      'recovery_binaries',
      'untouched_debug_binaries',
    ]);
    assert.equal(report.source.dirty, false);
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.normal_binaries_unchanged, true);
    assert.equal(report.source.runtime_binaries_dir, STEP4_BIN_DIR);
    assert.equal(report.source.recovery_binaries_dir, STEP4_RECOVERY_BIN_DIR);
    assert.equal(report.source.commit, report.build.source.commit);
    assert.equal(report.source.product_source_sha256, report.build.source.product_source_sha256);
    assert.deepEqual(report.source.runtime_binaries, report.build.step4_runtime_binaries);
    assert.deepEqual(report.source.recovery_binaries, report.build.step4_recovery_binaries);
    assert.deepEqual(report.source.untouched_debug_binaries, report.build.untouched_debug_binaries);

    exact(report.images, STEP4_IMAGES);
    for (const id of Object.values(report.images)) assert.match(id, /^sha256:[a-f0-9]{64}$/);
    assert.equal(report.images['tokenforge-product-toolchain:rust-1.89.0'], report.build.toolchain_image);

    exact(report.reused_evidence, ['step3_acceptance']);
    exact(report.reused_evidence.step3_acceptance, ['path', 'schema', 'commit', 'sha256', 'verified', 'covers']);
    assert.equal(report.reused_evidence.step3_acceptance.schema, 'tf-issuer-redis-step3-2');
    assert.match(report.reused_evidence.step3_acceptance.commit, /^[a-f0-9]{40}$/);
    assert.match(report.reused_evidence.step3_acceptance.sha256, /^[a-f0-9]{64}$/);
    assert.equal(report.reused_evidence.step3_acceptance.verified, true);
    assert.ok(report.reused_evidence.step3_acceptance.covers.includes('RED-04'));

    exact(report.matrix, ALL_RED_IDS);
    for (const id of ALL_RED_IDS) {
      const row = report.matrix[id];
      exact(row, ['id', 'status', 'layers', 'subcases', 'summary']);
      assert.equal(row.id, id);
      assert.equal(row.status, 'PASS', `${id} must be PASS for overall PASS`);
      assert.ok(Array.isArray(row.layers) && row.layers.length >= 1);
      assert.ok(Array.isArray(row.subcases) && row.subcases.length >= 1);
      for (const sc of row.subcases) {
        exact(sc, ['name', 'layer', 'passed', 'observed']);
        assert.equal(sc.passed, true, `${id} subcase ${sc.name} failed`);
        assert.ok(sc.observed && typeof sc.observed === 'object' && Object.keys(sc.observed).length >= 1);
      }
    }

    // Spot-check critical non-skippable invariants on high-risk rows
    assert.ok(report.matrix['RED-01'].subcases.some(s => s.layer === 'private-http-process' && s.observed.same_ack === true && s.observed.grants_count === 1));
    assert.ok(report.matrix['RED-02'].subcases.filter(s => s.observed.checkpoint === 'before-redis-response-dispatch' && s.observed.batch === 1).length === 3, 'RED-02 requires 3x before-redis-response-dispatch repeats on batch 1');
    assert.ok(report.matrix['RED-02'].subcases.filter(s => s.observed.checkpoint === 'before-redis-response-dispatch' && s.observed.batch === 5).length === 3, 'RED-02 requires 3x before-redis-response-dispatch repeats on batch 5');
    assert.ok(report.matrix['RED-02'].subcases.some(s => s.observed.checkpoint === 'mid-delivery' && s.observed.batch === 5 && s.observed.client_prefix_bytes === 64));
    assert.ok(report.matrix['RED-03'].subcases.some(s => s.observed.status_400 === 400 && s.observed.status_403 === 403 && s.observed.status_409 === 409));
    assert.ok(report.matrix['RED-05'].subcases.some(s => s.layer === 'component-injected-clock' && s.observed.voucher_expired_refund === 0));
    assert.ok(report.matrix['RED-05'].subcases.some(s => s.layer === 'real-wall-clock-http-process' && s.observed.old_token_redeemed_after_rollover === true));
    assert.ok(report.matrix['RED-06'].subcases.some(s => s.layer === 'docker-15-container-sigkill' && s.observed.sigkill === true && s.observed.reattached === true && s.observed.outage_redeemed_e === true));
    assert.ok(report.matrix['RED-07'].subcases.some(s => s.observed.outcome === 'redis-records-retired') && report.matrix['RED-07'].subcases.some(s => s.observed.outcome === 'local-anchor-sealed-history-lost'));
    assert.ok(report.matrix['RED-08'].subcases.some(s => s.layer === 'docker-15-container-coordinator' && s.observed.same_run_id_seq_regression_detected === true && s.observed.issuer_available === false));
    assert.ok(report.matrix['RED-09'].subcases.some(s => s.observed.pre_horizon_refused_exit === 78 && s.observed.sqlite_cross_backend_refused_exit === 78));
    assert.ok(report.matrix['RED-10'].subcases.some(s => s.observed.synthetic_max_grants_constant === 10000 && s.observed.capacity_refused === true));
    assert.ok(report.matrix['RED-10'].subcases.some(s => s.layer === 'real-noeviction-redis-oom-http' && s.observed.oom_status === 503 && s.observed.evicted_keys === 0 && s.observed.stays_faulted_after_free === true));
    assert.ok(report.matrix['RED-11'].subcases.some(s => s.observed.drained_waited_on_signing === true && s.observed.http_status === 503));
    assert.ok(report.matrix['RED-11'].subcases.some(s => s.observed.stale_resume_after_retired_status === 410 && s.observed.op_has_response === false));
    assert.ok(report.matrix['RED-12'].subcases.filter(s => s.layer === 'docker-separated-redis-containers').length >= 4);
    assert.ok(report.matrix['RED-13'].subcases.some(s => s.observed.parity_verified === true));
    assert.ok(report.matrix['RED-14'].subcases.some(s => s.layer === 'process-sigkill-after-phase3' && s.observed.sigkill === true && s.observed.anchor_terminal_faulted_before_retire === false && s.observed.restart_refused === true));
    assert.ok(report.matrix['RED-15'].subcases.some(s => s.observed.variants_tested === 6));
    assert.ok(report.matrix['RED-16'].subcases.some(s => s.observed.split_create_refused === true && s.observed.split_successor_refused === true));

    exact(report.cleanup, ['owned_prefixes', 'all_removed']);
    assert.equal(report.cleanup.all_removed, true);
    const pfxs = Object.keys(report.cleanup.owned_prefixes);
    assert.ok(pfxs.length >= 4);
    for (const pfx of pfxs) {
      assert.deepEqual(report.cleanup.owned_prefixes[pfx], { containers: 0, volumes: 0, networks: 0 });
    }
  }
  if (requirePass) assert.equal(report.state, 'PASS');
  return report;
}

export async function verifyStep4ReceiptFiles(reportPath, options = {}) {
  const raw = await readFile(reportPath, 'utf8');
  const stemSha = reportPath.endsWith('.json') ? reportPath.slice(0, -5) + '.sha256' : null;
  const dirSha = resolve(dirname(reportPath), 'report.sha256');
  const shaPath = stemSha && existsSync(stemSha) ? stemSha : dirSha;
  const expected = (await readFile(shaPath, 'utf8')).trim();
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.equal(sha256(Buffer.from(raw, 'utf8')), expected, 'Step 4 receipt checksum mismatch');
  return validateStep4Report(JSON.parse(raw), options);
}

export { computeStep3SourceHashes, verifyStep3ReceiptFiles };

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/verify-issuer-redis-step4.mjs')) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node product/scripts/verify-issuer-redis-step4.mjs FILE [--require-pass]');
    process.exit(1);
  }
  const r = await verifyStep4ReceiptFiles(file, { requirePass: process.argv.includes('--require-pass') });
  console.log(JSON.stringify({
    schema: r.schema,
    state: r.state,
    red_ids: Object.keys(r.matrix ?? {}).length,
    verified: true,
    commit: r.source?.commit ?? null,
    dirty: r.source?.dirty ?? null,
  }));
}
