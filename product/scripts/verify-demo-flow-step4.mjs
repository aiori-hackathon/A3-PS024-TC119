// Strict Step 4 acceptance receipt verifier & secret/schema guard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertNoSensitiveData } from './verify-issuer-redis-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

export const STEP4_REPORT_SCHEMA = 'tf-demo-flow-step4-1';
export const STEP4_FOLLOWUP_REPORT_SCHEMA = 'tf-demo-flow-step4-2';
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

function validateModeStep4(m, backend, roleCount, label) {
  exact(m, [
    'backend', 'role_count', 'ui_page_errors', 'ui_horizontal_overflow',
    'issuer_outage_and_restart', 'replay_loss_and_recovery', 'cleanup', 'elapsed_ms',
  ], label);
  assert.equal(m.backend, backend);
  assert.equal(m.role_count, roleCount);
  assert.equal(m.ui_page_errors, 0);
  assert.equal(m.ui_horizontal_overflow, 0);

  const ir = m.issuer_outage_and_restart;
  exact(ir, [
    'outage_observed', 'token_redeemed_during_outage', 'acquisition_refused_during_outage',
    'reattached', 'core_and_store_identities_unchanged', 'issuer_container_replaced',
  ], `${label}.issuer_outage_and_restart`);
  for (const k of Object.keys(ir)) assert.equal(ir[k], true, `${label}.issuer_outage_and_restart.${k}`);

  const rl = m.replay_loss_and_recovery;
  exact(rl, [
    'replay_redis_replaced', 'authority_closed_on_loss', 'online_fence_complete',
    'old_gen_refused_during_loss', 'offline_locks_and_retire_completed', 'recovery_marker_phase',
    'service_and_schedule_preserved', 'exhausted_principal_stays_exhausted',
    'unused_principal_succeeds', 'retired_tokens_refused', 'old_voucher_410_generation_retired',
    'retired_deltas',
  ], `${label}.replay_loss_and_recovery`);
  assert.equal(rl.replay_redis_replaced, true);
  assert.equal(rl.authority_closed_on_loss, true);
  assert.equal(typeof rl.online_fence_complete, 'boolean');
  assert.equal(rl.old_gen_refused_during_loss, true);
  assert.equal(rl.offline_locks_and_retire_completed, true);
  assert.equal(rl.recovery_marker_phase, 'ACTIVATED');
  assert.equal(rl.service_and_schedule_preserved, true);
  assert.equal(rl.exhausted_principal_stays_exhausted, true);
  assert.equal(rl.unused_principal_succeeds, true);
  assert.equal(rl.retired_tokens_refused, true);
  assert.equal(rl.old_voucher_410_generation_retired, true);
  assert.deepEqual(rl.retired_deltas, { spends: 0, origin_arrivals: 0, origin_served: 0 });

  assert.deepEqual(m.cleanup, { fence: true, removed: true });
  assert.ok(isPosNum(m.elapsed_ms));
}

const IDENTITY_KEYS = [
  'generation_id', 'service_id', 'issuer_id', 'issuer_redis_id', 'issuer_redis_run_id',
  'replay_redis_id', 'replay_redis_run_id', 'a_id', 'b_id', 'origin_id', 'coordinator_id',
];

function validateIdentityShape(id, backend, label) {
  exact(id, IDENTITY_KEYS, label);
  for (const k of ['generation_id', 'service_id', 'issuer_id', 'replay_redis_id', 'replay_redis_run_id', 'a_id', 'b_id', 'origin_id', 'coordinator_id']) {
    assert.ok(typeof id[k] === 'string' && id[k].length > 0, `${label}.${k} must be non-empty string`);
  }
  if (backend === 'redis') {
    assert.ok(typeof id.issuer_redis_id === 'string' && id.issuer_redis_id.length > 0, `${label}.issuer_redis_id required`);
    assert.ok(typeof id.issuer_redis_run_id === 'string' && id.issuer_redis_run_id.length > 0, `${label}.issuer_redis_run_id required`);
  } else {
    assert.equal(id.issuer_redis_id, null, `${label}.issuer_redis_id must be null for sqlite`);
    assert.equal(id.issuer_redis_run_id, null, `${label}.issuer_redis_run_id must be null for sqlite`);
  }
}

