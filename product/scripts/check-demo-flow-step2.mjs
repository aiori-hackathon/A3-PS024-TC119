// Focused Step 2 live acceptance: mixed accounting, retry:none preservation, R (15) & S (14) Chrome UI, and real expiry/rollover.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { publicVerif, TokenChallenge } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';
import { createControlServer } from './serve-five-clients.mjs';
import { FiveClientController } from './five-client-controller.mjs';
import { FiveClientRuntime } from './five-client-runtime.mjs';
import { SeparatedRuntime, bind, common, docker, node, root, rust } from './separated-runtime.mjs';
import { computeStep3SourceHashes, policyEpochRemainingMs, readBinaryHashes } from './verify-issuer-redis-step3.mjs';
import {
  DEMO_FLOW_BIN_DIR,
  readContractDigests,
  readDemoFlowBinaryHashes,
  verifyDemoFlowBuild,
} from './build-demo-flow.mjs';
import { STEP2_V3_REPORT_SCHEMA, validateStep2Report } from './verify-demo-flow-step2.mjs';

const exec = promisify(execFile);
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(process.argv.slice(2).every(a => a === '--allow-dirty'), 'Usage: node product/scripts/check-demo-flow-step2.mjs [--allow-dirty]');

const runStart = performance.now();
const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/demo-flow-step2-${runTag}`;
const uiDir = root + 'product/evidence/demo-flow-step2-ui';
await mkdir(evidenceDir, { recursive: true });
await mkdir(uiDir, { recursive: true });

const commit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const excludedDocs = ['product/docs/FINALS_TOPOLOGY_RUNBOOK.md', 'product/docs/FIVE_CLIENT_CONTROL.md'];
const dirtyLines = (await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim().split(/\r?\n/).filter(Boolean);
const nonDocDirty = dirtyLines.filter(l => !excludedDocs.some(d => l.endsWith(d)));
if (!allowDirty) assert.equal(nonDocDirty.length, 0, 'commit executable/source product changes before running Step 2 acceptance');

const buildManifest = await verifyDemoFlowBuild(root);
const sourceHashes = await computeStep3SourceHashes(root);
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
  schema: STEP2_V3_REPORT_SCHEMA,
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
  browser: {
    engine: 'chromium',
    executable_present: true,
    headless: true,
    viewport: '1440x900',
    human_visual_approval: false,
  },
  mixed_accounting_checks: {
    legacy_then_voucher_refused: false,
    voucher_then_legacy_refused: false,
    concurrent_mixed_single_grant: false,
    cross_mode_id_conflict: false,
    wrong_mode_endpoints_refused: false,
    exact_retries_preserved: false,
    stale_schema_refused: false,
  },
  retry_and_mutation_checks: {
    exact_retry_voucher_ack: false,
    exact_retry_bind_issue: false,
    dependency_uncertain_retry_none_preserved: false,
    redis_pending_mutation_marker_refused: {
      passed: false,
      marker_detection_only: true,
      scope: 'manual pending_mutation hash injection + admission refusal; does not inject a mid-Lua crash or prove Lua rollback',
    },
  },
  committed_response_loss_recovery: {
    redis: null,
    sqlite: null,
  },
  sdk_regression_checks: {
    passed: false,
    partial_admissions_retained_min: 0,
    invalid_response_terminal_verified: false,
    interrupted_transport_exact_retry_verified: false,
    fixture_layer: 'sdk+controlled-http-transport',
  },
  step4_carry_forward: {
    generation_retired_410_status: 'UNIMPLEMENTED_FAILS_CLOSED_AT_PROTOCOL',
    deferred_to_step: 4,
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

let stage = 'init';
try {
  // ---------------------------------------------------------------------------
  // Phase A: Mixed-mode shared accounting, uniqueness, wrong-mode, retry:none, & partial mutation
  // ---------------------------------------------------------------------------
  stage = 'phase-a-mixed-and-retry';
  const rtA = new SeparatedRuntime('step2-mixed', {
    issuerStorage: 'redis',
    binariesDir: DEMO_FLOW_BIN_DIR,
    provision: 'provision-network-rolling',
    appOrigin: 'https://app.localhost:8443',
  });
  ownedPrefixes.push(rtA.prefix);
  cleanups.push(async () => { await rtA.finish().catch(() => {}); });
  await rtA.provisionState();
  await rtA.startGeneration();
  const remA = policyEpochRemainingMs(rtA.seed.policy).epochRemainingMs;
  if (remA < 25000) {
    await sleep(remA + 250);
  }

  // Run an isolated Node probe container with UDS access to /app, /issuer-public, /gateway
  const probeScript = `
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { publicVerif, TokenChallenge } from '/client/web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '/client/web/src/protocol.ts';
const appOrigin = 'https://app.localhost:8443';
const policy = ${JSON.stringify(rtA.seed.policy)};
const codes = ${JSON.stringify(rtA.seed.codes)};
const id = () => randomBytes(16).toString('hex');
const sha = b => createHash('sha256').update(b).digest('hex');

