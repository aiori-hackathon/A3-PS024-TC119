// Strict Step 5 acceptance receipt verifier & secret/schema guard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertNoSensitiveData } from './verify-issuer-redis-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

export const STEP5_REPORT_SCHEMA = 'tf-demo-flow-step5-1';
export const STEP5_FOLLOWUP_REPORT_SCHEMA = 'tf-demo-flow-step5-2';
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

function validateModeStep5(m, backend, roleCount, label) {
  exact(m, [
    'backend', 'role_count', 'ui_page_errors', 'ui_horizontal_overflow',
    'timeline_rows', 'events_total', 'events_dropped', 'native_service_events_unattributed',
    'status_badges_observed', 'filters_worked_live',
    'acquisition_and_access_ok', 'holder_and_race_ok', 'recovery_ok',
    'cleanup', 'elapsed_ms',
  ], label);
  assert.equal(m.backend, backend);
  assert.equal(m.role_count, roleCount);
  assert.equal(m.ui_page_errors, 0);
  assert.equal(m.ui_horizontal_overflow, 0);
  assert.ok(isNonNegInt(m.timeline_rows) && m.timeline_rows > 0 && m.timeline_rows <= 200, `${label}.timeline_rows must be 1..200`);
  assert.ok(isNonNegInt(m.events_total) && m.events_total >= m.timeline_rows);
  assert.ok(isNonNegInt(m.events_dropped));
  assert.equal(m.native_service_events_unattributed, true);
  assert.ok(Array.isArray(m.status_badges_observed) && m.status_badges_observed.includes('CONFIRMED') && m.status_badges_observed.includes('REFUSED') && m.status_badges_observed.includes('INFO'));
  assert.equal(m.filters_worked_live, true);
  assert.equal(m.acquisition_and_access_ok, true);
  assert.equal(m.holder_and_race_ok, true);
  assert.equal(m.recovery_ok, true);
  assert.deepEqual(m.cleanup, { fence: true, removed: true });
  assert.ok(isPosNum(m.elapsed_ms));
}

export function validateStep5Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  const isFollowup = report?.schema === STEP5_FOLLOWUP_REPORT_SCHEMA;
  if (isFollowup) {
    exact(report, [
      'schema', 'at', 'state', 'source', 'build', 'browser',
      'live_campaign_rerun', 'preserved_live_receipt',
      'unit_checks', 'ui_fixture_checks', 'elapsed_ms', 'failure',
    ], 'step5_followup_report');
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
      assert.equal(report.live_campaign_rerun, false);
      exact(report.preserved_live_receipt, ['path', 'schema', 'sha256'], 'preserved_live_receipt');
      assert.equal(report.preserved_live_receipt.schema, STEP5_REPORT_SCHEMA);
      assert.match(report.preserved_live_receipt.sha256, /^[a-f0-9]{64}$/);
      exact(report.browser, ['engine', 'executable_present', 'headless', 'viewport', 'human_visual_approval'], 'browser');
      assert.equal(report.browser.executable_present, true);
      assert.equal(report.browser.headless, true);
      assert.equal(report.browser.viewport, '1440x900');
      assert.equal(report.browser.human_visual_approval, false);
      exact(report.unit_checks, ['timeline_unit_checks', 'monotonic_wall_jump_verified', 'failed_vs_refused_distinct'], 'unit_checks');
      for (const k of Object.keys(report.unit_checks)) assert.equal(report.unit_checks[k], true, `unit_checks.${k}`);
      exact(report.ui_fixture_checks, [
        'unchanged_snapshot_no_duplicate_no_action',
        'real_sse_disconnect_reconnect_with_missed_events',
        'sse_reconnect_new_connection_observed',
        'sse_reconnect_no_action_no_duplicate_preserves_filters_and_input',
        'sse_reconnect_preserves_paused_autoscroll',
        'stale_revision_frame_ignored',
        'failed_badge_distinct_from_refused_and_filterable',
        'ring_buffer_200_and_drop_count_preserved_across_filters',
        'dynamic_text_escaped_no_secret_exposure',
        'ui_page_errors',
        'ui_horizontal_overflow',
      ], 'ui_fixture_checks');
      for (const k of [
        'unchanged_snapshot_no_duplicate_no_action',
        'real_sse_disconnect_reconnect_with_missed_events',
        'sse_reconnect_new_connection_observed',
        'sse_reconnect_no_action_no_duplicate_preserves_filters_and_input',
        'sse_reconnect_preserves_paused_autoscroll',
        'stale_revision_frame_ignored',
        'failed_badge_distinct_from_refused_and_filterable',
        'ring_buffer_200_and_drop_count_preserved_across_filters',
        'dynamic_text_escaped_no_secret_exposure',
      ]) assert.equal(report.ui_fixture_checks[k], true, `ui_fixture_checks.${k}`);
      assert.equal(report.ui_fixture_checks.ui_page_errors, 0);
      assert.equal(report.ui_fixture_checks.ui_horizontal_overflow, 0);
    }
    if (requirePass) assert.equal(report.state, 'PASS', `Step 5 report state must be PASS, got ${report.state}`);
    return report;
  }

  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'unit_checks', 'ui_fixture_checks', 'live_r_15', 'live_s_14',
    'cleanup', 'elapsed_ms', 'failure',
  ], 'step5_report');

  assert.equal(report.schema, STEP5_REPORT_SCHEMA);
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

    exact(report.unit_checks, ['timeline_unit_checks'], 'unit_checks');
    assert.equal(report.unit_checks.timeline_unit_checks, true);

    exact(report.ui_fixture_checks, [
      'filters_all_source_category_service_unattributed',
      'ring_buffer_200_and_drop_count_preserved_across_filters',
      'autoscroll_edge_pause_resume_and_disable',
      'sse_reconnect_no_duplicate_no_action_preserves_filters_and_input',
      'dynamic_text_escaped_no_secret_exposure',
      'ui_page_errors',
      'ui_horizontal_overflow',
    ], 'ui_fixture_checks');
    for (const k of [
      'filters_all_source_category_service_unattributed',
      'ring_buffer_200_and_drop_count_preserved_across_filters',
      'autoscroll_edge_pause_resume_and_disable',
      'sse_reconnect_no_duplicate_no_action_preserves_filters_and_input',
      'dynamic_text_escaped_no_secret_exposure',
    ]) assert.equal(report.ui_fixture_checks[k], true, `ui_fixture_checks.${k}`);
    assert.equal(report.ui_fixture_checks.ui_page_errors, 0);
    assert.equal(report.ui_fixture_checks.ui_horizontal_overflow, 0);

    validateModeStep5(report.live_r_15, 'redis', 15, 'live_r_15');
    validateModeStep5(report.live_s_14, 'sqlite', 14, 'live_s_14');
    assert.equal(report.cleanup.all_removed, true);
  }
  if (requirePass) assert.equal(report.state, 'PASS', `Step 5 report state must be PASS, got ${report.state}`);
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const path = process.argv[2];
  const requirePass = process.argv.includes('--require-pass');
  assert.ok(path, 'Usage: node product/scripts/verify-demo-flow-step5.mjs <report.json> [--require-pass]');
  const bytes = await readFile(path);
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  const shaPath = path.replace(/\.json$/, '.sha256');
  const expectedSha = (await readFile(shaPath, 'utf8')).trim();
  assert.equal(actualSha, expectedSha, 'report.sha256 mismatch');
  const parsed = validateStep5Report(JSON.parse(bytes.toString('utf8')), { requirePass });
  console.log(JSON.stringify({ verified: true, schema: parsed.schema, state: parsed.state, sha256: actualSha }));
}