function validateModeStep4V2(m, backend, roleCount, label) {
  exact(m, [
    'backend', 'role_count', 'ui_page_errors', 'ui_horizontal_overflow',
    'issuer_outage_and_restart', 'replay_loss_and_recovery', 'cleanup', 'elapsed_ms',
  ], label);
  assert.equal(m.backend, backend);
  assert.equal(m.role_count, roleCount);
  assert.equal(m.ui_page_errors, 0);
  assert.equal(m.ui_horizontal_overflow, 0);

  const ir = m.issuer_outage_and_restart;
  exact(ir, [
    'outage_observed', 'outage_redeem', 'outage_acquisition_refusal',
    'reattached', 'before_identity', 'after_restart_identity',
  ], `${label}.issuer_outage_and_restart`);
  assert.equal(ir.outage_observed, true);
  assert.equal(ir.reattached, true);
  exact(ir.outage_redeem, ['delivered', 'resource_body_verified', 'deltas'], `${label}.outage_redeem`);
  assert.equal(ir.outage_redeem.delivered, true);
  assert.equal(ir.outage_redeem.resource_body_verified, true);
  assert.deepEqual(ir.outage_redeem.deltas, { spends: 1, origin_arrivals: 1, origin_served: 1 });
  exact(ir.outage_acquisition_refusal, ['accepted', 'reason', 'retry', 'admission_status'], `${label}.outage_acquisition_refusal`);
  assert.equal(ir.outage_acquisition_refusal.accepted, false);
  assert.notEqual(ir.outage_acquisition_refusal.reason, 'VOUCHER_ACQUIRED');
  assert.ok(['DEPENDENCY_UNCERTAIN', 'TRANSPORT_UNCERTAIN', 'ADMISSION_DENIED', 'BUSY', 'UNAVAILABLE'].includes(ir.outage_acquisition_refusal.reason));
  assert.ok(['none', 'same-issuance'].includes(ir.outage_acquisition_refusal.retry));

  validateIdentityShape(ir.before_identity, backend, `${label}.before_identity`);
  validateIdentityShape(ir.after_restart_identity, backend, `${label}.after_restart_identity`);
  assert.notEqual(ir.after_restart_identity.issuer_id, ir.before_identity.issuer_id, `${label}: issuer container must be replaced`);
  for (const k of ['generation_id', 'service_id', 'a_id', 'b_id', 'origin_id', 'coordinator_id', 'replay_redis_id', 'replay_redis_run_id', 'issuer_redis_id', 'issuer_redis_run_id']) {
    assert.equal(ir.after_restart_identity[k], ir.before_identity[k], `${label}: ${k} must remain unchanged across issuer restart`);
  }

  const rl = m.replay_loss_and_recovery;
  exact(rl, [
    'replay_redis_replaced', 'authority_closed_on_loss', 'online_fence_complete', 'fence_reason',
    'old_gen_refused_during_loss', 'offline_locks_and_retire_completed', 'recovery_marker_phase',
    'after_replay_loss_identity', 'after_recovery_identity', 'schedule_before', 'schedule_after',
    'exhausted_principal_stays_exhausted', 'unused_principal_succeeds',
    'retired_a_check', 'retired_c_check',
  ], `${label}.replay_loss_and_recovery`);
  assert.equal(rl.replay_redis_replaced, true);
  assert.equal(rl.authority_closed_on_loss, true);
  assert.equal(rl.online_fence_complete, false, `${label}: online_fence_complete must be false when replay guard lost`);
  assert.equal(rl.fence_reason, 'replay-guard-lost');
  assert.equal(rl.old_gen_refused_during_loss, true);
  assert.equal(rl.offline_locks_and_retire_completed, true);
  assert.equal(rl.recovery_marker_phase, 'SYNCHRONIZED');
  assert.equal(rl.exhausted_principal_stays_exhausted, true);
  assert.equal(rl.unused_principal_succeeds, true);

  exact(rl.after_replay_loss_identity, ['before_id', 'before_run_id', 'after_id', 'after_run_id'], `${label}.after_replay_loss_identity`);
  assert.equal(rl.after_replay_loss_identity.before_id, ir.before_identity.replay_redis_id);
  assert.equal(rl.after_replay_loss_identity.before_run_id, ir.before_identity.replay_redis_run_id);
  assert.notEqual(rl.after_replay_loss_identity.after_id, rl.after_replay_loss_identity.before_id);
  assert.notEqual(rl.after_replay_loss_identity.after_run_id, rl.after_replay_loss_identity.before_run_id);

  validateIdentityShape(rl.after_recovery_identity, backend, `${label}.after_recovery_identity`);
  assert.notEqual(rl.after_recovery_identity.generation_id, ir.before_identity.generation_id);
  assert.equal(rl.after_recovery_identity.service_id, ir.before_identity.service_id);
  for (const k of ['coordinator_id', 'a_id', 'b_id', 'origin_id']) {
    assert.notEqual(rl.after_recovery_identity[k], ir.before_identity[k], `${label}: ${k} must be replaced on new generation`);
  }
  assert.equal(rl.after_recovery_identity.issuer_redis_id, ir.before_identity.issuer_redis_id);
  assert.equal(rl.after_recovery_identity.issuer_redis_run_id, ir.before_identity.issuer_redis_run_id);

  exact(rl.schedule_before, ['quota_anchor_ms', 'quota_period_ms'], `${label}.schedule_before`);
  exact(rl.schedule_after, ['quota_anchor_ms', 'quota_period_ms'], `${label}.schedule_after`);
  assert.deepEqual(rl.schedule_after, rl.schedule_before, `${label}: rolling schedule must be preserved`);

  for (const [rc, expectSpent, expectUnspent, expectVoucher, name] of [
    [rl.retired_a_check, true, true, false, 'retired_a_check'],
    [rl.retired_c_check, false, false, true, 'retired_c_check'],
  ]) {
    exact(rc, ['state', 'spent_status', 'unspent_nonce_status', 'old_voucher_status', 'spent_token', 'unspent_token', 'old_voucher', 'deltas'], `${label}.${name}`);
    assert.equal(rc.state, 'PASS');
    assert.deepEqual(rc.deltas, { spends: 0, origin_arrivals: 0, origin_served: 0 });
    assert.equal(rc.spent_status, expectSpent ? 'REFUSED' : 'NOT_TESTED');
    assert.equal(rc.unspent_nonce_status, expectUnspent ? 'REFUSED' : 'NOT_TESTED');
    assert.equal(rc.old_voucher_status, expectVoucher ? 'REFUSED_410' : 'NOT_TESTED');
    if (expectSpent) {
      assert.equal(rc.spent_token.stage, 'redeem');
      assert.equal(rc.spent_token.delivered, false);
      assert.equal(rc.spent_token.refused, true);
      assert.equal(rc.spent_token.transport_error, false);
      assert.ok(isNonNegInt(rc.spent_token.status));
    } else assert.equal(rc.spent_token, null);
    if (expectUnspent) {
      assert.equal(rc.unspent_token.stage, 'nonce');
      assert.equal(rc.unspent_token.delivered, false);
      assert.equal(rc.unspent_token.refused, true);
      assert.equal(rc.unspent_token.transport_error, false);
      assert.ok(isNonNegInt(rc.unspent_token.status));
    } else assert.equal(rc.unspent_token, null);
    if (expectVoucher) {
      assert.equal(rc.old_voucher.stage, 'bind_issue');
      assert.equal(rc.old_voucher.status, 410);
      assert.equal(rc.old_voucher.code, 'GENERATION_RETIRED');
      assert.equal(rc.old_voucher.delivered, false);
      assert.equal(rc.old_voucher.refused, true);
      assert.equal(rc.old_voucher.transport_error, false);
    } else assert.equal(rc.old_voucher, null);
  }

  assert.deepEqual(m.cleanup, { fence: true, removed: true });
  assert.ok(isPosNum(m.elapsed_ms));
}

