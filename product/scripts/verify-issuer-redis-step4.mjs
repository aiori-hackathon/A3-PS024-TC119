// Step 4 build provenance and strict RED-01..RED-16 correctness receipt verifier.
// Preserves Step 3 and SQLite receipts while refusing partial, skipped, unverified, or secret-bearing receipts.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeStep3SourceHashes,
  readBinaryHashes,
  sha256,
  validateStep3Report,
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
export const REQUIRED_STEP3_REUSED_COVERS = ['RED-04', 'RED-07-lost', 'RED-08-replacement'];
export const STEP4_RED02_SIGKILL_CHECKPOINTS = [
  'before-redis-reservation-dispatch',
  'after-redis-reservation-reply-unobserved',
  'sign-started',
  'sign-completed',
  'batch-signed',
  'before-redis-response-dispatch',
  'response-committed',
  'before-success-headers',
  'mid-delivery',
];
export const STEP4_RED12_INTERRUPTIONS = [
  'gateway-pause',
  'redis-restart',
  'coordinator-pause',
  'host-supervision-loss',
];

const repoRootDefault = fileURLToPath(new URL('../../', import.meta.url));
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosInt = v => isNonNegInt(v) && v >= 1;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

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
  ], 'build');
  assert.equal(build.schema, STEP4_BUILD_SCHEMA);
  assert.ok(isIsoTimestamp(build.built_at), 'invalid build.built_at');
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
  ], 'build.source');
  assert.match(build.source.commit, /^[a-f0-9]{40}$/);
  assert.equal(typeof build.source.dirty, 'boolean');
  if (requireClean) assert.equal(build.source.dirty, false, 'clean source required for frozen Step 4 build');
  for (const field of ['rust_contracts_fixtures_sha256', 'runtime_scripts_web_control_sha256', 'product_source_sha256']) {
    assert.match(build.source[field], /^[a-f0-9]{64}$/);
  }
  exact(build.step4_runtime_binaries, ['admin', 'example-app', 'fixture', 'gateway', 'issuer'], 'build.step4_runtime_binaries');
  exact(build.step4_recovery_binaries, ['step4-fault-worker', 'step4-redis-harness'], 'build.step4_recovery_binaries');
  exact(build.untouched_debug_binaries, ['admin', 'example-app', 'gateway', 'issuer', 'operator'], 'build.untouched_debug_binaries');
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

function indexUniqueSubcases(row, expectedCount) {
  const byName = new Map();
  const seenLayers = new Set();
  for (const sc of row.subcases) {
    exact(sc, ['name', 'layer', 'passed', 'observed'], `${row.id} subcase`);
    assert.ok(typeof sc.name === 'string' && sc.name.length > 0 && sc.name.length <= 128);
    assert.ok(typeof sc.layer === 'string' && sc.layer.length > 0 && sc.layer.length <= 64);
    assert.equal(sc.passed, true, `${row.id} subcase ${sc.name} failed`);
    assert.ok(sc.observed && typeof sc.observed === 'object' && !Array.isArray(sc.observed));
    assert.ok(!byName.has(sc.name), `${row.id} duplicate subcase ${sc.name}`);
    byName.set(sc.name, sc);
    seenLayers.add(sc.layer);
  }
  assert.equal(row.subcases.length, expectedCount, `${row.id} expected ${expectedCount} subcases, got ${row.subcases.length}`);
  assert.equal(new Set(row.layers).size, row.layers.length, `${row.id} duplicate row.layers entry`);
  assert.deepEqual(row.layers.slice().sort(), [...seenLayers].sort(), `${row.id} layers must match subcase layers`);
  return byName;
}

