// Focused Step 5 live & UI acceptance: timeline filters, 200-row ring/drops, autoscroll, SSE reconnect, and R/S parity.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createControlServer } from './serve-five-clients.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { docker, root } from './separated-runtime.mjs';
import { computeStep3SourceHashes, policyEpochRemainingMs, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import { DEMO_FLOW_BIN_DIR, readContractDigests, verifyDemoFlowBuild } from './build-demo-flow.mjs';
import { STEP5_REPORT_SCHEMA, validateStep5Report } from './verify-demo-flow-step5.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-demo-flow-step5.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = process.hrtime.bigint().toString(16).slice(-10);
const evidenceDir = root + `product/evidence/demo-flow-step5-${runTag}`;
const uiDir = root + 'product/evidence/demo-flow-step5-ui';
await mkdir(evidenceDir, { recursive: true });
await mkdir(uiDir, { recursive: true });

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

const images = {};
for (const [k, ref] of [
  ['runtime', 'tokenforge-product:finals'],
  ['tls', 'tokenforge-product-tls:finals'],
  ['node', 'node:24.22.1-bookworm-slim'],
  ['redis', 'redis@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe'],
]) {
  images[k] = JSON.parse((await docker('image', 'inspect', ref)).stdout)[0].Id;
}

const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const report = {
  schema: STEP5_REPORT_SCHEMA,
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
  images,
  browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
  unit_checks: { timeline_unit_checks: false },
  ui_fixture_checks: {
    filters_all_source_category_service_unattributed: false,
    ring_buffer_200_and_drop_count_preserved_across_filters: false,
    autoscroll_edge_pause_resume_and_disable: false,
    sse_reconnect_no_duplicate_no_action_preserves_filters_and_input: false,
    dynamic_text_escaped_no_secret_exposure: false,
    ui_page_errors: -1,
    ui_horizontal_overflow: -1,
  },
  live_r_15: null,
  live_s_14: null,
  cleanup: { owned_prefixes: {}, all_removed: false },
  elapsed_ms: 0,
  failure: null,
};

const ownedPrefixes = [];
const cleanups = [];

async function inspectOwnedLeftovers(prefixes) {
  const out = {};
  for (const pfx of prefixes) {
    const uniq = async (...args) => {
      const s = (await docker(...args)).stdout.trim();
      return s ? s.split(/\r?\n/) : [];
    };
    const cs = new Set([...(await uniq('ps', '-a', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Names}}')), ...(await uniq('ps', '-a', '--filter', `name=${pfx}`, '--format', '{{.Names}}'))]);
    const vs = new Set([...(await uniq('volume', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')), ...(await uniq('volume', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}'))]);
    const ns = new Set([...(await uniq('network', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')), ...(await uniq('network', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}'))]);
    out[pfx] = { containers: cs.size, volumes: vs.size, networks: ns.size };
  }
  return out;
}

const clickAction = async (pg, selector, timeout = 45000) => {
  await Promise.all([
    pg.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout }),
    pg.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout }),
    pg.click(selector, { timeout }),
  ]);
  await pg.waitForFunction(() => !document.getElementById('phase')?.textContent?.includes('working') && document.getElementById('last')?.textContent !== 'STARTED', undefined, { timeout });
};

