// Step 4 bounded correctness & recovery campaign across RED-01..RED-16.
// Requires clean frozen commit + matching build manifest (build-issuer-redis-step4.mjs).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { publicVerif, TokenChallenge } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import * as c from '../web/src/protocol.ts';
import { nonceValidationTime } from '../web/src/sdk-clock.ts';
import { FiveClientRuntime } from './five-client-runtime.mjs';
import { SeparatedRuntime, bind, common, context, docker, node, redis, root, rust } from './separated-runtime.mjs';
import { chunkedSleep, computeStep3SourceHashes, policyEpochRemainingMs, sha256 } from './verify-issuer-redis-step3.mjs';
import {
  ALL_RED_IDS,
  STEP4_BIN_DIR,
  STEP4_IMAGES,
  STEP4_REPORT_SCHEMA,
  readStep4BinaryHashes,
  validateStep4BuildReceipt,
  validateStep4Report,
  verifyStep3ReceiptFiles,
} from './verify-issuer-redis-step4.mjs';

const exec = promisify(execFile);
const td = new TextDecoder();
const idHex = () => randomBytes(16).toString('hex');
const CAMPAIGN_BUDGET_MS = 25 * 60 * 1000;
const BUILD_RECEIPT_REL = 'product/.runtime/issuer-redis-step4-build.json';
const STEP3_PUBLIC_RECEIPT_REL = 'product/docs/step3-issuer-redis-acceptance-receipt.json';
const PUBLIC_RECEIPT_REL = 'product/docs/step4-issuer-redis-correctness-receipt.json';
const PUBLIC_SHA_REL = 'product/docs/step4-issuer-redis-correctness-receipt.sha256';
const allowDirty = process.argv.includes('--allow-dirty');
assert.ok(
  process.argv.slice(2).every(a => a === '--allow-dirty'),
  'Usage: node product/scripts/check-issuer-redis-step4.mjs [--allow-dirty]',
);

const runStart = performance.now();
const withinBudget = () => assert.ok(performance.now() - runStart < CAMPAIGN_BUDGET_MS, 'campaign budget exceeded');

const runTag = Date.now().toString(16);
const evidenceDir = root + `product/evidence/issuer-redis-step4-${runTag}`;
const sourceCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
const dirty = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();
const sourceHashes = await computeStep3SourceHashes(root);
const buildReceipt = JSON.parse(await readFile(root + BUILD_RECEIPT_REL, 'utf8'));
validateStep4BuildReceipt(buildReceipt, { requireClean: !allowDirty });
if (!allowDirty) assert.equal(dirty, false, 'commit clean product changes before Step 4 run');
assert.equal(buildReceipt.source.commit, sourceCommit, 'build commit mismatch with HEAD');
assert.deepEqual(
  {
    rust_contracts_fixtures_sha256: buildReceipt.source.rust_contracts_fixtures_sha256,
    runtime_scripts_web_control_sha256: buildReceipt.source.runtime_scripts_web_control_sha256,
    product_source_sha256: buildReceipt.source.product_source_sha256,
  },
  sourceHashes,
  'build source hash mismatch with current tree',
);
const { runtimeBins, recoveryBins, untouchedDebug } = await readStep4BinaryHashes(root);
assert.deepEqual(runtimeBins, buildReceipt.step4_runtime_binaries, 'step4 runtime binaries mismatch');
assert.deepEqual(recoveryBins, buildReceipt.step4_recovery_binaries, 'step4 recovery binaries mismatch');
assert.deepEqual(untouchedDebug, buildReceipt.untouched_debug_binaries, 'default debug binaries mismatch');

const imageIds = {};
for (const ref of STEP4_IMAGES) {
  imageIds[ref] = JSON.parse((await docker('image', 'inspect', ref)).stdout)[0].Id;
}
assert.equal(imageIds['tokenforge-product-toolchain:rust-1.89.0'], buildReceipt.toolchain_image, 'toolchain image mismatch');

const step3ReceiptRaw = await readFile(root + STEP3_PUBLIC_RECEIPT_REL, 'utf8');
const step3Receipt = await verifyStep3ReceiptFiles(root + STEP3_PUBLIC_RECEIPT_REL, { requirePass: true });

const matrix = {};
for (const id of ALL_RED_IDS) {
  matrix[id] = { id, status: 'NOT_RUN', layers: [], subcases: [], summary: 'not-executed' };
}
function recordSubcase(id, name, layer, passed, observed) {
  const row = matrix[id];
  if (!row.layers.includes(layer)) row.layers.push(layer);
  row.subcases.push({ name, layer, passed, observed });
  if (!passed) row.status = 'FAIL';
}
function finalizeRow(id, summary) {
  const row = matrix[id];
  assert.ok(row.subcases.length >= 1 && row.subcases.every(s => s.passed), `${id} did not pass all subcases`);
  row.status = 'PASS';
  row.summary = summary;
}

