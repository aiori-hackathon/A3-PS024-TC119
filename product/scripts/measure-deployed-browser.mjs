// F05 bounded native-browser + packaged Nginx/TLS + Rust + persistent SQLite timing slice.
// Uses frozen 9c8a6f3 runtime images unchanged. See product/docs/DEPLOYED_TIMING_PLAN.md.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, open, readFile, realpath, rm, unlink} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {connect as netConnect} from 'node:net';
import os from 'node:os';
import {resolve, sep} from 'node:path';
import {request as httpsRequest} from 'node:https';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {profileTrust} from './native-browser-trust.mjs';
import {summarizeSamples, validateDeployedBrowserReport, writeDeployedBrowserReport} from './verify-deployed-browser.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const {chromium} = require('playwright-core');

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const repoDir = resolve(rootDir, '..');
const lockPath = resolve(rootDir, '.runtime/judge-controller.lock');
const originUrl = 'https://app.localhost:8443';
const sourceFiles = [
  'scripts/measure-deployed-browser.mjs',
  'scripts/verify-deployed-browser.mjs',
  'scripts/deploy.mjs',
  'scripts/native-browser-trust.mjs',
  'docs/DEPLOYED_TIMING_PLAN.md',
  'contracts/holder-v2.json'
];
const ACTION_TIMEOUT_MS = 15000;
const MIN_EPOCH_REMAINING_MS = 360000;

const sha256 = v => createHash('sha256').update(v).digest('hex');
const pause = ms => new Promise(r => setTimeout(r, ms));

async function computeSourceHash() {
  const parts = [];
  for (const rel of sourceFiles) parts.push([rel, sha256(await readFile(resolve(rootDir, rel)))]);
  return sha256(JSON.stringify(parts));
}

function findBrowserExecutable() {
  const path = [
    process.env.TOKENFORGE_BROWSER_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ].find(p => p && existsSync(p));
  if (!path) throw Error('an installed Chromium browser is required');
  return path;
}

async function isPort8443Occupied() {
  return new Promise(resolvePromise => {
    const s = netConnect({host: '127.0.0.1', port: 8443});
    let done = false;
    const end = v => { if (!done) { done = true; s.destroy(); resolvePromise(v); } };
    s.on('connect', () => end(true));
    s.on('error', () => end(false));
    s.setTimeout(500, () => end(false));
  });
}

async function fetchOriginAsset(ca, pathname) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpsRequest({
      hostname: '127.0.0.1',
      port: 8443,
      servername: 'app.localhost',
      ca,
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      agent: false,
      path: pathname,
      method: 'GET',
      headers: {host: 'app.localhost:8443', connection: 'close'}
    }, res => {
      const chunks = [];
      let total = 0;
      res.on('data', c => {
        total += c.length;
        if (total > 262144) req.destroy(Error('asset bound exceeded'));
        else chunks.push(c);
      });
      res.on('end', () => {
        if (!res.complete || res.statusCode !== 200) rejectPromise(Error('asset fetch refused'));
        else resolvePromise(Buffer.concat(chunks));
      });
    });
    req.on('error', rejectPromise);
    req.setTimeout(3000, () => req.destroy(Error('asset timeout')));
    req.end();
  });
}

export async function measureUiAction(page, {buttonSelector, timeoutMs = ACTION_TIMEOUT_MS, expectAcquire}) {
  const watcher = await page.evaluateHandle(({buttonSelector, timeoutMs, expectAcquire}) => {
    const btn = document.querySelector(buttonSelector);
    const signout = document.querySelector('#signout');
    const login = document.querySelector('#login');
    if (!btn || btn.disabled || !signout || signout.disabled || !login) {
      return {promise: Promise.resolve({status: 'failed', reason: 'precondition-disabled', duration_ms: null, sawBusy: false})};
    }
    let settled = false;
    let started = false;
    let sawBusy = false;
    let t0 = 0;
    let observer;
    let timer;
    let resolveOuter;
    const promise = new Promise(r => { resolveOuter = r; });
    const onClick = () => {
      t0 = performance.now();
      started = true;
      queueMicrotask(check);
    };
    const cleanup = () => {
      clearTimeout(timer);
      observer?.disconnect();
      btn.removeEventListener('click', onClick, true);
    };
    const finish = payload => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveOuter(payload);
    };
    const check = () => {
      if (!started) return;
      if (signout.disabled) sawBusy = true;
      if (!sawBusy) return;
      const loginVisible = !login.hidden;
      if (!signout.disabled || loginVisible) {
        const t1 = performance.now();
        const elapsed = t1 - t0;
        const duration_ms = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : null;
        const balanceText = document.querySelector('#balance')?.textContent ?? '';
        const stateText = document.querySelector('#state')?.textContent ?? '';
        const messageText = document.querySelector('#message')?.textContent ?? '';
        const resourceText = document.querySelector('#resource')?.textContent ?? '';
        const readDisabled = !!document.querySelector('#read')?.disabled;
        if (loginVisible) {
          finish({status: 'refused', reason: 'sign-in-required', duration_ms: null, sawBusy, balanceText, stateText, messageText, resourceText, readDisabled});
          return;
        }
        if (expectAcquire) {
          const ok = balanceText === '5' && stateText === 'usable' && messageText === 'Your allowance is ready.' && !readDisabled;
          finish({
            status: ok ? (duration_ms === null ? 'failed' : 'completed') : 'refused',
            reason: ok ? (duration_ms === null ? 'invalid-monotonic-duration' : null) : 'unexpected-acquire-dom',
            duration_ms: ok ? duration_ms : null,
            sawBusy, balanceText, stateText, messageText, resourceText, readDisabled
          });
        } else {
          const ok = messageText === 'Protected resource received.' && /TokenForge protected research brief/.test(resourceText);
          finish({
            status: ok ? (duration_ms === null ? 'failed' : 'completed') : 'refused',
            reason: ok ? (duration_ms === null ? 'invalid-monotonic-duration' : null) : 'unexpected-access-dom',
            duration_ms: ok ? duration_ms : null,
            sawBusy, balanceText, stateText, messageText, resourceText, readDisabled
          });
        }
      }
    };
    observer = new MutationObserver(check);
    observer.observe(document.body, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden']});
    btn.addEventListener('click', onClick, {capture: true, once: true});
    timer = setTimeout(() => finish({status: 'timeout', reason: 'action-timeout', duration_ms: null, sawBusy}), timeoutMs);
    return {promise};
  }, {buttonSelector, timeoutMs, expectAcquire});

  try {
    await page.locator(buttonSelector).click({timeout: timeoutMs});
  } catch {
    await watcher.dispose().catch(() => {});
    return {status: 'failed', reason: 'click-failed', duration_ms: null, sawBusy: false};
  }
  try {
    return await page.evaluate(h => h.promise, watcher);
  } finally {
    await watcher.dispose().catch(() => {});
  }
}

