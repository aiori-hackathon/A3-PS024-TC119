// Strict Step 6 final combined integration receipt verifier & secret/schema guard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertNoSensitiveData } from './verify-issuer-redis-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

export const STEP6_REPORT_SCHEMA = 'tf-demo-flow-step6-1';
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

function validateModeStep6(m, backend, roleCount, label) {
  exact(m, [
    'backend', 'role_count', 'ui_page_errors', 'ui_horizontal_overflow',
    'start_and_shared_proxy', 'voucher_then_tokens_then_access',
    'exhausted_refused_and_other_client_succeeds',
    'holder_protection', 'same_token_race',
    'issuer_restart_and_recovery', 'timeline_checks',
    'cleanup', 'elapsed_ms',
  ], label);
  assert.equal(m.backend, backend);
  assert.equal(m.role_count, roleCount);
  assert.equal(m.ui_page_errors, 0);
  assert.equal(m.ui_horizontal_overflow, 0);
  assert.equal(m.start_and_shared_proxy, true);
  assert.equal(m.exhausted_refused_and_other_client_succeeds, true);

  exact(m.voucher_then_tokens_then_access, [
    'voucher_spends', 'tokens_spends', 'access_spends', 'access_arrivals', 'access_served', 'resource_body_verified',
  ], `${label}.voucher_then_tokens_then_access`);
  assert.equal(m.voucher_then_tokens_then_access.voucher_spends, 0);
  assert.equal(m.voucher_then_tokens_then_access.tokens_spends, 0);
  assert.equal(m.voucher_then_tokens_then_access.access_spends, 1);
  assert.equal(m.voucher_then_tokens_then_access.access_arrivals, 1);
  assert.equal(m.voucher_then_tokens_then_access.access_served, 1);
  assert.equal(m.voucher_then_tokens_then_access.resource_body_verified, true);

  exact(m.holder_protection, ['probe', 'owner', 'deltas_probe', 'deltas_owner'], `${label}.holder_protection`);
  assert.equal(m.holder_protection.probe, 'REFUSED_WITHOUT_SPEND');
  assert.equal(m.holder_protection.owner, 'DELIVERED');
  assert.deepEqual(m.holder_protection.deltas_probe, { spends: 0, origin_arrivals: 0, origin_served: 0 });
  assert.deepEqual(m.holder_protection.deltas_owner, { spends: 1, origin_arrivals: 1, origin_served: 1 });

  exact(m.same_token_race, ['winner_status', 'loser_status', 'loser_code', 'deltas'], `${label}.same_token_race`);
  assert.equal(m.same_token_race.winner_status, 200);
  assert.equal(m.same_token_race.loser_status, 403);
  assert.equal(m.same_token_race.loser_code, 'ALREADY_SPENT');
  assert.deepEqual(m.same_token_race.deltas, { spends: 1, origin_arrivals: 1, origin_served: 1 });

  exact(m.issuer_restart_and_recovery, [
    'issuer_reattached', 'replay_lost_closed', 'online_fence_complete',
    'recovery_phase', 'retired_voucher_status', 'retired_voucher_code', 'retired_deltas',
  ], `${label}.issuer_restart_and_recovery`);
  assert.equal(m.issuer_restart_and_recovery.issuer_reattached, true);
  assert.equal(m.issuer_restart_and_recovery.replay_lost_closed, true);
  assert.equal(m.issuer_restart_and_recovery.online_fence_complete, false);
  assert.equal(m.issuer_restart_and_recovery.recovery_phase, 'SYNCHRONIZED');
  assert.equal(m.issuer_restart_and_recovery.retired_voucher_status, 410);
  assert.equal(m.issuer_restart_and_recovery.retired_voucher_code, 'GENERATION_RETIRED');
  assert.deepEqual(m.issuer_restart_and_recovery.retired_deltas, { spends: 0, origin_arrivals: 0, origin_served: 0 });

  exact(m.timeline_checks, ['rows', 'native_service_events_unattributed', 'filters_worked'], `${label}.timeline_checks`);
  assert.ok(isNonNegInt(m.timeline_checks.rows) && m.timeline_checks.rows > 0 && m.timeline_checks.rows <= 200);
  assert.equal(m.timeline_checks.native_service_events_unattributed, true);
  assert.equal(m.timeline_checks.filters_worked, true);

  assert.deepEqual(m.cleanup, { fence: true, removed: true });
  assert.ok(isPosNum(m.elapsed_ms));
}

export function validateStep6Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'manual_and_deferred', 'referenced_step_receipts',
    'unit_and_cli_checks', 'live_r_15', 'live_s_14',
    'cleanup', 'elapsed_ms', 'failure',
  ], 'step6_report');

  assert.equal(report.schema, STEP6_REPORT_SCHEMA);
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

    exact(report.manual_and_deferred, ['human_visual_approval', 'timed_human_rehearsal', 'offline_bundle', 'fallback_video', 'main_merge'], 'manual_and_deferred');
    assert.equal(report.manual_and_deferred.human_visual_approval, false);
    assert.equal(report.manual_and_deferred.timed_human_rehearsal, 'PENDING');
    assert.equal(report.manual_and_deferred.offline_bundle, 'DEFERRED');
    assert.equal(report.manual_and_deferred.fallback_video, 'DEFERRED');
    assert.equal(report.manual_and_deferred.main_merge, 'DEFERRED');

    exact(report.referenced_step_receipts, ['step2', 'step3', 'step4', 'step5_live', 'step5_followup'], 'referenced_step_receipts');
    for (const [k, item] of Object.entries(report.referenced_step_receipts)) {
      exact(item, ['path', 'schema', 'sha256'], `referenced_step_receipts.${k}`);
      assert.match(item.sha256, /^[a-f0-9]{64}$/);
    }

    exact(report.unit_and_cli_checks, ['step6_unit_checks', 'cli_startup_and_restart_verified', 'lock_and_stale_binary_refusal_verified'], 'unit_and_cli_checks');
    for (const k of Object.keys(report.unit_and_cli_checks)) assert.equal(report.unit_and_cli_checks[k], true, `unit_and_cli_checks.${k}`);

    validateModeStep6(report.live_r_15, 'redis', 15, 'live_r_15');
    validateModeStep6(report.live_s_14, 'sqlite', 14, 'live_s_14');
    assert.equal(report.cleanup.all_removed, true);
  }
  if (requirePass) assert.equal(report.state, 'PASS', `Step 6 report state must be PASS, got ${report.state}`);
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const path = process.argv[2];
  const requirePass = process.argv.includes('--require-pass');
  assert.ok(path, 'Usage: node product/scripts/verify-demo-flow-step6.mjs <report.json> [--require-pass]');
  const bytes = await readFile(path);
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  const shaPath = path.replace(/\.json$/, '.sha256');
  const expectedSha = (await readFile(shaPath, 'utf8')).trim();
  assert.equal(actualSha, expectedSha, 'report.sha256 mismatch');
  const parsed = validateStep6Report(JSON.parse(bytes.toString('utf8')), { requirePass });
  console.log(JSON.stringify({ verified: true, schema: parsed.schema, state: parsed.state, sha256: actualSha }));
}