export function validateStep4Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'fixture_checks', 'live_r_15', 'live_s_14', 'cleanup', 'elapsed_ms', 'failure',
  ], 'step4_report');

  assert.ok([STEP4_REPORT_SCHEMA, STEP4_FOLLOWUP_REPORT_SCHEMA].includes(report.schema), 'unsupported Step 4 receipt schema');
  const isV2 = report.schema === STEP4_FOLLOWUP_REPORT_SCHEMA;
  assert.ok(isIsoTimestamp(report.at), 'invalid timestamp');
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(isPosNum(report.elapsed_ms));

  if (report.state === 'PASS') {
    assert.equal(report.failure, null);
    assert.equal(report.source.executable_dirty, false, 'PASS requires clean executable/source files');
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.step5_release_unchanged, true);
    assert.equal(report.source.debug_binaries_unchanged, true);
    assert.match(report.source.commit, /^[a-f0-9]{40}$/);
    assert.equal(report.build.schema, DEMO_FLOW_BUILD_SCHEMA);
    assert.equal(report.build.target_dir, DEMO_FLOW_BIN_DIR);

    exact(report.browser, ['engine', 'executable_present', 'headless', 'viewport', 'human_visual_approval'], 'browser');
    assert.equal(report.browser.executable_present, true);
    assert.equal(report.browser.headless, true);
    assert.equal(report.browser.viewport, '1440x900');
    assert.equal(report.browser.human_visual_approval, false);

    if (isV2) {
      exact(report.fixture_checks, [
        'offline_lock_refusal_while_role_alive',
        'interrupted_staging_reuses_exact_candidate',
        'interrupted_startup_activation_and_adoption_reuse_exact_candidate',
        'repeated_g1_g2_g3_unique_candidate_paths',
        'pending_issuance_resumes_across_issuer_restart_without_extra_quota',
        'issuer_fault_and_history_loss_refuse_restart_and_recovery',
        'horizon_exhaustion_refuses_recovery',
        'canonical_400_semantic_vs_malformed_both_backends',
        'natural_quota_rollover_after_recovery_restores_allowance',
        'controller_step4_unit_checks',
      ], 'fixture_checks');
      assert.ok(Object.values(report.fixture_checks).every(v => v === true));
      validateModeStep4V2(report.live_r_15, 'redis', 15, 'live_r_15');
      validateModeStep4V2(report.live_s_14, 'sqlite', 14, 'live_s_14');
    } else {
      exact(report.fixture_checks, [
        'offline_lock_refusal_while_role_alive',
        'interrupted_staging_reuses_exact_candidate',
        'repeated_g1_g2_g3_unique_candidate_paths',
        'issuer_fault_and_history_loss_refuse_restart_and_recovery',
        'horizon_exhaustion_refuses_recovery',
        'old_voucher_410_vs_wrong_service_unknown_gen_malformed_400',
        'controller_step4_unit_checks',
      ], 'fixture_checks');
      assert.ok(Object.values(report.fixture_checks).every(v => v === true));

      validateModeStep4(report.live_r_15, 'redis', 15, 'live_r_15');
      validateModeStep4(report.live_s_14, 'sqlite', 14, 'live_s_14');
    }
    assert.equal(report.cleanup.all_removed, true);
  }
  if (requirePass) assert.equal(report.state, 'PASS', `Step 4 report state must be PASS, got ${report.state}`);
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const path = process.argv[2];
  const requirePass = process.argv.includes('--require-pass');
  assert.ok(path, 'Usage: node product/scripts/verify-demo-flow-step4.mjs <report.json> [--require-pass]');
  const bytes = await readFile(path);
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  const shaPath = path.replace(/\.json$/, '.sha256');
  const expectedSha = (await readFile(shaPath, 'utf8')).trim();
  assert.equal(actualSha, expectedSha, 'report.sha256 mismatch');
  const parsed = validateStep4Report(JSON.parse(bytes.toString('utf8')), { requirePass });
  console.log(JSON.stringify({ verified: true, schema: parsed.schema, state: parsed.state, sha256: actualSha }));
}