export function buildActionEntry({
  sampleIndex,
  principalIndex,
  tokenIndex,
  operation,
  uiResult,
  cdpOk,
  originAfter,
  spendsAfter,
  authorityDigest
}) {
  const balanceText = uiResult.balanceText ?? '';
  const balance_after = /^[0-5]$/.test(balanceText) ? Number(balanceText) : null;
  let status = uiResult.status;
  let duration_ms = uiResult.duration_ms;
  if (status === 'completed' && (!cdpOk || typeof duration_ms !== 'number' || !Number.isFinite(duration_ms) || duration_ms <= 0 || originAfter === null || spendsAfter === null || !authorityDigest)) {
    status = 'failed';
    duration_ms = null;
  }
  if (status !== 'completed') duration_ms = null;
  return {
    sample_index: sampleIndex,
    principal_index: principalIndex,
    token_index: tokenIndex,
    operation,
    status,
    duration_ms,
    cdp_expected_responses: !!cdpOk,
    balance_after,
    origin_deliveries_after: originAfter,
    redis_spends_after: spendsAfter,
    authority_digest: authorityDigest
  };
}

export class SanitizedFailure extends Error {
  constructor(code) {
    super(code);
    this.name = 'SanitizedFailure';
    this.code = code;
  }
}

export async function executeOfferedAction({
  report,
  sampleIndex,
  principalIndex,
  tokenIndex,
  operation,
  expectedOriginBefore,
  expectedSpendsBefore,
  baselineAuthority,
  runAction,
  verifyCdp,
  runObserve
}) {
  let uiResult = {status: 'failed', reason: 'ui-action-error', duration_ms: null, sawBusy: false};
  let cdpOk = false;
  let obs = null;
  let stepReason = null;

  try {
    try {
      uiResult = await runAction();
    } catch {
      uiResult = {status: 'failed', reason: 'ui-action-error', duration_ms: null, sawBusy: false};
      stepReason = 'ui-action-error';
    }
    try {
      cdpOk = !!(await verifyCdp());
      if (!cdpOk && !stepReason) stepReason = uiResult.reason ?? 'cdp-verification-failed';
    } catch {
      cdpOk = false;
      if (!stepReason) stepReason = 'cdp-collection-failed';
    }
    try {
      obs = await runObserve();
      if (baselineAuthority && obs.authorityDigest !== baselineAuthority) {
        report.counts.authority_stable = false;
        if (!stepReason) stepReason = 'authority-changed';
      }
    } catch {
      obs = null;
      if (!stepReason) stepReason = 'independent-observation-failed';
    }
  } finally {
    const originAfter = obs ? obs.originDeliveries : null;
    const spendsAfter = obs ? obs.spends : null;
    const authorityDigest = obs ? obs.authorityDigest : null;
    const expectedOriginAfter = operation === 'acquisition' ? expectedOriginBefore : expectedOriginBefore + 1;
    const expectedSpendsAfter = operation === 'acquisition' ? expectedSpendsBefore : expectedSpendsBefore + 1;
    const countsMatch = obs !== null
      && originAfter === expectedOriginAfter
      && spendsAfter === expectedSpendsAfter
      && (!baselineAuthority || authorityDigest === baselineAuthority);
    if (obs && !countsMatch && !stepReason) stepReason = 'counter-mismatch';

    const effectiveUi = (uiResult.status === 'completed' && (!cdpOk || !countsMatch))
      ? {...uiResult, status: 'failed', duration_ms: null, reason: uiResult.reason ?? stepReason ?? 'action-unverified'}
      : uiResult;

    const entry = buildActionEntry({
      sampleIndex,
      principalIndex,
      tokenIndex,
      operation,
      uiResult: effectiveUi,
      cdpOk,
      originAfter,
      spendsAfter,
      authorityDigest
    });
    report.actions.push(entry);

    if (obs) {
      report.counts.origin_deliveries_after = originAfter;
      report.counts.redis_spends_after = spendsAfter;
    } else {
      // Missing independent observation stays null rather than retaining 0.
      report.counts.origin_deliveries_after = null;
      report.counts.redis_spends_after = null;
    }
  }

  const last = report.actions[report.actions.length - 1];
  const expectedOriginAfter = operation === 'acquisition' ? expectedOriginBefore : expectedOriginBefore + 1;
  const expectedSpendsAfter = operation === 'acquisition' ? expectedSpendsBefore : expectedSpendsBefore + 1;
  if (last.status !== 'completed' || last.origin_deliveries_after !== expectedOriginAfter || last.redis_spends_after !== expectedSpendsAfter) {
    throw new SanitizedFailure(stepReason ?? uiResult.reason ?? (operation === 'acquisition' ? 'acquisition-failed' : 'access-failed'));
  }
  return {entry: last, originAfter: last.origin_deliveries_after, spendsAfter: last.redis_spends_after};
}