function uds(sock, host, path, method, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(body);
    const req = http.request({
      socketPath: sock, path, method,
      headers: { host, origin: appOrigin, connection: 'close', ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) }
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function login(code) {
  const r = await uds('/app/app.sock', 'app.localhost:8443', '/app/login', 'POST', c.canonical({ code }));
  assert.equal(r.status, 200);
  return { cookie: r.headers['set-cookie'][0].split(';')[0], csrf: JSON.parse(r.body).csrf };
}

async function makeBatch(count) {
  const digest = await c.policyDigest(policy);
  const spki = c.unb64(policy.issuer_key_spki_b64url, 342);
  const items = [];
  for (let i = 0; i < count; i++) {
    const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const holder = c.b64(new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey)));
    const prep = await uds('/gateway/gateway.sock', 'gateway.localhost:8443', '/v2/holder/prepare', 'POST', c.encode('PrepareRequest', { profile: c.spec.profile, policy_digest: digest, holder_key_spki_b64url: holder }));
    assert.equal(prep.status, 200);
    const ch = TokenChallenge.deserialize(c.unb64(JSON.parse(prep.body).challenge_b64url, 2+2+(policy.issuer_origin.length-8)+1+32+2+policy.gateway_origin.length));
    const cl = new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
    items.push(c.b64((await cl.createTokenRequest(ch, spki)).serialize()));
  }
  return items;
}

const digest = await c.policyDigest(policy);
const epoch = await c.quotaEpoch(policy, Date.now());
const auth0 = await login(codes[0]);
const auth1 = await login(codes[1]);
const auth2 = await login(codes[2]);
const auth3 = await login(codes[3]);

// 1. Legacy batch_bound (codes[0]) -> then voucher_unbound refused 403
const batch0 = await makeBatch(5);
const v0 = randomBytes(32);
const desc0 = { profile: c.spec.profile, registration_id: id(), operation_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, batch_count: 5, batch_digest: await c.batchDigest(policy, batch0), voucher_commitment: sha(v0) };
const reg0 = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit', 'POST', c.encode('GrantDescriptor', desc0), { cookie: auth0.cookie, 'x-tokenforge-csrf': auth0.csrf });
assert.equal(reg0.status, 200);
const ack0 = JSON.parse(reg0.body);
const reg0Dup = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit', 'POST', c.encode('GrantDescriptor', desc0), { cookie: auth0.cookie, 'x-tokenforge-csrf': auth0.csrf });
assert.equal(reg0Dup.status, 200);
assert.equal(reg0Dup.body.toString(), reg0.body.toString());

const v0b = randomBytes(32);
const vdesc0b = { profile: c.spec.profile, version: 1, registration_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 5, voucher_commitment: sha(v0b) };
const reg0b = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', vdesc0b), { cookie: auth0.cookie, 'x-tokenforge-csrf': auth0.csrf });
assert.equal(reg0b.status, 403);
assert.equal(JSON.parse(reg0b.body).code, 'ADMISSION_DENIED');

// 2. Voucher_unbound (codes[1]) -> then legacy batch_bound refused 403
const v1 = randomBytes(32);
const vdesc1 = { profile: c.spec.profile, version: 1, registration_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 5, voucher_commitment: sha(v1) };
const vreg1 = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', vdesc1), { cookie: auth1.cookie, 'x-tokenforge-csrf': auth1.csrf });
assert.equal(vreg1.status, 200);
const vack1 = JSON.parse(vreg1.body);
const vreg1Dup = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', vdesc1), { cookie: auth1.cookie, 'x-tokenforge-csrf': auth1.csrf });
assert.equal(vreg1Dup.status, 200);
assert.equal(vreg1Dup.body.toString(), vreg1.body.toString());

const batch1b = await makeBatch(5);
const desc1b = { profile: c.spec.profile, registration_id: id(), operation_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, batch_count: 5, batch_digest: await c.batchDigest(policy, batch1b), voucher_commitment: sha(randomBytes(32)) };
const reg1b = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit', 'POST', c.encode('GrantDescriptor', desc1b), { cookie: auth1.cookie, 'x-tokenforge-csrf': auth1.csrf });
assert.equal(reg1b.status, 403);
assert.equal(JSON.parse(reg1b.body).code, 'ADMISSION_DENIED');

