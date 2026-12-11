// Small offline verifier and static receipt writer for F05 native-browser timing.
// Verifies schema, monotonic sample rules, independent counter reconciliation, and SHA-256 checksum.
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtemp, readFile, rename, rm, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {DatabaseSync} from 'node:sqlite';

const exact = (v, fields) => {
  assert.ok(v && typeof v === 'object' && !Array.isArray(v));
  assert.deepEqual(Object.keys(v).sort(), [...fields].sort());
};
const integer = n => assert.ok(Number.isSafeInteger(n) && n >= 0);
const posNum = n => assert.ok(typeof n === 'number' && Number.isFinite(n) && n > 0);
const hex = (s, n) => assert.ok(typeof s === 'string' && new RegExp(`^[a-f0-9]{${n}}$`).test(s));
const instant = s => assert.ok(typeof s === 'string' && new Date(s).toISOString() === s);
const escapeHtml = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const FORBIDDEN_SECRET_PATTERN = /"(?:token_b64url|signature_b64url|voucher_b64url|blinded_requests_b64url|responses_b64url|access_code|code_hash|cookie|private_key|csrftoken|csrf)"\s*:/i;

export function summarizeSamples(samples) {
  for (const x of samples) posNum(x);
  if (samples.length === 0) return {min_ms: null, median_ms: null, max_ms: null};
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length % 2 === 1
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return {min_ms: sorted[0], median_ms: mid, max_ms: sorted[sorted.length - 1]};
}

function expectedStep(index) {
  const principal_index = Math.floor(index / 6) + 1;
  const offset = index % 6;
  return offset === 0
    ? {principal_index, token_index: null, operation: 'acquisition'}
    : {principal_index, token_index: offset, operation: 'access'};
}

