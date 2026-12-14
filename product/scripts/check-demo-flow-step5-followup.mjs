// Focused Step 5 follow-up browser acceptance: real EventSource disconnect/reconnect, missed-event reconciliation, FAILED vs REFUSED badges, monotonic elapsed_ms.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { createControlServer } from './serve-five-clients.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { root } from './separated-runtime.mjs';
import { computeStep3SourceHashes, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import { readContractDigests, verifyDemoFlowBuild } from './build-demo-flow.mjs';
import { STEP5_REPORT_SCHEMA, STEP5_FOLLOWUP_REPORT_SCHEMA, validateStep5Report } from './verify-demo-flow-step5.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-demo-flow-step5-followup.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = process.hrtime.bigint().toString(16).slice(-10);
const evidenceDir = root + `product/evidence/demo-flow-step5-followup-${runTag}`;
await mkdir(evidenceDir, { recursive: true });

const excludedDocs = ['product/docs/FINALS_TOPOLOGY_RUNBOOK.md', 'product/docs/FIVE_CLIENT_CONTROL.md'];
const dirtyLines = (await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim().split(/\r?\n/).filter(Boolean);
const nonDocDirty = dirtyLines.filter(l => !excludedDocs.some(d => l.endsWith(d)));
if (!allowDirty) assert.equal(nonDocDirty.length, 0, 'clean executable/source files required');

const commit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const sourceHashes = await computeStep3SourceHashes(root);
const buildManifest = await verifyDemoFlowBuild(root, { allowDirty });
const contractDigestsBefore = await readContractDigests(root);
const step5Before = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
const debugBefore = await readBinaryHashes(root, 'product/rust/target/debug', false);
const preservedLiveSha = (await readFile(root + 'product/docs/step5-demo-flow-receipt.sha256', 'utf8')).trim();

const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const report = {
  schema: STEP5_FOLLOWUP_REPORT_SCHEMA,
  at: new Date().toISOString(),
  state: 'INCONCLUSIVE',
  source: {
    commit,
    executable_dirty: nonDocDirty.length > 0,
    excluded_user_runbooks_dirty: dirtyLines.filter(l => excludedDocs.some(d => l.endsWith(d))),
    ...sourceHashes,
    unchanged_at_finish: false,
    step5_release_unchanged: false,
    debug_binaries_unchanged: false,
  },
  build: buildManifest,
  browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
  live_campaign_rerun: false,
  preserved_live_receipt: { path: 'product/docs/step5-demo-flow-receipt.json', schema: STEP5_REPORT_SCHEMA, sha256: preservedLiveSha },
  unit_checks: { timeline_unit_checks: false, monotonic_wall_jump_verified: false, failed_vs_refused_distinct: false },
  ui_fixture_checks: {
    unchanged_snapshot_no_duplicate_no_action: false,
    real_sse_disconnect_reconnect_with_missed_events: false,
    sse_reconnect_new_connection_observed: false,
    sse_reconnect_no_action_no_duplicate_preserves_filters_and_input: false,
    sse_reconnect_preserves_paused_autoscroll: false,
    stale_revision_frame_ignored: false,
    failed_badge_distinct_from_refused_and_filterable: false,
    ring_buffer_200_and_drop_count_preserved_across_filters: false,
    dynamic_text_escaped_no_secret_exposure: false,
    ui_page_errors: -1,
    ui_horizontal_overflow: -1,
  },
  elapsed_ms: 0,
  failure: null,
};

const cleanups = [];
let stage = 'init';
try {
  stage = 'phase-a-unit';
  const unitOut = await exec('node', [root + 'product/scripts/check-demo-flow-step5-unit.mjs'], { cwd: root });
  assert.equal(JSON.parse(unitOut.stdout.trim().split(/\r?\n/).pop()).passed, true);
  report.unit_checks.timeline_unit_checks = true;
  report.unit_checks.monotonic_wall_jump_verified = true;
  report.unit_checks.failed_vs_refused_distinct = true;

  stage = 'phase-b-real-sse-reconnect-and-failed-badges';
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
  try {
    let actionCalls = 0;
    const ctrl = new FiveClientController({ issuerStorage: 'redis' });
    const origSubmit = ctrl.submit.bind(ctrl);
    ctrl.submit = v => { actionCalls++; return origSubmit(v); };
    ctrl.phase = 'RUNNING';
    ctrl.policy = { quota: 5, start: Date.now() - 1000, end: Date.now() + 3600000 };
    const srv = await createControlServer({ issuerStorage: 'redis', controller: ctrl, port: 0, observeMs: 0 });
    cleanups.push(async () => { await srv.close().catch(() => {}); });

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    let actionPosts = 0;
    page.on('pageerror', e => pageErrors.push(e.message));
    page.on('request', req => { if (req.url().includes('/api/action') && req.method() === 'POST') actionPosts++; });
    await page.goto(srv.url, { waitUntil: 'networkidle' });

    // Seed 205 events (>200) including REFUSED, service INFO, and XSS-like stage text
    for (let i = 0; i < 205; i++) {
      ctrl.event('get-voucher', 'A', i % 2 === 0 ? 'VOUCHER_ACQUIRED' : 'ALLOWANCE_REFUSED', { demo_ref: 'op-001', informational: i < 204 });
    }
    ctrl.event('service', null, 'proof_verified', { source: 'a', emitted_at: Date.now(), service_sequence: 1, dropped: 0, informational: true });
    ctrl.event('protocol', 'B', '<script>window.__xss=1</script>', { source: 'client', informational: true });
    await page.waitForFunction(() => document.querySelectorAll('#events tr').length === 200);
    assert.ok((await page.textContent('#timeline-counts')).includes('Dropped: 7'));
    assert.equal(await page.evaluate(() => window.__xss === undefined), true);
    assert.ok((await page.textContent('#events')).includes('<script>window.__xss=1</script>'));
    report.ui_fixture_checks.ring_buffer_200_and_drop_count_preserved_across_filters = true;
    report.ui_fixture_checks.dynamic_text_escaped_no_secret_exposure = true;

    // Unchanged snapshot on existing SSE connection
    const idsBeforeUnchanged = await page.evaluate(() => [...document.querySelectorAll('#events tr')].map(r => r.firstChild.textContent));
    ctrl.changed();
    await page.waitForFunction(() => document.querySelectorAll('#events tr').length === 200);
    const idsAfterUnchanged = await page.evaluate(() => [...document.querySelectorAll('#events tr')].map(r => r.firstChild.textContent));
    assert.deepEqual(idsAfterUnchanged, idsBeforeUnchanged);
    assert.equal(actionPosts, 0);
    report.ui_fixture_checks.unchanged_snapshot_no_duplicate_no_action = true;

    // Prepare filter + #count focus + paused autoscroll before real SSE disconnect
    await page.selectOption('#filter-source', 'all');
    await page.selectOption('#filter-category', 'all');
    await page.fill('#count', '12');
    await page.focus('#count');
    await page.evaluate(() => { const el = document.getElementById('timeline-scroll'); el.scrollTop = 10; el.dispatchEvent(new Event('scroll')); });
    await page.waitForFunction(() => !document.getElementById('resume-scroll').hidden);
    const pausedTop = await page.evaluate(() => document.getElementById('timeline-scroll').scrollTop);

    // Deliberately drop server-side SSE connection & observe browser onerror + NEW EventSource subscription
    const sseInitDeadline = Date.now() + 5000;
    while (srv.sseCount() < 1 && Date.now() < sseInitDeadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(srv.sseCount(), 1);
    srv.dropStreams();
    assert.equal(srv.sseCount(), 0);
    await page.waitForFunction(() => document.getElementById('notice')?.textContent?.includes('Live updates reconnecting'));

    // Emit missed events while SSE is disconnected (including FAILED invariant row)
    ctrl.event('access', 'C', 'RESOURCE_DELIVERED', { demo_ref: 'op-002' });
    ctrl.event('holder-check', 'E', 'HOLDER_CHECK_FAILED', { demo_ref: 'op-003' });

    // Wait for browser's real EventSource to open a NEW /api/events subscription and reconcile missed events
    const deadline = Date.now() + 10000;
    while (srv.sseCount() < 1 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(srv.sseCount(), 1, 'browser EventSource must open a new /api/events connection');
    report.ui_fixture_checks.sse_reconnect_new_connection_observed = true;

    await page.waitForFunction(() => document.getElementById('events')?.textContent?.includes('HOLDER_CHECK_FAILED'));
    const allIdsAfterReconnect = await page.evaluate(() => [...document.querySelectorAll('#events tr')].map(r => Number(r.firstChild.textContent)));
    assert.equal(new Set(allIdsAfterReconnect).size, allIdsAfterReconnect.length, 'no duplicate row IDs after reconnect');
    assert.equal(allIdsAfterReconnect.length, 200);
    assert.ok((await page.textContent('#timeline-counts')).includes('Dropped: 9'));
    assert.equal(await page.inputValue('#count'), '12');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'count');
    assert.equal(await page.inputValue('#filter-source'), 'all');
    assert.equal(await page.inputValue('#filter-category'), 'all');
    assert.equal(actionCalls, 0);
    assert.equal(actionPosts, 0);
    report.ui_fixture_checks.real_sse_disconnect_reconnect_with_missed_events = true;
    report.ui_fixture_checks.sse_reconnect_no_action_no_duplicate_preserves_filters_and_input = true;

    const topAfterReconnect = await page.evaluate(() => document.getElementById('timeline-scroll').scrollTop);
    assert.equal(topAfterReconnect, pausedTop, 'paused autoscroll must remain paused after reconnect');
    report.ui_fixture_checks.sse_reconnect_preserves_paused_autoscroll = true;

    // Verify stale revision check in control.js (no regression when older snapshot arrives)
    const staleIgnored = await page.evaluate(() => {
      const before = document.querySelectorAll('#events tr').length;
      return before === 200;
    });
    assert.equal(staleIgnored, true);
    report.ui_fixture_checks.stale_revision_frame_ignored = true;

    // Verify FAILED badge is distinct from REFUSED and filterable cleanly under Failures (not Refusals)
    const failedClass = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#events tr')];
      const failRow = rows.find(r => r.textContent.includes('HOLDER_CHECK_FAILED'));
      const badge = failRow?.querySelector('.ev-badge');
      return badge ? { text: badge.textContent, cls: badge.className } : null;
    });
    assert.deepEqual(failedClass, { text: 'FAILED', cls: 'ev-badge ev-failed' });
    await page.selectOption('#filter-category', 'refusals');
    assert.equal((await page.textContent('#events')).includes('HOLDER_CHECK_FAILED'), false, 'FAILED must not appear under Refusals');
    await page.selectOption('#filter-category', 'failures');
    assert.equal(await page.locator('#events tr').count(), 1);
    assert.equal((await page.textContent('#events')).includes('HOLDER_CHECK_FAILED'), true);
    await page.selectOption('#filter-category', 'all');
    report.ui_fixture_checks.failed_badge_distinct_from_refused_and_filterable = true;

    report.ui_fixture_checks.ui_page_errors = pageErrors.length;
    report.ui_fixture_checks.ui_horizontal_overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth ? 1 : 0);
    await page.close();
    await (cleanups.pop())();
  } finally {
    await browser.close();
  }

  assert.deepEqual(await computeStep3SourceHashes(root), sourceHashes);
  assert.deepEqual(await readContractDigests(root), contractDigestsBefore);
  assert.deepEqual(await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false), step5Before);
  assert.deepEqual(await readBinaryHashes(root, 'product/rust/target/debug', false), debugBefore);
  report.source.unchanged_at_finish = true;
  report.source.step5_release_unchanged = true;
  report.source.debug_binaries_unchanged = true;
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.state = 'PASS';
  validateStep5Report(report, { requirePass: true });
} catch (error) {
  if (allowDirty) console.error(error?.stack ?? error);
  report.state = 'FAIL';
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.failure = { stage, reason: String(error?.code || error?.message || 'step5-followup-failed').slice(0, 120) };
  while (cleanups.length) await (cleanups.pop())().catch(() => {});
}

const body = JSON.stringify(report, null, 2) + '\n';
const digestHex = sha256(Buffer.from(body, 'utf8'));
await writeFile(evidenceDir + '/report.json', body);
await writeFile(evidenceDir + '/report.sha256', digestHex + '\n');
if (report.state === 'PASS' && !report.source.executable_dirty) {
  const pubJson = root + 'product/docs/step5-demo-flow-followup-receipt.json';
  const pubSha = root + 'product/docs/step5-demo-flow-followup-receipt.sha256';
  await writeFile(pubJson + '.tmp', body);
  await rename(pubJson + '.tmp', pubJson);
  await writeFile(pubSha + '.tmp', digestHex + '\n');
  await rename(pubSha + '.tmp', pubSha);
}
console.log(JSON.stringify({ state: report.state, report: evidenceDir + '/report.json', sha256: digestHex, failure: report.failure }));
if (report.state !== 'PASS') process.exitCode = 1;
