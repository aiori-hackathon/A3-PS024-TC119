// Focused Step 3 offline checks: SDK race/holder, controller invariants, slot routing, and Step 3 verifier.
import assert from 'node:assert/strict';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { connect as tcpConnect } from 'node:net';
import { publicVerif, TOKEN_TYPES } from '../web/node_modules/@cloudflare/privacypass-ts/lib/src/index.js';
import { createClient, TokenForgeError } from '../web/src/sdk.ts';
import * as c from '../web/src/protocol.ts';
import { FiveClientController } from './five-client-controller.mjs';
import { createProxyFetch } from './egress-client.mjs';
import { validateStep3Report } from './verify-demo-flow-step3.mjs';
import { DEMO_FLOW_BIN_DIR, DEMO_FLOW_BUILD_SCHEMA } from './build-demo-flow.mjs';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');
const randomHex16 = () => randomBytes(16).toString('hex');

let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; };

// ---------------------------------------------------------------------------
// 1. SDK raceSameToken checks: consumes 1 token, preserves others, never
//    restores uncertain token, refuses empty wallet, no automatic retry.
// ---------------------------------------------------------------------------
{
  const { publicKey: issuerPub, privateKey: issuerPriv } = await webcrypto.subtle.generateKey(
    { name: 'RSA-PSS', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-384' },
    true,
    ['sign', 'verify'],
  );
  const spkiPss = Uint8Array.from(publicVerif.convertEncToRSASSAPSS(new Uint8Array(await webcrypto.subtle.exportKey('spki', issuerPub))));
  const issuerKeyId = sha256Hex(spkiPss);
  const now = Date.now();
  const anchor = Math.floor(now / 60000) * 60000;
  const policy = {
    profile: c.spec.profile,
    service_id: randomHex16(),
    generation_id: randomHex16(),
    window_start_ms: anchor,
    window_end_ms: anchor + 3600000,
    quota: 3,
    quota_epoch_id: '',
    rolling: { version: 1, quota_anchor_ms: anchor, quota_period_ms: 60000, voucher_ttl_ms: 30000, token_ttl_ms: 120000 },
    issuer_origin: 'https://issuer.localhost:8443',
    gateway_origin: 'https://gateway.localhost:8443',
    resource_id: 'research-brief',
    issuer_key_id: issuerKeyId,
    issuer_key_spki_b64url: c.b64(spkiPss),
  };
  policy.quota_epoch_id = await c.quotaEpoch(policy, now);
  const policyDig = await c.policyDigest(policy);
  const issuerSigner = new publicVerif.Issuer(publicVerif.BlindRSAMode.PSS, 'issuer.localhost:8443', issuerPriv, issuerPub);

  const gwKey = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  // Note: validateNonce checks signature? Let's check: in unit test we can test WALLET_EMPTY & transport uncertainty without needing gateway HMAC key!
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === c.spec.routes.config) return new Response(c.encode('Policy', policy), { status: 200 });
    const body = init?.body ? Buffer.from(init.body) : Buffer.alloc(0);
    if (u.pathname === c.spec.routes.prepare) {
      const req = c.decode('PrepareRequest', body);
      const ch = await c.challengeWithContext(policy, Uint8Array.from(randomBytes(32)));
      const t = Date.now();
      return new Response(c.encode('PrepareResponse', {
        profile: c.spec.profile,
        policy_digest: policyDig,
        holder_key_hash: await c.holderKeyHash(req.holder_key_spki_b64url),
        challenge_b64url: c.b64(ch),
        token_context: { version: 1, not_before_ms: t, expires_ms: t + 120000 },
      }), { status: 200 });
    }
    if (u.pathname === c.spec.routes_voucher_extension.bind_issue) {
      const req = c.decode('BindIssueRequest', body);
      const responses = [];
      for (const b64 of req.blinded_requests_b64url) {
        const tokReq = publicVerif.TokenRequest.deserialize(TOKEN_TYPES.BLIND_RSA, Uint8Array.from(Buffer.from(b64, 'base64url')));
        const signed = await issuerSigner.issue(tokReq);
        responses.push(c.b64(signed.serialize()));
      }
      return new Response(c.encode('BindIssueResponse', {
        profile: c.spec.profile,
        grant_id: req.grant_id,
        operation_id: req.operation_id,
        policy_digest: policyDig,
        descriptor_digest: await c.voucherDescriptorDigest(req.descriptor),
        batch_digest: req.batch_digest,
        responses_b64url: responses,
      }), { status: 200 });
    }
    throw Error(`unexpected route ${u.pathname}`);
  };
  try {
    const client = await createClient({ policy });
    await assert.rejects(() => client.raceSameToken(), e => e instanceof TokenForgeError && e.code === 'WALLET_EMPTY');
    checks++;

    await client.getVoucher({
      admitVoucher: async desc => ({
        profile: c.spec.profile,
        grant_id: randomHex16(),
        registration_id: desc.registration_id,
        policy_digest: policyDig,
        descriptor_digest: await c.voucherDescriptorDigest(desc),
        authorized_count: desc.authorized_count,
        expires_ms: Date.now() + 25000,
      }),
      count: 3,
    });
    const issued = await client.getTokens();
    check('3 tokens issued before race', issued === 3 && client.status.available === 3);

    // If nonce fetch fails with transport error during raceSameToken, token is still consumed (never restored)
    let nonceCalls = 0;
    const failFetch = async () => { nonceCalls++; throw new TypeError('network reset'); };
    await assert.rejects(() => client.raceSameToken({ fetchA: failFetch, fetchB: failFetch }), e => e instanceof TokenForgeError && e.code === 'TRANSPORT_UNCERTAIN');
    check('race consumes 1 token even on failure, preserves other 2, no auto-retry', client.status.available === 2 && nonceCalls <= 2);
  } finally {
    globalThis.fetch = prevFetch;
  }
}