export function validateDeployedBrowserReport(r, {requirePass = false} = {}) {
  const serialized = JSON.stringify(r);
  assert.ok(!FORBIDDEN_SECRET_PATTERN.test(serialized), 'forbidden secret field detected');
  exact(r, [
    'schema', 'run', 'at', 'state', 'phase', 'reason',
    'controller', 'plan', 'deployment', 'environment', 'prerequisites',
    'counts', 'actions', 'summary', 'cleanup', 'scope'
  ]);
  assert.ok(['tf-f05-deployed-browser-1', 'tf-f05-deployed-browser-2'].includes(r.schema), 'unsupported schema');
  const isV1 = r.schema === 'tf-f05-deployed-browser-1';
  hex(r.run, 12);
  instant(r.at);
  assert.ok(['PASS', 'FAILED', 'INCONCLUSIVE'].includes(r.state));
  assert.equal(typeof r.phase, 'string');
  assert.ok(r.phase.length > 0);
  assert.ok(r.reason === null || typeof r.reason === 'string');

  exact(r.controller, ['commit', 'source_hash', 'source_scope', 'dirty']);
  hex(r.controller.commit, 40);
  hex(r.controller.source_hash, 64);
  assert.equal(typeof r.controller.source_scope, 'string');
  assert.ok(r.controller.source_scope.length > 0);
  assert.equal(typeof r.controller.dirty, 'boolean');

  exact(r.plan, ['path', 'sha256']);
  assert.equal(r.plan.path, 'product/docs/DEPLOYED_TIMING_PLAN.md');
  hex(r.plan.sha256, 64);

  if (r.deployment !== null) {
    exact(r.deployment, [
      'commit', 'working_tree_dirty', 'images', 'generation',
      'redis_run_id', 'served_app_js_sha256', 'served_index_html_sha256'
    ]);
    hex(r.deployment.commit, 40);
    assert.equal(typeof r.deployment.working_tree_dirty, 'boolean');
    hex(r.deployment.generation, 32);
    assert.ok(typeof r.deployment.redis_run_id === 'string' && r.deployment.redis_run_id.length > 0);
    hex(r.deployment.served_app_js_sha256, 64);
    hex(r.deployment.served_index_html_sha256, 64);
    assert.deepEqual(
      r.deployment.images.map(i => i.reference).sort(),
      ['tokenforge-product:finals', 'tokenforge-product-redis:finals', 'tokenforge-product-tls:finals'].sort()
    );
    for (const i of r.deployment.images) {
      exact(i, ['reference', 'id']);
      assert.match(i.id, /^sha256:[a-f0-9]{64}$/);
    }
  }

  exact(r.environment, [
    'browser', 'host_os', 'host_cpu', 'host_logical_cpus', 'host_ram_bytes',
    'container_limits', 'storage', 'connection'
  ]);
  assert.ok(r.environment.browser === null || (typeof r.environment.browser === 'string' && r.environment.browser.length > 0));
  assert.ok(typeof r.environment.host_os === 'string' && r.environment.host_os.length > 0);
  assert.ok(typeof r.environment.host_cpu === 'string' && r.environment.host_cpu.length > 0);
  integer(r.environment.host_logical_cpus);
  assert.ok(r.environment.host_logical_cpus > 0);
  integer(r.environment.host_ram_bytes);
  assert.ok(r.environment.host_ram_bytes > 0);

  exact(r.environment.container_limits, [
    'app_cpus', 'app_mem_limit', 'app_pids_limit',
    'managed_cpus', 'managed_mem_limit', 'managed_pids_limit',
    'redis_cpus', 'redis_mem_limit', 'redis_pids_limit',
    'tls_cpus', 'tls_mem_limit', 'tls_pids_limit'
  ]);
  for (const k of ['app_cpus', 'app_pids_limit', 'managed_cpus', 'managed_pids_limit', 'redis_cpus', 'redis_pids_limit', 'tls_cpus', 'tls_pids_limit']) {
    posNum(r.environment.container_limits[k]);
  }
  for (const k of ['app_mem_limit', 'managed_mem_limit', 'redis_mem_limit', 'tls_mem_limit']) {
    assert.equal(typeof r.environment.container_limits[k], 'string');
  }

  if (r.environment.storage !== null) {
    if (isV1) {
      exact(r.environment.storage, [
        'ledger_volume_driver', 'ledger_mount_fstype', 'sqlite_journal_mode',
        'sqlite_synchronous', 'ledger_bytes', 'virtual_disk_note'
      ]);
      assert.ok(r.environment.storage.sqlite_synchronous === null || Number.isInteger(r.environment.storage.sqlite_synchronous));
    } else {
      exact(r.environment.storage, [
        'ledger_volume_driver', 'ledger_mount_fstype', 'sqlite_journal_mode',
        'writer_synchronous_policy', 'writer_synchronous_evidence', 'ledger_bytes', 'virtual_disk_note'
      ]);
      assert.equal(r.environment.storage.writer_synchronous_policy, 'FULL (2)');
      // A fresh reader connection's PRAGMA synchronous cannot satisfy writer configuration evidence.
      assert.equal(r.environment.storage.writer_synchronous_evidence, 'frozen-source-storage-rs-enforced');
    }
    assert.equal(typeof r.environment.storage.ledger_volume_driver, 'string');
    assert.equal(typeof r.environment.storage.ledger_mount_fstype, 'string');
    assert.ok(r.environment.storage.sqlite_journal_mode === null || r.environment.storage.sqlite_journal_mode === 'wal');
    assert.equal(typeof r.environment.storage.virtual_disk_note, 'string');
    exact(r.environment.storage.ledger_bytes, ['database', 'wal', 'shm', 'other', 'total', 'filesystem_free']);
    for (const v of Object.values(r.environment.storage.ledger_bytes)) integer(v);
    const lb = r.environment.storage.ledger_bytes;
    assert.equal(lb.total, lb.database + lb.wal + lb.shm + lb.other);
  }

  if (r.environment.connection !== null) {
    exact(r.environment.connection, [
      'tls_protocol', 'server_ip', 'http_protocol',
      'nginx_keepalive_timeout', 'nginx_ssl_session_tickets', 'nginx_ssl_session_cache',
      'total_http_responses', 'connections_reused', 'cors_preflight_count',
      'cors_preflights_credentialed', 'anonymous_route_credentials', 'resource_body_bytes'
    ]);
    assert.equal(r.environment.connection.tls_protocol, 'TLS 1.3');
    assert.ok(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(r.environment.connection.server_ip));
    assert.equal(typeof r.environment.connection.http_protocol, 'string');
    integer(r.environment.connection.nginx_keepalive_timeout);
    assert.equal(r.environment.connection.nginx_ssl_session_tickets, 'off');
    assert.equal(r.environment.connection.nginx_ssl_session_cache, 'off');
    for (const k of ['total_http_responses', 'connections_reused', 'cors_preflight_count', 'cors_preflights_credentialed', 'anonymous_route_credentials', 'resource_body_bytes']) {
      integer(r.environment.connection[k]);
    }
  }

  if (isV1) {
    exact(r.prerequisites, [
      'clock_state', 'epoch_remaining_start_ms', 'untrusted_ca_refused',
      'trusted_tls_verified', 'trust_removed_refused',
      'windows_or_normal_browser_store_changed', 'certificate_errors_ignored', 'routing_bridge'
    ]);
    assert.ok(r.prerequisites.epoch_remaining_start_ms === null || Number.isSafeInteger(r.prerequisites.epoch_remaining_start_ms));
  } else {
    exact(r.prerequisites, [
      'clock_state', 'epoch_remaining_at_setup_start_ms', 'epoch_remaining_at_measurement_start_ms',
      'untrusted_ca_refused', 'trusted_tls_verified', 'trust_removed_refused',
      'windows_or_normal_browser_store_changed', 'certificate_errors_ignored', 'routing_bridge'
    ]);
    assert.ok(r.prerequisites.epoch_remaining_at_setup_start_ms === null || Number.isSafeInteger(r.prerequisites.epoch_remaining_at_setup_start_ms));
    assert.ok(r.prerequisites.epoch_remaining_at_measurement_start_ms === null || Number.isSafeInteger(r.prerequisites.epoch_remaining_at_measurement_start_ms));
  }
  assert.ok(r.prerequisites.clock_state === null || ['PASS', 'FAIL'].includes(r.prerequisites.clock_state));
  for (const k of ['untrusted_ca_refused', 'trusted_tls_verified', 'trust_removed_refused', 'windows_or_normal_browser_store_changed', 'certificate_errors_ignored', 'routing_bridge']) {
    assert.equal(typeof r.prerequisites[k], 'boolean');
  }

  exact(r.counts, [
    'principals_planned', 'acquisitions_offered', 'acquisitions_completed', 'acquisitions_failed',
    'accesses_offered', 'accesses_completed', 'accesses_failed',
    'origin_deliveries_before', 'origin_deliveries_after',
    'redis_spends_before', 'redis_spends_after', 'authority_stable'
  ]);
  assert.equal(r.counts.principals_planned, 5);
  for (const k of ['acquisitions_offered', 'acquisitions_completed', 'acquisitions_failed', 'accesses_offered', 'accesses_completed', 'accesses_failed']) {
    integer(r.counts[k]);
  }
  for (const k of ['origin_deliveries_before', 'origin_deliveries_after', 'redis_spends_before', 'redis_spends_after']) {
    assert.ok(r.counts[k] === null || (Number.isSafeInteger(r.counts[k]) && r.counts[k] >= 0));
  }
  assert.equal(typeof r.counts.authority_stable, 'boolean');

  assert.ok(Array.isArray(r.actions) && r.actions.length <= 30);
  const acqSamples = [];
  const accSamples = [];
  let acqOff = 0, acqOk = 0, acqFail = 0, accOff = 0, accOk = 0, accFail = 0;
  let expectedOrigin = r.counts.origin_deliveries_before;
  let expectedSpends = r.counts.redis_spends_before;

  for (let i = 0; i < r.actions.length; i++) {
    const a = r.actions[i];
    exact(a, [
      'sample_index', 'principal_index', 'token_index', 'operation',
      'status', 'duration_ms', 'cdp_expected_responses', 'balance_after',
      'origin_deliveries_after', 'redis_spends_after', 'authority_digest'
    ]);
    assert.equal(a.sample_index, i);
    const exp = expectedStep(i);
    assert.equal(a.principal_index, exp.principal_index);
    assert.equal(a.token_index, exp.token_index);
    assert.equal(a.operation, exp.operation);
    assert.ok(['completed', 'refused', 'failed', 'timeout'].includes(a.status));
    assert.equal(typeof a.cdp_expected_responses, 'boolean');
    assert.ok(a.balance_after === null || (Number.isSafeInteger(a.balance_after) && a.balance_after >= 0 && a.balance_after <= 5));
    assert.ok(a.origin_deliveries_after === null || (Number.isSafeInteger(a.origin_deliveries_after) && a.origin_deliveries_after >= 0));
    assert.ok(a.redis_spends_after === null || (Number.isSafeInteger(a.redis_spends_after) && a.redis_spends_after >= 0));
    if (a.authority_digest !== null) hex(a.authority_digest, 64);

    if (a.operation === 'acquisition') acqOff++;
    else accOff++;

    if (a.status === 'completed') {
      posNum(a.duration_ms);
      assert.equal(a.cdp_expected_responses, true);
      assert.ok(a.origin_deliveries_after !== null && a.redis_spends_after !== null && a.authority_digest !== null);
      if (expectedOrigin !== null && expectedSpends !== null) {
        if (a.operation === 'acquisition') {
          assert.equal(a.origin_deliveries_after, expectedOrigin);
          assert.equal(a.redis_spends_after, expectedSpends);
          assert.equal(a.balance_after, 5);
        } else {
          // Completion requires independent origin delivery +1 and Redis spend +1, not wallet decrement alone.
          assert.equal(a.origin_deliveries_after, expectedOrigin + 1);
          assert.equal(a.redis_spends_after, expectedSpends + 1);
          assert.equal(a.balance_after, 5 - a.token_index);
          expectedOrigin += 1;
          expectedSpends += 1;
        }
      }
      if (a.operation === 'acquisition') { acqOk++; acqSamples.push(a.duration_ms); }
      else { accOk++; accSamples.push(a.duration_ms); }
    } else {
      // Failed/unavailable actions never count as completed or receive synthetic 0 ms.
      assert.equal(a.duration_ms, null);
      if (a.operation === 'acquisition') acqFail++;
      else accFail++;
      expectedOrigin = a.origin_deliveries_after;
      expectedSpends = a.redis_spends_after;
    }
  }

  assert.equal(r.counts.acquisitions_offered, acqOff);
  assert.equal(r.counts.acquisitions_completed, acqOk);
  assert.equal(r.counts.acquisitions_failed, acqFail);
  assert.equal(r.counts.accesses_offered, accOff);
  assert.equal(r.counts.accesses_completed, accOk);
  assert.equal(r.counts.accesses_failed, accFail);

  exact(r.summary, ['timing_source', 'acquisition', 'access']);
  assert.equal(r.summary.timing_source, 'browser-performance-now-ui-action');
  exact(r.summary.acquisition, ['n_offered', 'n_completed', 'first_acquisition_ms', 'min_ms', 'median_ms', 'max_ms', 'samples_ms']);
  exact(r.summary.access, ['n_offered', 'n_completed', 'nested_within_principals', 'min_ms', 'median_ms', 'max_ms', 'samples_ms']);
  assert.equal(r.summary.acquisition.n_offered, acqOff);
  assert.equal(r.summary.acquisition.n_completed, acqOk);
  assert.deepEqual(r.summary.acquisition.samples_ms, acqSamples);
  const expectedFirst = r.actions.length > 0 && r.actions[0].operation === 'acquisition' && r.actions[0].status === 'completed'
    ? r.actions[0].duration_ms
    : null;
  assert.equal(r.summary.acquisition.first_acquisition_ms, expectedFirst);
  const acqStats = summarizeSamples(acqSamples);
  assert.equal(r.summary.acquisition.min_ms, acqStats.min_ms);
  assert.equal(r.summary.acquisition.median_ms, acqStats.median_ms);
  assert.equal(r.summary.acquisition.max_ms, acqStats.max_ms);

  assert.equal(r.summary.access.n_offered, accOff);
  assert.equal(r.summary.access.n_completed, accOk);
  assert.equal(r.summary.access.nested_within_principals, 5);
  assert.deepEqual(r.summary.access.samples_ms, accSamples);
  const accStats = summarizeSamples(accSamples);
  assert.equal(r.summary.access.min_ms, accStats.min_ms);
  assert.equal(r.summary.access.median_ms, accStats.median_ms);
  assert.equal(r.summary.access.max_ms, accStats.max_ms);

  exact(r.cleanup, ['fence_acknowledged', 'resources_removed', 'browser_profile_removed']);
  for (const v of Object.values(r.cleanup)) assert.equal(typeof v, 'boolean');
  assert.equal(typeof r.scope, 'string');
  assert.ok(r.scope.length > 0);

  if (r.state === 'PASS' || requirePass) {
    assert.equal(r.state, 'PASS');
    assert.equal(r.phase, 'complete');
    assert.equal(r.reason, null);
    assert.ok(r.deployment && r.environment.browser && r.environment.storage && r.environment.connection);
    assert.equal(r.environment.storage.sqlite_journal_mode, 'wal');
    if (isV1) {
      assert.equal(r.environment.storage.sqlite_synchronous, 2);
      assert.ok(r.prerequisites.epoch_remaining_start_ms >= 360000);
    } else {
      assert.equal(r.environment.storage.writer_synchronous_policy, 'FULL (2)');
      assert.equal(r.environment.storage.writer_synchronous_evidence, 'frozen-source-storage-rs-enforced');
      assert.ok(r.prerequisites.epoch_remaining_at_setup_start_ms >= 360000);
      assert.ok(r.prerequisites.epoch_remaining_at_measurement_start_ms > 0);
    }
    assert.ok(r.environment.storage.ledger_bytes.database > 0);
    assert.equal(r.environment.connection.cors_preflights_credentialed, 0);
    assert.equal(r.environment.connection.anonymous_route_credentials, 0);
    assert.ok(r.environment.connection.cors_preflight_count > 0);
    assert.ok(r.environment.connection.resource_body_bytes > 0);
    assert.equal(r.prerequisites.clock_state, 'PASS');
    assert.equal(r.prerequisites.untrusted_ca_refused, true);
    assert.equal(r.prerequisites.trusted_tls_verified, true);
    assert.equal(r.prerequisites.trust_removed_refused, true);
    assert.equal(r.prerequisites.windows_or_normal_browser_store_changed, false);
    assert.equal(r.prerequisites.certificate_errors_ignored, false);
    assert.equal(r.prerequisites.routing_bridge, false);
    assert.equal(r.actions.length, 30);
    assert.equal(r.counts.acquisitions_offered, 5);
    assert.equal(r.counts.acquisitions_completed, 5);
    assert.equal(r.counts.acquisitions_failed, 0);
    assert.equal(r.counts.accesses_offered, 25);
    assert.equal(r.counts.accesses_completed, 25);
    assert.equal(r.counts.accesses_failed, 0);
    assert.equal(r.counts.origin_deliveries_before, 0);
    assert.equal(r.counts.origin_deliveries_after, 25);
    assert.equal(r.counts.redis_spends_before, 0);
    assert.equal(r.counts.redis_spends_after, 25);
    assert.equal(r.counts.authority_stable, true);
    const firstAuthority = r.actions[0].authority_digest;
    for (const a of r.actions) {
      assert.equal(a.status, 'completed');
      assert.equal(a.authority_digest, firstAuthority);
    }
    assert.equal(r.cleanup.fence_acknowledged, true);
    assert.equal(r.cleanup.resources_removed, true);
    assert.equal(r.cleanup.browser_profile_removed, true);
  }
  return r;
}

