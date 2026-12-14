// Step 6 final checkout integration acceptance & CLI provenance verifier.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './verify-issuer-redis-step3.mjs';
import {
  STEP5_BIN_DIR,
  STEP5_IMAGES,
  assertNoSensitiveData,
  validateStep5BuildReceipt,
} from './verify-issuer-redis-step5.mjs';

export const STEP6_REPORT_SCHEMA = 'tf-issuer-redis-step6-1';
const repoRootDefault = fileURLToPath(new URL('../../', import.meta.url));
const exact = (obj, keys, label = 'object') => {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label} must be plain object`);
  assert.deepEqual(Object.keys(obj).sort(), keys.slice().sort(), `${label} keys mismatch`);
};
const isPosNum = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoTimestamp = v => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

export function validateStep6Report(report, { requirePass = false } = {}) {
  assertNoSensitiveData(report);
  exact(report, [
    'schema', 'at', 'state', 'source', 'build', 'images', 'browser',
    'cli_checks', 'primary_redis_15', 'alternative_sqlite_14',
    'cleanup', 'elapsed_ms', 'failure',
  ], 'step6_report');

  assert.equal(report.schema, STEP6_REPORT_SCHEMA);
  assert.ok(isIsoTimestamp(report.at), 'invalid step6 timestamp');
  assert.ok(['PASS', 'FAIL', 'INCONCLUSIVE'].includes(report.state));
  assert.ok(isPosNum(report.elapsed_ms));

  if (report.state === 'PASS') {
    assert.equal(report.failure, null);
    assert.equal(report.source.dirty, false, 'PASS requires clean committed implementation source');
    assert.equal(report.source.unchanged_at_finish, true);
    assert.equal(report.source.normal_binaries_unchanged, true);
    assert.match(report.source.commit, /^[a-f0-9]{40}$/);
    validateStep5BuildReceipt(report.build, { requireClean: true });
    assert.equal(report.build.source.commit, report.source.commit);
    assert.equal(report.build.source.product_source_sha256, report.source.product_source_sha256);
    assert.equal(Object.keys(report.images).sort().join(','), STEP5_IMAGES.slice().sort().join(','));

    exact(report.browser, ['engine', 'executable_present', 'headless', 'human_rehearsal_completed'], 'browser');
    assert.equal(report.browser.executable_present, true);
    assert.equal(report.browser.headless, true);
    assert.equal(report.browser.human_rehearsal_completed, false, 'automated browser test is not human rehearsal');

    exact(report.cli_checks, [
      'default_r_uses_release_dir',
      'explicit_r_accepted',
      'explicit_s_uses_release_dir',
      'invalid_storage_refused',
      'invalid_flag_refused',
      'path_traversal_refused',
      'missing_build_refused_without_fallback',
      'packaged_sqlite_only_enforced',
    ], 'cli_checks');
    assert.ok(Object.values(report.cli_checks).every(v => v === true), 'all CLI checks must pass');

    // Primary Redis R (15 roles via native Chrome UI + Compose)
    const r = report.primary_redis_15;
    exact(r, [
      'backend', 'binaries_dir', 'compose_roles', 'role_count', 'authority', 'issuer_available',
      'common_egress', 'ui_backend_label_matched', 'ui_page_errors', 'ui_checks',
      'observations', 'holder_check', 'identities_unchanged', 'cleanup', 'elapsed_ms',
    ], 'primary_redis_15');
    assert.equal(r.backend, 'redis');
    assert.equal(r.binaries_dir, STEP5_BIN_DIR);
    assert.equal(r.role_count, 15);
    assert.equal(r.compose_roles.length, 15);
    assert.ok(r.compose_roles.includes('issuer-redis'));
    assert.equal(r.authority, 'ACTIVE');
    assert.equal(r.issuer_available, true);
    assert.equal(r.common_egress, true);
    assert.equal(r.ui_backend_label_matched, true);
    assert.equal(r.ui_page_errors, 0);
    assert.equal(r.identities_unchanged, true);
    assert.deepEqual(r.cleanup, { fence: true, removed: true });
    assert.ok(isPosNum(r.elapsed_ms));
    exact(r.ui_checks, [
      'start_running', 'a_acquired_5', 'a_delivered_5_refused_1_local',
      'a_exhausted_refused', 'a_alias_refused', 'b_acquired_and_delivered_1',
      'e_holder_check_pass', 'stop_fenced_and_removed', 'start_remains_disabled',
    ], 'primary_redis_15.ui_checks');
    assert.ok(Object.values(r.ui_checks).every(Boolean));
    assert.deepEqual(r.observations, {
      after_a_5: { origin_arrivals: 5, origin_served: 5, spends: 5 },
      after_b_1: { origin_arrivals: 6, origin_served: 6, spends: 6 },
      after_holder_probe: { origin_arrivals: 6, origin_served: 6, spends: 6 },
      after_holder_owner: { origin_arrivals: 7, origin_served: 7, spends: 7 },
    });
    assert.equal(r.holder_check.state, 'PASS');
    assert.equal(r.holder_check.probe, 'REFUSED_WITHOUT_SPEND');
    assert.equal(r.holder_check.owner, 'DELIVERED');

    // Alternative SQLite S (14 roles via native Chrome UI + Compose, same release build)
    const s = report.alternative_sqlite_14;
    exact(s, [
      'backend', 'binaries_dir', 'compose_roles', 'role_count', 'authority', 'issuer_available',
      'common_egress', 'ui_backend_label_matched', 'ui_page_errors', 'ui_checks',
      'observations', 'identities_unchanged', 'cleanup', 'elapsed_ms',
    ], 'alternative_sqlite_14');
    assert.equal(s.backend, 'sqlite');
    assert.equal(s.binaries_dir, STEP5_BIN_DIR);
    assert.equal(s.role_count, 14);
    assert.equal(s.compose_roles.length, 14);
    assert.ok(!s.compose_roles.includes('issuer-redis'));
    assert.equal(s.authority, 'ACTIVE');
    assert.equal(s.issuer_available, true);
    assert.equal(s.common_egress, true);
    assert.equal(s.ui_backend_label_matched, true);
    assert.equal(s.ui_page_errors, 0);
    assert.equal(s.identities_unchanged, true);
    assert.deepEqual(s.cleanup, { fence: true, removed: true });
    assert.ok(isPosNum(s.elapsed_ms));
    exact(s.ui_checks, ['start_running', 'a_acquired_5', 'a_delivered_1', 'stop_fenced_and_removed'], 'alternative_sqlite_14.ui_checks');
    assert.ok(Object.values(s.ui_checks).every(Boolean));
    assert.deepEqual(s.observations, { after_a_1: { origin_arrivals: 1, origin_served: 1, spends: 1 } });

    exact(report.cleanup, ['all_removed', 'owned_leftovers'], 'cleanup');
    assert.equal(report.cleanup.all_removed, true);
    for (const counts of Object.values(report.cleanup.owned_leftovers)) {
      assert.deepEqual(counts, { containers: 0, volumes: 0, networks: 0 });
    }
  }

  if (requirePass) assert.equal(report.state, 'PASS', `expected PASS, got ${report.state}`);
  return report;
}

export async function verifyStep6ReceiptFiles(reportPath) {
  const absReport = resolve(reportPath);
  const raw = await readFile(absReport, 'utf8');
  const expectedSha = sha256(Buffer.from(raw, 'utf8'));
  const shaPath = absReport.endsWith('.json')
    ? (existsSync(absReport.replace(/\.json$/, '.sha256')) ? absReport.replace(/\.json$/, '.sha256') : resolve(dirname(absReport), 'report.sha256'))
    : resolve(dirname(absReport), 'report.sha256');
  assert.ok(existsSync(shaPath), `missing checksum file ${shaPath}`);
  assert.equal((await readFile(shaPath, 'utf8')).trim(), expectedSha, 'report SHA-256 mismatch');
  const report = validateStep6Report(JSON.parse(raw), { requirePass: true });
  return { report, sha256: expectedSha };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/verify-issuer-redis-step6.mjs')) {
  const args = process.argv.slice(2);
  const path = args.find(a => a !== '--require-pass');
  assert.ok(path, 'Usage: node product/scripts/verify-issuer-redis-step6.mjs REPORT_PATH [--require-pass]');
  const raw = JSON.parse(await readFile(resolve(path), 'utf8'));
  const requirePass = args.includes('--require-pass');
  if (requirePass) {
    const { report, sha256: digest } = await verifyStep6ReceiptFiles(path);
    console.log(JSON.stringify({ verified: true, schema: report.schema, state: report.state, sha256: digest }));
  } else {
    const report = validateStep6Report(raw, { requirePass: false });
    console.log(JSON.stringify({ verified: true, schema: report.schema, state: report.state }));
  }
}