function verifyRed02Row(row) {
  const byName = indexUniqueSubcases(row, 26);
  const sigkillSeen = new Set();
  for (const batch of [1, 5]) {
    for (const pt of STEP4_RED02_SIGKILL_CHECKPOINTS) {
      const reps = pt === 'before-redis-response-dispatch' ? [1, 2, 3] : [1];
      for (const rep of reps) {
        const expectedName = `${pt}-b${batch}-r${rep}`;
        const sc = byName.get(expectedName);
        assert.ok(sc, `RED-02 missing SIGKILL subcase ${expectedName}`);
        assert.equal(sc.layer, 'process-sigkill-http', `${expectedName} wrong layer`);
        const obs = sc.observed;
        exact(
          obs,
          ['batch', 'checkpoint', 'repetition', 'sigkill', 'client_prefix_bytes', 'retry_sign_starts', 'origin_arrivals'],
          `RED-02.${expectedName}`,
        );
        assert.equal(obs.batch, batch);
        assert.equal(obs.checkpoint, pt);
        assert.equal(obs.repetition, rep);
        assert.equal(obs.sigkill, true, `${expectedName} must record sigkill=true`);
        assert.equal(obs.origin_arrivals, batch, `${expectedName} origin_arrivals must equal batch`);
        const preCompletion = ![
          'response-committed',
          'before-success-headers',
          'mid-delivery',
        ].includes(pt);
        assert.equal(obs.retry_sign_starts, preCompletion ? batch : 0, `${expectedName} unexpected retry_sign_starts`);
        assert.equal(obs.client_prefix_bytes, pt === 'mid-delivery' ? 64 : 0, `${expectedName} unexpected client_prefix_bytes`);
        const tupleKey = `${pt}|${batch}|${rep}`;
        assert.ok(!sigkillSeen.has(tupleKey), `RED-02 duplicate checkpoint tuple ${tupleKey}`);
        sigkillSeen.add(tupleKey);
      }
    }
  }
  assert.equal(sigkillSeen.size, 22);

  const terminals = [
    ['expired-during-signing', 410, 'EXPIRED', 410, false, 0],
    ['retired-during-signing', 410, 'GENERATION_RETIRED', 410, false, 0],
    ['pre-dispatch-storage-error-recovers', 503, 'DEPENDENCY_UNCERTAIN', 200, false, 2],
    ['post-commit-storage-error-latches', 503, 'DEPENDENCY_UNCERTAIN', 503, true, 0],
  ];
  for (const [name, status, code, retryStatus, faulted, arrivals] of terminals) {
    const sc = byName.get(name);
    assert.ok(sc, `RED-02 missing terminal/storage subcase ${name}`);
    assert.equal(sc.layer, 'process-http-terminal', `${name} wrong layer`);
    exact(sc.observed, ['status', 'code', 'retry_status', 'faulted', 'origin_arrivals'], `RED-02.${name}`);
    assert.equal(sc.observed.status, status);
    assert.equal(sc.observed.code, code);
    assert.equal(sc.observed.retry_status, retryStatus);
    assert.equal(sc.observed.faulted, faulted);
    assert.equal(sc.observed.origin_arrivals, arrivals);
  }
}