export function renderDeployedBrowserHtml(r) {
  validateDeployedBrowserReport(r);
  const fmt = v => (v === null ? 'Unavailable' : `${v.toFixed(2)} ms`);
  const css = 'body{font:16px system-ui;background:#071423;color:#eaf5ff;padding:4vw;margin:0}main{max-width:1100px;margin:auto}table{width:100%;border-collapse:collapse;background:#10243b;margin:18px 0}td,th{padding:10px 12px;text-align:left;border-bottom:1px solid #2b4663}.PASS{color:#72e6b1}.FAILED{color:#ff8c8c}.INCONCLUSIVE{color:#ffd389}small{display:block;line-height:1.7;color:#bad0e5;margin-top:16px}';
  const cssHash = createHash('sha256').update(css).digest('base64');
  const syncText = r.schema === 'tf-f05-deployed-browser-1'
    ? `journal=${r.environment.storage?.sqlite_journal_mode ?? '?'}; reader synchronous=${r.environment.storage?.sqlite_synchronous ?? '?'}`
    : `journal=${r.environment.storage?.sqlite_journal_mode ?? '?'}; writer=${r.environment.storage?.writer_synchronous_policy ?? '?'} (${r.environment.storage?.writer_synchronous_evidence ?? '?'})`;
  const rows = r.actions.map(a =>
    `<tr><td>${a.sample_index}</td><td>P${a.principal_index}</td><td>${escapeHtml(a.operation)}${a.token_index ? ` #${a.token_index}` : ''}</td><td>${escapeHtml(a.status)}</td><td>${escapeHtml(fmt(a.duration_ms))}</td><td>${a.origin_deliveries_after ?? '—'} / ${a.redis_spends_after ?? '—'}</td></tr>`
  ).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${cssHash}'; base-uri 'none'; form-action 'none'"><title>TokenForge F05 deployed browser timing</title><style>${css}</style></head><body><main><h1>Deployed native-browser timing (F05)</h1><h2 class="${escapeHtml(r.state)}">${escapeHtml(r.state)}</h2><p>Browser: ${escapeHtml(r.environment.browser ?? 'unavailable')} · Storage: ${escapeHtml(r.environment.storage?.ledger_volume_driver ?? 'unavailable')} / ${escapeHtml(r.environment.storage?.ledger_mount_fstype ?? 'unavailable')} (${escapeHtml(syncText)}) · Timing: browser <code>performance.now()</code> UI interaction + end-to-end protocol.</p><table><tr><th>Group</th><th>Completed / Offered</th><th>First</th><th>Min</th><th>Median</th><th>Max</th></tr><tr><td>Fresh 5-token acquisition</td><td>${r.summary.acquisition.n_completed} / ${r.summary.acquisition.n_offered}</td><td>${escapeHtml(fmt(r.summary.acquisition.first_acquisition_ms))}</td><td>${escapeHtml(fmt(r.summary.acquisition.min_ms))}</td><td>${escapeHtml(fmt(r.summary.acquisition.median_ms))}</td><td>${escapeHtml(fmt(r.summary.acquisition.max_ms))}</td></tr><tr><td>Delivered access (nested across 5 principals)</td><td>${r.summary.access.n_completed} / ${r.summary.access.n_offered}</td><td>—</td><td>${escapeHtml(fmt(r.summary.access.min_ms))}</td><td>${escapeHtml(fmt(r.summary.access.median_ms))}</td><td>${escapeHtml(fmt(r.summary.access.max_ms))}</td></tr></table><table><tr><th>#</th><th>Principal</th><th>Action</th><th>Outcome</th><th>Browser UI ms</th><th>Origin / Spends</th></tr>${rows}</table><small>Run ${escapeHtml(r.run)} · ${escapeHtml(r.at)}${r.reason ? ` · Reason ${escapeHtml(r.reason)}` : ''}<br>Controller ${escapeHtml(r.controller.commit)} (dirty: ${r.controller.dirty}) · Packaged build ${escapeHtml(r.deployment?.commit ?? 'unavailable')}<br>Origin deliveries: ${r.counts.origin_deliveries_before ?? '?'} → ${r.counts.origin_deliveries_after ?? '?'} · Redis spends: ${r.counts.redis_spends_before ?? '?'} → ${r.counts.redis_spends_after ?? '?'} · Cleanup: fence=${r.cleanup.fence_acknowledged}, volumes=${r.cleanup.resources_removed}, profile=${r.cleanup.browser_profile_removed}<br>${escapeHtml(r.scope)}</small></main></body></html>\n`;
}