export function finalizeReport(report) {
  let acqOff = 0, acqOk = 0, acqFail = 0, accOff = 0, accOk = 0, accFail = 0;
  const acqSamples = [];
  const accSamples = [];
  for (const a of report.actions) {
    if (a.operation === 'acquisition') {
      acqOff++;
      if (a.status === 'completed') { acqOk++; acqSamples.push(a.duration_ms); }
      else acqFail++;
    } else {
      accOff++;
      if (a.status === 'completed') { accOk++; accSamples.push(a.duration_ms); }
      else accFail++;
    }
  }
  report.counts.acquisitions_offered = acqOff;
  report.counts.acquisitions_completed = acqOk;
  report.counts.acquisitions_failed = acqFail;
  report.counts.accesses_offered = accOff;
  report.counts.accesses_completed = accOk;
  report.counts.accesses_failed = accFail;

  report.summary.acquisition = {
    n_offered: acqOff,
    n_completed: acqOk,
    first_acquisition_ms: report.actions[0]?.operation === 'acquisition' && report.actions[0]?.status === 'completed'
      ? report.actions[0].duration_ms
      : null,
    ...summarizeSamples(acqSamples),
    samples_ms: acqSamples
  };
  report.summary.access = {
    n_offered: accOff,
    n_completed: accOk,
    nested_within_principals: 5,
    ...summarizeSamples(accSamples),
    samples_ms: accSamples
  };
  return report;
}