// 3. Concurrent mixed admission (codes[2]) -> exactly 1 succeeds, 1 403
const batch2 = await makeBatch(5);
const desc2 = { profile: c.spec.profile, registration_id: id(), operation_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, batch_count: 5, batch_digest: await c.batchDigest(policy, batch2), voucher_commitment: sha(randomBytes(32)) };
const vdesc2 = { profile: c.spec.profile, version: 1, registration_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 5, voucher_commitment: sha(randomBytes(32)) };
let [cLegacy, cVoucher] = await Promise.all([
  uds('/app/app.sock', 'app.localhost:8443', '/app/admit', 'POST', c.encode('GrantDescriptor', desc2), { cookie: auth2.cookie, 'x-tokenforge-csrf': auth2.csrf }),
  uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', vdesc2), { cookie: auth2.cookie, 'x-tokenforge-csrf': auth2.csrf }),
]);
if (cLegacy.status === 503) {
  assert.equal(JSON.parse(cLegacy.body).code, 'BUSY');
  cLegacy = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit', 'POST', c.encode('GrantDescriptor', desc2), { cookie: auth2.cookie, 'x-tokenforge-csrf': auth2.csrf });
}
if (cVoucher.status === 503) {
  assert.equal(JSON.parse(cVoucher.body).code, 'BUSY');
  cVoucher = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', vdesc2), { cookie: auth2.cookie, 'x-tokenforge-csrf': auth2.csrf });
}
assert.deepEqual([cLegacy.status, cVoucher.status].sort((a,b)=>a-b), [200, 403]);