function verifyMatrixRows(report) {
  const step3Commit = report.reused_evidence.step3_acceptance.commit;

  // RED-01
  {
    const sc = indexUniqueSubcases(report.matrix['RED-01'], 1).get('private-http-drop-exact-retry-and-409-conflict');
    assert.ok(sc && sc.layer === 'private-http-process');
    exact(sc.observed, ['dropped_before_client_read', 'same_ack', 'grants_count', 'allocated', 'changed_status'], 'RED-01');
    assert.equal(sc.observed.dropped_before_client_read, true);
    assert.equal(sc.observed.same_ack, true);
    assert.equal(sc.observed.grants_count, 1);
    assert.equal(sc.observed.allocated, 2);
    assert.equal(sc.observed.changed_status, 409);
  }

  // RED-02
  verifyRed02Row(report.matrix['RED-02']);

  // RED-03
  {
    const sc = indexUniqueSubcases(report.matrix['RED-03'], 1).get('actual-validator-400-403-409-classifications');
    assert.ok(sc && sc.layer === 'issuer-http-process');
    exact(sc.observed, ['status_400', 'reg_400', 'status_403', 'wrong_voucher_403', 'status_409', 'original_response_preserved', 'allocated'], 'RED-03');
    assert.equal(sc.observed.status_400, 400);
    assert.equal(sc.observed.reg_400, 400);
    assert.equal(sc.observed.status_403, 403);
    assert.equal(sc.observed.wrong_voucher_403, 403);
    assert.equal(sc.observed.status_409, 409);
    assert.equal(sc.observed.original_response_preserved, true);
    assert.equal(sc.observed.allocated, 1);
  }

  // RED-04
  {
    const sc = indexUniqueSubcases(report.matrix['RED-04'], 1).get('alias-quota-and-independent-principal');
    assert.ok(sc && sc.layer === 'step3-reused-receipt');
    exact(sc.observed, ['commit', 'a_alias_refused', 'delivered_a', 'delivered_b', 'holder_check_state', 'spends'], 'RED-04');
    assert.equal(sc.observed.commit, step3Commit);
    assert.equal(sc.observed.a_alias_refused, true);
    assert.equal(sc.observed.delivered_a, 5);
    assert.equal(sc.observed.delivered_b, 1);
    assert.equal(sc.observed.holder_check_state, 'PASS');
    assert.equal(sc.observed.spends, 7);
  }

  // RED-05
  {
    const byName = indexUniqueSubcases(report.matrix['RED-05'], 2);
    const comp = byName.get('clock-expiry-no-refund-and-rollover-retry-parity');
    assert.ok(comp && comp.layer === 'component-injected-clock');
    exact(comp.observed, ['voucher_expired_refund', 'crossed_rollover_retry_parity'], 'RED-05.comp');
    assert.equal(comp.observed.voucher_expired_refund, 0);
    assert.equal(comp.observed.crossed_rollover_retry_parity, true);

    const wall = byName.get('real-wall-clock-rollover-old-token-and-epoch2');
    assert.ok(wall && wall.layer === 'real-wall-clock-http-process');
    exact(wall.observed, ['waited_real_ms', 'old_token_redeemed_after_rollover', 'epoch2_grant_accepted'], 'RED-05.wall');
    assert.ok(isPosInt(wall.observed.waited_real_ms) && wall.observed.waited_real_ms <= 20000);
    assert.equal(wall.observed.old_token_redeemed_after_rollover, true);
    assert.equal(wall.observed.epoch2_grant_accepted, true);
  }

  // RED-06
  {
    const sc = indexUniqueSubcases(report.matrix['RED-06'], 1).get('abrupt-sigkill-and-continuous-coordinator-reattach');
    assert.ok(sc && sc.layer === 'docker-15-container-sigkill');
    exact(
      sc.observed,
      ['sigkill', 'authority_during_outage', 'issuer_available_during_outage', 'outage_redeemed_e', 'reattached', 'c_acquired_after_reattach', 'a_refill_still_refused'],
      'RED-06',
    );
    assert.equal(sc.observed.sigkill, true);
    assert.equal(sc.observed.authority_during_outage, 'ACTIVE');
    assert.equal(sc.observed.issuer_available_during_outage, false);
    assert.equal(sc.observed.outage_redeemed_e, true);
    assert.equal(sc.observed.reattached, true);
    assert.equal(sc.observed.c_acquired_after_reattach, 5);
    assert.equal(sc.observed.a_refill_still_refused, true);
  }

  // RED-07
  {
    const byName = indexUniqueSubcases(report.matrix['RED-07'], 4);
    const comp = byName.get('component-eof-structural-and-anchor-write-fail-latches');
    assert.ok(comp && comp.layer === 'live-redis-component');
    exact(comp.observed, ['eof_and_structural_latch', 'anchor_fail_in_memory_latch'], 'RED-07.comp');
    assert.equal(comp.observed.eof_and_structural_latch, true);
    assert.equal(comp.observed.anchor_fail_in_memory_latch, true);

    const httpF = byName.get('http-storage-error-latches-fault-and-refuses-restart');
    assert.ok(httpF && httpF.layer === 'http-process-fault');
    exact(httpF.observed, ['status', 'code', 'faulted', 'restart_refused_exit_78'], 'RED-07.http');
    assert.equal(httpF.observed.status, 503);
    assert.equal(httpF.observed.code, 'DEPENDENCY_UNCERTAIN');
    assert.equal(httpF.observed.faulted, true);
    assert.equal(httpF.observed.restart_refused_exit_78, true);

    const intact = byName.get('intact-redis-faulted-retire-and-all-role-locks');
    assert.ok(intact && intact.layer === 'docker-separated-redis-containers');
    exact(intact.observed, ['outcome', 'origin_lock_blocked_premature_retire', 'ab_redeemed_during_fault'], 'RED-07.intact');
    assert.equal(intact.observed.outcome, 'redis-records-retired');
    assert.equal(intact.observed.origin_lock_blocked_premature_retire, true);
    assert.equal(intact.observed.ab_redeemed_during_fault, true);

    const lost = byName.get('lost-redis-history-sealed-reuse-step3');
    assert.ok(lost && lost.layer === 'step3-reused-receipt');
    exact(lost.observed, ['outcome', 'commit'], 'RED-07.lost');
    assert.equal(lost.observed.outcome, 'local-anchor-sealed-history-lost');
    assert.equal(lost.observed.commit, step3Commit);
  }

  // RED-08
  {
    const byName = indexUniqueSubcases(report.matrix['RED-08'], 2);
    const swap = byName.get('empty-replacement-redis-reuse-step3');
    assert.ok(swap && swap.layer === 'step3-reused-receipt');
    exact(swap.observed, ['commit', 'issuer_available_after_swap', 'b_refused'], 'RED-08.swap');
    assert.equal(swap.observed.commit, step3Commit);
    assert.equal(swap.observed.issuer_available_after_swap, false);
    assert.equal(swap.observed.b_refused, true);

    const seq = byName.get('same-run-id-write-seq-regression-detected-by-coordinator');
    assert.ok(seq && seq.layer === 'docker-15-container-coordinator');
    exact(
      seq.observed,
      ['same_run_id_seq_regression_detected', 'prev_write_seq', 'injected_write_seq', 'issuer_available', 'authority', 'valid_token_a_redeemed'],
      'RED-08.seq',
    );
    assert.equal(seq.observed.same_run_id_seq_regression_detected, true);
    assert.ok(isPosInt(seq.observed.prev_write_seq) && seq.observed.prev_write_seq >= 5);
    assert.ok(isNonNegInt(seq.observed.injected_write_seq) && seq.observed.injected_write_seq < seq.observed.prev_write_seq);
    assert.equal(seq.observed.issuer_available, false);
    assert.equal(seq.observed.authority, 'ACTIVE');
    assert.equal(seq.observed.valid_token_a_redeemed, true);
  }

  // RED-09
  {
    const sc = indexUniqueSubcases(report.matrix['RED-09'], 1).get('dual-loss-history-seal-pre-horizon-param-tamper-and-cross-backend-refusals');
    assert.ok(sc && sc.layer === 'docker-separated-offline-cli');
    exact(
      sc.observed,
      ['dual_loss_issuer_startup_exit', 'anchor_terminal_reason', 'sealed_restart_refused_exit', 'pre_horizon_refused_exit', 'param_tamper_quota_refused_exit', 'tamper_preserves_generation', 'sqlite_cross_backend_refused_exit'],
      'RED-09',
    );
    assert.equal(sc.observed.dual_loss_issuer_startup_exit, 78);
    assert.equal(sc.observed.anchor_terminal_reason, 'retired-history-lost');
    assert.equal(sc.observed.sealed_restart_refused_exit, 78);
    assert.equal(sc.observed.pre_horizon_refused_exit, 78);
    assert.equal(sc.observed.param_tamper_quota_refused_exit, 78);
    assert.equal(sc.observed.tamper_preserves_generation, true);
    assert.equal(sc.observed.sqlite_cross_backend_refused_exit, 78);
  }

  // RED-10
  {
    const byName = indexUniqueSubcases(report.matrix['RED-10'], 3);
    const cst = byName.get('max-grants-10000-and-max-generations-256-constants');
    assert.ok(cst && cst.layer === 'live-redis-constant-state');
    exact(cst.observed, ['synthetic_max_grants_constant', 'synthetic_max_generations_constant', 'capacity_refused', 'store_stays_healthy'], 'RED-10.const');
    assert.equal(cst.observed.synthetic_max_grants_constant, 10000);
    assert.equal(cst.observed.synthetic_max_generations_constant, 256);
    assert.equal(cst.observed.capacity_refused, true);
    assert.equal(cst.observed.store_stays_healthy, true);

    const compOom = byName.get('component-real-noeviction-redis-oom-latch');
    assert.ok(compOom && compOom.layer === 'live-redis-component-oom');
    exact(compOom.observed, ['evicted_keys', 'faulted_permanently'], 'RED-10.compOom');
    assert.equal(compOom.observed.evicted_keys, 0);
    assert.equal(compOom.observed.faulted_permanently, true);

    const httpOom = byName.get('live-http-max-grants-and-real-noeviction-oom');
    assert.ok(httpOom && httpOom.layer === 'real-noeviction-redis-oom-http');
    exact(
      httpOom.observed,
      ['max_grants_status', 'max_grants_code', 'oom_status', 'oom_code', 'redis_meta_faulted_during_oom', 'anchor_terminal_faulted', 'evicted_keys', 'stays_faulted_after_free'],
      'RED-10.httpOom',
    );
    assert.equal(httpOom.observed.max_grants_status, 503);
    assert.equal(httpOom.observed.max_grants_code, 'BUSY');
    assert.equal(httpOom.observed.oom_status, 503);
    assert.equal(httpOom.observed.oom_code, 'DEPENDENCY_UNCERTAIN');
    assert.equal(typeof httpOom.observed.redis_meta_faulted_during_oom, 'boolean');
    assert.equal(httpOom.observed.anchor_terminal_faulted, true);
    assert.equal(httpOom.observed.evicted_keys, 0);
    assert.equal(httpOom.observed.stays_faulted_after_free, true);
  }

  // RED-11
  {
    const byName = indexUniqueSubcases(report.matrix['RED-11'], 2);
    const drain = byName.get('authority-drain-waits-on-signing-worker');
    assert.ok(drain && drain.layer === 'managed-authority-process');
    exact(drain.observed, ['drained_waited_on_signing', 'active_work_before_drain', 'drain_elapsed_ms', 'http_status'], 'RED-11.drain');
    assert.equal(drain.observed.drained_waited_on_signing, true);
    assert.equal(drain.observed.active_work_before_drain, 1);
    assert.ok(isPosInt(drain.observed.drain_elapsed_ms) && drain.observed.drain_elapsed_ms >= 50);
    assert.equal(drain.observed.http_status, 503);

    const stale = byName.get('stale-paused-worker-refused-after-retired');
    assert.ok(stale && stale.layer === 'process-after-retired');
    exact(stale.observed, ['stale_resume_after_retired_status', 'error_code', 'op_state', 'op_has_response'], 'RED-11.stale');
    assert.equal(stale.observed.stale_resume_after_retired_status, 410);
    assert.equal(stale.observed.error_code, 'GENERATION_RETIRED');
    assert.equal(stale.observed.op_state, 'RESERVED');
    assert.equal(stale.observed.op_has_response, false);
  }

  // RED-12
  {
    const byName = indexUniqueSubcases(report.matrix['RED-12'], STEP4_RED12_INTERRUPTIONS.length);
    for (const interruption of STEP4_RED12_INTERRUPTIONS) {
      const sc = byName.get(interruption);
      assert.ok(sc, `RED-12 missing interruption ${interruption}`);
      assert.equal(sc.layer, 'docker-separated-redis-containers', `RED-12.${interruption} wrong layer`);
      const expectedKeys = interruption === 'redis-restart'
        ? ['gateways', 'authority', 'closed_read_refused', 'origin_arrivals', 'fence_complete']
        : ['gateways', 'authority', 'closed_read_refused', 'origin_arrivals'];
      exact(sc.observed, expectedKeys, `RED-12.${interruption}`);
      assert.deepEqual(sc.observed.gateways, [503, 503]);
      assert.equal(sc.observed.authority, 'CLOSED');
      assert.equal(sc.observed.closed_read_refused, true);
      assert.equal(sc.observed.origin_arrivals, 0);
      if (interruption === 'redis-restart') {
        assert.equal(sc.observed.fence_complete, false);
      }
    }
  }

  // RED-13
  {
    const sc = indexUniqueSubcases(report.matrix['RED-13'], 1).get('sqlite-vs-redis-allocation-reserved-parity');
    assert.ok(sc && sc.layer === 'live-redis-component');
    exact(sc.observed, ['parity_verified', 'stages'], 'RED-13');
    assert.equal(sc.observed.parity_verified, true);
    assert.deepEqual(sc.observed.stages, ['register', 'reserve', 'complete', 'cached-retry', 'reopen']);
  }

  // RED-14
  {
    const byName = indexUniqueSubcases(report.matrix['RED-14'], 2);
    const comp = byName.get('component-phase3-pending-mutation-survives-drop');
    assert.ok(comp && comp.layer === 'live-redis-component');
    exact(comp.observed, ['pending_mutation_blocks_open'], 'RED-14.comp');
    assert.equal(comp.observed.pending_mutation_blocks_open, true);

    const kill = byName.get('actual-sigkill-after-phase3-pending-mutation');
    assert.ok(kill && kill.layer === 'process-sigkill-after-phase3');
    exact(
      kill.observed,
      ['sigkill', 'pending_mutation_exists', 'anchor_terminal_faulted_before_retire', 'restart_refused', 'offline_retire_outcome'],
      'RED-14.kill',
    );
    assert.equal(kill.observed.sigkill, true);
    assert.equal(kill.observed.pending_mutation_exists, true);
    assert.equal(kill.observed.anchor_terminal_faulted_before_retire, false);
    assert.equal(kill.observed.restart_refused, true);
    assert.equal(kill.observed.offline_retire_outcome, 'RedisAndAnchorRetired');
  }

  // RED-15
  {
    const sc = indexUniqueSubcases(report.matrix['RED-15'], 1).get('deleted-alloc-dangling-indexes-and-mismatched-states');
    assert.ok(sc && sc.layer === 'live-redis-component');
    exact(sc.observed, ['variants_tested', 'all_refused_and_latched'], 'RED-15');
    assert.equal(sc.observed.variants_tested, 6);
    assert.equal(sc.observed.all_refused_and_latched, true);
  }

  // RED-16
  {
    const sc = indexUniqueSubcases(report.matrix['RED-16'], 1).get('split-anchor-create-enable-and-successor');
    assert.ok(sc && sc.layer === 'live-redis-fault-injection');
    exact(sc.observed, ['split_create_refused', 'split_enable_refused', 'split_successor_refused'], 'RED-16');
    assert.equal(sc.observed.split_create_refused, true);
    assert.equal(sc.observed.split_enable_refused, true);
    assert.equal(sc.observed.split_successor_refused, true);
  }
}

