// Strict Step 3 acceptance receipt verifier & secret/schema guard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { assertNoSensitiveData } from './verify-issuer-redis-step5.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

export const STEP3_REPORT_SCHEMA = 'tf-demo-flow-step3-1';
export const STEP3_FOLLOWUP_REPORT_SCHEMA = 'tf-demo-flow-step3-2';
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

function validateRaceEntry(entry, label) {
  exact(entry, ['client', 'state', 'a', 'b', 'deltas'], label);
  assert.equal(entry.state, 'PASS', `${label}.state must be PASS`);
  assert.ok(['A', 'B', 'C', 'D', 'E'].includes(entry.client));
  exact(entry.a, ['status', 'gateway', 'delivered', 'code'], `${label}.a`);
  exact(entry.b, ['status', 'gateway', 'delivered', 'code'], `${label}.b`);
  assert.equal(entry.a.gateway, 'a');
  assert.equal(entry.b.gateway, 'b');
  const slots = [entry.a, entry.b];
  assert.equal(slots.filter(s => s.delivered && s.status === 200 && s.code === 'RESOURCE_DELIVERED').length, 1, `${label} must have exactly 1 winner`);
  assert.equal(slots.filter(s => !s.delivered && s.status === 403 && s.code === 'ALREADY_SPENT').length, 1, `${label} must have exactly 1 ALREADY_SPENT`);
  assert.deepEqual(entry.deltas, { spends: 1, origin_arrivals: 1, origin_served: 1 }, `${label}.deltas must be +1/+1/+1`);
}

function validateHolderAttempt(h, label, requireServedDeltas) {
  const keys = ['state', 'probe', 'owner', 'spends_delta_probe', 'arrivals_delta_probe', 'spends_delta_owner', 'arrivals_delta_owner', ...(requireServedDeltas ? ['served_delta_probe', 'served_delta_owner'] : [])];
  exact(h, keys, label);
  assert.equal(h.state, 'PASS');
  assert.equal(h.probe, 'REFUSED_WITHOUT_SPEND');
  assert.equal(h.owner, 'DELIVERED');
  assert.equal(h.spends_delta_probe, 0);
  assert.equal(h.arrivals_delta_probe, 0);
  assert.equal(h.spends_delta_owner, 1);
  assert.equal(h.arrivals_delta_owner, 1);
  if (requireServedDeltas) {
    assert.equal(h.served_delta_probe, 0);
    assert.equal(h.served_delta_owner, 1);
  }
}

export function validateStep3Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'fixture_checks', 'live_r_15', 'live_s_14', 'cleanup', 'elapsed_ms', 'failure',
  ], 'step3_report');

  const isFollowup = report.schema === STEP3_FOLLOWUP_REPORT_SCHEMA;
  assert.ok([STEP3_REPORT_SCHEMA, STEP3_FOLLOWUP_REPORT_SCHEMA].includes(report.schema), 'unsupported Step 3 report schema');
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

    exact(report.fixture_checks, ['sdk_race_and_holder_checks', 'controller_step3_checks', 'proxy_slot_routing_checks'], 'fixture_checks');
    assert.ok(Object.values(report.fixture_checks).every(v => v === true));

    const r = report.live_r_15;
    exact(r, [
      'backend', 'role_count', 'authority', 'issuer_available', 'common_egress',
      'ui_page_errors', 'ui_horizontal_overflow', 'holder_protection_attempts',
      'same_token_races', 'observations', 'cleanup', 'elapsed_ms',
    ], 'live_r_15');
    assert.equal(r.backend, 'redis');
    assert.equal(r.role_count, 15);
    assert.equal(r.authority, 'ACTIVE');
    assert.equal(r.issuer_available, true);
    assert.equal(r.common_egress, true);
    assert.equal(r.ui_page_errors, 0);
    assert.equal(r.ui_horizontal_overflow, 0);
    assert.ok(Array.isArray(r.holder_protection_attempts) && r.holder_protection_attempts.length >= 2);
    r.holder_protection_attempts.forEach((h, idx) => validateHolderAttempt(h, `live_r_15.holder_protection_attempts[${idx}]`, isFollowup));
    assert.ok(Array.isArray(r.same_token_races) && r.same_token_races.length >= 2);
    r.same_token_races.forEach((entry, idx) => validateRaceEntry(entry, `live_r_15.same_token_races[${idx}]`));
    assert.ok(isNonNegInt(r.observations.final.origin_arrivals) && r.observations.final.origin_arrivals >= 4);
    assert.equal(r.observations.final.origin_served, r.observations.final.origin_arrivals);
    assert.equal(r.observations.final.spends, r.observations.final.origin_arrivals);
    assert.deepEqual(r.cleanup, { fence: true, removed: true });

    const s = report.live_s_14;
    exact(s, [
      'backend', 'role_count', 'authority', 'issuer_available', 'common_egress',
      'ui_page_errors', 'holder_protection', 'same_token_race', 'observations', 'cleanup', 'elapsed_ms',
    ], 'live_s_14');
    assert.equal(s.backend, 'sqlite');
    assert.equal(s.role_count, 14);
    assert.equal(s.authority, 'ACTIVE');
    assert.equal(s.issuer_available, true);
    assert.equal(s.common_egress, true);
    assert.equal(s.ui_page_errors, 0);
    validateHolderAttempt(s.holder_protection, 'live_s_14.holder_protection', isFollowup);
    validateRaceEntry(s.same_token_race, 'live_s_14.same_token_race');
    assert.deepEqual(s.cleanup, { fence: true, removed: true });
    assert.ok(s.observations.final.origin_arrivals >= 2 && s.observations.final.spends === s.observations.final.origin_arrivals);
    if (isFollowup) assert.equal(s.observations.final.origin_served, s.observations.final.origin_arrivals);

    assert.equal(report.cleanup.all_removed, true);
  }
  if (requirePass) assert.equal(report.state, 'PASS', `Step 3 report state must be PASS, got ${report.state}`);
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  const path = process.argv[2];
  const requirePass = process.argv.includes('--require-pass');
  assert.ok(path, 'Usage: node product/scripts/verify-demo-flow-step3.mjs <report.json> [--require-pass]');
  const bytes = await readFile(path);
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  const shaPath = path.replace(/\.json$/, '.sha256');
  const expectedSha = (await readFile(shaPath, 'utf8')).trim();
  assert.equal(actualSha, expectedSha, 'report.sha256 mismatch');
  const parsed = validateStep3Report(JSON.parse(bytes.toString('utf8')), { requirePass });
  console.log(JSON.stringify({ verified: true, schema: parsed.schema, state: parsed.state, sha256: actualSha }));
}