export async function writeDeployedBrowserReport(dir, report) {
  validateDeployedBrowserReport(report);
  const data = JSON.stringify(report, null, 2) + '\n';
  const html = renderDeployedBrowserHtml(report);
  const sha = createHash('sha256').update(data).digest('hex') + '\n';
  for (const [name, body] of [['report.json', data], ['report.sha256', sha], ['index.html', html]]) {
    const tmp = `${dir}/${name}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, body, {mode: 0o600, flag: 'wx'});
      await rename(tmp, `${dir}/${name}`);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
}

export async function verifyDeployedBrowserFile(jsonPath, {requirePass = false} = {}) {
  const abs = resolve(jsonPath);
  assert.ok(abs.endsWith('.json'));
  const raw = await readFile(abs, 'utf8');
  assert.ok(Buffer.byteLength(raw) <= 262144);
  const expectedSha = (await readFile(abs.slice(0, -5) + '.sha256', 'utf8')).trim();
  assert.equal(createHash('sha256').update(raw).digest('hex'), expectedSha);
  return validateDeployedBrowserReport(JSON.parse(raw), {requirePass});
}

function buildValidFixture() {
  const auth = 'a'.repeat(64);
  const actions = [];
  let deliveries = 0;
  let spends = 0;
  const acq = [110.5, 92.1, 95.3, 94.0, 99.8];
  const acc = Array.from({length: 25}, (_, k) => 20 + (k % 7) * 2.5);
  let acqIdx = 0;
  let accIdx = 0;
  for (let i = 0; i < 30; i++) {
    const step = expectedStep(i);
    if (step.operation === 'acquisition') {
      const d = acq[acqIdx++];
      actions.push({
        sample_index: i,
        principal_index: step.principal_index,
        token_index: null,
        operation: 'acquisition',
        status: 'completed',
        duration_ms: d,
        cdp_expected_responses: true,
        balance_after: 5,
        origin_deliveries_after: deliveries,
        redis_spends_after: spends,
        authority_digest: auth
      });
    } else {
      const d = acc[accIdx++];
      deliveries += 1;
      spends += 1;
      actions.push({
        sample_index: i,
        principal_index: step.principal_index,
        token_index: step.token_index,
        operation: 'access',
        status: 'completed',
        duration_ms: d,
        cdp_expected_responses: true,
        balance_after: 5 - step.token_index,
        origin_deliveries_after: deliveries,
        redis_spends_after: spends,
        authority_digest: auth
      });
    }
  }
  const acqStats = summarizeSamples(acq);
  const accStats = summarizeSamples(acc);
  return {
    schema: 'tf-f05-deployed-browser-2',
    run: '112233445566',
    at: '2026-12-11T15:00:00.000Z',
    state: 'PASS',
    phase: 'complete',
    reason: null,
    controller: {
      commit: 'b'.repeat(40),
      source_hash: 'c'.repeat(64),
      source_scope: 'scripts/measure-deployed-browser.mjs',
      dirty: false
    },
    plan: {
      path: 'product/docs/DEPLOYED_TIMING_PLAN.md',
      sha256: 'd'.repeat(64)
    },
    deployment: {
      commit: 'e'.repeat(40),
      working_tree_dirty: false,
      images: [
        {reference: 'tokenforge-product:finals', id: 'sha256:' + '1'.repeat(64)},
        {reference: 'tokenforge-product-tls:finals', id: 'sha256:' + '2'.repeat(64)},
        {reference: 'tokenforge-product-redis:finals', id: 'sha256:' + '3'.repeat(64)}
      ],
      generation: '4'.repeat(32),
      redis_run_id: '5'.repeat(32),
      served_app_js_sha256: '6'.repeat(64),
      served_index_html_sha256: '7'.repeat(64)
    },
    environment: {
      browser: '158.0.8127.108',
      host_os: 'win32',
      host_cpu: 'Synthetic CPU',
      host_logical_cpus: 12,
      host_ram_bytes: 16832090112,
      container_limits: {
        app_cpus: 2, app_mem_limit: '512m', app_pids_limit: 128,
        managed_cpus: 2, managed_mem_limit: '512m', managed_pids_limit: 128,
        redis_cpus: 1, redis_mem_limit: '96m', redis_pids_limit: 32,
        tls_cpus: 1, tls_mem_limit: '64m', tls_pids_limit: 32
      },
      storage: {
        ledger_volume_driver: 'local',
        ledger_mount_fstype: 'ext4',
        sqlite_journal_mode: 'wal',
        writer_synchronous_policy: 'FULL (2)',
        writer_synchronous_evidence: 'frozen-source-storage-rs-enforced',
        ledger_bytes: {database: 40960, wal: 0, shm: 0, other: 0, total: 40960, filesystem_free: 100000000},
        virtual_disk_note: 'Docker Desktop WSL virtual disk'
      },
      connection: {
        tls_protocol: 'TLS 1.3',
        server_ip: '127.0.0.1',
        http_protocol: 'http/1.1',
        nginx_keepalive_timeout: 0,
        nginx_ssl_session_tickets: 'off',
        nginx_ssl_session_cache: 'off',
        total_http_responses: 120,
        connections_reused: 0,
        cors_preflight_count: 35,
        cors_preflights_credentialed: 0,
        anonymous_route_credentials: 0,
        resource_body_bytes: 33
      }
    },
    prerequisites: {
      clock_state: 'PASS',
      epoch_remaining_at_setup_start_ms: 700000,
      epoch_remaining_at_measurement_start_ms: 630000,
      untrusted_ca_refused: true,
      trusted_tls_verified: true,
      trust_removed_refused: true,
      windows_or_normal_browser_store_changed: false,
      certificate_errors_ignored: false,
      routing_bridge: false
    },
    counts: {
      principals_planned: 5,
      acquisitions_offered: 5,
      acquisitions_completed: 5,
      acquisitions_failed: 0,
      accesses_offered: 25,
      accesses_completed: 25,
      accesses_failed: 0,
      origin_deliveries_before: 0,
      origin_deliveries_after: 25,
      redis_spends_before: 0,
      redis_spends_after: 25,
      authority_stable: true
    },
    actions,
    summary: {
      timing_source: 'browser-performance-now-ui-action',
      acquisition: {
        n_offered: 5,
        n_completed: 5,
        first_acquisition_ms: acq[0],
        ...acqStats,
        samples_ms: acq
      },
      access: {
        n_offered: 25,
        n_completed: 25,
        nested_within_principals: 5,
        ...accStats,
        samples_ms: acc
      }
    },
    cleanup: {
      fence_acknowledged: true,
      resources_removed: true,
      browser_profile_removed: true
    },
    scope: 'synthetic verifier self-test fixture'
  };
}

async function runSelfTest() {
  let checks = 0;
  const pass = (fn) => { fn(); checks++; };
  const clone = o => structuredClone(o);

  const valid = buildValidFixture();
  pass(() => validateDeployedBrowserReport(clone(valid), {requirePass: true}));

  // 1. Missing, negative, zero, and nonfinite timing rejected.
  for (const bad of [null, -1, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
    const r = clone(valid);
    r.actions[1].duration_ms = bad;
    r.summary.access.samples_ms[0] = bad;
    assert.throws(() => validateDeployedBrowserReport(r, {requirePass: true}));
    checks++;
  }

  // 2. Unavailable null duration cannot be counted as a completed sample.
  {
    const r = clone(valid);
    r.state = 'INCONCLUSIVE';
    r.phase = 'measurement';
    r.reason = 'action-timeout';
    r.actions[29].status = 'timeout';
    r.actions[29].duration_ms = null;
    r.actions[29].cdp_expected_responses = false;
    r.actions[29].origin_deliveries_after = 24;
    r.actions[29].redis_spends_after = 24;
    r.counts.accesses_completed = 24;
    r.counts.accesses_failed = 1;
    r.counts.origin_deliveries_after = 24;
    r.counts.redis_spends_after = 24;
    r.summary.access.n_completed = 24;
    r.summary.access.samples_ms.pop();
    Object.assign(r.summary.access, summarizeSamples(r.summary.access.samples_ms));
    pass(() => validateDeployedBrowserReport(r, {requirePass: false}));
    // But requirePass MUST reject incomplete campaign!
    assert.throws(() => validateDeployedBrowserReport(r, {requirePass: true}));
    checks++;
  }

  // 3. Failed/incomplete campaign marked PASS must be rejected.
  {
    const r = clone(valid);
    r.actions.pop();
    assert.throws(() => validateDeployedBrowserReport(r, {requirePass: true}));
    checks++;
  }

  // 4. Duplicate sample index or out-of-order sequence refused.
  {
    const r = clone(valid);
    r.actions[5].sample_index = 4;
    assert.throws(() => validateDeployedBrowserReport(r));
    checks++;
    const swapped = clone(valid);
    [swapped.actions[1], swapped.actions[2]] = [swapped.actions[2], swapped.actions[1]];
    assert.throws(() => validateDeployedBrowserReport(swapped));
    checks++;
  }

  // 5. Wallet decrement alone without independent origin/spend increment or CDP response refused.
  {
    const r = clone(valid);
    r.actions[1].origin_deliveries_after = 0; // did not increment!
    assert.throws(() => validateDeployedBrowserReport(r));
    checks++;
    const r2 = clone(valid);
    r2.actions[1].cdp_expected_responses = false;
    assert.throws(() => validateDeployedBrowserReport(r2));
    checks++;
  }

  // 6. Missing independent observations, image identity, or cleanup prevents PASS.
  {
    const r1 = clone(valid);
    r1.deployment = null;
    assert.throws(() => validateDeployedBrowserReport(r1, {requirePass: true}));
    checks++;
    const r2 = clone(valid);
    r2.cleanup.resources_removed = false;
    assert.throws(() => validateDeployedBrowserReport(r2, {requirePass: true}));
    checks++;
    const r3 = clone(valid);
    r3.counts.authority_stable = false;
    assert.throws(() => validateDeployedBrowserReport(r3, {requirePass: true}));
    checks++;
  }

  // 7. Summary mismatch with raw samples rejected.
  {
    const r = clone(valid);
    r.summary.access.median_ms += 1;
    assert.throws(() => validateDeployedBrowserReport(r));
    checks++;
  }

  // 8. Secret-bearing extra fields rejected.
  {
    const r = clone(valid);
    r.actions[0].token_b64url = 'secret';
    assert.throws(() => validateDeployedBrowserReport(r));
    checks++;
    const r2 = clone(valid);
    r2.unexpected_extra = 1;
    assert.throws(() => validateDeployedBrowserReport(r2));
    checks++;
  }

  // 9. Disk write, HTML render, and SHA-256 tamper refusal.
  const dir = await mkdtemp(join(tmpdir(), 'tf-f05-verify-'));
  try {
    await writeDeployedBrowserReport(dir, clone(valid));
    const verified = await verifyDeployedBrowserFile(join(dir, 'report.json'), {requirePass: true});
    assert.equal(verified.run, valid.run);
    checks++;
    const tampered = await readFile(join(dir, 'report.json'), 'utf8');
    await writeFile(join(dir, 'report.json'), tampered.replace(valid.run, 'ffffffffffff'));
    await assert.rejects(() => verifyDeployedBrowserFile(join(dir, 'report.json'), {requirePass: true}));
    checks++;
  } finally {
    await rm(dir, {recursive: true, force: true});
  }

  // 10. Historical v1 receipt structure remains readable alongside v2.
  {
    const v1 = clone(valid);
    v1.schema = 'tf-f05-deployed-browser-1';
    v1.environment.storage = {
      ledger_volume_driver: 'local',
      ledger_mount_fstype: 'ext4',
      sqlite_journal_mode: 'wal',
      sqlite_synchronous: 2,
      ledger_bytes: {database: 40960, wal: 0, shm: 0, other: 0, total: 40960, filesystem_free: 100000000},
      virtual_disk_note: 'Docker Desktop WSL virtual disk'
    };
    v1.prerequisites = {
      clock_state: 'PASS',
      epoch_remaining_start_ms: 700000,
      untrusted_ca_refused: true,
      trusted_tls_verified: true,
      trust_removed_refused: true,
      windows_or_normal_browser_store_changed: false,
      certificate_errors_ignored: false,
      routing_bridge: false
    };
    pass(() => validateDeployedBrowserReport(v1, {requirePass: true}));
  }

  // 11. Real SQLite regression: fresh reader PRAGMA synchronous=2 coexists with writer synchronous=0,
  // so a reader setting alone cannot satisfy a writer-configuration evidence claim.
  {
    const dbDir = await mkdtemp(join(tmpdir(), 'tf-f05-sqlite-'));
    try {
      const dbPath = join(dbDir, 'test.sqlite3');
      const writer = new DatabaseSync(dbPath);
      writer.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; CREATE TABLE t(x INT); INSERT INTO t VALUES (1);');
      const writerSync = writer.prepare('PRAGMA synchronous').get().synchronous;
      assert.equal(writerSync, 0);
      const reader = new DatabaseSync(dbPath, {readOnly: true});
      const readerSync = reader.prepare('PRAGMA synchronous').get().synchronous;
      assert.equal(readerSync, 2);
      reader.close();
      writer.close();
      checks++;
    } finally {
      await rm(dbDir, {recursive: true, force: true});
    }
    const rReaderClaim = clone(valid);
    rReaderClaim.environment.storage.writer_synchronous_evidence = 'post-stop-reader-pragma';
    assert.throws(() => validateDeployedBrowserReport(rReaderClaim, {requirePass: true}));
    checks++;
  }

  // 12. HTML viewer escapes free-text metadata fields safely.
  {
    const xss = clone(valid);
    xss.environment.browser = 'Chrome <script>alert(1)</script> "test" &';
    xss.environment.storage.ledger_mount_fstype = '<img src=x onerror=alert(2)>';
    xss.scope = 'scoped <b>note</b> & "quote"';
    const html = renderDeployedBrowserHtml(xss);
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes('<img '));
    assert.ok(!html.includes('<b>note</b>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
    checks++;
  }

  console.log(JSON.stringify({suite: 'f05-deployed-browser-verifier', checks, passed: true}));
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  try {
    if (process.argv[2] === '--self-test' && process.argv.length === 3) {
      await runSelfTest();
    } else if (process.argv.length >= 3 && process.argv.length <= 4 && process.argv[2].endsWith('.json')) {
      const requirePass = process.argv[3] === '--require-pass';
      if (process.argv.length === 4 && !requirePass) throw Error('usage');
      const r = await verifyDeployedBrowserFile(process.argv[2], {requirePass});
      console.log(JSON.stringify({
        schema: r.schema,
        state: r.state,
        run: r.run,
        acquisitions: `${r.counts.acquisitions_completed}/${r.counts.acquisitions_offered}`,
        accesses: `${r.counts.accesses_completed}/${r.counts.accesses_offered}`,
        ...(r.schema === 'tf-f05-deployed-browser-1'
          ? {storage_provenance_note: 'v1 sqlite_synchronous=2 reflects post-stop reader connection; writer FULL (2) is established by inspected product/rust/issuer/src/storage.rs in frozen 9c8a6f3'}
          : {}),
        scope: 'checksum, sample reconciliation, and counter invariants; not third-party execution attestation'
      }));
    } else {
      throw Error('usage');
    }
  } catch {
    console.error('Deployed-browser receipt refused: schema, timing invariant, counter reconciliation, or checksum invalid.');
    process.exitCode = 1;
  }
}