export function validateStep3ReuseBinding(report, { step3Report = null, step3RawSha256 = null } = {}) {
  const meta = report.reused_evidence?.step3_acceptance;
  exact(meta, ['path', 'schema', 'commit', 'sha256', 'verified', 'covers'], 'reused_evidence.step3_acceptance');
  assert.equal(meta.path, 'product/docs/step3-issuer-redis-acceptance-receipt.json');
  assert.equal(meta.schema, 'tf-issuer-redis-step3-2');
  assert.match(meta.commit, /^[a-f0-9]{40}$/);
  assert.match(meta.sha256, /^[a-f0-9]{64}$/);
  assert.equal(meta.verified, true);
  assert.deepEqual(meta.covers.slice().sort(), REQUIRED_STEP3_REUSED_COVERS.slice().sort(), 'reused Step 3 covers mismatch');

  if (step3RawSha256 !== null) {
    assert.equal(step3RawSha256, meta.sha256, 'referenced Step 3 receipt sha256 mismatch');
  }
  if (step3Report !== null) {
    validateStep3Report(step3Report, { requirePass: true });
    assert.equal(step3Report.schema, meta.schema);
    assert.equal(step3Report.source.commit, meta.commit, 'referenced Step 3 commit mismatch');
    const sc = step3Report.scenarios;
    const f = sc.redis_primary_15;
    const loss = sc.redis_store_loss_isolation;
    assert.ok(f && loss, 'Step 3 receipt missing expected scenario entries');
    assert.equal(f.a_alias_refused, true);
    assert.equal(f.delivered_a, 5);
    assert.equal(f.delivered_b, 1);
    assert.equal(f.holder_check_state, 'PASS');
    assert.equal(f.spends_before_restart, 7);
    assert.equal(loss.issuer_available_after_swap, false);
    assert.equal(loss.b_refused, true);
    assert.equal(loss.fence_complete, false);
    assert.equal(loss.healthy_offline_retire_exit_code, 78);
    assert.ok(loss.offline_retire_faulted_output.includes('local-anchor-sealed-history-lost'));
  }
}