// ---------------------------------------------------------------------------
// 2. Controller Step 3 checks: same-token-race PASS, FAIL duplicate,
//    CLAIM_ONCE_ORIGIN_UNCERTAIN, INCONCLUSIVE, UNAVAILABLE.
// ---------------------------------------------------------------------------
function makeControllerFixture({ observeSeq = null, raceOverride = null, acquireOk = true } = {}) {
  const policy = {
    quota: 5,
    window_start_ms: Date.now() - 1000,
    window_end_ms: Date.now() + 3600000,
    rolling: { quota_anchor_ms: Date.now() - 1000, quota_period_ms: 60000, voucher_ttl_ms: 30000, token_ttl_ms: 120000 },
  };
  const state = { spends: 0, arrivals: 0, served: 0, wallets: [5, 0, 0, 0, 5], obsIdx: 0 };
  const runtime = {
    prefix: 'tokenforge-t04-unit',
    proxyIp: '172.30.0.2',
    seed: { policy, codes: ['c0', 'c1', 'c2', 'c3', 'c4'], alias: 'alias-code' },
    control: async () => ({ state: 'ACTIVE', issuer_available: true }),
    inspect: async () => ({ State: { Running: true } }),
    observeNetwork: async () => {
      if (observeSeq) {
        const res = observeSeq[Math.min(state.obsIdx++, observeSeq.length - 1)];
        if (res === null) throw Error('obs unavailable');
        return res;
      }
      return { origin_arrivals: state.arrivals, origin_served: state.served, origin_active: 0, spends: state.spends };
    },
    startNetwork: async () => {},
    fence: async () => ({ fence_complete: true }),
    finish: async () => { runtime.cleanup = true; },
    cleanup: false,
    clients: [0, 1, 2, 3, 4].map(i => ({
      call: async op => {
        if (op === 'setup') return { ready: true };
        if (op === 'status') return { available: state.wallets[i], state: state.wallets[i] > 0 ? 'usable' : 'ready', pending: false, voucher: { state: 'NONE', authorizedCount: 0, expiresMs: null, expiredTestable: false } };
        if (op === 'path-stats') return { egress_peers: ['172.30.0.2'] };
        if (op === 'get-voucher') return acquireOk ? { accepted: true, authorized_count: 5, expires_ms: Date.now() + 30000 } : { accepted: false, reason: 'ADMISSION_DENIED', retry: 'none' };
        if (op === 'get-tokens') { if (acquireOk) state.wallets[i] = 5; return acquireOk ? { accepted: true, count: 5 } : { accepted: false, reason: 'ADMISSION_DENIED', retry: 'none' }; }
        if (op === 'same-token-race') {
          state.wallets[i] = Math.max(0, state.wallets[i] - 1);
          if (raceOverride) return raceOverride(state);
          state.spends++; state.arrivals++; state.served++;
          return {
            ok: true,
            a: { status: 200, gateway: 'a', delivered: true, code: 'RESOURCE_DELIVERED', uncertain: false, resource: 'TokenForge protected research brief' },
            b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT', uncertain: false, resource: null },
            remaining: state.wallets[i],
            reason: null,
          };
        }
        throw Error('unexpected op ' + op);
      },
    })),
  };
  for (const r of ['a', 'b', 'issuer', 'origin', 'redis', 'coordinator']) runtime[r] = { name: 'c-' + r };
  return new FiveClientController({ issuerStorage: 'sqlite', runtimeFactory: () => runtime });
}

