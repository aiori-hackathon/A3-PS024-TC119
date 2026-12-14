// Strict Step 2 acceptance receipt verifier & secret/schema guard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertNoSensitiveData } from './verify-issuer-redis-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

export const STEP2_REPORT_SCHEMA = 'tf-demo-flow-step2-1';
export const STEP2_FOLLOWUP_REPORT_SCHEMA = 'tf-demo-flow-step2-2';
export const STEP2_V3_REPORT_SCHEMA = 'tf-demo-flow-step2-3';
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

export function validateStep2Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  const isFollowup = report.schema === STEP2_FOLLOWUP_REPORT_SCHEMA || report.schema === STEP2_V3_REPORT_SCHEMA;
  const isV3 = report.schema === STEP2_V3_REPORT_SCHEMA;
  assert.ok([STEP2_REPORT_SCHEMA, STEP2_FOLLOWUP_REPORT_SCHEMA, STEP2_V3_REPORT_SCHEMA].includes(report.schema), 'unsupported Step 2 report schema');
  exact(report, isFollowup ? [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'mixed_accounting_checks', 'retry_and_mutation_checks', 'committed_response_loss_recovery',
    'sdk_regression_checks', 'step4_carry_forward', 'live_r_15', 'live_s_14',
    'cleanup', 'elapsed_ms', 'failure',
  ] : [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'mixed_accounting_checks', 'retry_and_mutation_checks', 'live_r_15', 'live_s_14',
    'cleanup', 'elapsed_ms', 'failure',
  ], 'step2_report');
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

    exact(report.mixed_accounting_checks, [
      'legacy_then_voucher_refused',
      'voucher_then_legacy_refused',
      'concurrent_mixed_single_grant',
      'cross_mode_id_conflict',
      'wrong_mode_endpoints_refused',
      'exact_retries_preserved',
      'stale_schema_refused',
    ], 'mixed_accounting_checks');
    assert.ok(Object.values(report.mixed_accounting_checks).every(v => v === true));

    if (isFollowup) {
      exact(report.retry_and_mutation_checks, [
        'exact_retry_voucher_ack',
        'exact_retry_bind_issue',
        'dependency_uncertain_retry_none_preserved',
        'redis_pending_mutation_marker_refused',
      ], 'retry_and_mutation_checks');
      assert.equal(report.retry_and_mutation_checks.exact_retry_voucher_ack, true);
      assert.equal(report.retry_and_mutation_checks.exact_retry_bind_issue, true);
      assert.equal(report.retry_and_mutation_checks.dependency_uncertain_retry_none_preserved, true);
      const pm = report.retry_and_mutation_checks.redis_pending_mutation_marker_refused;
      exact(pm, ['passed', 'marker_detection_only', 'scope'], 'redis_pending_mutation_marker_refused');
      assert.equal(pm.passed, true);
      assert.equal(pm.marker_detection_only, true, 'must explicitly mark manual pending_mutation injection as marker detection only');
      assert.ok(typeof pm.scope === 'string' && pm.scope.length >= 16);

      exact(report.committed_response_loss_recovery, ['redis', 'sqlite'], 'committed_response_loss_recovery');
      for (const backend of ['redis', 'sqlite']) {
        const entry = report.committed_response_loss_recovery[backend];
        exact(entry, ['voucher_registration', 'bind_issuance'], `committed_response_loss_recovery.${backend}`);
        if (isV3) {
          exact(entry.voucher_registration, ['route', 'layer', 'passed', 'suppressed_commits', 'no_over_issuance_extra_admit_refused', 'identical_ack'], `${backend}.voucher_registration`);
          assert.equal(entry.voucher_registration.route, '/app/admit-voucher');
          assert.equal(entry.voucher_registration.passed, true);
          assert.ok(isNonNegInt(entry.voucher_registration.suppressed_commits) && entry.voucher_registration.suppressed_commits >= 1);
          assert.equal(entry.voucher_registration.no_over_issuance_extra_admit_refused, true);
          assert.equal(entry.voucher_registration.identical_ack, true);

          exact(entry.bind_issuance, ['route', 'layer', 'passed', 'suppressed_commits', 'no_duplicate_wallet_tokens', 'identical_signed_response', 'signing_count_measured'], `${backend}.bind_issuance`);
          assert.equal(entry.bind_issuance.route, '/v2/holder/bind-issue');
          assert.equal(entry.bind_issuance.passed, true);
          assert.ok(isNonNegInt(entry.bind_issuance.suppressed_commits) && entry.bind_issuance.suppressed_commits >= 1);
          assert.equal(entry.bind_issuance.no_duplicate_wallet_tokens, true);
          assert.equal(entry.bind_issuance.identical_signed_response, true);
          assert.equal(entry.bind_issuance.signing_count_measured, false);
        } else {
          exact(entry.voucher_registration, ['route', 'layer', 'passed', 'suppressed_commits', 'alloc_unchanged', 'identical_ack'], `${backend}.voucher_registration`);
          assert.equal(entry.voucher_registration.route, '/app/admit-voucher');
          assert.equal(entry.voucher_registration.passed, true);
          assert.ok(isNonNegInt(entry.voucher_registration.suppressed_commits) && entry.voucher_registration.suppressed_commits >= 1);
          assert.equal(entry.voucher_registration.alloc_unchanged, true);
          assert.equal(entry.voucher_registration.identical_ack, true);

          exact(entry.bind_issuance, ['route', 'layer', 'passed', 'suppressed_commits', 'no_duplicate_wallet_tokens', 'identical_signed_response', 'no_second_signing'], `${backend}.bind_issuance`);
          assert.equal(entry.bind_issuance.route, '/v2/holder/bind-issue');
          assert.equal(entry.bind_issuance.passed, true);
          assert.ok(isNonNegInt(entry.bind_issuance.suppressed_commits) && entry.bind_issuance.suppressed_commits >= 1);
          assert.equal(entry.bind_issuance.no_duplicate_wallet_tokens, true);
          assert.equal(entry.bind_issuance.identical_signed_response, true);
          assert.equal(entry.bind_issuance.no_second_signing, true);
        }
      }

      exact(report.sdk_regression_checks, ['passed', 'partial_admissions_retained_min', 'invalid_response_terminal_verified', 'interrupted_transport_exact_retry_verified', 'fixture_layer'], 'sdk_regression_checks');
      assert.equal(report.sdk_regression_checks.passed, true);
      assert.ok(isNonNegInt(report.sdk_regression_checks.partial_admissions_retained_min) && report.sdk_regression_checks.partial_admissions_retained_min >= 3);
      assert.equal(report.sdk_regression_checks.invalid_response_terminal_verified, true);
      assert.equal(report.sdk_regression_checks.interrupted_transport_exact_retry_verified, true);

      exact(report.step4_carry_forward, ['generation_retired_410_status', 'deferred_to_step'], 'step4_carry_forward');
      assert.equal(report.step4_carry_forward.generation_retired_410_status, 'UNIMPLEMENTED_FAILS_CLOSED_AT_PROTOCOL');
      assert.equal(report.step4_carry_forward.deferred_to_step, 4);
    } else {
      exact(report.retry_and_mutation_checks, [
        'response_loss_idempotent_voucher',
        'response_loss_idempotent_bind',
        'dependency_uncertain_retry_none_preserved',
        'redis_bind_partial_mutation_refused',
      ], 'retry_and_mutation_checks');
      assert.ok(Object.values(report.retry_and_mutation_checks).every(v => v === true));
    }

    const r = report.live_r_15;
    exact(r, [
      'backend', 'role_count', 'authority', 'issuer_available', 'common_egress',
      'ui_page_errors', 'ui_horizontal_overflow', 'sse_input_focus_preserved', 'refresh_preserves_state',
      'voucher_only_zero_tokens', 'get_tokens_zero_extra_charge', 'lazy_access_auto_issued',
      'expired_voucher_real_410_zero_refund', 'alias_refused', 'rollover_old_tokens_preserved_and_new_voucher',
      'holder_check_pass', 'observations', 'cleanup', 'elapsed_ms',
    ], 'live_r_15');
    assert.equal(r.backend, 'redis');
    assert.equal(r.role_count, 15);
    assert.equal(r.authority, 'ACTIVE');
    assert.equal(r.issuer_available, true);
    assert.equal(r.common_egress, true);
    assert.equal(r.ui_page_errors, 0);
    assert.equal(r.ui_horizontal_overflow, 0);
    for (const k of [
      'sse_input_focus_preserved', 'refresh_preserves_state', 'voucher_only_zero_tokens',
      'get_tokens_zero_extra_charge', 'lazy_access_auto_issued', 'expired_voucher_real_410_zero_refund',
      'alias_refused', 'rollover_old_tokens_preserved_and_new_voucher', 'holder_check_pass',
    ]) assert.equal(r[k], true, `live_r_15.${k} must be true`);
    assert.deepEqual(r.cleanup, { fence: true, removed: true });
    assert.ok(isNonNegInt(r.observations.after_voucher_only.origin_arrivals));
    assert.equal(r.observations.after_voucher_only.origin_arrivals, 0);
    assert.equal(r.observations.after_voucher_only.spends, 0);
    assert.ok(r.observations.final.origin_arrivals >= 7 && r.observations.final.spends === r.observations.final.origin_arrivals);

    const s = report.live_s_14;
    exact(s, [
      'backend', 'role_count', 'authority', 'issuer_available', 'common_egress',
      'ui_page_errors', 'voucher_only_zero_tokens', 'get_tokens_and_access', 'expired_voucher_real_410_zero_refund',
      'observations', 'cleanup', 'elapsed_ms',
    ], 'live_s_14');
    assert.equal(s.backend, 'sqlite');
    assert.equal(s.role_count, 14);
    assert.equal(s.authority, 'ACTIVE');
    assert.equal(s.issuer_available, true);
    assert.equal(s.common_egress, true);
    assert.equal(s.ui_page_errors, 0);
    assert.equal(s.voucher_only_zero_tokens, true);
    assert.equal(s.get_tokens_and_access, true);
    assert.equal(s.expired_voucher_real_410_zero_refund, true);
    assert.deepEqual(s.cleanup, { fence: true, removed: true });
    assert.equal(s.observations.after_voucher_only.origin_arrivals, 0);
    assert.ok(s.observations.final.origin_arrivals >= 1 && s.observations.final.spends === s.observations.final.origin_arrivals);

    assert.equal(report.cleanup.all_removed, true);
  }
  if (requirePass) assert.equal(report.state, 'PASS', `Step 2 report state must be PASS, got ${report.state}`);
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const path = process.argv[2];
  const requirePass = process.argv.includes('--require-pass');
  assert.ok(path, 'Usage: node product/scripts/verify-demo-flow-step2.mjs <report.json> [--require-pass]');
  const bytes = await readFile(path);
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  const shaPath = path.replace(/\.json$/, '.sha256');
  const expectedSha = (await readFile(shaPath, 'utf8')).trim();
  assert.equal(actualSha, expectedSha, 'report.sha256 mismatch');
  const parsed = validateStep2Report(JSON.parse(bytes.toString('utf8')), { requirePass });
  console.log(JSON.stringify({ verified: true, schema: parsed.schema, state: parsed.state, sha256: actualSha }));
}