async function runCollectorSelfTest() {
  const executablePath = findBrowserExecutable();
  let checks = 0;
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
      res.end(`<!doctype html><html><body>
        <strong id="state">usable</strong><strong id="balance">5</strong>
        <div id="login" hidden><button id="signin" disabled>Sign in</button></div>
        <button id="read">Read</button><button id="signout">Sign out</button>
        <p id="message"></p><pre id="resource"></pre>
        <script>
          let mode = 'ok';
          window.__setMode = m => { mode = m; };
          document.querySelector('#read').addEventListener('click', () => {
            const so = document.querySelector('#signout');
            so.disabled = true;
            if (mode === 'wallet-only') {
              setTimeout(() => {
                document.querySelector('#balance').textContent = '4';
                so.disabled = false;
              }, 10);
            } else if (mode === 'ok') {
              setTimeout(() => {
                document.querySelector('#balance').textContent = '4';
                document.querySelector('#resource').textContent = 'TokenForge protected research brief';
                document.querySelector('#message').textContent = 'Protected resource received.';
                so.disabled = false;
              }, 15);
            }
            // mode === 'hang' never flips signout back -> hits timeout
          });
        </script>
      </body></html>`);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const browser = await chromium.launch({executablePath, headless: true});
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);

    // Case 1: wallet decrement alone without resource/message must NOT count as completed.
    await page.evaluate(() => window.__setMode('wallet-only'));
    const walletOnly = await measureUiAction(page, {buttonSelector: '#read', expectAcquire: false, timeoutMs: 2000});
    assert.equal(walletOnly.status, 'refused');
    assert.equal(walletOnly.duration_ms, null);
    checks++;

    // Case 2: valid action measures positive monotonic duration.
    await page.evaluate(() => window.__setMode('ok'));
    const validUi = await measureUiAction(page, {buttonSelector: '#read', expectAcquire: false, timeoutMs: 2000});
    assert.equal(validUi.status, 'completed');
    assert.ok(typeof validUi.duration_ms === 'number' && validUi.duration_ms > 0);
    checks++;

    // Case 3: missing CDP confirmation converts completed UI action into failed with null duration.
    const missingCdp = buildActionEntry({
      sampleIndex: 1,
      principalIndex: 1,
      tokenIndex: 1,
      operation: 'access',
      uiResult: validUi,
      cdpOk: false,
      originAfter: 1,
      spendsAfter: 1,
      authorityDigest: 'a'.repeat(64)
    });
    assert.equal(missingCdp.status, 'failed');
    assert.equal(missingCdp.duration_ms, null);
    checks++;

    // Case 4: hang hits bounded timeout and stays null (not 0 ms).
    await page.evaluate(() => window.__setMode('hang'));
    const timedOut = await measureUiAction(page, {buttonSelector: '#read', expectAcquire: false, timeoutMs: 250});
    assert.equal(timedOut.status, 'timeout');
    assert.equal(timedOut.duration_ms, null);
    checks++;
  } finally {
    await browser.close();
    await new Promise(r => server.close(r));
  }

  // Case 5–8: Offered action is always retained (ordered, null duration/missing counters, non-PASS)
  // when UI action finishes but CDP collection or independent observe() throws.
  const baseTemplate = () => ({
    schema: 'tf-f05-deployed-browser-2',
    run: '112233445566',
    at: '2026-12-11T15:00:00.000Z',
    state: 'FAILED',
    phase: 'measurement',
    reason: null,
    controller: {commit: 'b'.repeat(40), source_hash: 'c'.repeat(64), source_scope: 'scripts/measure-deployed-browser.mjs', dirty: false},
    plan: {path: 'product/docs/DEPLOYED_TIMING_PLAN.md', sha256: 'd'.repeat(64)},
    deployment: {
      commit: 'e'.repeat(40), working_tree_dirty: false,
      images: [
        {reference: 'tokenforge-product:finals', id: 'sha256:' + '1'.repeat(64)},
        {reference: 'tokenforge-product-tls:finals', id: 'sha256:' + '2'.repeat(64)},
        {reference: 'tokenforge-product-redis:finals', id: 'sha256:' + '3'.repeat(64)}
      ],
      generation: '4'.repeat(32), redis_run_id: '5'.repeat(32),
      served_app_js_sha256: '6'.repeat(64), served_index_html_sha256: '7'.repeat(64)
    },
    environment: {
      browser: '158.0.8127.108', host_os: 'win32', host_cpu: 'Synthetic', host_logical_cpus: 12, host_ram_bytes: 16832090112,
      container_limits: {app_cpus: 2, app_mem_limit: '512m', app_pids_limit: 128, managed_cpus: 2, managed_mem_limit: '512m', managed_pids_limit: 128, redis_cpus: 1, redis_mem_limit: '96m', redis_pids_limit: 32, tls_cpus: 1, tls_mem_limit: '64m', tls_pids_limit: 32},
      storage: null, connection: null
    },
    prerequisites: {
      clock_state: 'PASS', epoch_remaining_at_setup_start_ms: 700000, epoch_remaining_at_measurement_start_ms: 630000,
      untrusted_ca_refused: true, trusted_tls_verified: true, trust_removed_refused: false,
      windows_or_normal_browser_store_changed: false, certificate_errors_ignored: false, routing_bridge: false
    },
    counts: {
      principals_planned: 5, acquisitions_offered: 0, acquisitions_completed: 0, acquisitions_failed: 0,
      accesses_offered: 0, accesses_completed: 0, accesses_failed: 0,
      origin_deliveries_before: 0, origin_deliveries_after: 0, redis_spends_before: 0, redis_spends_after: 0, authority_stable: true
    },
    actions: [],
    summary: {
      timing_source: 'browser-performance-now-ui-action',
      acquisition: {n_offered: 0, n_completed: 0, first_acquisition_ms: null, min_ms: null, median_ms: null, max_ms: null, samples_ms: []},
      access: {n_offered: 0, n_completed: 0, nested_within_principals: 5, min_ms: null, median_ms: null, max_ms: null, samples_ms: []}
    },
    cleanup: {fence_acknowledged: true, resources_removed: true, browser_profile_removed: true},
    scope: 'synthetic collector regression'
  });
  const okAcqUi = {status: 'completed', duration_ms: 412.5, balanceText: '5'};
  const okAccUi = {status: 'completed', duration_ms: 48.2, balanceText: '4'};
  const authDigest = 'f'.repeat(64);

  // Case 5: acquisition finishes in UI, then CDP fails.
  {
    const r = baseTemplate();
    await assert.rejects(
      () => executeOfferedAction({
        report: r, sampleIndex: 0, principalIndex: 1, tokenIndex: null, operation: 'acquisition',
        expectedOriginBefore: 0, expectedSpendsBefore: 0, baselineAuthority: authDigest,
        runAction: async () => okAcqUi,
        verifyCdp: async () => { throw Error('cdp down'); },
        runObserve: async () => ({originDeliveries: 0, spends: 0, authorityDigest: authDigest})
      }),
      e => e instanceof SanitizedFailure && e.code === 'cdp-collection-failed'
    );
    r.state = r.actions.some(a => a.status === 'completed') ? 'INCONCLUSIVE' : 'FAILED';
    r.reason = 'cdp-collection-failed';
    finalizeReport(r);
    validateDeployedBrowserReport(r, {requirePass: false});
    assert.throws(() => validateDeployedBrowserReport(r, {requirePass: true}));
    assert.equal(r.counts.acquisitions_offered, 1);
    assert.equal(r.counts.acquisitions_completed, 0);
    assert.equal(r.counts.acquisitions_failed, 1);
    assert.equal(r.actions.length, 1);
    assert.equal(r.actions[0].duration_ms, null);
    checks++;
  }

  // Case 6: acquisition finishes in UI + CDP, then observe() throws.
  {
    const r = baseTemplate();
    await assert.rejects(
      () => executeOfferedAction({
        report: r, sampleIndex: 0, principalIndex: 1, tokenIndex: null, operation: 'acquisition',
        expectedOriginBefore: 0, expectedSpendsBefore: 0, baselineAuthority: authDigest,
        runAction: async () => okAcqUi,
        verifyCdp: async () => true,
        runObserve: async () => { throw Error('redis unreachable'); }
      }),
      e => e instanceof SanitizedFailure && e.code === 'independent-observation-failed'
    );
    r.state = r.actions.some(a => a.status === 'completed') ? 'INCONCLUSIVE' : 'FAILED';
    r.reason = 'independent-observation-failed';
    finalizeReport(r);
    validateDeployedBrowserReport(r, {requirePass: false});
    assert.throws(() => validateDeployedBrowserReport(r, {requirePass: true}));
    assert.equal(r.counts.acquisitions_offered, 1);
    assert.equal(r.counts.acquisitions_completed, 0);
    assert.equal(r.counts.origin_deliveries_after, null);
    assert.equal(r.counts.redis_spends_after, null);
    assert.equal(r.actions[0].origin_deliveries_after, null);
    assert.equal(r.actions[0].duration_ms, null);
    checks++;
  }

  // Case 7 & 8: acquisition completes (index 0), then access #1 (index 1) finishes UI but observe() fails (Case 7) or CDP fails (Case 8).
  for (const [mode, expectedReason] of [['observe-fail', 'independent-observation-failed'], ['cdp-fail', 'cdp-collection-failed']]) {
    const r = baseTemplate();
    await executeOfferedAction({
      report: r, sampleIndex: 0, principalIndex: 1, tokenIndex: null, operation: 'acquisition',
      expectedOriginBefore: 0, expectedSpendsBefore: 0, baselineAuthority: authDigest,
      runAction: async () => okAcqUi,
      verifyCdp: async () => true,
      runObserve: async () => ({originDeliveries: 0, spends: 0, authorityDigest: authDigest})
    });
    await assert.rejects(
      () => executeOfferedAction({
        report: r, sampleIndex: 1, principalIndex: 1, tokenIndex: 1, operation: 'access',
        expectedOriginBefore: 0, expectedSpendsBefore: 0, baselineAuthority: authDigest,
        runAction: async () => okAccUi,
        verifyCdp: async () => { if (mode === 'cdp-fail') throw Error('cdp lost'); return true; },
        runObserve: async () => { if (mode === 'observe-fail') throw Error('origin down'); return {originDeliveries: 1, spends: 1, authorityDigest: authDigest}; }
      }),
      e => e instanceof SanitizedFailure && e.code === expectedReason
    );
    r.state = r.actions.some(a => a.status === 'completed') ? 'INCONCLUSIVE' : 'FAILED';
    r.reason = expectedReason;
    finalizeReport(r);
    validateDeployedBrowserReport(r, {requirePass: false});
    assert.throws(() => validateDeployedBrowserReport(r, {requirePass: true}));
    assert.equal(r.actions.length, 2); // No unattempted future actions fabricated.
    assert.equal(r.counts.principals_planned, 5);
    assert.equal(r.counts.acquisitions_offered, 1);
    assert.equal(r.counts.acquisitions_completed, 1);
    assert.equal(r.counts.accesses_offered, 1);
    assert.equal(r.counts.accesses_completed, 0);
    assert.equal(r.counts.accesses_failed, 1);
    assert.equal(r.actions[1].sample_index, 1);
    assert.equal(r.actions[1].status, 'failed');
    assert.equal(r.actions[1].duration_ms, null);
    checks++;
  }

  console.log(JSON.stringify({suite: 'f05-deployed-browser-collector', checks, passed: true}));
}