{
  const ctrl = makeControllerFixture();
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  const s = ctrl.snapshot();
  check('controller same-token-race PASS', s.race_result?.state === 'PASS' && s.race_result.deltas.spends === 1 && s.clients[0].available === 4);
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({
    raceOverride: st => {
      st.spends += 2; st.arrivals += 2; st.served += 2;
      return {
        ok: true,
        a: { status: 200, gateway: 'a', delivered: true, code: 'RESOURCE_DELIVERED', uncertain: false, resource: 'TokenForge protected research brief' },
        b: { status: 200, gateway: 'b', delivered: true, code: 'RESOURCE_DELIVERED', uncertain: false, resource: 'TokenForge protected research brief' },
        remaining: st.wallets[0],
        reason: null,
      };
    },
  });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  check('duplicate acceptance marks race FAIL', ctrl.snapshot().race_result?.state === 'FAIL' && ctrl.snapshot().last === 'RACE_DUPLICATE_CLAIM');
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({
    raceOverride: st => {
      st.spends += 1;
      return {
        ok: true,
        a: { status: 502, gateway: 'a', delivered: false, code: 'RESOURCE_OUTCOME_UNCERTAIN', uncertain: true, resource: null },
        b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT', uncertain: false, resource: null },
        remaining: st.wallets[0],
        reason: null,
      };
    },
  });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  check('claim once + origin uncertain reported truthfully', ctrl.snapshot().race_result?.state === 'CLAIM_ONCE_ORIGIN_UNCERTAIN');
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({
    raceOverride: st => {
      st.spends += 1; st.arrivals += 1; st.served += 1;
      return {
        ok: true,
        a: { status: 200, gateway: null, delivered: true, code: 'RESOURCE_DELIVERED', uncertain: false, resource: 'TokenForge protected research brief' },
        b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT', uncertain: false, resource: null },
        remaining: st.wallets[0],
        reason: null,
      };
    },
  });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  check('missing gateway identity cannot PASS race', ctrl.snapshot().race_result?.state === 'INCONCLUSIVE');
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({ acquireOk: false });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'B' }); await ctrl.job;
  check('exhausted allowance on race refuses without hidden refill', ctrl.snapshot().race_result?.state === 'UNAVAILABLE');
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({
    raceOverride: st => {
      st.spends += 1; st.arrivals += 1; st.served += 1;
      return {
        ok: true,
        a: { status: 200, gateway: 'a', delivered: true, code: 'RESOURCE_DELIVERED', uncertain: false, resource: 'WRONG BODY' },
        b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT', uncertain: false, resource: null },
        remaining: st.wallets[0],
        reason: null,
      };
    },
  });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  check('wrong 200 body cannot PASS race', ctrl.snapshot().race_result?.state !== 'PASS');
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({
    raceOverride: st => {
      st.spends += 1; st.arrivals += 1; st.served += 1;
      return {
        ok: true,
        a: { status: 204, gateway: 'a', delivered: false, code: 'INVALID_RESPONSE', uncertain: true, resource: null },
        b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT', uncertain: false, resource: null },
        remaining: st.wallets[0],
        reason: null,
      };
    },
  });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  check('inappropriate 2xx status cannot PASS race', ctrl.snapshot().race_result?.state !== 'PASS');
  await ctrl.close();
}
{
  const ctrl = makeControllerFixture({
    raceOverride: st => {
      st.spends += 1; st.arrivals += 1; st.served += 2;
      return {
        ok: true,
        a: { status: 200, gateway: 'a', delivered: true, code: 'RESOURCE_DELIVERED', uncertain: false, resource: 'TokenForge protected research brief' },
        b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT', uncertain: false, resource: null },
        remaining: st.wallets[0],
        reason: null,
      };
    },
  });
  ctrl.submit({ action: 'start' }); await ctrl.job;
  ctrl.submit({ action: 'same-token-race', client: 'A' }); await ctrl.job;
  check('origin_served > 1 marks race FAIL (duplicate delivery)', ctrl.snapshot().race_result?.state === 'FAIL');
  await ctrl.close();
}