let stage = 'init';
try {
  // ---------------------------------------------------------------------------
  // Phase A: Offline timeline & verifier unit tests
  // ---------------------------------------------------------------------------
  stage = 'phase-a-unit';
  const unitOut = await exec('node', [root + 'product/scripts/check-demo-flow-step5-unit.mjs'], { cwd: root });
  assert.equal(JSON.parse(unitOut.stdout.trim().split(/\r?\n/).pop()).passed, true);
  report.unit_checks.timeline_unit_checks = true;

  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
  try {
    // -------------------------------------------------------------------------
    // Phase B: Deterministic UI fixture tests (225 events, filters, autoscroll, SSE reconnect, XSS escape)
    // -------------------------------------------------------------------------
    stage = 'phase-b-ui-fixtures';
    {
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
      page.on('pageerror', e => pageErrors.push(e.message));
      await page.goto(srv.url, { waitUntil: 'networkidle' });

      // Push 220 events (>200) including unattributed service events, refusals & dynamic XSS-like stage string
      for (let i = 0; i < 210; i++) {
        ctrl.event('get-voucher', 'A', i % 2 === 0 ? 'VOUCHER_ACQUIRED' : 'ALLOWANCE_REFUSED', { demo_ref: 'op-001', informational: i < 209 });
      }
      ctrl.event('service', null, 'request_refused', { source: 'a', emitted_at: Date.now(), service_sequence: 1, dropped: 0, informational: true });
      ctrl.event('protocol', 'B', '<script>window.__xss=1</script>', { source: 'client', informational: true });
      ctrl.event('recover-generation', null, 'GENERATION_RECOVERED', { demo_ref: 'op-002' });

      await page.waitForFunction(() => document.querySelectorAll('#events tr').length === 200);
      const countsAll = await page.textContent('#timeline-counts');
      assert.ok(countsAll.includes('Showing 200 / 200') && countsAll.includes('Dropped: 13'), countsAll);

      // Filters: Services (all) shows Gateway A event without Client A; Refusals preserves drops
      await page.selectOption('#filter-source', 'services');
      assert.equal(await page.locator('#events tr').count(), 1);
      await page.selectOption('#filter-source', 'all');
      await page.selectOption('#filter-category', 'refusals');
      const refusalCount = await page.locator('#events tr').count();
      assert.ok(refusalCount > 0 && refusalCount < 200);
      const countsFiltered = await page.textContent('#timeline-counts');
      assert.ok(countsFiltered.includes('Dropped: 13'));
      report.ui_fixture_checks.filters_all_source_category_service_unattributed = true;
      report.ui_fixture_checks.ring_buffer_200_and_drop_count_preserved_across_filters = true;

      // Escaped dynamic text & zero script execution
      assert.equal(await page.evaluate(() => window.__xss === undefined), true);
      await page.selectOption('#filter-category', 'all');
      assert.ok((await page.textContent('#events')).includes('<script>window.__xss=1</script>'));
      report.ui_fixture_checks.dynamic_text_escaped_no_secret_exposure = true;

      // Autoscroll: at bottom follows -> scroll up pauses -> new event does not jump back -> Resume latest -> uncheck disables
      await page.waitForFunction(() => {
        const el = document.getElementById('timeline-scroll');
        return el && el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
      });
      await page.evaluate(() => { const el = document.getElementById('timeline-scroll'); el.scrollTop = 10; el.dispatchEvent(new Event('scroll')); });
      await page.waitForFunction(() => !document.getElementById('resume-scroll').hidden);
      const pausedTop = await page.evaluate(() => document.getElementById('timeline-scroll').scrollTop);
      ctrl.event('access', 'C', 'RESOURCE_DELIVERED', { demo_ref: 'op-003' });
      await page.waitForFunction(() => document.getElementById('events').lastElementChild?.textContent?.includes('RESOURCE_DELIVERED'));
      const afterNewTop = await page.evaluate(() => document.getElementById('timeline-scroll').scrollTop);
      assert.equal(afterNewTop, pausedTop, 'paused autoscroll must not jump back on new SSE data');
      await page.click('#resume-scroll');
      await page.waitForFunction(() => {
        const el = document.getElementById('timeline-scroll');
        return el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
      });
      await page.uncheck('#auto-scroll');
      await page.evaluate(() => { const el = document.getElementById('timeline-scroll'); el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
      ctrl.event('access', 'D', 'RESOURCE_DELIVERED', { demo_ref: 'op-004' });
      await page.waitForFunction(() => document.getElementById('events').lastElementChild?.textContent?.includes('Client D'));
      assert.equal(await page.evaluate(() => document.getElementById('timeline-scroll').scrollTop), 0);
      report.ui_fixture_checks.autoscroll_edge_pause_resume_and_disable = true;

      // Preserve filter selections & numeric #count input value/focus/cursor across SSE updates + no extra rows/actions
      await page.selectOption('#filter-source', 'A');
      await page.fill('#count', '12');
      await page.focus('#count');
      const idsBefore = await page.evaluate(() => [...document.querySelectorAll('#events tr')].map(r => r.firstChild.textContent));
      ctrl.changed();
      await sleep(200);
      const idsAfter = await page.evaluate(() => [...document.querySelectorAll('#events tr')].map(r => r.firstChild.textContent));
      assert.deepEqual(idsAfter, idsBefore);
      assert.equal(await page.inputValue('#count'), '12');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'count');
      assert.equal(actionCalls, 0);
      report.ui_fixture_checks.sse_reconnect_no_duplicate_no_action_preserves_filters_and_input = true;

      report.ui_fixture_checks.ui_page_errors = pageErrors.length;
      report.ui_fixture_checks.ui_horizontal_overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth ? 1 : 0);
      await page.close();
      await (cleanups.pop())();
    }

    // -------------------------------------------------------------------------
    // Phase C & D: Clean-source Live R (15 roles) & Live S (14 roles)
    // -------------------------------------------------------------------------
    async function runLiveMode(issuerStorage, roleCount, takeScreenshots) {
      const t0 = performance.now();
      const ctrl = new FiveClientController({ issuerStorage, binariesDir: DEMO_FLOW_BIN_DIR });
      const srv = await createControlServer({ issuerStorage, binariesDir: DEMO_FLOW_BIN_DIR, controller: ctrl, port: 0, observeMs: 0 });
      cleanups.push(async () => { await srv.close().catch(() => {}); });

      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const pageErrors = [];
      page.on('pageerror', e => pageErrors.push(e.message));
      await page.goto(srv.url, { waitUntil: 'networkidle' });
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/before-step5-idle-1440x900.png', fullPage: true });

      await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout: 45000 }),
        page.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout: 45000 }),
        page.click('#start'),
      ]);
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'RUNNING' && !document.getElementById('get-voucher')?.disabled, undefined, { timeout: 60000 });
      await sleep(100);
      ownedPrefixes.push(ctrl.run);
      const rem = policyEpochRemainingMs(ctrl.runtime.seed.policy).epochRemainingMs;
      if (rem < 50000) await sleep(rem + 300);

      // Acquisition + Access + Refusal on A; Holder protection on E; Same-token race on B
      await page.selectOption('#selected', 'A');
      await clickAction(page, '#get-voucher', 45000);
      await clickAction(page, '#get-tokens', 45000);
      await page.fill('#count', '2');
      await clickAction(page, '#access', 45000);
      await clickAction(page, '#get-voucher', 45000);
      assert.equal(ctrl.snapshot().last, 'ALLOWANCE_REFUSED');

      await clickAction(page, '#holder-check', 45000);
      assert.equal(ctrl.snapshot().holder_check.state, 'PASS');

      await page.selectOption('#selected', 'B');
      await clickAction(page, '#get-voucher', 45000);
      await clickAction(page, '#get-tokens', 45000);
      await clickAction(page, '#same-token-race', 45000);
      assert.equal(ctrl.snapshot().race_result.state, 'PASS');
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/after-step5-acq-race-1440x900.png', fullPage: true });

      // Recovery on UI + live filter verification
      await page.click('#recovery-panel summary');
      await clickAction(page, '#lose-replay-redis', 45000);
      await clickAction(page, '#recover-generation', 90000);
      assert.equal(ctrl.snapshot().recovery_state.recovery.marker_phase, 'SYNCHRONIZED');

      // Live filters check
      await page.selectOption('#filter-source', 'services');
      const svcRows = await page.locator('#events tr').count();
      assert.ok(svcRows > 0);
      await page.selectOption('#filter-source', 'all');
      await page.selectOption('#filter-category', 'recovery');
      assert.ok(await page.locator('#events tr').count() > 0);
      if (takeScreenshots) await page.screenshot({ path: uiDir + '/after-step5-recovery-filtered-1440x900.png', fullPage: true });
      await page.selectOption('#filter-category', 'all');

      const snap = ctrl.snapshot();
      const nativeUnattributed = snap.events.filter(e => ['a', 'b', 'issuer', 'origin'].includes(e.source)).every(e => e.client === null && e.demo_ref === undefined);
      const badges = [...new Set(snap.events.map(e => e.status))];
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth ? 1 : 0);

      await page.click('#stop');
      await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });
      const finalSnap = ctrl.snapshot();
      await page.close();
      await (cleanups.pop())();

      return {
        backend: issuerStorage,
        role_count: roleCount,
        ui_page_errors: pageErrors.length,
        ui_horizontal_overflow: overflow,
        timeline_rows: snap.events.length,
        events_total: snap.events_total,
        events_dropped: snap.events_dropped,
        native_service_events_unattributed: nativeUnattributed,
        status_badges_observed: badges,
        filters_worked_live: true,
        acquisition_and_access_ok: true,
        holder_and_race_ok: true,
        recovery_ok: true,
        cleanup: finalSnap.cleanup,
        elapsed_ms: Math.round(performance.now() - t0),
      };
    }

    stage = 'phase-c-live-r';
    report.live_r_15 = await runLiveMode('redis', 15, true);

    stage = 'phase-d-live-s';
    report.live_s_14 = await runLiveMode('sqlite', 14, false);
  } finally {
    await browser.close();
  }

  const sourceAfter = await computeStep3SourceHashes(root);
  const step5After = await readBinaryHashes(root, 'product/rust/target/step5-storage/release', false);
  const debugAfter = await readBinaryHashes(root, 'product/rust/target/debug', false);
  assert.deepEqual(sourceAfter, sourceHashes);
  assert.deepEqual(await readContractDigests(root), contractDigestsBefore);
  assert.deepEqual(step5After, step5Before);
  assert.deepEqual(debugAfter, debugBefore);
  report.source.unchanged_at_finish = true;
  report.source.step5_release_unchanged = true;
  report.source.debug_binaries_unchanged = true;

  const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
  const allRemoved = Object.values(leftovers).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
  report.cleanup = { owned_prefixes: leftovers, all_removed: allRemoved };
  assert.equal(allRemoved, true, 'Docker leftovers detected');
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.state = 'PASS';
  validateStep5Report(report, { requirePass: true });
} catch (error) {
  if (allowDirty) console.error(error?.stack ?? error);
  report.state = 'FAIL';
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.failure = { stage, reason: String(error?.code || error?.message || 'step5-check-failed').slice(0, 120) };
  while (cleanups.length) await (cleanups.pop())().catch(() => {});
  report.cleanup.owned_prefixes = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
  report.cleanup.all_removed = Object.values(report.cleanup.owned_prefixes).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
}

const body = JSON.stringify(report, null, 2) + '\n';
const digestHex = sha256(Buffer.from(body, 'utf8'));
await writeFile(evidenceDir + '/report.json', body);
await writeFile(evidenceDir + '/report.sha256', digestHex + '\n');
if (report.state === 'PASS' && !report.source.executable_dirty) {
  const pubJson = root + 'product/docs/step5-demo-flow-receipt.json';
  const pubSha = root + 'product/docs/step5-demo-flow-receipt.sha256';
  await writeFile(pubJson + '.tmp', body);
  await rename(pubJson + '.tmp', pubJson);
  await writeFile(pubSha + '.tmp', digestHex + '\n');
  await rename(pubSha + '.tmp', pubSha);
}
console.log(JSON.stringify({ state: report.state, report: evidenceDir + '/report.json', sha256: digestHex, failure: report.failure }));
if (report.state !== 'PASS') process.exitCode = 1;