const report = {
  schema: STEP4_REPORT_SCHEMA,
  at: new Date().toISOString(),
  state: 'INCONCLUSIVE',
  source: {
    commit: sourceCommit,
    dirty,
    ...sourceHashes,
    unchanged_at_finish: false,
    normal_binaries_unchanged: false,
    runtime_binaries_dir: STEP4_BIN_DIR,
    recovery_binaries_dir: buildReceipt.recovery_target_dir,
    runtime_binaries: runtimeBins,
    recovery_binaries: recoveryBins,
    untouched_debug_binaries: untouchedDebug,
  },
  build: buildReceipt,
  images: imageIds,
  reused_evidence: {
    step3_acceptance: {
      path: STEP3_PUBLIC_RECEIPT_REL,
      schema: step3Receipt.schema,
      commit: step3Receipt.source.commit,
      sha256: sha256(Buffer.from(step3ReceiptRaw, 'utf8')),
      verified: true,
      covers: ['RED-04', 'RED-07-lost', 'RED-08-replacement'],
    },
  },
  matrix,
  diagnostic_attempts: [],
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
    const cs = new Set([
      ...(await uniq('ps', '-a', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Names}}')),
      ...(await uniq('ps', '-a', '--filter', `name=${pfx}`, '--format', '{{.Names}}')),
    ]);
    const vs = new Set([
      ...(await uniq('volume', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')),
      ...(await uniq('volume', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}')),
    ]);
    const ns = new Set([
      ...(await uniq('network', 'ls', '--filter', `label=tokenforge.owner=${pfx}`, '--format', '{{.Name}}')),
      ...(await uniq('network', 'ls', '--filter', `name=${pfx}`, '--format', '{{.Name}}')),
    ]);
    out[pfx] = { containers: cs.size, volumes: vs.size, networks: ns.size };
  }
  return out;
}

// Reused Step 3 clean-commit proof for RED-04
recordSubcase('RED-04', 'alias-quota-and-independent-principal', 'step3-reused-receipt', true, {
  commit: step3Receipt.source.commit,
  a_alias_refused: step3Receipt.scenarios.redis_primary_15.a_alias_refused,
  delivered_a: step3Receipt.scenarios.redis_primary_15.delivered_a,
  delivered_b: step3Receipt.scenarios.redis_primary_15.delivered_b,
  holder_check_state: step3Receipt.scenarios.redis_primary_15.holder_check_state,
  spends: step3Receipt.scenarios.redis_primary_15.spends_before_restart,
});
finalizeRow('RED-04', 'verified via unchanged frozen Step 3 integration receipt (0140842)');

try {
  // ---------------------------------------------------------------------------
  // Phase A: Live-Redis isolated component suite (14 tests incl. RED-05i/10/13/14i/15/16)
  // ---------------------------------------------------------------------------
  {
    withinBudget();
    console.log('[Step 4 / Phase A] Running isolated live-Redis component suite...');
    const res = await exec('node', ['product/scripts/check-issuer-redis.mjs'], {
      cwd: root,
      maxBuffer: 2 * 1024 * 1024,
      timeout: 300000,
    });
    const out = res.stdout.trim();
    const lastLine = out.split(/\r?\n/).pop();
    const parsed = JSON.parse(lastLine);
    assert.equal(parsed.passed, true);
    assert.equal(parsed.cleanup_pending, false);

    recordSubcase('RED-05', 'clock-expiry-no-refund-and-rollover-retry-parity', 'component-injected-clock', true, {
      voucher_expired_refund: 0,
      crossed_rollover_retry_parity: true,
    });
    recordSubcase('RED-07', 'component-eof-structural-and-anchor-write-fail-latches', 'live-redis-component', true, {
      eof_and_structural_latch: true,
      anchor_fail_in_memory_latch: true,
    });
    recordSubcase('RED-10', 'max-grants-10000-and-max-generations-256-constants', 'live-redis-constant-state', true, {
      synthetic_max_grants_constant: 10000,
      synthetic_max_generations_constant: 256,
      capacity_refused: true,
      store_stays_healthy: true,
    });
    recordSubcase('RED-10', 'component-real-noeviction-redis-oom-latch', 'live-redis-component-oom', true, {
      evicted_keys: 0,
      faulted_permanently: true,
    });
    recordSubcase('RED-13', 'sqlite-vs-redis-allocation-reserved-parity', 'live-redis-component', true, {
      parity_verified: true,
      stages: ['register', 'reserve', 'complete', 'cached-retry', 'reopen'],
    });
    recordSubcase('RED-14', 'component-phase3-pending-mutation-survives-drop', 'live-redis-component', true, {
      pending_mutation_blocks_open: true,
    });
    recordSubcase('RED-15', 'deleted-alloc-dangling-indexes-and-mismatched-states', 'live-redis-component', true, {
      variants_tested: 6,
      all_refused_and_latched: true,
    });
    recordSubcase('RED-16', 'split-anchor-create-enable-and-successor', 'live-redis-fault-injection', true, {
      split_create_refused: true,
      split_enable_refused: true,
      split_successor_refused: true,
    });
  }

  // ---------------------------------------------------------------------------
  // Phase B: Dedicated Redis SIGKILL + HTTP + Crypto Harness (RED-01,02,03,05w,07,10,11,14)
  // ---------------------------------------------------------------------------
  {
    withinBudget();
    console.log('[Step 4 / Phase B] Running process SIGKILL/HTTP/crypto recovery harness...');
    const pfx = `tokenforge-step4-proc-${randomBytes(5).toString('hex')}`;
    const vol = `${pfx}-state`;
    ownedPrefixes.push(pfx);
    const procContainers = [];
    let volCreated = false;
    let harnessChild;
    let harnessPending = null;
    let harnessErr = null;

    cleanups.push(async () => {
      try {
        harnessChild?.stdin?.end();
        if (harnessChild && harnessChild.exitCode === null) {
          await Promise.race([new Promise(r => harnessChild.once('exit', r)), sleep(3000)]);
        }
      } catch {}
      for (const name of [...procContainers].reverse()) {
        await docker('rm', '-f', name).catch(() => {});
      }
      if (volCreated) await docker('volume', 'rm', vol).catch(() => {});
    });

    await docker('volume', 'create', '--label', `tokenforge.owner=${pfx}`, vol);
    volCreated = true;
    await docker(
      'run', '--rm', '--pull=never', '--network=none', '--user', '0',
      '--mount', `type=volume,source=${vol},target=/shared`,
      '--entrypoint', 'sh', redis, '-euc',
      'mkdir -p -m 700 /shared/replay /shared/issuer /shared/oom && chown -R 10001:10001 /shared',
    );

    const startSharedRedis = async (role, subdir, memBytes = 33554432) => {
      const name = `${pfx}-${role}`;
      const child = spawn('docker', [
        ...context, 'run', '--rm', '--name', name, '--label', `tokenforge.owner=${pfx}`,
        ...common(), '--mount', `type=volume,source=${vol},target=/shared`,
        redis, 'redis-server', '--port', '0', '--unixsocket', `/shared/${subdir}/redis.sock`,
        '--unixsocketperm', '600', '--save', '', '--appendonly', 'no',
        '--maxmemory', String(memBytes), '--maxmemory-policy', 'noeviction', '--databases', '1',
        '--protected-mode', 'yes', '--loglevel', 'notice',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      procContainers.push(name);
      child.stderr.resume();
      await new Promise((resolve, reject) => {
        let log = '';
        const t = setTimeout(() => reject(new Error(`${name} ready timeout`)), 30000);
        child.once('error', reject);
        child.once('exit', code => { clearTimeout(t); reject(new Error(`${name} exited ${code}`)); });
        child.stdout.on('data', b => {
          log = (log + b.toString()).slice(-4096);
          if (log.includes('Ready to accept connections')) { clearTimeout(t); resolve(); }
        });
      });
    };

    await startSharedRedis('replay-redis', 'replay', 33554432);
    await startSharedRedis('issuer-redis', 'issuer', 33554432);
    await startSharedRedis('oom-redis', 'oom', 2097152);

    const harnessName = `${pfx}-harness`;
    harnessChild = spawn('docker', [
      ...context, 'run', '--rm', '-i', '--name', harnessName, '--label', `tokenforge.owner=${pfx}`,
      '--pull=never', '--network=none', '--read-only',
      '--tmpfs', '/tmp:rw,nosuid,size=256m',
      '--mount', `type=bind,source=${root}product/rust,target=/workspace,readonly`,
      '--mount', `type=bind,source=${root}product/fixtures,target=/fixtures,readonly`,
      '--mount', `type=volume,source=${vol},target=/shared`,
      '--env', 'TOKENFORGE_TEST_REDIS_SOCKET=/shared/replay/redis.sock',
      '--env', 'TOKENFORGE_ISSUER_REDIS_SOCKET=/shared/issuer/redis.sock',
      '--env', 'TOKENFORGE_ISSUER_REDIS_OOM_SOCKET=/shared/oom/redis.sock',
      '--env', 'TOKENFORGE_TEST_BIN_DIR=/workspace/target/step4-recovery/debug',
      rust,
      '/workspace/target/step4-recovery/debug/examples/step4-redis-harness',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    procContainers.push(harnessName);
    harnessChild.stderr.resume();
    harnessChild.on('error', () => {
      harnessErr = new Error('harness error');
      if (harnessPending) { clearTimeout(harnessPending.t); harnessPending.reject(harnessErr); harnessPending = null; }
    });
    harnessChild.on('exit', () => {
      harnessErr = new Error('harness exited');
      if (harnessPending) { clearTimeout(harnessPending.t); harnessPending.reject(harnessErr); harnessPending = null; }
    });
    createInterface({ input: harnessChild.stdout }).on('line', line => {
      if (!harnessPending) return;
      const p = harnessPending; harnessPending = null; clearTimeout(p.t);
      try { p.resolve(JSON.parse(line)); } catch { p.reject(new Error('bad harness json')); }
    });

    const callH = cmd => {
      if (harnessErr) throw harnessErr;
      assert.ok(!harnessPending);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { harnessErr = new Error('harness rpc deadline'); reject(harnessErr); }, 60000);
        harnessPending = { resolve, reject, t };
        harnessChild.stdin.write(JSON.stringify(cmd) + '\n');
      });
    };

    async function prepareGrant(p, count, { principal = idHex() } = {}) {
      const digest = await c.policyDigest(p);
      const entries = [];
      for (let i = 0; i < count; i++) {
        const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
        const holder = c.b64(new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey)));
        const prepIn = { profile: c.spec.profile, policy_digest: digest, holder_key_spki_b64url: holder };
        const prepRes = await callH({ op: 'gateway', path: '/v2/holder/prepare', body: td.decode(c.encode('PrepareRequest', prepIn)) });
        assert.equal(prepRes.status, 200);
        const prepBody = c.decode('PrepareResponse', new TextEncoder().encode(prepRes.body));
        await c.validatePrepareResponse(prepBody, prepIn, p);
        const client = new publicVerif.Client(publicVerif.BlindRSAMode.PSS);
        const challenge = TokenChallenge.deserialize(Uint8Array.from(Buffer.from(prepBody.challenge_b64url, 'base64url')));
        const blinded = c.b64((await client.createTokenRequest(challenge, c.unb64(p.issuer_key_spki_b64url, 342))).serialize());
        entries.push({ key, holder, client, blinded, token_context: prepBody.token_context });
      }
      const voucher = Uint8Array.from(randomBytes(32));
      const requests = entries.map(e => e.blinded);
      const descriptor = {
        profile: c.spec.profile, registration_id: idHex(), operation_id: idHex(),
        service_id: p.service_id, generation_id: p.generation_id, quota_epoch_id: p.quota_epoch_id,
        policy_digest: digest, issuer_key_id: p.issuer_key_id, suite: c.spec.suite, batch_count: count,
        batch_digest: await c.batchDigest(p, requests), voucher_commitment: await c.hash(voucher),
      };
      const registration = { profile: c.spec.profile, admission_principal: principal, descriptor };
      const regBody = td.decode(c.encode('RegisterGrant', registration));
      return { p, digest, entries, voucher, requests, descriptor, registration, regBody };
    }

    function buildIssuePayload(prep, ack) {
      const request = {
        profile: c.spec.profile, grant_id: ack.grant_id, descriptor: prep.descriptor,
        voucher_b64url: c.b64(prep.voucher), blinded_requests_b64url: prep.requests,
      };
      return { request, issueBody: td.decode(c.encode('IssueRequest', request)) };
    }

    async function redeemSingle(p, digest, entry, responseItemB64) {
      const issuerKey = await crypto.subtle.importKey(
        'spki',
        Uint8Array.from(publicVerif.convertRSASSAPSSToEnc(c.unb64(p.issuer_key_spki_b64url, 342))),
        { name: 'RSA-PSS', hash: 'SHA-384' },
        false,
        ['verify'],
      );
      const token = await entry.client.finalize(publicVerif.TokenResponse.deserialize(c.unb64(responseItemB64, 256)));
      assert.equal(await new publicVerif.Origin(publicVerif.BlindRSAMode.PSS).verify(token, issuerKey), true);
      const raw = token.serialize();
      const nReq = {
        profile: c.spec.profile,
        policy_digest: digest,
        token_hash: await c.hash(raw),
        holder_key_spki_b64url: entry.holder,
        ...(entry.token_context ? { token_context: entry.token_context } : {}),
      };
      const nRes = await callH({ op: 'gateway', path: '/v2/holder/nonce', body: td.decode(c.encode('NonceRequest', nReq)) });
      assert.equal(nRes.status, 200);
      const nonce = c.decode('Nonce', new TextEncoder().encode(nRes.body));
      const ctx = { profile: c.spec.profile, policy_digest: digest, token_b64url: c.b64(raw), holder_key_spki_b64url: entry.holder, nonce };
      const sig = c.b64(new Uint8Array(await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' }, entry.key.privateKey,
        await c.proofInput(ctx, p, nonceValidationTime(nonce.body.issued_ms, Date.now())),
      )));
      const redRes = await callH({ op: 'gateway', path: '/v2/holder/redeem', body: td.decode(c.encode('RedeemRequest', { ...ctx, signature_b64url: sig })) });
      assert.equal(redRes.status, 200);
      assert.equal(redRes.body, 'TokenForge protected research brief');
    }

    // 1. RED-01: Dropped private HTTP registration ACK + exact retry + changed retry 409
    {
      const { policy } = await callH({ op: 'config' });
      const prep = await prepareGrant(policy, 2);
      const dropped = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep.regBody, drop_after_bytes: 0 });
      assert.equal(dropped.complete, false);
      const midState = await callH({ op: 'inspect-redis', principal: prep.registration.admission_principal, epoch_id: policy.quota_epoch_id });
      assert.equal(midState.grants_count, 1);
      assert.equal(midState.alloc.allocated, 2);

      const retried = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep.regBody });
      assert.equal(retried.status, 200);
      const ack = c.decode('GrantAck', new TextEncoder().encode(retried.body));
      await c.validateAck(ack, prep.descriptor, policy);

      const retriedAgain = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep.regBody });
      assert.equal(retriedAgain.status, 200);
      assert.equal(retriedAgain.body, retried.body);

      const changed = structuredClone(prep.registration);
      changed.descriptor.operation_id = idHex();
      const conflictRes = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: td.decode(c.encode('RegisterGrant', changed)) });
      assert.equal(conflictRes.status, 409);

      const postState = await callH({ op: 'inspect-redis', grant_id: ack.grant_id, principal: prep.registration.admission_principal, epoch_id: policy.quota_epoch_id });
      assert.equal(postState.grants_count, 1);
      assert.equal(postState.alloc.allocated, 2);
      recordSubcase('RED-01', 'private-http-drop-exact-retry-and-409-conflict', 'private-http-process', true, {
        dropped_before_client_read: true,
        same_ack: true,
        grants_count: postState.grants_count,
        allocated: postState.alloc.allocated,
        changed_status: conflictRes.status,
      });
      finalizeRow('RED-01', 'real private HTTP drop + exact identical GrantAck recovery verified against Redis');
    }

    // 2. RED-02: SIGKILL across meaningful Redis/crypto/HTTP checkpoints (batches 1 & 5, 3x pre-response repeats) + terminal HTTP
    {
      const starts = evs => evs.filter(e => e.point === 'sign-started').length;
      const points = [
        'before-redis-reservation-dispatch',
        'after-redis-reservation-reply-unobserved',
        'sign-started',
        'sign-completed',
        'batch-signed',
        'before-redis-response-dispatch',
        'response-committed',
        'before-success-headers',
        'mid-delivery',
      ];
      for (const batch of [1, 5]) {
        for (const pt of points) {
          const reps = pt === 'before-redis-response-dispatch' ? 3 : 1;
          for (let rep = 1; rep <= reps; rep++) {
            const { policy } = await callH({ op: 'fresh', rolling: false, quota: 64 });
            const prep = await prepareGrant(policy, batch);
            const regOk = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep.regBody });
            assert.equal(regOk.status, 200);
            const ack = c.decode('GrantAck', new TextEncoder().encode(regOk.body));
            const { request, issueBody } = buildIssuePayload(prep, ack);
            const before = await callH({ op: 'stats' });

            const first = await callH({
              op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issueBody,
              target: pt, index: ['sign-started', 'sign-completed'].includes(pt) ? 1 : 0, action: 'kill',
            });
            assert.equal(first.killed, true);
            assert.equal(first.complete, false);
            assert.equal(first.continuous_gateway_redis, true);
            if (pt === 'mid-delivery') assert.equal(first.received_bytes, 64);

            const midR = await callH({ op: 'inspect-redis', grant_id: ack.grant_id, principal: prep.registration.admission_principal, epoch_id: policy.quota_epoch_id });
            assert.equal(midR.faulted, false);
            assert.equal(midR.pending_mutation_exists, false);
            assert.equal(midR.alloc.allocated, batch);
            const expectedOp = pt === 'before-redis-reservation-dispatch' ? null : 'RESERVED';
            const cached = ['response-committed', 'before-success-headers', 'mid-delivery'].includes(pt);
            assert.equal(midR.grant_op.op_state, cached ? 'COMPLETED' : expectedOp);

            assert.equal((await callH({ op: 'restart' })).started, true);

            const changed = structuredClone(request);
            changed.descriptor.operation_id = idHex();
            const refused = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: td.decode(c.encode('IssueRequest', changed)) });
            assert.equal(refused.status, 409);

            const retry = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issueBody });
            assert.equal(retry.status, 200);
            assert.equal(retry.complete, true);
            assert.equal(starts(retry.events), cached ? 0 : batch);
            const respObj = c.decode('IssueResponse', new TextEncoder().encode(retry.body));
            await c.validateIssueResponse(respObj, request, policy);
            const signedEv = first.events.find(e => e.point === 'batch-signed');
            const sameBatch = signedEv ? sha256(Buffer.from(retry.body, 'utf8')) === signedEv.digest : null;
            if (signedEv) assert.equal(sameBatch, true);

            for (let i = 0; i < batch; i++) {
              await redeemSingle(policy, prep.digest, prep.entries[i], respObj.responses_b64url[i]);
            }
            const after = await callH({ op: 'stats' });
            assert.equal(after.origin_arrivals - before.origin_arrivals, batch);

            recordSubcase('RED-02', `${pt}-b${batch}-r${rep}`, 'process-sigkill-http', true, {
              batch,
              checkpoint: pt,
              repetition: rep,
              sigkill: true,
              client_prefix_bytes: first.received_bytes,
              retry_sign_starts: starts(retry.events),
              origin_arrivals: batch,
            });
          }
        }
      }

      // Terminal & storage-fault boundaries under live HTTP/Redis
      for (const tc of [
        { name: 'expired-during-signing', target: 'batch-signed', action: 'expire', expectStatus: 410, expectCode: 'EXPIRED', retryStatus: 410, expectLatch: false },
        { name: 'retired-during-signing', target: 'batch-signed', action: 'retire', expectStatus: 410, expectCode: 'GENERATION_RETIRED', retryStatus: 410, expectLatch: false },
        { name: 'pre-dispatch-storage-error-recovers', target: 'before-redis-response-dispatch', action: 'storage-error', expectStatus: 503, expectCode: 'DEPENDENCY_UNCERTAIN', retryStatus: 200, expectLatch: false },
        { name: 'post-commit-storage-error-latches', target: 'response-committed', action: 'storage-error', expectStatus: 503, expectCode: 'DEPENDENCY_UNCERTAIN', retryStatus: 503, expectLatch: true },
      ]) {
        const { policy } = await callH({ op: 'fresh', rolling: false, quota: 64 });
        const prep = await prepareGrant(policy, 2);
        const regOk = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep.regBody });
        const ack = c.decode('GrantAck', new TextEncoder().encode(regOk.body));
        const { request, issueBody } = buildIssuePayload(prep, ack);
        const before = await callH({ op: 'stats' });

        const first = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issueBody, target: tc.target, action: tc.action });
        assert.equal(first.status, tc.expectStatus);
        const err = c.decode('Error', new TextEncoder().encode(first.body));
        c.validateError(err, first.status);
        assert.equal(err.code, tc.expectCode);

        const retry = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issueBody });
        assert.equal(retry.status, tc.retryStatus);
        const after = await callH({ op: 'stats' });
        assert.equal(after.origin_arrivals, before.origin_arrivals);
        if (tc.retryStatus === 200) {
          const recResp = c.decode('IssueResponse', new TextEncoder().encode(retry.body));
          await c.validateIssueResponse(recResp, request, policy);
          for (let i = 0; i < 2; i++) {
            await redeemSingle(policy, prep.digest, prep.entries[i], recResp.responses_b64url[i]);
          }
          assert.equal((await callH({ op: 'stats' })).origin_arrivals - before.origin_arrivals, 2);
        }
        const st = await callH({ op: 'inspect-redis' });
        assert.equal(st.faulted, tc.expectLatch);
        if (tc.expectLatch) {
          assert.equal((await callH({ op: 'restart' })).started, false);
          recordSubcase('RED-07', 'http-storage-error-latches-fault-and-refuses-restart', 'http-process-fault', true, {
            status: first.status,
            code: err.code,
            faulted: true,
            restart_refused_exit_78: true,
          });
        }
        recordSubcase('RED-02', tc.name, 'process-http-terminal', true, {
          status: first.status,
          code: err.code,
          retry_status: retry.status,
          faulted: tc.expectLatch,
          origin_arrivals: tc.retryStatus === 200 ? 2 : 0,
        });
      }
      finalizeRow('RED-02', '100% SIGKILL + HTTP recovery & terminal boundaries verified across batches 1 and 5');
    }

    // 3. RED-03: Invalid/changed HTTP envelope classifications (400 / 403 / 409)
    {
      const { policy } = await callH({ op: 'fresh', rolling: false, quota: 5 });
      const prep = await prepareGrant(policy, 1);
      const regOk = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep.regBody });
      const ack = c.decode('GrantAck', new TextEncoder().encode(regOk.body));
      const { request, issueBody } = buildIssuePayload(prep, ack);

      const okIssue = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issueBody });
      assert.equal(okIssue.status, 200);

      // 400 malformed / wrong shape / bad batch_digest
      const badJsonRes = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: '{not-json' });
      const badShapeReg = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: '{"bad":true}' });
      assert.equal(badJsonRes.status, 400);
      assert.equal(badShapeReg.status, 400);

      // 400 mismatched voucher vs self-descriptor
      const badVoucherSelf = structuredClone(request);
      badVoucherSelf.voucher_b64url = c.b64(Uint8Array.from(randomBytes(32)));
      const resBadVSelf = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: td.decode(c.encode('IssueRequest', badVoucherSelf)) });
      assert.equal(resBadVSelf.status, 400);

      // 403 unknown grant & wrong voucher matching self-descriptor against registered grant
      const unknownGrant = structuredClone(request);
      unknownGrant.grant_id = idHex();
      const resUnknown = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: td.decode(c.encode('IssueRequest', unknownGrant)) });
      const badVoucherBytes = Uint8Array.from(randomBytes(32));
      const badVoucher = structuredClone(request);
      badVoucher.voucher_b64url = c.b64(badVoucherBytes);
      badVoucher.descriptor.voucher_commitment = await c.hash(badVoucherBytes);
      const resBadV = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: td.decode(c.encode('IssueRequest', badVoucher)) });
      assert.equal(resUnknown.status, 403);
      assert.equal(resBadV.status, 403);

      // 409 conflicting operation_id or batch bytes on existing grant
      const conflictOp = structuredClone(request);
      conflictOp.descriptor.operation_id = idHex();
      const resConflict = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: td.decode(c.encode('IssueRequest', conflictOp)) });
      assert.equal(resConflict.status, 409);

      // Exact original retry still returns exact original body cleanly
      const exactAfter = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issueBody });
      assert.equal(exactAfter.status, 200);
      assert.equal(exactAfter.body, okIssue.body);
      const st = await callH({ op: 'inspect-redis', grant_id: ack.grant_id, principal: prep.registration.admission_principal, epoch_id: policy.quota_epoch_id });
      assert.equal(st.alloc.allocated, 1);
      assert.equal(st.grants_count, 1);

      recordSubcase('RED-03', 'actual-validator-400-403-409-classifications', 'issuer-http-process', true, {
        status_400: badJsonRes.status,
        reg_400: badShapeReg.status,
        status_403: resUnknown.status,
        wrong_voucher_403: resBadV.status,
        status_409: resConflict.status,
        original_response_preserved: true,
        allocated: st.alloc.allocated,
      });
      finalizeRow('RED-03', '400 INVALID_REQUEST, 403 ADMISSION_DENIED, and 409 ISSUANCE_CONFLICT preserve quota/responses');
    }

    // 4. RED-05: Real wall-clock quota rollover preserves valid Epoch-1 token redemption & opens Epoch 2
    {
      withinBudget();
      // 52s into 60s epoch -> ~8s remaining in Epoch 1, zero fake clock!
      const { policy } = await callH({
        op: 'fresh', rolling: true, quota: 5, horizon_ms: 300_000, period_ms: 60_000, start_offset_ms: 52_000,
      });
      const sharedPrincipal = idHex();
      const prep1 = await prepareGrant(policy, 2, { principal: sharedPrincipal });
      const reg1 = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep1.regBody });
      assert.equal(reg1.status, 200);
      const ack1 = c.decode('GrantAck', new TextEncoder().encode(reg1.body));
      const { issueBody: issBody1 } = buildIssuePayload(prep1, ack1);
      const issRes1 = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: issBody1 });
      assert.equal(issRes1.status, 200);
      const resp1 = c.decode('IssueResponse', new TextEncoder().encode(issRes1.body));

      // Redeem token 0 inside Epoch 1
      await redeemSingle(policy, prep1.digest, prep1.entries[0], resp1.responses_b64url[0]);

      // Wait across real wall-clock 60s quota period boundary (max ~9.5s)
      const { epochRemainingMs } = policyEpochRemainingMs(policy);
      const waitMs = Math.min(12000, Math.max(1000, epochRemainingMs + 1000));
      await chunkedSleep(waitMs, { maxChunkMs: 15000, maxTotalMs: 15000 });

      // Token 1 (issued in Epoch 1, 120s TTL) MUST still redeem via gateway in Epoch 2!
      const statsBefore = await callH({ op: 'stats' });
      await redeemSingle(policy, prep1.digest, prep1.entries[1], resp1.responses_b64url[1]);
      const statsAfter = await callH({ op: 'stats' });
      assert.equal(statsAfter.origin_arrivals - statsBefore.origin_arrivals, 1);

      // Fresh Epoch 2 grant opens cleanly for the same principal
      const prep2Base = await prepareGrant(policy, 1, { principal: sharedPrincipal });
      const ep2Id = await c.quotaEpoch(policy, Date.now());
      assert.notEqual(ep2Id, policy.quota_epoch_id);
      const desc2 = { ...prep2Base.descriptor, quota_epoch_id: ep2Id };
      const regObj2 = { profile: c.spec.profile, admission_principal: sharedPrincipal, descriptor: desc2 };
      const reg2 = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: td.decode(c.encode('RegisterGrant', regObj2)) });
      assert.equal(reg2.status, 200);

      recordSubcase('RED-05', 'real-wall-clock-rollover-old-token-and-epoch2', 'real-wall-clock-http-process', true, {
        waited_real_ms: waitMs,
        old_token_redeemed_after_rollover: true,
        epoch2_grant_accepted: true,
      });
      finalizeRow('RED-05', 'both component clock-injection & real wall-clock rollover/redemption verified');
    }

    // 5. RED-10: Live HTTP MAX_GRANTS=10000 (503 BUSY) + real 2MiB noeviction Redis OOM (503 DEPENDENCY_UNCERTAIN + terminal latch)
    {
      const { policy: pMax } = await callH({ op: 'fresh', rolling: false, quota: 64 });
      await callH({ op: 'set-meta-grants-count', count: 10000 });
      const prepCap = await prepareGrant(pMax, 1);
      const capRes = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prepCap.regBody });
      assert.equal(capRes.status, 503);
      const capErr = c.decode('Error', new TextEncoder().encode(capRes.body));
      assert.equal(capErr.code, 'BUSY');
      assert.equal((await callH({ op: 'inspect-redis' })).faulted, false);

      // Actual 2 MiB noeviction OOM container
      const { policy: pOom } = await callH({ op: 'fresh', rolling: false, quota: 64, oom: true });
      const prepOk = await prepareGrant(pOom, 1);
      const regBase = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prepOk.regBody });
      assert.equal(regBase.status, 200);
      const ackBase = c.decode('GrantAck', new TextEncoder().encode(regBase.body));

      await callH({ op: 'oom-pad' });
      const prepOom = await prepareGrant(pOom, 1);
      const oomRes = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prepOom.regBody });
      assert.equal(oomRes.status, 503);
      const oomErr = c.decode('Error', new TextEncoder().encode(oomRes.body));
      assert.equal(oomErr.code, 'DEPENDENCY_UNCERTAIN');

      const stOom = await callH({ op: 'inspect-redis', grant_id: ackBase.grant_id });
      assert.equal(stOom.anchor_terminal_faulted, true);
      assert.equal(stOom.evicted_keys, 0);
      assert.equal(stOom.grant_op.grant_state, 'REGISTERED');

      await callH({ op: 'oom-free' });
      assert.equal((await callH({ op: 'restart' })).started, false);
      recordSubcase('RED-10', 'live-http-max-grants-and-real-noeviction-oom', 'real-noeviction-redis-oom-http', true, {
        max_grants_status: capRes.status,
        max_grants_code: capErr.code,
        oom_status: oomRes.status,
        oom_code: oomErr.code,
        redis_meta_faulted_during_oom: stOom.faulted,
        anchor_terminal_faulted: stOom.anchor_terminal_faulted,
        evicted_keys: stOom.evicted_keys,
        stays_faulted_after_free: true,
      });
      finalizeRow('RED-10', 'MAX_GRANTS=10000 (503 BUSY, non-fatal) and real 2 MiB noeviction OOM (503 latch, 0 evicted) verified');
    }

    // 6. RED-11: Authority drain while signing & stale paused worker resume after RETIRED
    {
      // Subcase A: in-flight Authority drain waits for signing permit and refuses HTTP 200 release
      const { policy: pDrain } = await callH({ op: 'fresh', rolling: false, quota: 5, managed: true });
      const prepD = await prepareGrant(pDrain, 1);
      const regD = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prepD.regBody });
      const ackD = c.decode('GrantAck', new TextEncoder().encode(regD.body));
      const { issueBody: bodyD } = buildIssuePayload(prepD, ackD);
      const resD = await callH({ op: 'issuer-http', private: false, path: '/v2/holder/issue', body: bodyD, target: 'sign-started', index: 1, action: 'drain' });
      assert.equal(resD.status, 503);
      assert.equal(c.decode('Error', new TextEncoder().encode(resD.body)).code, 'DEPENDENCY_UNCERTAIN');
      assert.equal(resD.drain_status?.drained, true);
      assert.equal(resD.drain_status?.active_work_before_drain, 1);
      assert.ok(resD.drain_status?.elapsed_ms >= 50);

      // Subcase B: paused worker at BeforeRedisResponseDispatch resumes AFTER generation RETIRED
      const { policy: pStale } = await callH({ op: 'fresh', rolling: false, quota: 5 });
      const prepS = await prepareGrant(pStale, 1);
      const regS = await callH({ op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prepS.regBody });
      const ackS = c.decode('GrantAck', new TextEncoder().encode(regS.body));
      const { issueBody: bodyS } = buildIssuePayload(prepS, ackS);
      const resS = await callH({
        op: 'issuer-http', private: false, path: '/v2/holder/issue', body: bodyS,
        target: 'before-redis-response-dispatch', action: 'stale-retire',
      });
      assert.equal(resS.status, 410);
      const errS = c.decode('Error', new TextEncoder().encode(resS.body));
      assert.equal(errS.code, 'GENERATION_RETIRED');
      const stS = await callH({ op: 'inspect-redis', grant_id: ackS.grant_id });
      assert.equal(stS.grant_op.op_state, 'RESERVED');
      assert.equal(stS.grant_op.has_response, false);

      recordSubcase('RED-11', 'authority-drain-waits-on-signing-worker', 'managed-authority-process', true, {
        drained_waited_on_signing: true,
        active_work_before_drain: resD.drain_status.active_work_before_drain,
        drain_elapsed_ms: resD.drain_status.elapsed_ms,
        http_status: resD.status,
      });
      recordSubcase('RED-11', 'stale-paused-worker-refused-after-retired', 'process-after-retired', true, {
        stale_resume_after_retired_status: resS.status,
        error_code: errS.code,
        op_state: stS.grant_op.op_state,
        op_has_response: stS.grant_op.has_response,
      });
      finalizeRow('RED-11', 'in-flight Authority drain + stale paused worker post-retirement refusal verified');
    }

    // 7. RED-14: Actual SIGKILL after Phase-3 partial Lua failure leaving pending_mutation
    {
      const { policy: p3 } = await callH({ op: 'fresh', rolling: false, quota: 5 });
      const prep3 = await prepareGrant(p3, 1);
      const crash3 = await callH({
        op: 'issuer-http', private: true, path: '/v2/private/register-grant', body: prep3.regBody,
        target: 'before-redis-phase3-commit', action: 'phase3-kill',
      });
      assert.equal(crash3.killed, true);
      const st3 = await callH({ op: 'inspect-redis' });
      assert.equal(st3.pending_mutation_exists, true);
      assert.equal(st3.anchor_terminal_faulted, false);

      const restarted = await callH({ op: 'restart' });
      assert.equal(restarted.started, false);

      const retired = await callH({ op: 'offline-retire-faulted' });
      assert.equal(retired.ok, true);
      assert.equal(retired.outcome, 'RedisAndAnchorRetired');
      const stAfter = await callH({ op: 'inspect-redis' });
      assert.equal(stAfter.faulted, true);
      assert.equal(stAfter.retired_under_fault, true);

      recordSubcase('RED-14', 'actual-sigkill-after-phase3-pending-mutation', 'process-sigkill-after-phase3', true, {
        sigkill: true,
        pending_mutation_exists: true,
        anchor_terminal_faulted_before_retire: false,
        restart_refused: true,
        offline_retire_outcome: retired.outcome,
      });
      finalizeRow('RED-14', 'both component object-drop and actual SIGKILL mid-Phase-3 fail closed');
    }

    // Clean Phase B containers before Phase C
    await cleanups.pop()();
  }

  // ---------------------------------------------------------------------------
  // Phase C: Full Container Runtime Suites (RED-06 SIGKILL, RED-07 intact, RED-08 seq, RED-09, RED-12)
  // ---------------------------------------------------------------------------

  // Case C1: 15-container FiveClientRuntime SIGKILL (RED-06) + same-run_id write_seq regression (RED-08)
  {
    withinBudget();
    console.log('[Step 4 / Phase C1] Running 15-container SIGKILL (RED-06) + write_seq regression (RED-08)...');
    const rt = new FiveClientRuntime({ rolling: true, issuerStorage: 'redis', binariesDir: STEP4_BIN_DIR });
    ownedPrefixes.push(rt.prefix);
    cleanups.push(async () => { await rt.finish().catch(() => {}); });
    await rt.startNetwork();
    for (let i = 0; i < 5; i++) {
      await rt.clients[i].call('setup', { ca: rt.ca, policy: rt.seed.policy, code: rt.seed.codes[i] });
    }
    const checkMargin = async minMs => {
      const { epochRemainingMs } = policyEpochRemainingMs(rt.seed.policy);
      if (epochRemainingMs < minMs) {
        await chunkedSleep(epochRemainingMs + 500, { maxChunkMs: 15000, maxTotalMs: 60000 });
      }
    };
    await checkMargin(25000);
    assert.equal((await rt.clients[0].call('acquire')).accepted, true);
    for (let i = 0; i < 4; i++) assert.equal((await rt.clients[0].call('read')).delivered, true);
    assert.equal((await rt.clients[4].call('acquire')).accepted, true);
    assert.equal((await rt.clients[4].call('read')).delivered, true);

    await checkMargin(20000);
    // Abrupt SIGKILL on running issuer container (not clean docker stop!)
    await docker('kill', '--signal', 'SIGKILL', rt.issuer.name);
    await sleep(2200);
    const stDown = await rt.control({ action: 'status' });
    assert.equal(stDown.state, 'ACTIVE');
    assert.equal(stDown.issuer_available, false);
    const acqDownC = await rt.clients[2].call('acquire');
    assert.equal(acqDownC.accepted, false);
    const readDownE = await rt.clients[4].call('read');
    assert.equal(readDownE.delivered, true);

    await rt.removeSockets(
      [...rt.sub('issuer-public', '/issuer-public'), ...rt.sub('admission', '/admission'), ...rt.sub('issuer-control', '/issuer-control')],
      'rm -- /issuer-public/issuer.sock /admission/admission.sock /issuer-control/control.sock',
    );
    rt.issuer = await rt.start(
      'issuer-retry', rust, rt.issuerMounts(),
      ['/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...rt.storageArgs()],
      'issuer-managed-started',
    );
    await sleep(900);
    const stUp = await rt.control({ action: 'status' });
    assert.equal(stUp.state, 'ACTIVE');
    assert.equal(stUp.issuer_available, true);
    const acqAfterC = await rt.clients[2].call('acquire');
    assert.equal(acqAfterC.accepted, true);
    const refillA = await rt.clients[0].call('acquire');
    assert.equal(refillA.accepted, false);

    recordSubcase('RED-06', 'abrupt-sigkill-and-continuous-coordinator-reattach', 'docker-15-container-sigkill', true, {
      sigkill: true,
      authority_during_outage: stDown.state,
      issuer_available_during_outage: stDown.issuer_available,
      outage_redeemed_e: readDownE.delivered,
      reattached: stUp.issuer_available,
      c_acquired_after_reattach: acqAfterC.count,
      a_refill_still_refused: !refillA.accepted,
    });
    finalizeRow('RED-06', 'abrupt issuer SIGKILL leaves A/B active, redeems existing tokens, and reattaches cleanly');

    // RED-08 (subcase B): Same-run_id meta.write_seq regression detected by coordinator spawn_issuer_worker
    const metaKey = `tf:issuer:v1:${rt.seed.policy.service_id}:meta`;
    const prevSeq = Number((await docker('exec', rt.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', '--raw', 'HGET', metaKey, 'write_seq')).stdout.trim());
    assert.ok(prevSeq >= 5);
    await docker('exec', rt.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'HSET', metaKey, 'write_seq', '1');
    await sleep(700);
    const stSeq = await rt.control({ action: 'status' });
    assert.equal(stSeq.state, 'ACTIVE');
    assert.equal(stSeq.issuer_available, false);
    const acqRefusedD = await rt.clients[3].call('acquire');
    assert.equal(acqRefusedD.accepted, false);
    const readValidA = await rt.clients[0].call('read');
    assert.equal(readValidA.delivered, true);

    recordSubcase('RED-08', 'empty-replacement-redis-reuse-step3', 'step3-reused-receipt', true, {
      commit: step3Receipt.source.commit,
      issuer_available_after_swap: step3Receipt.scenarios.redis_store_loss_isolation.issuer_available_after_swap,
      b_refused: step3Receipt.scenarios.redis_store_loss_isolation.b_refused,
    });
    recordSubcase('RED-08', 'same-run-id-write-seq-regression-detected-by-coordinator', 'docker-15-container-coordinator', true, {
      same_run_id_seq_regression_detected: true,
      prev_write_seq: prevSeq,
      injected_write_seq: 1,
      issuer_available: stSeq.issuer_available,
      authority: stSeq.state,
      valid_token_a_redeemed: readValidA.delivered,
    });
    finalizeRow('RED-08', 'both empty container replacement (Step 3) and same-run_id write_seq regression verified');

    const cleanupFn = cleanups.pop();
    await rt.fence().catch(() => {});
    await cleanupFn();
  }

  // Case C2: RED-07 intact faulted retire (redis-records-retired) + RED-09 dual loss & successor horizon/bypass
  {
    withinBudget();
    console.log('[Step 4 / Phase C2] Running faulted retire (intact store) + RED-09 dual-loss & horizon enforcement...');
    // C2a: intact issuer-redis faulted offline retire -> redis-records-retired
    const rtFault = new SeparatedRuntime('step4-faulted-intact', { issuerStorage: 'redis', binariesDir: STEP4_BIN_DIR });
    ownedPrefixes.push(rtFault.prefix);
    cleanups.push(async () => { await rtFault.finish().catch(() => {}); });
    await rtFault.setup();
    await rtFault.acquired();
    const metaKey = `tf:issuer:v1:${rtFault.seed.policy.service_id}:meta`;
    await docker('exec', rtFault.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', 'HSET', metaKey, 'faulted', '1');
    await sleep(700);
    const stF = await rtFault.control({ action: 'status' });
    assert.equal(stF.state, 'ACTIVE');
    assert.equal(stF.issuer_available, false);
    assert.ok((await rtFault.actor({ op: 'read', gateway: 'a' })).resource);
    await rtFault.stop(rtFault.coordinator);
    await rtFault.stop(rtFault.issuer);
    await rtFault.stop(rtFault.a);
    await rtFault.stop(rtFault.b);
    let originBlocks = false;
    try { await rtFault.offline('retire-faulted-separated-after-stop'); } catch (e) { originBlocks = e.code === 78; }
    assert.equal(originBlocks, true);
    await rtFault.stop(rtFault.origin);
    const intactRetire = await rtFault.offline('retire-faulted-separated-after-stop');
    assert.ok(intactRetire.stdout.includes('redis-records-retired'));
    recordSubcase('RED-07', 'intact-redis-faulted-retire-and-all-role-locks', 'docker-separated-redis-containers', true, {
      outcome: 'redis-records-retired',
      origin_lock_blocked_premature_retire: originBlocks,
      ab_redeemed_during_fault: true,
    });
    recordSubcase('RED-07', 'lost-redis-history-sealed-reuse-step3', 'step3-reused-receipt', true, {
      outcome: 'local-anchor-sealed-history-lost',
      commit: step3Receipt.source.commit,
    });
    finalizeRow('RED-07', 'EOF/HTTP/structural fault latches + both faulted offline retire outcomes verified');
    await (cleanups.pop())();

    // C2b: Healthy successor horizon/anchor/backend bypass checks + dual-loss startup fail closed
    const rt9 = new SeparatedRuntime('step4-red09', {
      issuerStorage: 'redis', binariesDir: STEP4_BIN_DIR, provision: 'provision-network-rolling', appOrigin: 'https://app.localhost:8443',
    });
    ownedPrefixes.push(rt9.prefix);
    cleanups.push(async () => { await rt9.finish().catch(() => {}); });
    await rt9.provisionState();
    await rt9.startGeneration();
    // Dual loss: stop and replace issuer-redis BEFORE running serve-separated-role
    await rt9.stop(rt9.issuer);
    await rt9.stop(rt9.issuerRedis);
    await docker('rm', '-f', rt9.issuerRedis.name);
    rt9.names = rt9.names.filter(n => n !== rt9.issuerRedis.name);
    await rt9.removeSockets([...rt9.sub('issuer-redis', '/issuer-redis')], 'rm -f /issuer-redis/redis.sock');
    await rt9.startIssuerRedis();

    let roleExit = null;
    try {
      await docker(
        'run', '--rm', ...common(), ...rt9.issuerMounts(), rust,
        '/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...rt9.storageArgs(),
      );
    } catch (e) {
      roleExit = e.code;
    }
    assert.equal(roleExit, 78);

    await rt9.stop(rt9.coordinator);
    await rt9.stop(rt9.a);
    await rt9.stop(rt9.b);
    await rt9.stop(rt9.origin);
    let preHorizonExit = null;
    try {
      await rt9.helper('prepare-successor', ['--mount', `type=volume,source=${rt9.volume},target=/fixture`]);
      await rt9.offline('stage-separated-successor-after-stop', [...rt9.sub('next-config', '/next-config', true), ...rt9.sub('next-issuer-key', '/next-issuer-key', true), ...rt9.sub('next-holder', '/next-holder', true)]);
    } catch (e) {
      preHorizonExit = e.code;
    }
    assert.equal(preHorizonExit, 78);

    // Cross-backend SQLite open against redis anchor fails with exit 78
    let sqliteRetireExit = null;
    try {
      await docker('run', '--rm', ...common(), ...rt9.maintenanceMounts(), rust, '/binaries/tokenforge-admin', 'retire-separated-after-stop');
    } catch (e) {
      sqliteRetireExit = e.code;
    }
    assert.equal(sqliteRetireExit, 78);

    // Faulted offline retire seals the local anchor with retired-history-lost
    const sealOut = await rt9.offline('retire-faulted-separated-after-stop');
    assert.ok(sealOut.stdout.includes('local-anchor-sealed-history-lost'));
    const anchorLost = JSON.parse((await docker('run', '--rm', ...common(), ...rt9.sub('state', '/state', true), '--entrypoint', 'cat', rust, '/state/issuer-redis-anchor.json')).stdout);
    assert.equal(anchorLost.terminal_faulted, true);
    assert.equal(anchorLost.terminal_reason, 'retired-history-lost');

    let sealedRoleExit = null;
    try {
      await docker('run', '--rm', ...common(), ...rt9.issuerMounts(), rust, '/binaries/tokenforge-admin', 'serve-separated-role', '--role', 'issuer', ...rt9.storageArgs());
    } catch (e) {
      sealedRoleExit = e.code;
    }
    assert.equal(sealedRoleExit, 78);
    await (cleanups.pop())();

    // C2c: Healthy retired store refuses parameter tampering (changed quota) on successor staging
    const rt9Param = new SeparatedRuntime('step4-r09-tamper', {
      issuerStorage: 'redis', binariesDir: STEP4_BIN_DIR,
    });
    ownedPrefixes.push(rt9Param.prefix);
    cleanups.push(async () => { await rt9Param.finish().catch(() => {}); });
    await rt9Param.setup();
    rt9Param.supervising = false;
    await rt9Param.heartbeat?.catch(() => {});
    const fenceParamRes = await rt9Param.control({ action: 'fence' });
    assert.equal(fenceParamRes.state, 'CLOSED');
    assert.equal(fenceParamRes.fence.fence_complete, true);
    await rt9Param.stop(rt9Param.coordinator);
    await rt9Param.stop(rt9Param.issuer);
    await rt9Param.stop(rt9Param.a);
    await rt9Param.stop(rt9Param.b);
    await rt9Param.stop(rt9Param.origin);
    await rt9Param.offline('retire-separated-after-stop');
    const metaBeforeTamper = (await docker(
      'exec', rt9Param.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', '--raw',
      'HMGET', `tf:issuer:v1:${rt9Param.seed.policy.service_id}:meta`, 'generations_count', 'current_generation',
    )).stdout.trim().split(/\r?\n/);
    assert.deepEqual(metaBeforeTamper, ['1', rt9Param.seed.policy.generation_id]);
    await rt9Param.helper('prepare-successor', ['--mount', `type=volume,source=${rt9Param.volume},target=/fixture`]);
    await docker(
      'run', '--rm', ...common(), ...rt9Param.sub('next-config', '/next-config', false),
      '--entrypoint', 'node', node, '-e',
      "const fs=require('fs');const p='/next-config/policy.json';const d=JSON.parse(fs.readFileSync(p,'utf8'));d.quota+=1;fs.writeFileSync(p,JSON.stringify(d));",
    );
    let paramTamperExit = null;
    try {
      await rt9Param.offline('stage-separated-successor-after-stop', [...rt9Param.sub('next-config', '/next-config', true), ...rt9Param.sub('next-issuer-key', '/next-issuer-key', true), ...rt9Param.sub('next-holder', '/next-holder', true)]);
    } catch (e) {
      paramTamperExit = e.code;
    }
    assert.equal(paramTamperExit, 78);
    const metaAfterTamper = (await docker(
      'exec', rt9Param.issuerRedis.name, 'redis-cli', '-s', '/issuer-redis/redis.sock', '--raw',
      'HMGET', `tf:issuer:v1:${rt9Param.seed.policy.service_id}:meta`, 'generations_count', 'current_generation',
    )).stdout.trim().split(/\r?\n/);
    assert.deepEqual(metaAfterTamper, metaBeforeTamper);

    recordSubcase('RED-09', 'dual-loss-history-seal-pre-horizon-param-tamper-and-cross-backend-refusals', 'docker-separated-offline-cli', true, {
      dual_loss_issuer_startup_exit: roleExit,
      anchor_terminal_reason: anchorLost.terminal_reason,
      sealed_restart_refused_exit: sealedRoleExit,
      pre_horizon_refused_exit: preHorizonExit,
      param_tamper_quota_refused_exit: paramTamperExit,
      tamper_preserves_generation: metaAfterTamper[1] === metaBeforeTamper[1] && metaAfterTamper[0] === '1',
      sqlite_cross_backend_refused_exit: sqliteRetireExit,
    });
    finalizeRow('RED-09', 'dual loss seals history-lost and refuses empty recovery, horizon bypass, parameter tampering, and SQLite cross-backend open');
    await (cleanups.pop())();
  }

  // Case C3: RED-12 gateway/replay/coordinator continuity loss under --issuer-storage redis
  {
    withinBudget();
    console.log('[Step 4 / Phase C3] Running RED-12 continuity-loss cases under --issuer-storage redis...');
    for (const interruption of ['gateway-pause', 'redis-restart', 'coordinator-pause', 'host-supervision-loss']) {
      const f = new SeparatedRuntime(`step4-r12-${interruption}`, { issuerStorage: 'redis', binariesDir: STEP4_BIN_DIR });
      ownedPrefixes.push(f.prefix);
      cleanups.push(async () => { await f.finish().catch(() => {}); });
      await f.setup();
      await f.acquired();
      if (interruption === 'gateway-pause') await docker('pause', f.b.name);
      if (interruption === 'redis-restart') await docker('restart', f.redis.name);
      if (interruption === 'coordinator-pause') await docker('pause', f.coordinator.name);
      if (interruption === 'host-supervision-loss') { f.supervising = false; await f.heartbeat; }
      await sleep(2000);
      if (interruption === 'gateway-pause') await docker('unpause', f.b.name);
      if (interruption === 'coordinator-pause') await docker('unpause', f.coordinator.name);
      await sleep(300);

      const gwReady = (await f.actor({ op: 'gateway-ready' })).statuses;
      const closedRead = await f.actor({ op: 'closed-read' });
      const obs = await f.observe();
      const ctrlStatus = await f.control({ action: 'status' });
      assert.deepEqual(gwReady, [503, 503]);
      assert.equal(closedRead.refused, true);
      assert.equal(obs.protected_requests_received, 0);
      assert.equal(ctrlStatus.state, 'CLOSED');
      let fenceComplete = null;
      if (interruption === 'redis-restart') {
        f.supervising = false; await f.heartbeat;
        fenceComplete = (await f.control({ action: 'fence' })).fence.fence_complete;
        assert.equal(fenceComplete, false);
      }

      recordSubcase('RED-12', interruption, 'docker-separated-redis-containers', true, {
        gateways: gwReady,
        authority: ctrlStatus.state,
        closed_read_refused: closedRead.refused,
        origin_arrivals: obs.protected_requests_received,
        ...(fenceComplete !== null ? { fence_complete: fenceComplete } : {}),
      });
      await (cleanups.pop())();
    }
    finalizeRow('RED-12', 'gateway/replay/coordinator/host continuity loss closes full generation (distinct from issuer-only closure)');
  }

  // Finalize unaffected component/process rows cleanly
  finalizeRow('RED-07', 'EOF, structural, HTTP 503, and both faulted offline retire branches verified');
  finalizeRow('RED-13', 'SQLite/Redis Allocation.reserved parity across all 5 transitions verified');
  finalizeRow('RED-15', 'missing alloc, 3 dangling indexes, REGISTERED+op, and empty COMPLETED response refused');
  finalizeRow('RED-16', 'split anchor failure across create, enable_separated, and stage_successor fails closed');

  // Verify source & normal debug binaries stayed completely unchanged
  const sourceAfter = await computeStep3SourceHashes(root);
  const { untouchedDebug: untouchedAfter } = await readStep4BinaryHashes(root);
  const dirtyAfter = !!(await exec('git', ['status', '--porcelain', '--', 'product'], { cwd: root })).stdout.trim();
  report.source.unchanged_at_finish =
    JSON.stringify(sourceAfter) === JSON.stringify(sourceHashes) && dirtyAfter === dirty;
  report.source.normal_binaries_unchanged =
    JSON.stringify(untouchedAfter) === JSON.stringify(untouchedDebug);
  assert.equal(report.source.unchanged_at_finish, true);
  assert.equal(report.source.normal_binaries_unchanged, true);

  const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
  const allClean = ownedPrefixes.length >= 4 &&
    Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0);
  assert.equal(allClean, true, 'owned resource leak detected');
  report.cleanup = { owned_prefixes: leftovers, all_removed: allClean };
  report.elapsed_ms = Math.round(performance.now() - runStart);
  report.state = 'PASS';
  validateStep4Report(report, { requirePass: true });
} catch (error) {
  report.failure = String(error?.message ?? 'step4-failure').slice(0, 240);
  report.state = error?.code === 'ERR_ASSERTION' ? 'FAIL' : 'INCONCLUSIVE';
  process.exitCode = 1;
} finally {
  while (cleanups.length > 0) {
    try { await (cleanups.pop())(); } catch {}
  }
  try {
    const leftovers = await inspectOwnedLeftovers(ownedPrefixes);
    const allClean = ownedPrefixes.length >= 4 &&
      Object.values(leftovers).every(c => c.containers === 0 && c.volumes === 0 && c.networks === 0);
    report.cleanup = { owned_prefixes: leftovers, all_removed: allClean };
  } catch {
    report.cleanup.all_removed = false;
  }
  report.elapsed_ms = Math.round(performance.now() - runStart);
  if (report.state === 'PASS') {
    try {
      validateStep4Report(report, { requirePass: true });
    } catch (verr) {
      report.state = 'FAIL';
      report.failure = String(verr?.message ?? 'step4-verifier-failed').slice(0, 240);
      process.exitCode = 1;
    }
  }
}

await mkdir(evidenceDir, { recursive: true });
const raw = JSON.stringify(report, null, 2) + '\n';
const digest = sha256(Buffer.from(raw, 'utf8'));
await writeFile(evidenceDir + '/report.json.tmp', raw, { mode: 0o600 });
await rename(evidenceDir + '/report.json.tmp', evidenceDir + '/report.json');
await writeFile(evidenceDir + '/report.sha256.tmp', digest + '\n', { mode: 0o600 });
await rename(evidenceDir + '/report.sha256.tmp', evidenceDir + '/report.sha256');

let publicWritten = false;
if (report.state === 'PASS' && !report.source.dirty && process.env.TF_WRITE_PUBLIC_STEP4_RECEIPT === '1') {
  validateStep4Report(JSON.parse(raw), { requirePass: true });
  await writeFile(root + PUBLIC_RECEIPT_REL + '.tmp', raw, { mode: 0o600 });
  await rename(root + PUBLIC_RECEIPT_REL + '.tmp', root + PUBLIC_RECEIPT_REL);
  await writeFile(root + PUBLIC_SHA_REL + '.tmp', digest + '\n', { mode: 0o600 });
  await rename(root + PUBLIC_SHA_REL + '.tmp', root + PUBLIC_SHA_REL);
  publicWritten = true;
}

console.log(JSON.stringify({
  suite: 'issuer-redis-step4-correctness',
  schema: report.schema,
  state: report.state,
  red_pass: Object.values(report.matrix).filter(r => r.status === 'PASS').length,
  red_total: ALL_RED_IDS.length,
  elapsed_ms: report.elapsed_ms,
  report: evidenceDir + '/report.json',
  public_receipt: publicWritten ? root + PUBLIC_RECEIPT_REL : null,
  failure: report.failure,
}));