// ---------------------------------------------------------------------------
// 3. Proxy slot routing & nginx-separated.conf checks
// ---------------------------------------------------------------------------
{
  const nginxConf = await readFile(new URL('../deploy/nginx-separated.conf', import.meta.url), 'utf8');
  check('nginx has 8444 -> gateway-a and 8445 -> gateway-b', nginxConf.includes('listen 8444 ssl;') && nginxConf.includes('unix:/gateway-a/gateway.sock') && nginxConf.includes('listen 8445 ssl;') && nginxConf.includes('unix:/gateway-b/gateway.sock'));
  const slotFetchBad = createProxyFetch({ slotPort: 8444 });
  await assert.rejects(() => slotFetchBad('https://issuer.localhost:8443/v2/holder/config'), /unapproved race authority/);
  checks++;
  const slotFetchBadPort = createProxyFetch({ slotPort: 9999 });
  await assert.rejects(() => slotFetchBadPort('https://gateway.localhost:8443/v2/holder/nonce'), /unapproved race authority/);
  checks++;

  const sendRaw = (port, rawReq) => new Promise((resolve, reject) => {
    const sock = tcpConnect({ host: '127.0.0.1', port });
    const chunks = [];
    sock.setTimeout(2500, () => { sock.destroy(); reject(Error('proxy socket timeout')); });
    sock.on('error', reject);
    sock.on('connect', () => sock.write(rawReq));
    sock.on('data', d => chunks.push(d));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  const startProxy = async args => {
    const scriptPath = new URL('./egress-network.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    const proc = spawn(process.execPath, [scriptPath, 'proxy', ...args], {
      env: { ...process.env, TOKENFORGE_PROXY_PORT: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: proc.stdout });
    const ready = JSON.parse((await rl[Symbol.asyncIterator]().next()).value);
    assert.equal(ready.ready, true);
    assert.ok(Number.isInteger(ready.port) && ready.port > 0);
    return { proc, port: ready.port };
  };

  // Non-direct (witness) proxy rejects 8444 & 8445 CONNECT
  const pWitness = await startProxy([]);
  try {
    const r8444 = await sendRaw(pWitness.port, 'CONNECT gateway.localhost:8444 HTTP/1.1\r\nHost: gateway.localhost:8444\r\n\r\n');
    const r8445 = await sendRaw(pWitness.port, 'CONNECT gateway.localhost:8445 HTTP/1.1\r\nHost: gateway.localhost:8445\r\n\r\n');
    check('witness-mode proxy rejects :8444 and :8445', r8444.startsWith('HTTP/1.1 403') && r8445.startsWith('HTTP/1.1 403'));
  } finally {
    pWitness.proc.kill();
  }

  // Direct-TLS proxy rejects unsupported destination, unsupported port, credentialed CONNECT, and non-CONNECT GET
  const pDirect = await startProxy(['--direct-tls']);
  try {
    const rBadHost = await sendRaw(pDirect.port, 'CONNECT evil.example:8443 HTTP/1.1\r\nHost: evil.example:8443\r\n\r\n');
    const rBadPort = await sendRaw(pDirect.port, 'CONNECT gateway.localhost:9999 HTTP/1.1\r\nHost: gateway.localhost:9999\r\n\r\n');
    const rCred = await sendRaw(pDirect.port, 'CONNECT gateway.localhost:8444 HTTP/1.1\r\nHost: gateway.localhost:8444\r\nProxy-Authorization: Basic YWJj\r\n\r\n');
    const rGet = await sendRaw(pDirect.port, 'GET http://gateway.localhost:8443/ HTTP/1.1\r\nHost: gateway.localhost:8443\r\nConnection: close\r\n\r\n');
    check('direct-tls proxy rejects bad host, bad port, credentialed CONNECT, and GET', rBadHost.startsWith('HTTP/1.1 403') && rBadPort.startsWith('HTTP/1.1 403') && rCred.startsWith('HTTP/1.1 403') && rGet.startsWith('HTTP/1.1 403'));
  } finally {
    pDirect.proc.kill();
  }
}

// ---------------------------------------------------------------------------
// 4. Step 3 verifier positive & negative cases
// ---------------------------------------------------------------------------
{
  const base = {
    schema: 'tf-demo-flow-step3-1',
    at: '2026-12-14T19:00:00.000Z',
    state: 'PASS',
    source: { commit: 'a'.repeat(40), executable_dirty: false, unchanged_at_finish: true, step5_release_unchanged: true, debug_binaries_unchanged: true },
    build: { schema: DEMO_FLOW_BUILD_SCHEMA, target_dir: DEMO_FLOW_BIN_DIR },
    images: { runtime: 'sha256:1', tls: 'sha256:2', node: 'sha256:3', redis: 'sha256:4' },
    browser: { engine: 'chromium', executable_present: true, headless: true, viewport: '1440x900', human_visual_approval: false },
    fixture_checks: { sdk_race_and_holder_checks: true, controller_step3_checks: true, proxy_slot_routing_checks: true },
    live_r_15: {
      backend: 'redis', role_count: 15, authority: 'ACTIVE', issuer_available: true, common_egress: true,
      ui_page_errors: 0, ui_horizontal_overflow: 0,
      holder_protection_attempts: [
        { state: 'PASS', probe: 'REFUSED_WITHOUT_SPEND', owner: 'DELIVERED', spends_delta_probe: 0, arrivals_delta_probe: 0, spends_delta_owner: 1, arrivals_delta_owner: 1 },
        { state: 'PASS', probe: 'REFUSED_WITHOUT_SPEND', owner: 'DELIVERED', spends_delta_probe: 0, arrivals_delta_probe: 0, spends_delta_owner: 1, arrivals_delta_owner: 1 },
      ],
      same_token_races: [
        { client: 'A', state: 'PASS', a: { status: 200, gateway: 'a', delivered: true, code: 'RESOURCE_DELIVERED' }, b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT' }, deltas: { spends: 1, origin_arrivals: 1, origin_served: 1 } },
        { client: 'A', state: 'PASS', a: { status: 403, gateway: 'a', delivered: false, code: 'ALREADY_SPENT' }, b: { status: 200, gateway: 'b', delivered: true, code: 'RESOURCE_DELIVERED' }, deltas: { spends: 1, origin_arrivals: 1, origin_served: 1 } },
      ],
      observations: { final: { origin_arrivals: 4, origin_served: 4, spends: 4 } },
      cleanup: { fence: true, removed: true },
      elapsed_ms: 85000,
    },
    live_s_14: {
      backend: 'sqlite', role_count: 14, authority: 'ACTIVE', issuer_available: true, common_egress: true,
      ui_page_errors: 0,
      holder_protection: { state: 'PASS', probe: 'REFUSED_WITHOUT_SPEND', owner: 'DELIVERED', spends_delta_probe: 0, arrivals_delta_probe: 0, spends_delta_owner: 1, arrivals_delta_owner: 1 },
      same_token_race: { client: 'A', state: 'PASS', a: { status: 200, gateway: 'a', delivered: true, code: 'RESOURCE_DELIVERED' }, b: { status: 403, gateway: 'b', delivered: false, code: 'ALREADY_SPENT' }, deltas: { spends: 1, origin_arrivals: 1, origin_served: 1 } },
      observations: { final: { origin_arrivals: 2, origin_served: 2, spends: 2 } },
      cleanup: { fence: true, removed: true },
      elapsed_ms: 45000,
    },
    cleanup: { all_removed: true },
    elapsed_ms: 140000,
    failure: null,
  };
  check('valid Step 3 receipt passes', validateStep3Report(structuredClone(base), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['dirty source rejected', r => { r.source.executable_dirty = true; }],
    ['human_visual_approval true rejected', r => { r.browser.human_visual_approval = true; }],
    ['duplicate race delivery rejected', r => { r.live_r_15.same_token_races[0].b = { status: 200, gateway: 'b', delivered: true, code: 'RESOURCE_DELIVERED' }; }],
    ['same gateway on both race slots rejected', r => { r.live_r_15.same_token_races[0].b.gateway = 'a'; }],
    ['single holder attempt rejected', r => { r.live_r_15.holder_protection_attempts.pop(); }],
    ['probe spend > 0 rejected', r => { r.live_s_14.holder_protection.spends_delta_probe = 1; }],
    ['secret field rejected', r => { r.live_s_14.token_b64url = 'secret'; }],
  ]) {
    const copy = structuredClone(base);
    mutate(copy);
    assert.throws(() => validateStep3Report(copy, { requirePass: true }), name);
    checks++;
  }

  const baseV2 = structuredClone(base);
  baseV2.schema = 'tf-demo-flow-step3-2';
  for (const h of baseV2.live_r_15.holder_protection_attempts) {
    h.served_delta_probe = 0;
    h.served_delta_owner = 1;
  }
  baseV2.live_s_14.holder_protection.served_delta_probe = 0;
  baseV2.live_s_14.holder_protection.served_delta_owner = 1;
  check('valid Step 3 v2 receipt passes', validateStep3Report(structuredClone(baseV2), { requirePass: true }).state === 'PASS');
  for (const [name, mutate] of [
    ['v2 SQLite wrong probe label rejected', r => { r.live_s_14.holder_protection.probe = 'WRONG'; }],
    ['v2 SQLite wrong owner label rejected', r => { r.live_s_14.holder_protection.owner = 'WRONG'; }],
    ['v2 SQLite probe arrival > 0 rejected', r => { r.live_s_14.holder_protection.arrivals_delta_probe = 1; }],
    ['v2 SQLite probe served > 0 rejected', r => { r.live_s_14.holder_protection.served_delta_probe = 1; }],
    ['v2 SQLite owner served != 1 rejected', r => { r.live_s_14.holder_protection.served_delta_owner = 0; }],
    ['v2 SQLite final origin_served mismatch rejected', r => { r.live_s_14.observations.final.origin_served = 1; }],
  ]) {
    const copy = structuredClone(baseV2);
    mutate(copy);
    assert.throws(() => validateStep3Report(copy, { requirePass: true }), name);
    checks++;
  }
}

console.log(JSON.stringify({ suite: 'demo-flow-step3-unit', checks, passed: true }));