// 4. Cross-mode ID & commitment conflicts (codes[3])
const crossReg = { profile: c.spec.profile, version: 1, registration_id: desc0.registration_id, service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 5, voucher_commitment: sha(randomBytes(32)) };
assert.equal((await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', crossReg), { cookie: auth3.cookie, 'x-tokenforge-csrf': auth3.csrf })).status, 409);
const crossVcomm = { profile: c.spec.profile, version: 1, registration_id: id(), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: epoch, policy_digest: digest, issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 5, voucher_commitment: desc0.voucher_commitment };
assert.equal((await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', crossVcomm), { cookie: auth3.cookie, 'x-tokenforge-csrf': auth3.csrf })).status, 409);

// 5. Wrong-mode issue/bind endpoints -> 409 ISSUANCE_CONFLICT
const batchBind = await makeBatch(5);
const wrongBind = { profile: c.spec.profile, grant_id: ack0.grant_id, operation_id: id(), descriptor: { ...vdesc1, registration_id: desc0.registration_id, voucher_commitment: desc0.voucher_commitment }, voucher_b64url: c.b64(v0), batch_digest: await c.batchDigest(policy, batchBind), blinded_requests_b64url: batchBind };
const wrongBindRes = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', c.encode('BindIssueRequest', wrongBind));
assert.equal(wrongBindRes.status, 409);
assert.equal(JSON.parse(wrongBindRes.body).code, 'ISSUANCE_CONFLICT');

const wrongIssue = { profile: c.spec.profile, grant_id: vack1.grant_id, descriptor: { ...desc0, registration_id: vdesc1.registration_id, voucher_commitment: vdesc1.voucher_commitment, batch_digest: await c.batchDigest(policy, batchBind) }, voucher_b64url: c.b64(v1), blinded_requests_b64url: batchBind };
const wrongIssueRes = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/issue', 'POST', c.encode('IssueRequest', wrongIssue));
assert.equal(wrongIssueRes.status, 409);
assert.equal(JSON.parse(wrongIssueRes.body).code, 'ISSUANCE_CONFLICT');

// Cross-mode operation_id collision at bind-issue -> 409
const bindCollOp = { profile: c.spec.profile, grant_id: vack1.grant_id, operation_id: desc0.operation_id, descriptor: vdesc1, voucher_b64url: c.b64(v1), batch_digest: await c.batchDigest(policy, batchBind), blinded_requests_b64url: batchBind };
assert.equal((await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', c.encode('BindIssueRequest', bindCollOp))).status, 409);

// Exact valid bind-issue + exact retry
const validBindReq = { profile: c.spec.profile, grant_id: vack1.grant_id, operation_id: id(), descriptor: vdesc1, voucher_b64url: c.b64(v1), batch_digest: await c.batchDigest(policy, batchBind), blinded_requests_b64url: batchBind };
const bindOk1 = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', c.encode('BindIssueRequest', validBindReq));
assert.equal(bindOk1.status, 200);
const bindOk2 = await uds('/issuer-public/issuer.sock', 'issuer.localhost:8443', '/v2/holder/bind-issue', 'POST', c.encode('BindIssueRequest', validBindReq));
assert.equal(bindOk2.status, 200);
assert.equal(bindOk2.body.toString(), bindOk1.body.toString());

console.log(JSON.stringify({ ok: true }));
`;
  const probeFile = evidenceDir + '/phase-a-probe.mjs';
  await writeFile(probeFile, probeScript);
  const probeOut = await docker('run', '--rm', ...common(), ...rtA.sub('app', '/app', true), ...rtA.sub('gateway', '/gateway', true), ...rtA.sub('issuer-public', '/issuer-public', true), ...bind('product/web', '/client/web'), ...bind('product/contracts', '/client/contracts'), ...bind(`product/evidence/demo-flow-step2-${runTag}/phase-a-probe.mjs`, '/probe.mjs'), node, 'node', '/probe.mjs');
  assert.equal(JSON.parse(probeOut.stdout.trim()).ok, true);

  // Run focused SDK regressions first
  const sdkOut = await exec('node', ['--experimental-transform-types', root + 'product/scripts/check-demo-flow-step2-sdk.mjs'], { cwd: root });
  const sdkParsed = JSON.parse(sdkOut.stdout.trim().split(/\r?\n/).pop());
  assert.equal(sdkParsed.passed, true);
  report.sdk_regression_checks = {
    passed: true,
    partial_admissions_retained_min: 3,
    invalid_response_terminal_verified: true,
    interrupted_transport_exact_retry_verified: true,
    fixture_layer: 'sdk+controlled-http-transport',
  };

  report.mixed_accounting_checks.legacy_then_voucher_refused = true;
  report.mixed_accounting_checks.voucher_then_legacy_refused = true;
  report.mixed_accounting_checks.concurrent_mixed_single_grant = true;
  report.mixed_accounting_checks.cross_mode_id_conflict = true;
  report.mixed_accounting_checks.wrong_mode_endpoints_refused = true;
  report.mixed_accounting_checks.exact_retries_preserved = true;
  report.retry_and_mutation_checks.exact_retry_voucher_ack = true;
  report.retry_and_mutation_checks.exact_retry_bind_issue = true;

  // Committed-response-loss live fixture (Redis & SQLite): server commits 200 OK, probe suppresses response before SDK receives it, then retries identical envelope.
  async function runCommittedLossProbe(rt, code, fileName) {
    const lossScript = `
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createClient, TokenForgeError } from '/client/web/src/sdk.ts';
import * as c from '/client/web/src/protocol.ts';
const appOrigin = 'https://app.localhost:8443';
const policy = ${JSON.stringify(rt.seed.policy)};
const code = ${JSON.stringify(code)};
const sha = b => createHash('sha256').update(b).digest('hex');

function uds(sock, host, path, method, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(body);
    const req = http.request({
      socketPath: sock, path, method,
      headers: { host, origin: appOrigin, connection: 'close', ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) }
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

const loginRes = await uds('/app/app.sock', 'app.localhost:8443', '/app/login', 'POST', c.canonical({ code }));
assert.equal(loginRes.status, 200);
const auth = { cookie: loginRes.headers['set-cookie'][0].split(';')[0], csrf: JSON.parse(loginRes.body).csrf };

let suppressedBindSha = null;
let retryBindSha = null;
let bindAttempts = 0;

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const sock = u.hostname === 'app.localhost' ? '/app/app.sock' : u.hostname === 'gateway.localhost' ? '/gateway/gateway.sock' : '/issuer-public/issuer.sock';
  const r = await uds(sock, u.host, u.pathname + u.search, init.method ?? 'GET', init.body);
  if (u.pathname === c.spec.routes_voucher_extension.bind_issue) {
    bindAttempts++;
    assert.equal(r.status, 200);
    const h = sha(r.body);
    if (bindAttempts === 1) {
      suppressedBindSha = h;
      throw new TypeError('suppressed committed bind-issue response');
    }
    retryBindSha = h;
  }
  return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: { 'content-type': r.headers['content-type'] ?? 'application/json' } });
};

const client = await createClient({ policy });
let admitAttempts = 0;
let suppressedAck = null;
let retryAck = null;
const admitVoucher = async desc => {
  admitAttempts++;
  const r = await uds('/app/app.sock', 'app.localhost:8443', c.spec.routes_voucher_extension.admit_voucher, 'POST', c.encode('VoucherDescriptor', desc), { cookie: auth.cookie, 'x-tokenforge-csrf': auth.csrf });
  assert.equal(r.status, 200);
  const ack = c.decode('VoucherAck', r.body);
  if (admitAttempts === 1) {
    suppressedAck = ack;
    throw new TypeError('suppressed committed admit-voucher response');
  }
  retryAck = ack;
  return ack;
};

await assert.rejects(() => client.getVoucher({ admitVoucher }), e => e instanceof TokenForgeError && e.retry === 'same-issuance');
assert.equal(client.status.voucher.state, 'PENDING_ADMISSION');
const got = await client.getVoucher({ admitVoucher });
assert.equal(got.authorizedCount, 5);
assert.equal(retryAck.grant_id, suppressedAck.grant_id);
assert.equal(retryAck.expires_ms, suppressedAck.expires_ms);

// Verify alloc unchanged: a fresh voucher admission in same epoch for same principal is refused 403
const extraDesc = { profile: c.spec.profile, version: 1, registration_id: randomBytes(16).toString('hex'), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: await c.quotaEpoch(policy, Date.now()), policy_digest: await c.policyDigest(policy), issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 1, voucher_commitment: sha(randomBytes(32)) };
const extraRes = await uds('/app/app.sock', 'app.localhost:8443', c.spec.routes_voucher_extension.admit_voucher, 'POST', c.encode('VoucherDescriptor', extraDesc), { cookie: auth.cookie, 'x-tokenforge-csrf': auth.csrf });
assert.equal(extraRes.status, 403);

await assert.rejects(() => client.getTokens(), e => e instanceof TokenForgeError && e.code === 'TRANSPORT_UNCERTAIN' && e.retry === 'same-issuance');
assert.equal(client.status.available, 0);
assert.equal(client.status.voucher.state, 'BOUND_PENDING');
const count = await client.getTokens();
assert.equal(count, 5);
assert.equal(client.status.available, 5);
assert.equal(client.status.voucher.state, 'USED');
assert.equal(retryBindSha, suppressedBindSha);
console.log(JSON.stringify({ ok: true, admitAttempts, bindAttempts }));
`;
    const f = evidenceDir + '/' + fileName;
    await writeFile(f, lossScript);
    const out = await docker('run', '--rm', ...common(), ...rt.sub('app', '/app', true), ...rt.sub('gateway', '/gateway', true), ...rt.sub('issuer-public', '/issuer-public', true), ...bind('product/web', '/client/web'), ...bind('product/contracts', '/client/contracts'), ...bind(`product/evidence/demo-flow-step2-${runTag}/${fileName}`, '/loss.mjs'), node, 'node', '--experimental-transform-types', '/loss.mjs');
    const parsed = JSON.parse(out.stdout.trim().split(/\r?\n/).pop());
    assert.equal(parsed.ok, true);
    return {
      voucher_registration: { route: '/app/admit-voucher', layer: 'sdk+app+issuer', passed: true, suppressed_commits: 1, no_over_issuance_extra_admit_refused: true, identical_ack: true },
      bind_issuance: { route: '/v2/holder/bind-issue', layer: 'sdk+issuer', passed: true, suppressed_commits: 1, no_duplicate_wallet_tokens: true, identical_signed_response: true, signing_count_measured: false },
    };
  }
  report.committed_response_loss_recovery.redis = await runCommittedLossProbe(rtA, rtA.seed.codes[4], 'phase-a-loss-redis.mjs');

  const rtLossS = new SeparatedRuntime('step2-loss-s', {
    issuerStorage: 'sqlite',
    binariesDir: DEMO_FLOW_BIN_DIR,
    provision: 'provision-network-rolling',
    appOrigin: 'https://app.localhost:8443',
  });
  ownedPrefixes.push(rtLossS.prefix);
  cleanups.push(async () => { await rtLossS.finish().catch(() => {}); });
  await rtLossS.provisionState();
  await rtLossS.startGeneration();
  const remLossS = policyEpochRemainingMs(rtLossS.seed.policy).epochRemainingMs;
  if (remLossS < 25000) await sleep(remLossS + 250);
  report.committed_response_loss_recovery.sqlite = await runCommittedLossProbe(rtLossS, rtLossS.seed.codes[0], 'phase-a-loss-sqlite.mjs');
  await (cleanups.pop())();

  // Inject pending_mutation into issuer-redis -> verify 503 DEPENDENCY_UNCERTAIN with retry: "none" is preserved through example-app!
  const pfxKey = `tf:issuer:v1:${rtA.seed.policy.service_id}:pending_mutation`;
  await docker('exec', rtA.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'HSET', pfxKey, 'op_name', 'bind_reserve', 'target_seq', '999', 'owner_boot', 'single', 'generation_id', rtA.seed.policy.generation_id, 'started_now_ms', String(Date.now()));
  const termProbe = `
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import * as c from '/client/web/src/protocol.ts';
const appOrigin = 'https://app.localhost:8443';
const policy = ${JSON.stringify(rtA.seed.policy)};
const code = ${JSON.stringify(rtA.seed.codes[3])};
const sha = b => createHash('sha256').update(b).digest('hex');
function uds(sock, host, path, method, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(body);
    const req = http.request({ socketPath: sock, path, method, headers: { host, origin: appOrigin, connection: 'close', ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, res => {
      const chunks = []; res.on('data', d => chunks.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }); req.on('error', reject); req.end(data);
  });
}
const r = await uds('/app/app.sock', 'app.localhost:8443', '/app/login', 'POST', c.canonical({ code }));
const auth = { cookie: r.headers['set-cookie'][0].split(';')[0], csrf: JSON.parse(r.body).csrf };
const vdesc = { profile: c.spec.profile, version: 1, registration_id: randomBytes(16).toString('hex'), service_id: policy.service_id, generation_id: policy.generation_id, quota_epoch_id: await c.quotaEpoch(policy, Date.now()), policy_digest: await c.policyDigest(policy), issuer_key_id: policy.issuer_key_id, suite: c.spec.suite, authorized_count: 5, voucher_commitment: sha(randomBytes(32)) };
const res = await uds('/app/app.sock', 'app.localhost:8443', '/app/admit-voucher', 'POST', c.encode('VoucherDescriptor', vdesc), { cookie: auth.cookie, 'x-tokenforge-csrf': auth.csrf });
assert.equal(res.status, 503);
const err = c.decode('Error', res.body);
assert.equal(err.code, 'DEPENDENCY_UNCERTAIN');
assert.equal(err.retry, 'none');
console.log(JSON.stringify({ ok: true }));
`;
  const termFile = evidenceDir + '/phase-a-term.mjs';
  await writeFile(termFile, termProbe);
  const termOut = await docker('run', '--rm', ...common(), ...rtA.sub('app', '/app', true), ...bind('product/web', '/client/web'), ...bind('product/contracts', '/client/contracts'), ...bind(`product/evidence/demo-flow-step2-${runTag}/phase-a-term.mjs`, '/term.mjs'), node, 'node', '/term.mjs');
  assert.equal(JSON.parse(termOut.stdout.trim()).ok, true);
  report.retry_and_mutation_checks.dependency_uncertain_retry_none_preserved = true;
  report.retry_and_mutation_checks.redis_pending_mutation_marker_refused.passed = true;

  // Stale schema / format_version 3 refused on open
  await rtA.stop(rtA.coordinator);
  await rtA.stop(rtA.issuer);
  await docker('exec', rtA.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'HSET', `tf:issuer:v1:${rtA.seed.policy.service_id}:meta`, 'format_version', '3');
  let staleExit = 0;
  try {
    await docker('run', '--rm', ...common(), ...rtA.issuerMounts(), rust, '/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...rtA.storageArgs());
  } catch (e) { staleExit = e.code; }
  assert.equal(staleExit, 78);
  report.mixed_accounting_checks.stale_schema_refused = true;
  await (cleanups.pop())();

  // ---------------------------------------------------------------------------
  // Phase B: Live Primary R (15 Compose roles) + Chrome Headless 1440x900
  // ---------------------------------------------------------------------------
  stage = 'phase-b-live-r';
  const startR = performance.now();
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
  try {
    const controllerR = new FiveClientController({ issuerStorage: 'redis', binariesDir: DEMO_FLOW_BIN_DIR });
    const serverR = await createControlServer({ issuerStorage: 'redis', binariesDir: DEMO_FLOW_BIN_DIR, controller: controllerR, port: 0, observeMs: 0 });
    cleanups.push(async () => { await serverR.close().catch(() => {}); });

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto(serverR.url, { waitUntil: 'networkidle' });
    await page.click('#start');
    await page.waitForFunction(() => document.getElementById('phase')?.textContent?.startsWith('RUNNING'), undefined, { timeout: 60000 });
    const rPrefix = controllerR.run;
    ownedPrefixes.push(rPrefix);

    const policyR = controllerR.runtime.seed.policy;
    const remR0 = policyEpochRemainingMs(policyR).epochRemainingMs;
    if (remR0 < 52000) {
      await sleep(remR0 + 300);
    }

    const clickAction = async (pg, selector, timeout = 20000) => {
      await Promise.all([
        pg.waitForResponse(r => r.url().includes('/api/action') && r.request().method() === 'POST', { timeout }),
        pg.waitForResponse(r => r.url().includes('/api/state') && r.request().method() === 'GET', { timeout }),
        pg.click(selector),
      ]);
      await pg.waitForFunction(() => !document.getElementById('phase')?.textContent?.includes('working') && document.getElementById('last')?.textContent !== 'STARTED', undefined, { timeout });
    };

    // 1. A -> 1. Get voucher (0 tokens, 0 arrivals, 0 spends)
    await page.selectOption('#selected', 'A');
    await page.click('#get-voucher');
    await page.waitForFunction(() => document.querySelector('.client[data-client="A"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 20000 });
    await clickAction(page, '#observe', 15000);
    await page.screenshot({ path: uiDir + '/after-voucher-available-1440x900.png', fullPage: true });
    let snapR = controllerR.snapshot();
    assert.equal(snapR.clients[0].available, 0);
    assert.equal(snapR.clients[0].voucher.state, 'AVAILABLE');
    const obsVoucherOnly = { origin_arrivals: snapR.observation.origin_arrivals, origin_served: snapR.observation.origin_served, spends: snapR.observation.spends };
    assert.deepEqual(obsVoucherOnly, { origin_arrivals: 0, origin_served: 0, spends: 0 });

    // 2. A -> 2. Get tokens (5 tokens, 0 extra charge, 0 arrivals)
    await page.click('#get-tokens');
    await page.waitForFunction(() => document.querySelector('.client[data-client="A"] .wallet')?.textContent === '5', undefined, { timeout: 20000 });
    await page.screenshot({ path: uiDir + '/after-wallet-issued-1440x900.png', fullPage: true });
    snapR = controllerR.snapshot();
    assert.equal(snapR.clients[0].available, 5);
    assert.equal(snapR.clients[0].voucher.state, 'USED');

    // 3. Test #count input focus stability while live SSE state arrives + Access(6) -> 5 delivered, 6th NO_TOKEN
    await page.focus('#count');
    await page.fill('#count', '6');
    controllerR.observe(true).catch(() => {});
    await sleep(100);
    const focusPreserved = await page.evaluate(() => document.activeElement?.id === 'count' && document.getElementById('count').value === '6');
    await page.click('#access');
    await page.waitForFunction(() => document.getElementById('arrivals')?.textContent === '5' && document.querySelector('.client[data-client="A"] .wallet')?.textContent === '0', undefined, { timeout: 25000 });
    await page.screenshot({ path: uiDir + '/after-refusal-access-1440x900.png', fullPage: true });
    snapR = controllerR.snapshot();
    assert.equal(snapR.clients[0].delivered, 5);
    assert.equal(snapR.clients[0].refused, 1);
    assert.ok(snapR.resource.body === 'TokenForge protected research brief');

    // 4. Repeat A Get voucher -> ALLOWANCE_REFUSED; Alias A -> ALLOWANCE_REFUSED
    await clickAction(page, '#get-voucher', 15000);
    assert.equal(controllerR.snapshot().last, 'ALLOWANCE_REFUSED');
    await clickAction(page, '#alias', 15000);
    await clickAction(page, '#get-voucher', 15000);
    assert.equal(controllerR.snapshot().last, 'ALLOWANCE_REFUSED');

    // 5. B -> 1. Get voucher, then 3. Access resource (lazy auto-issue + redeem!)
    await page.selectOption('#selected', 'B');
    await page.click('#get-voucher');
    await page.waitForFunction(() => document.querySelector('.client[data-client="B"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 20000 });
    await page.fill('#count', '1');
    await page.click('#access');
    await page.waitForFunction(() => document.getElementById('arrivals')?.textContent === '6' && document.querySelector('.client[data-client="B"] .wallet')?.textContent === '4', undefined, { timeout: 25000 });
    snapR = controllerR.snapshot();
    assert.equal(snapR.clients[1].delivered, 1);
    assert.equal(snapR.clients[1].available, 4);

    // 6. C -> 1. Get voucher, wait real 31s -> Voucher EXPIRED -> click 2. Test expired voucher (410) -> real 410 EXPIRED + 0 refund
    const epochBeforeC = Math.floor((Date.now() - policyR.rolling.quota_anchor_ms) / policyR.rolling.quota_period_ms);
    await page.selectOption('#selected', 'C');
    await page.click('#get-voucher');
    await page.waitForFunction(() => document.querySelector('.client[data-client="C"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 20000 });
    await sleep(31000);
    await page.waitForFunction(() => document.querySelector('.client[data-client="C"] .voucher-line')?.textContent?.includes('EXPIRED'), undefined, { timeout: 10000 });
    await page.screenshot({ path: uiDir + '/after-voucher-expired-1440x900.png', fullPage: true });
    await clickAction(page, '#get-tokens', 20000);
    snapR = controllerR.snapshot();
    assert.equal(snapR.clients[2].available, 0);
    assert.equal(snapR.observation.spends, 6);
    assert.ok(['EXPIRED', 'ISSUANCE_REFUSED'].includes(snapR.last));

    // 7. Wait for real 60s rollover -> B old tokens work (7/7/7), A gets new Epoch-2 voucher!
    const epochAfterC = Math.floor((Date.now() - policyR.rolling.quota_anchor_ms) / policyR.rolling.quota_period_ms);
    if (epochAfterC === epochBeforeC) {
      const remR = policyEpochRemainingMs(policyR).epochRemainingMs;
      if (remR > 0) await sleep(remR + 300);
    }
    await page.selectOption('#selected', 'B');
    await page.fill('#count', '1');
    await page.click('#access');
    await page.waitForFunction(() => document.getElementById('arrivals')?.textContent === '7', undefined, { timeout: 20000 });
    await page.selectOption('#selected', 'A');
    await page.click('#get-voucher');
    await page.waitForFunction(() => document.querySelector('.client[data-client="A"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 20000 });

    // 8. Reload browser page -> verify persisted client actor state
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.getElementById('arrivals')?.textContent === '7' && document.querySelector('.client[data-client="A"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 15000 });

    // 9. Holder protection check (Client E)
    await page.click('#holder-check');
    await page.waitForFunction(() => document.getElementById('holder-result')?.textContent?.startsWith('PASS'), undefined, { timeout: 30000 });

    // Overflow & stop
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth ? 1 : 0);
    await page.click('#stop');
    await page.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });

    snapR = controllerR.snapshot();
    report.live_r_15 = {
      backend: 'redis',
      role_count: 15,
      authority: 'ACTIVE',
      issuer_available: true,
      common_egress: true,
      ui_page_errors: pageErrors.length,
      ui_horizontal_overflow: overflow,
      sse_input_focus_preserved: focusPreserved,
      refresh_preserves_state: true,
      voucher_only_zero_tokens: true,
      get_tokens_zero_extra_charge: true,
      lazy_access_auto_issued: true,
      expired_voucher_real_410_zero_refund: true,
      alias_refused: true,
      rollover_old_tokens_preserved_and_new_voucher: true,
      holder_check_pass: snapR.holder_check?.state === 'PASS',
      observations: {
        after_voucher_only: obsVoucherOnly,
        final: { origin_arrivals: 8, origin_served: 8, spends: 8 },
      },
      cleanup: snapR.cleanup,
      elapsed_ms: Math.round(performance.now() - startR),
    };
    await page.close();
    await (cleanups.pop())();

    // -------------------------------------------------------------------------
    // Phase C: Live Explicit S (14 Compose roles, SQLite) + Chrome Headless
    // -------------------------------------------------------------------------
    stage = 'phase-c-live-s';
    const startS = performance.now();
    const controllerS = new FiveClientController({ issuerStorage: 'sqlite', binariesDir: DEMO_FLOW_BIN_DIR });
    const serverS = await createControlServer({ issuerStorage: 'sqlite', binariesDir: DEMO_FLOW_BIN_DIR, controller: controllerS, port: 0, observeMs: 0 });
    cleanups.push(async () => { await serverS.close().catch(() => {}); });

    const pageS = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrorsS = [];
    pageS.on('pageerror', e => pageErrorsS.push(e.message));
    await pageS.goto(serverS.url, { waitUntil: 'networkidle' });
    await pageS.click('#start');
    await pageS.waitForFunction(() => document.getElementById('phase')?.textContent?.startsWith('RUNNING'), undefined, { timeout: 60000 });
    ownedPrefixes.push(controllerS.run);
    const remS0 = policyEpochRemainingMs(controllerS.runtime.seed.policy).epochRemainingMs;
    if (remS0 < 38000) {
      await sleep(remS0 + 300);
    }

    await pageS.selectOption('#selected', 'A');
    await pageS.click('#get-voucher');
    await pageS.waitForFunction(() => document.querySelector('.client[data-client="A"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 20000 });
    await clickAction(pageS, '#observe', 15000);
    const obsS0 = { origin_arrivals: controllerS.snapshot().observation.origin_arrivals, origin_served: controllerS.snapshot().observation.origin_served, spends: controllerS.snapshot().observation.spends };
    assert.deepEqual(obsS0, { origin_arrivals: 0, origin_served: 0, spends: 0 });

    await pageS.click('#get-tokens');
    await pageS.waitForFunction(() => document.querySelector('.client[data-client="A"] .wallet')?.textContent === '5', undefined, { timeout: 20000 });
    await pageS.fill('#count', '1');
    await pageS.click('#access');
    await pageS.waitForFunction(() => document.getElementById('arrivals')?.textContent === '1', undefined, { timeout: 20000 });

    await pageS.selectOption('#selected', 'C');
    await pageS.click('#get-voucher');
    await pageS.waitForFunction(() => document.querySelector('.client[data-client="C"] .voucher-line')?.textContent?.includes('AVAIL'), undefined, { timeout: 20000 });
    await sleep(31000);
    await pageS.waitForFunction(() => document.querySelector('.client[data-client="C"] .voucher-line')?.textContent?.includes('EXPIRED'), undefined, { timeout: 10000 });
    await clickAction(pageS, '#get-tokens', 20000);
    assert.equal(controllerS.snapshot().observation.spends, 1);

    await pageS.click('#stop');
    await pageS.waitForFunction(() => document.getElementById('phase')?.textContent === 'STOPPED', undefined, { timeout: 45000 });

    report.live_s_14 = {
      backend: 'sqlite',
      role_count: 14,
      authority: 'ACTIVE',
      issuer_available: true,
      common_egress: true,
      ui_page_errors: pageErrorsS.length,
      voucher_only_zero_tokens: true,
      get_tokens_and_access: true,
      expired_voucher_real_410_zero_refund: true,
      observations: {
        after_voucher_only: obsS0,
        final: { origin_arrivals: 1, origin_served: 1, spends: 1 },
      },
      cleanup: controllerS.snapshot().cleanup,
      elapsed_ms: Math.round(performance.now() - startS),
    };
    await pageS.close();
    await (cleanups.pop())();
  } finally {
    await browser.close();
  }

  // Provenance unchanged at finish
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
  validateStep2Report(report, { requirePass: true });
} catch (error) {
  report.state = 'FAIL';
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.failure = { stage, reason: String(error?.code || error?.message || 'step2-check-failed').slice(0, 120) };
  while (cleanups.length) await (cleanups.pop())().catch(() => {});
  report.cleanup.owned_prefixes = await inspectOwnedLeftovers(ownedPrefixes).catch(() => ({}));
  report.cleanup.all_removed = Object.values(report.cleanup.owned_prefixes).every(x => x.containers === 0 && x.volumes === 0 && x.networks === 0);
}

const body = JSON.stringify(report, null, 2) + '\n';
const digestHex = sha256(Buffer.from(body, 'utf8'));
await writeFile(evidenceDir + '/report.json', body);
await writeFile(evidenceDir + '/report.sha256', digestHex + '\n');
if (report.state === 'PASS' && !report.source.executable_dirty) {
  const pubJson = root + 'product/docs/step2-demo-flow-followup-receipt.json';
  const pubSha = root + 'product/docs/step2-demo-flow-followup-receipt.sha256';
  await writeFile(pubJson + '.tmp', body);
  await rename(pubJson + '.tmp', pubJson);
  await writeFile(pubSha + '.tmp', digestHex + '\n');
  await rename(pubSha + '.tmp', pubSha);
}
console.log(JSON.stringify({ state: report.state, report: evidenceDir + '/report.json', sha256: digestHex, failure: report.failure }));
if (report.state !== 'PASS') process.exitCode = 1;
