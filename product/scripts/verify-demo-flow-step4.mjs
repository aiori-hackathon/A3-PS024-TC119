// Strict Step 4 acceptance receipt verifier & secret/schema guard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertNoSensitiveData } from './verify-issuer-redis-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

export const STEP4_REPORT_SCHEMA = 'tf-demo-flow-step4-1';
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

export function validateStep4Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'fixture_checks', 'live_r_15', 'live_s_14', 'cleanup', 'elapsed_ms', 'failure',
  ], 'step4_report');

  assert.equal(report.schema, STEP4_REPORT_SCHEMA);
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