export function validateStep4Report(report, { requirePass = false, step3Report = null, step3RawSha256 = null } = {}) {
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
  ], 'report');
  assert.equal(report.schema, STEP4_REPORT_SCHEMA);
  assert.ok(isIsoTimestamp(report.at), 'invalid report.at');
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(Array.isArray(report.diagnostic_attempts));
  assert.ok(isNonNegInt(report.elapsed_ms));

  if (report.state === 'PASS') {
    assert.ok(isPosInt(report.elapsed_ms), 'PASS report must record positive elapsed_ms');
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
    ], 'report.source');
    assert.equal(report.source.dirty, false);
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.normal_binaries_unchanged, true);
    assert.equal(report.source.runtime_binaries_dir, STEP4_BIN_DIR);
    assert.equal(report.source.recovery_binaries_dir, STEP4_RECOVERY_BIN_DIR);
    assert.equal(report.source.commit, report.build.source.commit);
    assert.equal(report.source.rust_contracts_fixtures_sha256, report.build.source.rust_contracts_fixtures_sha256);
    assert.equal(report.source.runtime_scripts_web_control_sha256, report.build.source.runtime_scripts_web_control_sha256);
    assert.equal(report.source.product_source_sha256, report.build.source.product_source_sha256);
    assert.deepEqual(report.source.runtime_binaries, report.build.step4_runtime_binaries);
    assert.deepEqual(report.source.recovery_binaries, report.build.step4_recovery_binaries);
    assert.deepEqual(report.source.untouched_debug_binaries, report.build.untouched_debug_binaries);

    exact(report.images, STEP4_IMAGES, 'report.images');
    for (const id of Object.values(report.images)) assert.match(id, /^sha256:[a-f0-9]{64}$/);
    assert.equal(report.images['tokenforge-product-toolchain:rust-1.89.0'], report.build.toolchain_image);

    exact(report.reused_evidence, ['step3_acceptance'], 'report.reused_evidence');
    validateStep3ReuseBinding(report, { step3Report, step3RawSha256 });

    exact(report.matrix, ALL_RED_IDS, 'report.matrix');
    for (const id of ALL_RED_IDS) {
      const row = report.matrix[id];
      exact(row, ['id', 'status', 'layers', 'subcases', 'summary'], `matrix.${id}`);
      assert.equal(row.id, id);
      assert.equal(row.status, 'PASS', `${id} must be PASS for overall PASS`);
      assert.ok(typeof row.summary === 'string' && row.summary.length > 0 && row.summary.length <= 240);
      assert.ok(Array.isArray(row.layers) && row.layers.length >= 1);
      assert.ok(Array.isArray(row.subcases) && row.subcases.length >= 1);
    }
    verifyMatrixRows(report);

    exact(report.cleanup, ['owned_prefixes', 'all_removed'], 'report.cleanup');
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