async function runLiveMeasurement() {
  const run = randomBytes(6).toString('hex');
  process.env.TOKENFORGE_DEPLOY_PROJECT = 'tokenforge-check-' + run;
  const d = await import('./deploy.mjs');
  const outDir = resolve(rootDir, 'evidence/deployed-browser-' + run);
  const profile = resolve(d.directory, 'browser-profile');
  const executablePath = findBrowserExecutable();

  let lock;
  let lockAcquired = false;
  let owned = false;
  let started = false;
  let ctx;
  let browser;
  let step = 'startup';
  let failReason = null;
  let failed = false;

  const cpus = os.cpus();
  const report = {
    schema: 'tf-f05-deployed-browser-2',
    run,
    at: new Date().toISOString(),
    state: 'FAILED',
    phase: 'startup',
    reason: null,
    controller: {
      commit: '0'.repeat(40),
      source_hash: '0'.repeat(64),
      source_scope: sourceFiles.join(','),
      dirty: true
    },
    plan: {
      path: 'product/docs/DEPLOYED_TIMING_PLAN.md',
      sha256: sha256(await readFile(resolve(rootDir, 'docs/DEPLOYED_TIMING_PLAN.md')))
    },
    deployment: null,
    environment: {
      browser: null,
      host_os: process.platform,
      host_cpu: cpus[0]?.model ?? 'unknown',
      host_logical_cpus: cpus.length,
      host_ram_bytes: os.totalmem(),
      container_limits: {
        app_cpus: 2, app_mem_limit: '512m', app_pids_limit: 128,
        managed_cpus: 2, managed_mem_limit: '512m', managed_pids_limit: 128,
        redis_cpus: 1, redis_mem_limit: '96m', redis_pids_limit: 32,
        tls_cpus: 1, tls_mem_limit: '64m', tls_pids_limit: 32
      },
      storage: null,
      connection: null
    },
    prerequisites: {
      clock_state: null,
      epoch_remaining_at_setup_start_ms: null,
      epoch_remaining_at_measurement_start_ms: null,
      untrusted_ca_refused: false,
      trusted_tls_verified: false,
      trust_removed_refused: false,
      windows_or_normal_browser_store_changed: false,
      certificate_errors_ignored: false,
      routing_bridge: false
    },
    counts: {
      principals_planned: 5,
      acquisitions_offered: 0,
      acquisitions_completed: 0,
      acquisitions_failed: 0,
      accesses_offered: 0,
      accesses_completed: 0,
      accesses_failed: 0,
      origin_deliveries_before: null,
      origin_deliveries_after: null,
      redis_spends_before: null,
      redis_spends_after: null,
      authority_stable: true
    },
    actions: [],
    summary: {
      timing_source: 'browser-performance-now-ui-action',
      acquisition: {n_offered: 0, n_completed: 0, first_acquisition_ms: null, min_ms: null, median_ms: null, max_ms: null, samples_ms: []},
      access: {n_offered: 0, n_completed: 0, nested_within_principals: 5, min_ms: null, median_ms: null, max_ms: null, samples_ms: []}
    },
    cleanup: {
      fence_acknowledged: false,
      resources_removed: false,
      browser_profile_removed: false
    },
    scope: 'F05 bounded native-Chromium UI+protocol measurement against packaged 9c8a6f3 Nginx TLS 1.3 + Rust services + Docker persistent volume SQLite WAL/FULL; small grouped slice (5 acquisitions, 25 nested accesses), not a broad load test or physical-disk fsync benchmark'
  };

  let policy;
  let baselineAuthority = null;
  let totalHttpResponses = 0;
  let connectionsReused = 0;
  let httpProtocol = 'http/1.1';
  let tlsProtocol = 'TLS 1.3';
  let serverIp = '127.0.0.1';
  let corsPreflightCount = 0;
  let corsPreflightsCredentialed = 0;
  let anonymousRouteCredentials = 0;
  let resourceBodyBytes = 0;
  let currentActionResponses = [];
  const cdpTasks = new Set();
  const pageErrors = [];

  async function flushCdp() {
    await pause(30);
    await Promise.all([...cdpTasks]);
  }

  function attachCdp(context, page) {
    context.on('page', p => p.on('pageerror', () => pageErrors.push('pageerror')));
    return context.newCDPSession(page).then(async session => {
      session.on('Network.requestWillBeSent', e => {
        let u;
        try { u = new URL(e.request.url); } catch { return; }
        if (!['app.localhost', 'issuer.localhost', 'gateway.localhost'].includes(u.hostname)) return;
        const headers = Object.fromEntries(Object.entries(e.request.headers).map(([k, v]) => [k.toLowerCase(), v]));
        const hasCred = !!headers.cookie || !!headers.authorization;
        if (u.hostname !== 'app.localhost' && hasCred) anonymousRouteCredentials++;
        if (e.request.method === 'OPTIONS' && ['issuer.localhost', 'gateway.localhost'].includes(u.hostname)) {
          corsPreflightCount++;
          if (hasCred) corsPreflightsCredentialed++;
        }
      });
      session.on('Network.responseReceived', e => {
        let u;
        try { u = new URL(e.response.url); } catch { return; }
        if (!['app.localhost', 'issuer.localhost', 'gateway.localhost'].includes(u.hostname)) return;
        totalHttpResponses++;
        if (e.response.connectionReused) connectionsReused++;
        if (e.response.protocol) httpProtocol = e.response.protocol;
        currentActionResponses.push({
          host: u.hostname,
          path: u.pathname,
          status: e.response.status
        });
      });
      await session.send('Network.enable');
    });
  }

  async function observe(redisRunIdExpected) {
    const code = `const{request}=require('http');const get=(socketPath,host,path)=>new Promise((resolve,reject)=>{const q=request({socketPath,host,path,agent:false,headers:{host,connection:'close'}},r=>{let b='';r.on('data',x=>b+=x);r.on('end',()=>r.statusCode===200?resolve(JSON.parse(b)):reject(Error('obs')));});q.on('error',reject);q.setTimeout(2500,()=>q.destroy(Error('timeout')));q.end();});Promise.all([get('/origin/resource.sock','protected-origin.local','/v2/private/evidence'),get('/gateway/gateway.sock','gateway.localhost:8443','/health/ready')]).then(([origin,gateway])=>console.log(JSON.stringify({origin,gateway}))).catch(()=>process.exitCode=1);`;
    const result = JSON.parse((await d.docker(
      'run', '--rm', '--pull=never', '--network=none', '--read-only', '--user', '10001:10001',
      '--mount', `type=volume,source=${d.project}_origin,target=/origin,readonly`,
      '--mount', `type=volume,source=${d.project}_gateway,target=/gateway,readonly`,
      'node:24.22.1-bookworm-slim', 'node', '-e', code
    )).stdout);
    const guardKey = `tf:holder:product:${policy.service_id}:${policy.generation_id}:guard`;
    const spentPrefix = `tf:holder:product:${policy.service_id}:${policy.generation_id}:spent:*`;
    const lua = `return cjson.encode({spends=#redis.call('KEYS',ARGV[1]),run_id=redis.call('HGET',ARGV[2],'run_id'),phase=redis.call('HGET',ARGV[2],'phase')})`;
    const redisObs = JSON.parse((await d.compose('exec', '-T', 'redis', 'redis-cli', '--raw', '-s', '/redis/redis.sock', 'EVAL', lua, '0', spentPrefix, guardKey)).stdout.trim());
    assert.equal(result.gateway.ready, true);
    assert.equal(redisObs.phase, 'ACTIVE');
    assert.ok(typeof redisObs.run_id === 'string' && redisObs.run_id.length > 0);
    if (redisRunIdExpected) assert.equal(redisObs.run_id, redisRunIdExpected);
    assert.ok(Number.isSafeInteger(result.origin.resources_served) && Number.isSafeInteger(redisObs.spends));
    return {
      originDeliveries: result.origin.resources_served,
      spends: redisObs.spends,
      redisRunId: redisObs.run_id,
      authorityDigest: sha256(JSON.stringify({generation: policy.generation_id, run_id: redisObs.run_id}))
    };
  }

  async function inspectLedgerStorage(quiescent) {
    const volInfo = JSON.parse((await d.docker('volume', 'inspect', `${d.project}_ledger`)).stdout)[0];
    if (quiescent) assert.equal((await d.compose('ps', '-q')).stdout.trim(), '', 'writer stopped before ledger inspect');
    const code = `
      const fs = require('fs');
      const mounts = fs.readFileSync('/proc/mounts','utf8').split('\\n').map(l=>l.split(' ')).find(p=>p[1]==='/ledger');
      let database=0, wal=0, shm=0, other=0, seen=0;
      function walk(p){for(const n of fs.readdirSync(p)){if(++seen>4096)throw Error('bound');const f=p+'/'+n,s=fs.lstatSync(f);if(s.isDirectory())walk(f);else if(s.isFile()){if(f==='/ledger/state/ledger.sqlite3')database+=s.size;else if(f==='/ledger/state/ledger.sqlite3-wal')wal+=s.size;else if(f==='/ledger/state/ledger.sqlite3-shm')shm+=s.size;else other+=s.size;}}}
      walk('/ledger');
      const st = fs.statfsSync('/ledger');
      let journal = null;
      if (${quiescent ? 'true' : 'false'}) {
        fs.mkdirSync('/tmp/ro');
        for (const name of fs.readdirSync('/ledger/state')) {
          if (name.startsWith('ledger.sqlite3')) fs.copyFileSync('/ledger/state/' + name, '/tmp/ro/' + name);
        }
        const {DatabaseSync} = require('node:sqlite');
        const db = new DatabaseSync('/tmp/ro/ledger.sqlite3', {readOnly: true});
        try {
          // Only database-header journal_mode is observed from disk; PRAGMA synchronous is per-connection.
          journal = db.prepare('PRAGMA journal_mode').get().journal_mode;
        } finally { db.close(); }
      }
      console.log(JSON.stringify({
        fstype: mounts ? mounts[2] : 'unknown',
        journal,
        bytes: {database, wal, shm, other, total: database+wal+shm+other, filesystem_free: st.bsize*st.bavail}
      }));
    `;
    const res = JSON.parse((await d.docker(
      'run', '--rm', '--pull=never', '--network=none', '--read-only', '--user', '10001:10001',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '--tmpfs', '/tmp:rw,nosuid,noexec,size=32m,uid=10001,gid=10001,mode=0700',
      '--mount', `type=volume,source=${d.project}_ledger,target=/ledger,readonly`,
      'node:24.22.1-bookworm-slim', 'node', '-e', code
    )).stdout);
    return {
      ledger_volume_driver: volInfo.Driver,
      ledger_mount_fstype: res.fstype,
      sqlite_journal_mode: res.journal,
      writer_synchronous_policy: 'FULL (2)',
      writer_synchronous_evidence: 'frozen-source-storage-rs-enforced',
      ledger_bytes: res.bytes,
      virtual_disk_note: 'Docker Desktop WSL virtual disk; sync calls do not prove physical SSD fsync latency or power-loss survival'
    };
  }

  try {
    await mkdir(resolve(rootDir, '.runtime'), {recursive: true});
    try {
      lock = await open(lockPath, 'wx');
      lockAcquired = true;
      await lock.writeFile(JSON.stringify({pid: process.pid, run, at: report.at}) + '\n');
    } catch {
      failReason = 'controller-lock-active';
      throw Error(failReason);
    }

    if (await isPort8443Occupied()) {
      failReason = 'port-8443-occupied';
      throw Error(failReason);
    }

    const startHash = await computeSourceHash();
    report.controller.source_hash = startHash;
    report.controller.commit = (await exec('git', ['rev-parse', 'HEAD'], {cwd: repoDir})).stdout.trim();
    report.controller.dirty = !!(await exec('git', ['status', '--porcelain', '--', 'product'], {cwd: repoDir})).stdout.trim();

    step = 'epoch-gate';
    const remaining = 900000 - (Date.now() % 900000);
    if (remaining < MIN_EPOCH_REMAINING_MS) {
      console.log(JSON.stringify({phase: 'waiting-for-real-epoch', seconds: Math.ceil(remaining / 1000)}));
      await pause(remaining + 1000);
    }
    report.prerequisites.epoch_remaining_at_setup_start_ms = 900000 - (Date.now() % 900000);

    step = 'provision-start-activate';
    owned = true;
    await d.init();
    policy = JSON.parse(await d.operator('/config/policy.json', {raw: true}));
    const inventory = JSON.parse(await d.operator('/operator/access-codes.json', {raw: true}));
    const ca = await readFile(d.directory + '/ca.crt');
    const buildId = await d.identity();
    await d.start();
    started = true;
    await d.main('activate');

    const clockReport = JSON.parse(await readFile(resolve(rootDir, 'evidence/benchmark-clock.json'), 'utf8'));
    report.prerequisites.clock_state = clockReport.state;
    if (clockReport.state !== 'PASS') { failReason = 'clock-preflight-failed'; throw Error(failReason); }
    assert.equal(JSON.parse(await d.operator('status')).state, 'ACTIVE');

    const nginxConf = (await d.compose('exec', '-T', 'tls', 'cat', '/etc/nginx/nginx.conf')).stdout;
    assert.ok(nginxConf.includes('keepalive_timeout 0;'));
    assert.ok(nginxConf.includes('ssl_session_tickets off;'));
    assert.ok(nginxConf.includes('ssl_session_cache off;'));

    const baseline = await observe();
    if (baseline.originDeliveries !== 0 || baseline.spends !== 0) {
      failReason = 'non-empty-baseline';
      throw Error(failReason);
    }
    baselineAuthority = baseline.authorityDigest;
    report.counts.origin_deliveries_before = 0;
    report.counts.redis_spends_before = 0;
    report.counts.origin_deliveries_after = 0;
    report.counts.redis_spends_after = 0;

    const appJsBytes = await fetchOriginAsset(ca, '/app.js');
    const indexHtmlBytes = await fetchOriginAsset(ca, '/');
    report.deployment = {
      commit: buildId.commit,
      working_tree_dirty: buildId.working_tree_dirty,
      images: buildId.images.map(i => ({reference: i.reference, id: i.id})),
      generation: policy.generation_id,
      redis_run_id: baseline.redisRunId,
      served_app_js_sha256: sha256(appJsBytes),
      served_index_html_sha256: sha256(indexHtmlBytes)
    };

    step = 'browser-trust-controls';
    await mkdir(profile, {recursive: true});
    const launch = () => chromium.launchPersistentContext(profile, {
      executablePath,
      headless: true,
      ignoreHTTPSErrors: false,
      args: ['--no-proxy-server']
    });
    ctx = await launch();
    report.environment.browser = ctx.browser().version();
    let refusedUntrusted = false;
    try { await ctx.pages()[0].goto(originUrl); } catch (e) { refusedUntrusted = /net::ERR_CERT_AUTHORITY_INVALID/.test(e.message); }
    assert.equal(refusedUntrusted, true);
    report.prerequisites.untrusted_ca_refused = true;
    const certPage = await ctx.newPage();
    await certPage.goto('chrome://certificate-manager');
    await ctx.close();
    ctx = undefined;

    await profileTrust(profile, ca, 'add');
    ctx = await launch();
    browser = ctx.browser();
    const rootPage = await ctx.newPage();
    const rootResp = await rootPage.goto(originUrl);
    const tls = await rootResp.securityDetails();
    const srv = await rootResp.serverAddr();
    assert.equal(tls?.protocol, 'TLS 1.3');
    assert.ok(['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(srv?.ipAddress));
    tlsProtocol = tls.protocol;
    serverIp = srv.ipAddress;
    assert.equal(await rootPage.evaluate(() => isSecureContext && !!crypto.subtle), true);
    report.prerequisites.trusted_tls_verified = true;
    await rootPage.close();

    step = 'measurement';
    report.prerequisites.epoch_remaining_at_measurement_start_ms = 900000 - (Date.now() % 900000);
    let expectedOrigin = 0;
    let expectedSpends = 0;
    let sampleIndex = 0;

    for (let p = 1; p <= 5; p++) {
      const pCtx = await browser.newContext({ignoreHTTPSErrors: false});
      try {
        const page = await pCtx.newPage();
        await attachCdp(pCtx, page);
        await page.goto(originUrl);
        await page.waitForFunction(() => document.querySelector('#message')?.textContent?.includes('Sign in with'));
        await page.locator('#code').fill(inventory[`client-${p}`]);
        await page.locator('#signin').click();
        await page.waitForFunction(() => document.querySelector('#login')?.hidden);
        const cookie = (await pCtx.cookies(originUrl)).find(c => c.name === '__Host-tokenforge-session');
        assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict' && !cookie.domain.startsWith('.'));

        // 1. Fresh five-token acquisition measurement (in-browser performance.now).
        currentActionResponses = [];
        await executeOfferedAction({
          report,
          sampleIndex: sampleIndex++,
          principalIndex: p,
          tokenIndex: null,
          operation: 'acquisition',
          expectedOriginBefore: expectedOrigin,
          expectedSpendsBefore: expectedSpends,
          baselineAuthority,
          runAction: () => measureUiAction(page, {buttonSelector: '#acquire', expectAcquire: true}),
          verifyCdp: async () => {
            await flushCdp();
            const prepOk = currentActionResponses.filter(r => r.host === 'gateway.localhost' && r.path === '/v2/holder/prepare' && r.status === 200).length === 5;
            const admitOk = currentActionResponses.some(r => r.host === 'app.localhost' && r.path === '/app/admit' && r.status === 200);
            const issueOk = currentActionResponses.some(r => r.host === 'issuer.localhost' && r.path === '/v2/holder/issue' && r.status === 200);
            return prepOk && admitOk && issueOk;
          },
          runObserve: () => observe(baseline.redisRunId)
        });

        // 2. Five sequential delivered-resource accesses for principal p.
        for (let t = 1; t <= 5; t++) {
          currentActionResponses = [];
          const accOut = await executeOfferedAction({
            report,
            sampleIndex: sampleIndex++,
            principalIndex: p,
            tokenIndex: t,
            operation: 'access',
            expectedOriginBefore: expectedOrigin,
            expectedSpendsBefore: expectedSpends,
            baselineAuthority,
            runAction: async () => {
              const r = await measureUiAction(page, {buttonSelector: '#read', expectAcquire: false});
              if (r.resourceText) resourceBodyBytes = Buffer.byteLength(r.resourceText, 'utf8');
              if (r.status === 'completed' && r.balanceText !== String(5 - t)) {
                return {...r, status: 'refused', reason: 'unexpected-balance-after-access', duration_ms: null};
              }
              return r;
            },
            verifyCdp: async () => {
              await flushCdp();
              const nonceOk = currentActionResponses.some(r => r.host === 'gateway.localhost' && r.path === '/v2/holder/nonce' && r.status === 200);
              const redeemOk = currentActionResponses.some(r => r.host === 'gateway.localhost' && r.path === '/v2/holder/redeem' && r.status === 200);
              return nonceOk && redeemOk;
            },
            runObserve: () => observe(baseline.redisRunId)
          });
          expectedOrigin = accOut.originAfter;
          expectedSpends = accOut.spendsAfter;
        }

        await page.locator('#signout').click();
        await page.waitForFunction(() => !document.querySelector('#login')?.hidden);
      } finally {
        await pCtx.close().catch(() => {});
      }
    }

    if (pageErrors.length > 0) { failReason = 'uncaught-frontend-error'; throw Error(failReason); }
    assert.equal(anonymousRouteCredentials, 0);
    assert.equal(corsPreflightsCredentialed, 0);
    report.environment.connection = {
      tls_protocol: tlsProtocol,
      server_ip: serverIp,
      http_protocol: httpProtocol,
      nginx_keepalive_timeout: 0,
      nginx_ssl_session_tickets: 'off',
      nginx_ssl_session_cache: 'off',
      total_http_responses: totalHttpResponses,
      connections_reused: connectionsReused,
      cors_preflight_count: corsPreflightCount,
      cors_preflights_credentialed: corsPreflightsCredentialed,
      anonymous_route_credentials: anonymousRouteCredentials,
      resource_body_bytes: resourceBodyBytes
    };

    step = 'trust-removal-control';
    await ctx.close();
    ctx = undefined;
    await profileTrust(profile, ca, 'remove');
    ctx = await launch();
    let removedRefused = false;
    try { await ctx.pages()[0].goto(originUrl); } catch (e) { removedRefused = /net::ERR_CERT_AUTHORITY_INVALID/.test(e.message); }
    assert.equal(removedRefused, true);
    report.prerequisites.trust_removed_refused = true;
    await ctx.close();
    ctx = undefined;

    step = 'stop-and-quiescent-storage';
    const stopped = await d.stop();
    started = false;
    report.cleanup.fence_acknowledged = !!(stopped.stopped && stopped.fence_acknowledged);
    await d.compose('down');
    report.environment.storage = await inspectLedgerStorage(true);

    for (const name of d.volumes) await d.docker('volume', 'rm', `${d.project}_${name}`);
    const remVols = (await d.docker('volume', 'ls', '-q', '--filter', `name=${d.project}_`)).stdout.trim();
    report.cleanup.resources_removed = remVols === '';
    owned = false;

    const actualProfile = await realpath(profile);
    const runtimeReal = await realpath(resolve(rootDir, '.runtime'));
    if (actualProfile.toLowerCase().startsWith((runtimeReal + sep).toLowerCase()) && actualProfile.toLowerCase() === resolve(profile).toLowerCase()) {
      await rm(actualProfile, {recursive: true});
      report.cleanup.browser_profile_removed = !existsSync(profile);
    }

    assert.equal(await computeSourceHash(), startHash, 'source changed during measurement');
    report.state = 'PASS';
    report.phase = 'complete';
    report.reason = null;
  } catch (err) {
    failed = true;
    report.state = report.actions.some(a => a.status === 'completed') ? 'INCONCLUSIVE' : 'FAILED';
    report.phase = step;
    report.reason = err instanceof SanitizedFailure ? err.code : (failReason ?? 'measurement-failed');
  } finally {
    await ctx?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (started) {
      try {
        const stopped = await d.stop();
        report.cleanup.fence_acknowledged = report.cleanup.fence_acknowledged || !!(stopped.stopped && stopped.fence_acknowledged);
      } catch {}
    }
    if (owned) {
      await d.compose('down').catch(() => {});
      for (const name of d.volumes) await d.docker('volume', 'rm', `${d.project}_${name}`).catch(() => {});
      try {
        const remVols = (await d.docker('volume', 'ls', '-q', '--filter', `name=${d.project}_`)).stdout.trim();
        report.cleanup.resources_removed = remVols === '';
      } catch {}
    }
    try {
      if (existsSync(profile)) {
        const actualProfile = await realpath(profile);
        const runtimeReal = await realpath(resolve(rootDir, '.runtime'));
        if (actualProfile.toLowerCase().startsWith((runtimeReal + sep).toLowerCase()) && actualProfile.toLowerCase() === resolve(profile).toLowerCase()) {
          await rm(actualProfile, {recursive: true});
        }
      }
      report.cleanup.browser_profile_removed = !existsSync(profile);
    } catch {}
    try {
      if (existsSync(d.directory)) await rm(d.directory, {recursive: true, force: true});
    } catch {}
    try { await lock?.close(); } catch {}
    if (lockAcquired) await unlink(lockPath).catch(() => {});

    finalizeReport(report);
    await mkdir(outDir, {recursive: true});
    await writeDeployedBrowserReport(outDir, report);
    if (report.state === 'PASS') validateDeployedBrowserReport(report, {requirePass: true});
    console.log(JSON.stringify({
      state: report.state,
      run: report.run,
      phase: report.phase,
      reason: report.reason,
      acquisitions: `${report.counts.acquisitions_completed}/${report.counts.acquisitions_offered}`,
      accesses: `${report.counts.accesses_completed}/${report.counts.accesses_offered}`,
      acquisition_median_ms: report.summary.acquisition.median_ms,
      access_median_ms: report.summary.access.median_ms,
      evidence: `product/evidence/deployed-browser-${run}`
    }));
    if (failed || report.state !== 'PASS') process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  if (process.argv.length === 3 && process.argv[2] === '--self-test') {
    await runCollectorSelfTest();
  } else if (process.argv.length === 2) {
    await runLiveMeasurement();
  } else {
    console.error('Usage: node product/scripts/measure-deployed-browser.mjs [--self-test]');
    process.exitCode = 78;
  }
}