export async function verifyStep4ReceiptFiles(reportPath, { repoRoot = repoRootDefault, ...options } = {}) {
  const raw = await readFile(reportPath, 'utf8');
  const stemSha = reportPath.endsWith('.json') ? reportPath.slice(0, -5) + '.sha256' : null;
  const dirSha = resolve(dirname(reportPath), 'report.sha256');
  const shaPath = stemSha && existsSync(stemSha) ? stemSha : dirSha;
  const expected = (await readFile(shaPath, 'utf8')).trim();
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.equal(sha256(Buffer.from(raw, 'utf8')), expected, 'Step 4 receipt checksum mismatch');
  const report = JSON.parse(raw);

  let step3Report = null;
  let step3RawSha256 = null;
  if (report.state === 'PASS' || options.requirePass) {
    const refPath = report?.reused_evidence?.step3_acceptance?.path;
    assert.equal(refPath, 'product/docs/step3-issuer-redis-acceptance-receipt.json', 'unexpected Step 3 reused receipt path');
    const step3Abs = resolve(repoRoot, refPath);
    const step3Raw = await readFile(step3Abs, 'utf8');
    step3RawSha256 = sha256(Buffer.from(step3Raw, 'utf8'));
    step3Report = await verifyStep3ReceiptFiles(step3Abs, { requirePass: true });
  }
  return validateStep4Report(report, { ...options, step3Report, step3RawSha256 });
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
